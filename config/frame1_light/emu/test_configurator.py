"""Configurator scenario: boot with C-Down held, talk the HayBox config protocol over a simulated
USB serial port, save a modified config to (emulated) flash, reboot, and read it back.

The firmware's usb_* serial functions are replaced by Python stubs; everything above them
(ConfiguratorBackend, COBS framing, nanopb, Persistence, flash driver) is the real compiled code.
Needs: pip install unicorn cobs protobuf grpcio-tools, then
    python -m grpc_tools.protoc -I ../../../.pio/libdeps/frame1_light/HayBox-proto --python_out=. config.proto
"""

import os
import struct

from cobs import cobs
from unicorn.arm_const import UC_ARM_REG_R0, UC_ARM_REG_R1

import config_pb2 as pb
from emu import Sim, US

BUILD = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "..", ".pio", "build", "frame1_light")
C_DOWN = (1, 0)  # PB0
CONFIG_BASE = 0x08078000

failures = []


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        failures.append(msg)


class Host:
    """The PC side of the serial port."""

    def __init__(self, sim):
        self.to_dev = bytearray()
        self.from_dev = bytearray()
        self.usb_mode = None
        sim.stub("usb_init(", self.usb_init)
        sim.stub("usb_task(", lambda s: None)
        sim.stub("usb_cdc_available(", lambda s: len(self.to_dev))
        sim.stub("usb_cdc_read(", self.read)
        sim.stub("usb_cdc_write(", self.write)
        sim.stub("usb_cdc_flush(", lambda s: None)

    def usb_init(self, s):
        self.usb_mode = s.uc.reg_read(UC_ARM_REG_R0)

    def read(self, s):
        if not self.to_dev:
            return 0xFFFFFFFF
        b = self.to_dev[0]
        del self.to_dev[0]
        return b

    def write(self, s):
        ptr, n = s.uc.reg_read(UC_ARM_REG_R0), s.uc.reg_read(UC_ARM_REG_R1)
        self.from_dev += s.uc.mem_read(ptr, n)
        return n

    def send(self, cmd, payload=b""):
        self.to_dev += cobs.encode(bytes([cmd]) + payload) + b"\x00"

    def packets(self):
        out = []
        while b"\x00" in self.from_dev:
            i = self.from_dev.index(b"\x00")
            out.append(cobs.decode(bytes(self.from_dev[:i])))
            del self.from_dev[:i + 1]
        return out


def transact(sim, host, cmd, payload=b"", ms=50):
    host.send(cmd, payload)
    sim.run(sim.t + ms * 1000 * US)
    return host.packets()


sim = Sim(os.path.join(BUILD, "firmware.elf"), os.path.join(BUILD, "firmware.bin"), 0x08000000,
          pressed={C_DOWN}, usb_host=True)
host = Host(sim)
sim.reset()
sim.run(30_000 * US)
check(host.usb_mode == 1, f"C-Down hold selects configurator (USB mode {host.usb_mode}, 1 = CDC)")
check(len(sim.flash_erases) > 0, f"first boot saves the default config ({len(sim.flash_erases)} page erases)")
magic, size, crc = struct.unpack("<III", sim.uc.mem_read(CONFIG_BASE, 12))
check(magic == 0x48424346, f"config header written (magic {magic:#x}, {size} bytes)")
sim.pressed = set()

# Device info
r = transact(sim, host, pb.CMD_GET_DEVICE_INFO)
info = pb.DeviceInfo()
ok = len(r) == 1 and r[0][0] == pb.CMD_SET_DEVICE_INFO
if ok:
    info.ParseFromString(r[0][1:])
check(ok and info.device_name == "frame1_light",
      f"GET_DEVICE_INFO -> {info.firmware_name} {info.firmware_version} '{info.device_name}'")

# Read config
r = transact(sim, host, pb.CMD_GET_CONFIG)
config = pb.Config()
ok = len(r) == 1 and r[0][0] == pb.CMD_SET_CONFIG
if ok:
    config.ParseFromString(r[0][1:])
check(ok and len(config.game_mode_configs) == 6 and len(config.communication_backend_configs) == 3,
      f"GET_CONFIG -> {len(config.game_mode_configs)} game modes, "
      f"{len(config.communication_backend_configs)} backends, default USB backend "
      f"{config.default_usb_backend_config}")

# Modify and write back
config.melee_options.crouch_walk_os = True
del config.game_mode_configs[4]  # drop Rivals
erases_before = len(sim.flash_erases)
r = transact(sim, host, pb.CMD_SET_CONFIG, config.SerializeToString(), ms=200)
check(len(r) == 1 and r[0][0] == pb.CMD_SUCCESS,
      f"SET_CONFIG -> {r[0][0] if r else None} ({len(sim.flash_erases) - erases_before} page erases)")

r = transact(sim, host, pb.CMD_GET_CONFIG)
readback = pb.Config()
if r and r[0][0] == pb.CMD_SET_CONFIG:
    readback.ParseFromString(r[0][1:])
check(readback.melee_options.crouch_walk_os and len(readback.game_mode_configs) == 5,
      f"read back: crouch_walk_os={readback.melee_options.crouch_walk_os}, "
      f"{len(readback.game_mode_configs)} game modes")

# Invalid config is rejected and doesn't overwrite flash
bad = pb.Config()
bad.CopyFrom(readback)
bad.default_backend_config = 9
erases_before = len(sim.flash_erases)
r = transact(sim, host, pb.CMD_SET_CONFIG, bad.SerializeToString())
check(len(r) == 1 and r[0][0] == pb.CMD_ERROR and len(sim.flash_erases) == erases_before,
      f"invalid config rejected: {r[0][1:].decode(errors='replace') if r else None}")

# Garbage payload
r = transact(sim, host, pb.CMD_SET_CONFIG, b"\xff\xff\xff\xff")
check(len(r) == 1 and r[0][0] == pb.CMD_ERROR,
      f"undecodable config rejected: {r[0][1:].decode(errors='replace') if r else None}")

# Unknown command
r = transact(sim, host, 99)
check(len(r) == 1 and r[0][0] == pb.CMD_ERROR,
      f"unknown command: {r[0][1:].decode(errors='replace') if r else None}")

# Reboot and confirm the saved config is loaded (not re-saved) on the next boot
transact(sim, host, pb.CMD_REBOOT_FIRMWARE, ms=5)
check(sim.reset_requested, "REBOOT_FIRMWARE resets the MCU")
sim.reset_requested = False
sim.pressed = {C_DOWN}
erases_before = len(sim.flash_erases)
sim.reset()
sim.run(sim.t + 30_000 * US)
check(len(sim.flash_erases) == erases_before, "second boot loads the saved config (no re-save)")
r = transact(sim, host, pb.CMD_GET_CONFIG)
after = pb.Config()
if r and r[0][0] == pb.CMD_SET_CONFIG:
    after.ParseFromString(r[0][1:])
check(after.melee_options.crouch_walk_os and len(after.game_mode_configs) == 5,
      "config survived the reboot")

# Reboot to bootloader
transact(sim, host, pb.CMD_REBOOT_BOOTLOADER, ms=5)
flag = int.from_bytes(sim.uc.mem_read(0x10000000, 4), "little")
check(sim.reset_requested and flag == 0xDF00B007, "REBOOT_BOOTLOADER requests ROM DFU")

print(f"\n{len(failures)} failure(s)")

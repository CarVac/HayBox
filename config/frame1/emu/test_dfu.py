"""Every way into the STM32 ROM DFU bootloader, through the boot stub, plus normal boot.

1. Normal boot: stub -> app (VTOR moved to the app's vector table).
2. Start held on plug-in: the stub enters ROM DFU itself.
3. App asks for DFU (configurator "reboot to bootloader" / reboot_to_dfu): flag in CCM, system
   reset, stub enters ROM DFU and clears the flag.
4. App erased (e.g. an update interrupted after erasing its first page): stub enters ROM DFU.
5. No stub (app behind the factory Frame1 bootloader): Start held -> app's reboot_to_dfu ->
   reset -> app's own dfu_check_and_jump enters ROM DFU.
"""
from unicorn.arm_const import UC_ARM_REG_SP, UC_ARM_REG_PRIMASK
from emu import firmware_sim, APP_BASE, US

ROM_LOOP = 0x1FFFD810
START = (3, 2)  # PD2
failures = 0


def check(cond, what):
    global failures
    print(("PASS " if cond else "FAIL ") + what)
    failures += 0 if cond else 1


def in_rom_dfu(sim, label):
    vtor = sim.regs.get(0xE000ED08, 0)
    primask = sim.uc.reg_read(UC_ARM_REG_PRIMASK)
    check(sim.stopped_at == ROM_LOOP and vtor == 0 and primask == 0,
          f"{label}: ROM DFU entered with reset state (pc={sim.pc:#x} VTOR={vtor:#x} PRIMASK={primask} "
          f"SP={sim.uc.reg_read(UC_ARM_REG_SP):#x} SYSCFG_CFGR1={sim.regs.get(0x40010000, 0):#x})")


def ccm_flag(sim):
    return int.from_bytes(sim.uc.mem_read(0x10000000, 4), "little")


# 1. Normal boot.
sim = firmware_sim()
sim.reset()
sim.run(50_000 * US, stop_at=[ROM_LOOP])
vtor = sim.regs.get(0xE000ED08, 0)
check(sim.stopped_at is None and vtor == APP_BASE and sim.pc >= APP_BASE,
      f"normal boot runs the app (pc in {sim.sym(sim.pc)}, VTOR={vtor:#x})")

# 2. Start held.
sim = firmware_sim(pressed={START})
sim.reset()
sim.run(50_000 * US, stop_at=[ROM_LOOP])
in_rom_dfu(sim, "Start held")
check(not sim.reset_requested, "Start held: handled by the stub, the app never ran")

# 3. App requested DFU before a system reset (RAM/CCM survive it).
sim = firmware_sim()
sim.uc.mem_write(0x10000000, (0xDF00B007).to_bytes(4, "little"))
sim.reset()
sim.run(50_000 * US, stop_at=[ROM_LOOP])
in_rom_dfu(sim, "app requested DFU")
check(ccm_flag(sim) == 0, "app requested DFU: flag cleared")

# 4. Erased app.
sim = firmware_sim()
sim.uc.mem_write(APP_BASE, b"\xff" * 2048)
sim.reset()
sim.run(50_000 * US, stop_at=[ROM_LOOP])
in_rom_dfu(sim, "app erased")

# 5. Without the stub.
sim = firmware_sim(with_bootloader=False, pressed={START})
sim.reset()
sim.run(50_000 * US)
check(sim.reset_requested and ccm_flag(sim) == 0xDF00B007, "no stub, Start held: app sets the flag and resets")
sim.reset_requested = False
sim.pressed = set()
sim.reset()
sim.run(sim.t + 50_000 * US, stop_at=[ROM_LOOP])
in_rom_dfu(sim, "no stub, after reset")
check(ccm_flag(sim) == 0, "no stub: flag cleared")

print(f"\n{failures} failure(s)")

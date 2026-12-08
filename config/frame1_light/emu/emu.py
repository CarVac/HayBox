"""Emulation harness for the Frame1 HayBox firmware.

Runs the real compiled image on Unicorn (Cortex-M4) with simulated STM32F303 peripherals:
RCC ready flags, TIM2/DWT time, GPIO with pull-ups and buttons, and a GameCube console that
drives PD3 with real joybus waveforms. The controller's replies are decoded from the pin.

Time model: one cycle per emitted instruction (counted per basic block). The firmware times
itself only with DWT->CYCCNT and TIM2, both derived from that count, so waveforms are exact in
the firmware's own time base.
"""

import os
import bisect
import struct
import subprocess
import sys

from unicorn import *
from unicorn.arm_const import *

HZ = 72_000_000
US = HZ // 1_000_000
NM = os.path.join(os.path.expanduser("~"), ".platformio", "packages", "toolchain-gccarmnoneeabi", "bin", "arm-none-eabi-nm")


def load_symbols(elf):
    out = subprocess.run([NM, "-n", "-C", elf], capture_output=True, text=True).stdout
    syms = []
    for line in out.splitlines():
        parts = line.split(None, 2)
        if len(parts) == 3 and parts[1].lower() in "tw":
            syms.append((int(parts[0], 16), parts[2]))
    return syms


class Console:
    """Pre-scheduled console transmissions on the joybus line (bit period in us)."""

    def __init__(self, bit_us=5.0):
        self.bit = int(bit_us * US)
        self.trans = [(0, 1)]  # (time, level)
        self.frames = []  # (start, end, bytes)

    def send(self, t, data):
        start = t
        for byte in data:
            for i in range(7, -1, -1):
                one = (byte >> i) & 1
                low = (1 if one else 3) * US
                self.trans.append((t, 0))
                self.trans.append((t + low, 1))
                t += self.bit
        # stop bit
        self.trans.append((t, 0))
        self.trans.append((t + 1 * US, 1))
        end = t + 1 * US
        self.frames.append((start, end, bytes(data)))
        self.times = [x[0] for x in self.trans]
        return end

    def level(self, t):
        i = bisect.bisect_right(self.times, t) - 1
        return self.trans[i][1]


class Sim:
    IRQ_RETURN = 0x1FFFE000  # inside the fake system-memory page
    def __init__(self, elf, binpath, base, console=None, pressed=(), usb_host=False, hse_ok=True):
        self.syms = load_symbols(elf)
        self.sym_addr = {name: addr for addr, name in self.syms}
        self.t = 0
        self.console = console
        self.pressed = set(pressed)
        self.usb_host = usb_host
        self.hse_ok = hse_ok
        self.time_warp = False
        self.reset_requested = False
        self.drive_log = [(0, False)]  # (time, controller pulling PD3 low)
        self.events = []
        # Interrupts: NVIC enables, EXTI pending, and our own exception stacking.
        self.nvic_enabled = set()
        self.exti_pr = 0
        self.last_pd3 = 1
        self.in_handler = False
        self.irq_count = 0
        self.irq_request = None
        self.flash_erases = []

        uc = Uc(UC_ARCH_ARM, UC_MODE_THUMB | UC_MODE_MCLASS)
        try:
            uc.ctl_set_cpu_model(UC_CPU_ARM_CORTEX_M4)
        except Exception:
            pass
        self.uc = uc
        uc.mem_map(0x08000000, 512 * 1024)
        uc.mem_map(0x20000000, 64 * 1024)
        uc.mem_map(0x10000000, 16 * 1024)
        uc.mem_map(0x1FFF0000, 0x10000)
        img = open(binpath, "rb").read()
        uc.mem_write(base, img)
        # Fake ROM bootloader: initial SP + reset vector pointing at a 'b .' loop.
        uc.mem_write(0x1FFFD800, struct.pack("<II", 0x20003000, 0x1FFFD811))
        uc.mem_write(0x1FFFD810, b"\xfe\xe7")

        self.regs = {}
        # GPIO reset values (PA13/14 SWD, PB3/4 JTAG)
        self.gpio = {i: {0x00: 0, 0x04: 0, 0x08: 0, 0x0C: 0, 0x14: 0} for i in range(6)}
        self.gpio[0][0x00] = 0xA8000000
        self.gpio[0][0x0C] = 0x64000000
        self.gpio[1][0x00] = 0x00000280
        self.gpio[1][0x0C] = 0x00000100

        uc.mmio_map(0x40000000, 0x10000, self.rd_apb1, None, self.wr_apb1, None)
        uc.mmio_map(0x40010000, 0x10000, self.rd_generic, 0x40010000, self.wr_generic, 0x40010000)
        uc.mmio_map(0x40020000, 0x10000, self.rd_ahb1, None, self.wr_ahb1, None)
        uc.mmio_map(0x48000000, 0x2000, self.rd_gpio, None, self.wr_gpio, None)
        uc.mmio_map(0xE0000000, 0x100000, self.rd_ppb, None, self.wr_ppb, None)

        self.block_hook = uc.hook_add(UC_HOOK_BLOCK, self.on_block)
        uc.hook_add(UC_HOOK_MEM_UNMAPPED, self.on_unmapped)

        self.sp0, self.pc0 = struct.unpack("<II", img[:8])

    def load_image(self, elf, binpath, base, boot=False):
        """Add another image (e.g. the boot stub). boot=True makes reset() start from it."""
        img = open(binpath, "rb").read()
        self.uc.mem_write(base, img)
        self.syms = sorted(self.syms + load_symbols(elf))
        self.sym_addr.update({name: addr for addr, name in load_symbols(elf)})
        if boot:
            self.sp0, self.pc0 = struct.unpack("<II", img[:8])

    # ---- helpers -------------------------------------------------------------------------
    def sym(self, addr):
        i = bisect.bisect_right([a for a, _ in self.syms], addr) - 1
        if i < 0:
            return hex(addr)
        a, n = self.syms[i]
        return f"{n}+{addr - a:#x}"

    def on_block(self, uc, addr, size, user):
        self.t += max(1, size // 2)
        if addr == self.IRQ_RETURN:
            self.irq_request = "exit"
            uc.emu_stop()
            return
        self.check_edges()
        if self.irq_pending():
            self.irq_request = ("enter", addr)
            uc.emu_stop()
            return
        if self.stop_at is not None and addr & ~1 in self.stop_at:
            self.stopped_at = addr & ~1
            uc.emu_stop()
        if self.t >= self.t_end:
            uc.emu_stop()

    def on_unmapped(self, uc, access, addr, size, value, user):
        print(f"UNMAPPED access {access} at {addr:#x} pc={self.sym(uc.reg_read(UC_ARM_REG_PC))}")
        return False

    def rd_generic(self, uc, off, size, base):
        if base + off == 0x40010414:  # EXTI_PR
            return self.exti_pr
        return self.regs.get(base + off, 0)

    def wr_generic(self, uc, off, size, value, base):
        if base + off == 0x40010414:  # EXTI_PR: write 1 to clear
            self.exti_pr &= ~value
            return
        self.regs[base + off] = value

    # ---- interrupts --------------------------------------------------------------------------
    def pd3_level(self):
        driven = self.pin_driven_low(3, 3)
        return 0 if driven else self.external_level(3, 3)

    def check_edges(self):
        lvl = self.pd3_level()
        if self.last_pd3 == 1 and lvl == 0:
            imr = self.regs.get(0x40010400, 0)
            ftsr = self.regs.get(0x4001040C, 0)
            if imr & 8 and ftsr & 8:
                self.exti_pr |= 8
        self.last_pd3 = lvl

    def irq_pending(self):
        return (not self.in_handler and self.exti_pr & 8 and 9 in self.nvic_enabled
                and self.uc.reg_read(UC_ARM_REG_PRIMASK) == 0)

    def enter_irq(self, irqn, resume_pc):
        uc = self.uc
        sp = uc.reg_read(UC_ARM_REG_SP)
        xpsr = uc.reg_read(UC_ARM_REG_XPSR)
        realign = sp & 4
        sp = (sp - 32) & ~7
        frame = [uc.reg_read(r) for r in (UC_ARM_REG_R0, UC_ARM_REG_R1, UC_ARM_REG_R2,
                                          UC_ARM_REG_R3, UC_ARM_REG_R12, UC_ARM_REG_LR)]
        frame += [resume_pc, (xpsr | 0x01000000) | (0x200 if realign else 0)]
        uc.mem_write(sp, struct.pack("<8I", *[f & 0xFFFFFFFF for f in frame]))
        uc.reg_write(UC_ARM_REG_SP, sp)
        # Real hardware loads EXC_RETURN (0xFFFFFFF9); Unicorn can't do exception return from our
        # hand-made exception entry, so the handler returns to a trampoline we watch instead.
        uc.reg_write(UC_ARM_REG_LR, self.IRQ_RETURN | 1)
        vtor = self.regs.get(0xE000ED08, 0)
        handler = struct.unpack("<I", uc.mem_read(vtor + 4 * (16 + irqn), 4))[0]
        self.in_handler = True
        self.irq_count += 1
        self.t += 12  # exception entry
        return handler

    def exit_irq(self):
        uc = self.uc
        sp = uc.reg_read(UC_ARM_REG_SP)
        r0, r1, r2, r3, r12, lr, pc, xpsr = struct.unpack("<8I", uc.mem_read(sp, 32))
        for reg, v in zip((UC_ARM_REG_R0, UC_ARM_REG_R1, UC_ARM_REG_R2, UC_ARM_REG_R3,
                           UC_ARM_REG_R12, UC_ARM_REG_LR), (r0, r1, r2, r3, r12, lr)):
            uc.reg_write(reg, v)
        sp += 32 + (4 if xpsr & 0x200 else 0)
        uc.reg_write(UC_ARM_REG_SP, sp)
        uc.reg_write(UC_ARM_REG_XPSR, xpsr & ~0x200)
        self.in_handler = False
        self.t += 10
        return pc

    # APB1: TIM2 at 0x40000000, USB at 0x40005C00, PMA at 0x40006000, PWR
    def rd_apb1(self, uc, off, size, user):
        addr = 0x40000000 + off
        if addr == 0x40000024:  # TIM2->CNT
            if self.time_warp:
                self.t += 20 * US
            return (self.t // US) & 0xFFFFFFFF
        return self.regs.get(addr, 0)

    def wr_apb1(self, uc, off, size, value, user):
        self.regs[0x40000000 + off] = value

    # AHB1: RCC 0x40021000, FLASH 0x40022000
    def rd_ahb1(self, uc, off, size, user):
        addr = 0x40020000 + off
        v = self.regs.get(addr, 0)
        if addr == 0x40021000:  # RCC_CR
            v |= 0x83  # HSION/HSIRDY + trim
            if v & (1 << 16) and self.hse_ok:
                v |= 1 << 17
            if v & (1 << 24):
                v |= 1 << 25
        elif addr == 0x40021004:  # RCC_CFGR: SWS mirrors SW
            v = (v & ~0xC) | ((v & 3) << 2)
        return v

    def wr_ahb1(self, uc, off, size, value, user):
        addr = 0x40020000 + off
        if addr == 0x4002200C:  # FLASH_SR: status bits are write-1-to-clear
            self.regs[addr] = self.regs.get(addr, 0) & ~value
            return
        if addr == 0x40021000:  # RCC_CR: ready flags are read-only
            value &= ~((1 << 1) | (1 << 17) | (1 << 25))
        if addr == 0x40022010:  # FLASH_CR: STRT clears itself once the operation completes
            self.regs[addr] = value & ~0x40
        else:
            self.regs[addr] = value
        # FLASH_CR: page erase (PER + STRT) of the page in FLASH_AR. Programming needs no model:
        # flash is plain memory here, so halfword stores while PG is set just land.
        if addr == 0x40022010 and value & 0x40 and value & 0x2:
            page = self.regs.get(0x40022014, 0) & ~0x7FF
            uc.mem_write(page, bytes([0xFF]) * 0x800)
            self.flash_erases.append(page)

    # GPIO
    def pin_driven_low(self, port, n):
        g = self.gpio[port]
        mode = (g[0x00] >> (2 * n)) & 3
        if mode != 1:
            return None
        if (g[0x04] >> n) & 1:  # open drain
            return not ((g[0x14] >> n) & 1)
        return not ((g[0x14] >> n) & 1)

    def external_level(self, port, n):
        if (port, n) in self.pressed:
            return 0
        if (port, n) == (3, 3):  # PD3 joybus / shared USB data line
            if self.usb_host:
                return 0
            return self.console.level(self.t) if self.console else 1
        return 1

    def idr(self, port):
        v = 0
        g = self.gpio[port]
        for n in range(16):
            mode = (g[0x00] >> (2 * n)) & 3
            if mode == 1:
                od = (g[0x04] >> n) & 1
                out = (g[0x14] >> n) & 1
                lvl = (out and self.external_level(port, n)) if od else out
            else:
                lvl = self.external_level(port, n)
            v |= lvl << n
        return v

    def rd_gpio(self, uc, off, size, user):
        port, reg = off // 0x400, off % 0x400
        if reg == 0x10:
            return self.idr(port)
        return self.gpio[port].get(reg, 0)

    def wr_gpio(self, uc, off, size, value, user):
        port, reg = off // 0x400, off % 0x400
        g = self.gpio[port]
        before = self.pin_driven_low(3, 3)
        if reg == 0x18:  # BSRR
            g[0x14] = (g[0x14] | (value & 0xFFFF)) & ~(value >> 16)
        elif reg == 0x28:  # BRR
            g[0x14] &= ~value
        else:
            g[reg] = value
        if port == 3:
            after = self.pin_driven_low(3, 3)
            if bool(after) != bool(before):
                self.drive_log.append((self.t, bool(after)))
                if after and self.console and self.console.level(self.t) == 0:
                    self.events.append(("COLLISION", self.t))
        if port == 2:
            self.events.append(("GPIOC", self.t, reg, value))

    # PPB: DWT, SysTick, NVIC, SCB
    def rd_ppb(self, uc, off, size, user):
        addr = 0xE0000000 + off
        if addr == 0xE0001004:
            return self.t & 0xFFFFFFFF
        return self.regs.get(addr, 0)

    def wr_ppb(self, uc, off, size, value, user):
        addr = 0xE0000000 + off
        self.regs[addr] = value
        if addr == 0xE000ED0C and (value >> 16) == 0x05FA and value & 4:
            self.reset_requested = True
            self.events.append(("SYSRESET", self.t))
            uc.emu_stop()
        if 0xE000E100 <= addr < 0xE000E120 and value:
            base = 32 * ((addr - 0xE000E100) // 4)
            self.nvic_enabled |= {base + b for b in range(32) if value >> b & 1}
            self.events.append(("NVIC_ISER", self.t, (addr - 0xE000E100) // 4, value))
        if 0xE000E180 <= addr < 0xE000E1A0 and value:
            base = 32 * ((addr - 0xE000E180) // 4)
            self.nvic_enabled -= {base + b for b in range(32) if value >> b & 1}

    def stub(self, name_prefix, fn):
        """Replaces a firmware function: fn(sim) runs instead and its result goes in R0."""
        addr = next(a for a, n in self.syms if n.startswith(name_prefix))

        def hook(uc, address, size, user):
            r = fn(self)
            if r is not None:
                uc.reg_write(UC_ARM_REG_R0, r & 0xFFFFFFFF)
            uc.reg_write(UC_ARM_REG_PC, uc.reg_read(UC_ARM_REG_LR) | 1)

        self.uc.hook_add(UC_HOOK_CODE, hook, begin=addr, end=addr)

    # ---- running -------------------------------------------------------------------------
    def reset(self):
        self.uc.reg_write(UC_ARM_REG_SP, self.sp0)
        self.pc = self.pc0

    def run(self, t_end, stop_at=()):
        self.t_end = t_end
        self.stop_at = set(stop_at) if stop_at else None
        self.stopped_at = None
        while True:
            self.irq_request = None
            try:
                self.uc.emu_start(self.pc | 1, 0xFFFFFFFF)
            except UcError as e:
                pc = self.uc.reg_read(UC_ARM_REG_PC)
                print(f"EMU ERROR {e} at {self.sym(pc)} t={self.t / US:.1f}us")
                raise
            self.pc = self.uc.reg_read(UC_ARM_REG_PC)
            req = self.irq_request
            if req is None or self.reset_requested or self.stopped_at is not None:
                return self.pc
            if req == "exit":
                self.pc = self.exit_irq()
            else:
                self.pc = self.enter_irq(9, self.pc | 1)
            if self.t >= self.t_end:
                return self.pc

    # ---- decoding --------------------------------------------------------------------------
    def controller_frames(self):
        """Groups controller pin activity into frames and decodes their bits."""
        lows = []
        log = self.drive_log
        for (t0, low), (t1, _) in zip(log, log[1:]):
            if low:
                lows.append((t0, t1))
        frames, cur = [], []
        for lo in lows:
            if cur and lo[0] - cur[-1][1] > 10 * US:
                frames.append(cur)
                cur = []
            cur.append(lo)
        if cur:
            frames.append(cur)
        out = []
        for f in frames:
            bits = [1 if (b - a) < 2 * US else 0 for a, b in f]
            periods = [f[i + 1][0] - f[i][0] for i in range(len(f) - 1)]
            nbits = len(bits) - 1
            data = bytes(
                int("".join(map(str, bits[i * 8:(i + 1) * 8])), 2) for i in range(nbits // 8)
            )
            out.append({
                "start": f[0][0],
                "end": f[-1][1],
                "ok": nbits % 8 == 0 and bits[-1] == 1,
                "data": data,
                "lows_us": sorted({round((b - a) / US, 2) for a, b in f}),
                "period_us": (min(periods) / US, max(periods) / US) if periods else None,
            })
        return out


BUILD_ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "..", ".pio", "build")
APP_BASE = 0x08020000


def firmware_sim(with_bootloader=True, **kw):
    """The Frame1 layout: HayBox (frame1_light) at 0x08020000, started through the boot stub
    (frame1_light_bootloader) at 0x08000000 like on hardware. with_bootloader=False starts the
    app directly, as behind the factory Frame1 bootloader."""
    app = os.path.join(BUILD_ROOT, "frame1_light")
    sim = Sim(os.path.join(app, "firmware.elf"), os.path.join(app, "firmware.bin"), APP_BASE, **kw)
    if with_bootloader:
        boot = os.path.join(BUILD_ROOT, "frame1_light_bootloader")
        sim.load_image(os.path.join(boot, "firmware.elf"), os.path.join(boot, "firmware.bin"), 0x08000000, boot=True)
    return sim

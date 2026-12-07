"""Start held on plug-in -> reboot_to_dfu -> after reset, jump into ROM bootloader."""
import os
from unicorn.arm_const import UC_ARM_REG_SP, UC_ARM_REG_PRIMASK
from emu import Sim, US
for env, base in (("frame1_light", 0x08000000),):
    B = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "..", ".pio", "build", env)
    sim = Sim(os.path.join(B, "firmware.elf"), os.path.join(B, "firmware.bin"), base, pressed={(3, 2)})  # PD2 = Start
    sim.reset()
    sim.run(50_000 * US)
    print(env, "reset requested:", sim.reset_requested, "at", sim.sym(sim.pc), f"t={sim.t / US:.0f}us")
    magic = int.from_bytes(sim.uc.mem_read(0x10000000, 4), "little")
    print(f"  CCM flag after reset request: {magic:#x}")
    # System reset: core restarts from the vector table, RAM/CCM retained.
    sim.reset_requested = False
    sim.pressed = set()
    sim.reset()
    sim.run(sim.t + 50_000 * US, stop_at=[0x1FFFD810])
    print(f"  after reset: pc={sim.pc:#x} ({'ROM DFU entry' if sim.stopped_at == 0x1FFFD810 else 'NOT in ROM'})"
          f", SP={sim.uc.reg_read(UC_ARM_REG_SP):#x}, SYSCFG_CFGR1={sim.regs.get(0x40010000, 0):#x}")
    magic = int.from_bytes(sim.uc.mem_read(0x10000000, 4), "little")
    print(f"  CCM flag cleared: {magic == 0}")
    # The ROM bootloader assumes true reset state: VTOR = 0 and interrupts enabled.
    vtor = sim.regs.get(0xE000ED08, 0)
    primask = sim.uc.reg_read(UC_ARM_REG_PRIMASK)
    print(f"  VTOR={vtor:#x} PRIMASK={primask} -> {'OK' if vtor == 0 and primask == 0 else 'BAD'}")

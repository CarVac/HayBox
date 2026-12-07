"""USB host scenario: data line held low by host pull-downs -> USB bring-up."""
import os
import sys
from emu import Sim, US
BUILD = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "..", ".pio", "build", "frame1_light")
pressed = {(4, 13)} if "x" in sys.argv[1:] else set()  # PE13 = X -> GCC adapter mode
sim = Sim(os.path.join(BUILD, "firmware.elf"), os.path.join(BUILD, "firmware.bin"), 0x08000000, usb_host=True, pressed=pressed)
sim.time_warp = True  # TIM2 reads jump ahead so delay(1000) doesn't take minutes to emulate
sim.reset()
tud_task = sim.sym_addr.get("tud_task_ext")
sim.run(2_000_000_000, stop_at=[tud_task])
print("stopped in", sim.sym(sim.pc), f"at t={sim.t / US / 1000:.1f} ms (warped)")
names = {0x14: "ODR", 0x18: "BSRR", 0x00: "MODER"}
for e in sim.events:
    if e[0] == "GPIOC" and e[2] in (0x14, 0x18, 0x28):
        v = e[3]
        sets = [n for n in range(16) if v >> n & 1] if e[2] == 0x18 else []
        clrs = [n for n in range(16) if v >> (n + 16) & 1] if e[2] == 0x18 else []
        print(f"  t={e[1] / US / 1000:9.1f}ms GPIOC {names.get(e[2])} set PC{sets} clear PC{clrs}")
    elif e[0] != "GPIOC":
        print(" ", e[0], [hex(x) if isinstance(x, int) else x for x in e[1:]])
r = sim.regs
odr = sim.gpio[2][0x14]
print(f"PC9={odr >> 9 & 1} PC11={odr >> 11 & 1} PC14={odr >> 14 & 1}")
print(f"SYSCFG_CFGR1={r.get(0x40010000, 0):#x} RCC_APB1ENR={r.get(0x4002101c, 0):#x} USB_CNTR={r.get(0x40005c40, 0):#x} USB_BTABLE={r.get(0x40005c50, 0):#x}")
iser2 = r.get(0xE000E108, 0)
print("NVIC enabled IRQs:", [32 * i + b for i in range(3) for b in range(32) if r.get(0xE000E100 + 4 * i, 0) >> b & 1])

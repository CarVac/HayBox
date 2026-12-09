# Frame1 hardware reference

Everything here was established from a teardown, multimeter tracing, and disassembly of the stock
firmware's setup code (`Frame1_v2.1b3.hex`). Each fact lists its source so it can be re-checked.
See [reverse-engineering.md](reverse-engineering.md) for how to reproduce the stock-firmware
findings.

All of it was traced on a Frame1 **Light** V2. The **Heavy** runs the same stock image and the
same HayBox build (confirmed by a Heavy owner); its optical switches are active high, which the
straps below select (both low on the Heavy).

## Board

| Item | Value | Source |
|---|---|---|
| Board | "FRAME1 LIGHT V2", silkscreen `FRA-95-500011-000 A-A-01 LIGHT REV R10` | teardown |
| MCU (U1) | STM32F303VET6: Cortex-M4F, LQFP100, 512 KB flash, 64 KB SRAM + 16 KB CCM SRAM | teardown, DFU device ID `0x446` |
| EEPROM (U2) | 24C64 (8 KB I2C), stores the stock firmware's profiles | teardown, stock I2C code |
| Crystal (X1) | 8 MHz HSE crystal (not an oscillator: `HSE_ON`, not bypass) | stock clock setup |
| USB | USB-C (J2), MCU USB FS on PA11/PA12 | teardown, stock GPIO setup |
| Debug header | none found; flashing is via the STM32 ROM DFU bootloader | teardown |

The right-thumb button cluster (A, Up and the four C-buttons) is on a separate connection that
only makes contact when the case is screwed together. With the back off, those six buttons can
read as dead.

## Clocks

The stock firmware's `SystemClock_Config` configures:

| Clock | Value |
|---|---|
| HSE | 8 MHz crystal |
| PLL | HSE / 1 x 9 |
| SYSCLK / HCLK | 72 MHz |
| APB1 | 36 MHz (timers x2 = 72 MHz) |
| APB2 | 72 MHz |
| USB | PLL / 1.5 = 48 MHz |
| Flash latency | 2 wait states, prefetch on |

The HayBox port uses the same configuration (`HAL/stm32f3/src/board.cpp`). If the crystal doesn't
start, it falls back to 64 MHz from the internal oscillator: the console path still works, USB
does not.

**This is the most common reason ports to this board "crash".** The STM32duino `disco_f303vc`
board configures *HSE bypass* (an external clock fed in from an ST-Link), which never becomes
ready with a crystal, so the HAL error handler spins forever. HSI-only configurations boot, but
can't produce an accurate 48 MHz USB clock.

## Flash layout

| Range | Stock | HayBox | HayBox switched from stock |
|---|---|---|---|
| `0x08000000`–`0x0801FFFF` (128 KB) | Frame1 bootloader | boot stub (`bootloader/`, < 1 KB) | Frame1 bootloader (kept) |
| `0x08020000`–`0x08077FFF` | Frame1 app (v2.1b3 is ~40 KB) | HayBox | HayBox |
| `0x08078000`–`0x0807FFFF` (32 KB) | unused | saved config | saved config |
| `0x1FFFD800` | STM32 ROM bootloader (system memory) | | |

Flash pages are 2 KB. The official Frame1 Firmware Updater runs
`STM32_Programmer_CLI -c port=USB1 -q -d file.hex`, which only rewrites the pages the `.hex`
covers, so its updates never touched the Frame1 bootloader. Holding **Up** on plug-in makes the
Frame1 bootloader enter DFU. HayBox keeps the same split: updates only rewrite the app; see
[flashing.md](flashing.md).

## Pin map

LQFP100 pin numbers count counter-clockwise from the pin-1 dot. On this package the **small** dot
marks pin 1; the large shallow circle is a mold mark.

### Buttons

All buttons are inputs with internal pull-ups, active low (but see the straps below). The
multimeter map matches the stock firmware's button scan exactly.

| Button | GPIO | LQFP pin | HayBox button |
|---|---|---|---|
| Right | PE2 | 1 | `BTN_LF1` |
| Down | PE3 | 2 | `BTN_LF2` |
| Left | PE4 | 3 | `BTN_LF3` |
| L | PE5 | 4 | `BTN_LF4` |
| Mod X | PC4 | 33 | `BTN_LT1` |
| Mod Y | PC5 | 34 | `BTN_LT2` |
| C-Down | PB0 | 35 | `BTN_RT2` |
| A | PB1 | 36 | `BTN_RT1` |
| C-Left | PB2 | 37 | `BTN_RT3` |
| C-Right | PE7 | 38 | `BTN_RT5` |
| C-Up | PE8 | 39 | `BTN_RT4` |
| Up | PE9 | 40 | `BTN_RF4` |
| Midshield | PE10 | 41 | `BTN_RF8` |
| Z | PE11 | 42 | `BTN_RF3` |
| Lightshield | PE12 | 43 | `BTN_RF7` |
| X | PE13 | 44 | `BTN_RF2` |
| Y | PE14 | 45 | `BTN_RF6` |
| B | PE15 | 46 | `BTN_RF1` |
| R | PB10 | 47 | `BTN_RF5` |
| Start | PD2 | 83 | `BTN_MB1` |

There are no Select/Home buttons. (Early notes had Start on PD1, pin 82; the stock firmware never
configures PD1, and PD2 is confirmed on hardware.)

### Configuration straps

| GPIO | Function |
|---|---|
| PB12, PB13 | Read before every stock button scan (pulled up). If **both** are low, the stock firmware inverts every button bit, i.e. switches are active-high. A board-variant option: both low on the Heavy (optical switches), high on the Light. The HayBox config honours them. |

### Console / USB

| GPIO | LQFP pin | Function | Source |
|---|---|---|---|
| PD3 | 84 | GameCube joybus data | stock EXTI3 handler + TIM1 pulse timing |
| PC9 | 66 | Line switch, console side: high = joybus connected to the USB-C data line | stock init/USB path |
| PC11 | 79 | Line switch, USB side (open-drain): high = USB PHY connected | stock USB path |
| PC14 | 8 | Set high (then a 600 ms wait) before USB enumerates; treated as the D+ pull-up enable. See [Open questions](#open-questions). | stock USB path |
| PA11 / PA12 | 70 / 71 | USB D- / D+ (AF14) | stock USB init |

The joybus line and USB share a USB-C data line through an analog switch. At power-on the switch
is in the console position, and the stock firmware decides what it's plugged into by watching
PD3 (with its pull-up on):

* held low for a while → a USB host's 15 kΩ pull-downs → switch to USB (PC9 = 0, PC11 = 1, PC14 = 1)
* idle high with probe commands → a console → keep the console position

HayBox does the same (`HAL/stm32f3/src/comms/console_detection.cpp`, 1 ms low = USB, 1 s timeout
falls back to USB).

### Other pins

| GPIO | Function | Source |
|---|---|---|
| PB8 / PB9 (LQFP 95 / 96) | I2C1 SCL / SDA to the 24C64 (address `0xAE`), AF4 open-drain with pull-ups | stock I2C init |
| PB7 | EEPROM write-protect: driven low by the stock firmware before each EEPROM write, otherwise released | stock EEPROM write routine |
| PC10 | Push-pull output, low at boot; driven high only in the stock firmware's "mode 5" (passthrough). Purpose unknown. | stock init/main loop |
| PA0–PA7, PC0–PC3, PC13, PF2, PF9, PF10 | Open-drain outputs, released (high) at boot. In stock "mode 5" they mirror button states, probably for a passthrough/external-brain feature. HayBox parks them released. | stock init + passthrough routine |
| BOOT0 (LQFP 94) | Boot select. High at reset = STM32 ROM bootloader. | datasheet |
| VDD (LQFP 100, 75, 50, 28) / VSS (99, 74, 49, 27) | Power | datasheet |

### Interrupts used by the stock firmware

| IRQ | Handler use |
|---|---|
| EXTI3 (IRQ 9) | Joybus: falling edge on PD3 starts a console command |
| USB_HP / USB_LP / USBWakeUp_RMP (IRQ 74/75/76) | USB, with `SYSCFG_CFGR1.USB_IT_RMP` set |

## Open questions

These would be worth confirming with a scope or continuity tester:

1. **PC14.** HayBox treats it as the D+ pull-up enable because the stock firmware sets it right
   before enumeration and USB works that way. It hasn't been traced on the board. It could instead
   drive the external switch or something else that happens to be needed for USB.
2. **PC10 and the passthrough outputs.** What they connect to.
3. **Q1/Q2.** Which of the above they switch.
4. **The 2024 factory bootloader's memory map.** It enumerates as "STM32 DownLoad Firmware
   Update" and reports `Internal Flash` `0x08000000`–`0x08080000` in pages other than 2 KB; the
   exact string isn't recorded yet (the web updater now logs it). See
   [flashing.md](flashing.md#behind-the-factory-frame1-bootloader).

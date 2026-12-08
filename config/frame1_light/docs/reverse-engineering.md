# Reverse-engineering notes (stock firmware)

The Frame1 Light has no published schematic. Everything in [hardware.md](hardware.md) that isn't
from multimeter tracing came from reading the **setup code** of the stock firmware
`Frame1_v2.1b3.hex` (official download from https://frame1.gg/pages/downloads). No stock code is
used in HayBox; the firmware was only read to learn how the board is wired. Don't commit the stock
image to this repository.

## Reproducing

```
pip install capstone
python disasm_stock.py Frame1_v2.1b3.hex > stock.txt
```

`disasm_stock.py` prints the vector table and a Thumb disassembly with literal-pool values resolved
and labelled (e.g. `=0x48000800 (GPIOC+0x0)`). The stock firmware is built with the ST HAL, so most
setup is `HAL_GPIO_Init(port, &init)` / `HAL_GPIO_WritePin(port, pins, state)` calls with the
`GPIO_InitTypeDef` built on the stack just before (`Pin`, `Mode`, `Pull`, `Speed`, `Alternate`).

## Image facts

| Item | Value |
|---|---|
| Load address | `0x08020000` (vector table) |
| Initial SP / reset | `0x20010000` / `0x08023E79` |
| Non-default IRQs | 9 (EXTI3) → `0x08020B41`; 74/75/76 (USB HP/LP/WakeUp, remapped) → `0x0802471B`/`0x08024721`/`0x08024725` |
| Watchdog | none (no IWDG key writes) |
| USB modes (strings) | XInput (`XUSB10`), DInput (`Frame1 Dinput`), GameCube adapter (`WUP-028`, `Nintendo`, serial `15/07/2014`), keyboard, `Frame1 FGC`, WebUSB remapper (`Frame1.gg/pages/Remapper`, commands `LOADME`, `LOADPP`, ...) |

## Routines of interest

Addresses are for v2.1b3.

| Address | Routine | What it shows |
|---|---|---|
| `0x08020B50` | `SystemClock_Config` | `RCC_OscInitTypeDef`: OscillatorType = HSE, HSEState = `0x10000` (ON, not bypass), PLL on, source HSE, PLLMUL = `0x1C0000` (x9). ClkInit: SYSCLK = PLL, APB1 /2, flash latency 2. Periph clocks include USB (PLL/1.5). Then `SYSCFG_CFGR1 \|= 0x20` (USB_IT_RMP), PA11/PA12 AF14. |
| `0x0802086C` | GPIO init | WritePin(GPIOC, PC0-3+PC13, 1); PC14, PC11, PC10 = 0; GPIOF PF2/9/10 = 1; GPIOA PA0-7 = 1. Inits: GPIOE `0xFFBC` input pull-up (buttons); PC13 / PF2,9,10 / PC0-3 / PC11 / PA0-7 open-drain out; PC14, PC10 push-pull out; PC4-5 input pull-up; GPIOB `0x3407` (PB0-2, PB10, PB12-13) input pull-up; PD2 input pull-up; PD3 falling-edge interrupt with pull-up; PB7 open-drain out; EXTI3 enabled. |
| `0x08020C84` | USB line/pull-up setup | PC9 output, set high, PC11 low (console position at boot). |
| `0x08020CD0`, `0x08020CE8` | Line switch to USB | PC9 low, PC11 high. |
| `0x08020CF8` | Button scan | Reads PB13 then PB12 (straps), then the 20 buttons into a bitfield: bit0 PB1 (A), 1 PE15 (B), 2 PE13 (X), 3 PE14 (Y), 4 PE5 (L), 5 PB10 (R), 6 PE11 (Z), 11 PD2 (Start), 12 PE9 (Up), 13 PE3 (Down), 14 PE4 (Left), 15 PE2 (Right), 16 PE8 (C-Up), 17 PB0 (C-Down), 18 PB2 (C-Left), 19 PE7 (C-Right), 20 PE10 (MS), 21 PE12 (LS), 22 PC4 (Mod X), 23 PC5 (Mod Y). The result is XORed with all-ones if PB13 or PB12 is high. |
| `0x080212EC` | Console detection | Times PD3 with TIM1: low for > `0x5A0` ticks → USB host; line activity then idle → console. |
| `0x08021334` | Joybus receive | Called from the EXTI3 handler. Measures low/high pulse widths on PD3 with TIM1 CNT to decode command bytes (`0x00`, `0x41`, ...), then sets PD3 to output (`MODER \|= 0x40`) to reply. |
| `0x08023B68` | `main` | Console path: keep line in console position, start the joybus loop. USB path: line switch to USB, `PC14 = 1` then `HAL_Delay(600)`, enumerate. "Mode 5" additionally drives PC10 high and mirrors buttons onto the open-drain outputs. |
| `0x08020AF4` | EEPROM write | PB7 low (write-protect off), then `HAL_I2C_Mem_Write(hi2c1, 0xAE, ...)`. |
| `0x08023D82` | I2C1 MSP init | PB8/PB9 AF4 open-drain with pull-up, I2C1 clock on. |

## The official updater

`Frame1 Firmware Updater.exe` (.NET) shells out to the bundled
`cli\STM32_Programmer_CLI.exe` with `-c port={port} -q -d "{file}"`: ROM DFU, no erase flag, no
verify, no start. It also installs ST's DFU driver.

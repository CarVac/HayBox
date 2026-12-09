# Flashing the Frame1

## The easy way: the web configurator

The HayBox web configurator (`configurator/`, hosted on GitHub Pages) installs and updates the
firmware from Chrome or Edge, using the STM32's built-in ROM DFU bootloader over WebUSB:

* **Update firmware:** for controllers already running HayBox.
* **Switch to HayBox:** step-by-step guide for controllers still on the original Frame1 firmware.

Both keep the saved settings. On Windows the ROM bootloader needs the WinUSB driver; the Frame1
Firmware Updater and STM32CubeProgrammer install it, otherwise Zadig does (the page explains).
The rest of this page is for doing it by hand.

## Flash layout and images

| Range | Contents | Build env |
|---|---|---|
| `0x08000000`–`0x0801FFFF` (128 KB) | Boot stub (< 1 KB), or the factory Frame1 bootloader | `frame1_bootloader` |
| `0x08020000`–`0x08077FFF` | HayBox | `frame1` |
| `0x08078000`–`0x0807FFFF` (32 KB) | Saved configuration | |

The **boot stub** (`bootloader/boot.c`) is written once and never by updates. On every reset it
enters the ROM DFU bootloader if Start is held, if the app asked for it (configurator "restart
into update mode"), or if there's no valid app at `0x08020000`; otherwise it starts the app. So an
interrupted update just leaves the controller in DFU, ready to retry. It sits where the factory
Frame1 bootloader did, so the same app image runs behind either.

```
python -m platformio run -e frame1 -e frame1_bootloader
# -> .pio/build/frame1/firmware.hex, .pio/build/frame1_bootloader/firmware.hex
```

Always flash the `.hex`, not the `.bin`: the `.hex` carries its load address.

## Entering DFU

Any of these, then check with `STM32_Programmer_CLI -l usb` (or Device Manager shows
"STM32 BOOTLOADER"):

1. **HayBox with the boot stub:** hold **Start** while plugging in (handled by the boot stub, so it
   works even if the app is broken), or "Restart into update mode" in the web configurator.
2. **Original Frame1 firmware, or HayBox behind the factory Frame1 bootloader:** hold **Up** while
   plugging in. On newer controllers this is the ROM bootloader ("STM32 BOOTLOADER"); on 2024
   controllers it's a DFU bootloader in flash, "STM32 DownLoad Firmware Update" (see below).
3. **Recovery (always works):** short **BOOT0 (pin 94) to VDD (pin 100)** while plugging in, then
   remove the short. Pin 1 is at the *small* dot; pins 76–100 run along the top edge and pin 100
   is the corner pin next to pin 1. **Pin 99, right next to pin 100, is ground: shorting 99–100
   shorts the supply.** Only needed if the boot stub itself is damaged.

## Flashing with STM32CubeProgrammer

The CLI is bundled with the Frame1 Firmware Updater
(`C:\Program Files (x86)\Frame1\Frame1 Firmware Updater\cli\STM32_Programmer_CLI.exe`), or install
STM32CubeProgrammer from ST.

**Update** (boot stub or factory bootloader already in place):

```
STM32_Programmer_CLI -c port=USB1 -e [64 127]                 # erase 128 KB at 0x08020000
STM32_Programmer_CLI -c port=USB1 -d frame1.hex -v      # program and verify
STM32_Programmer_CLI -c port=USB1 -g 0x08000000               # start it (or just replug)
```

**First install over an old HayBox image linked at `0x08000000`** (builds from before the boot
stub): do the update above, then add the boot stub:

```
STM32_Programmer_CLI -c port=USB1 -e [0 0]
STM32_Programmer_CLI -c port=USB1 -d frame1_bootloader.hex -v
```

**First install over the original Frame1 firmware:** just the update. The factory Frame1
bootloader stays in place of the boot stub (see "Behind the factory Frame1 bootloader" below),
so you can go back to stock later.

**Erase first.** The CLI version bundled with the Frame1 updater (v2.4.0) does *not* erase before
`-d` on this chip: it writes over the old contents, the result is the old and new data ANDed
together, and verify fails with e.g. `Data mismatch found at address 0x08020002`. The official
updater never hit this because the app area was blank from the factory.

To reset the saved configuration to defaults, also erase the config area: `-e [240 255]`
(0x08078000–0x0807FFFF).

`dfu-util` works too: `dfu-util -a 0 -s 0x08020000:leave -D firmware.bin` (needs the WinUSB
driver, e.g. via Zadig; dfu-util can't take `.hex`).

## Behind the factory Frame1 bootloader

Controllers switched from the original firmware keep the factory bootloader at `0x08000000`
instead of the boot stub. Hold **Up** on plug-in enters DFU through it. Holding **Start** also
works, through the app: it sets a flag in CCM RAM and resets, the factory bootloader starts the
app again, and the app enters DFU (assuming the factory bootloader leaves CCM RAM alone, which
held for the Build 23 version of this port). If the app is broken, use Up.

There are at least two factory bootloaders. On newer controllers, Up enters the chip's ROM
bootloader ("STM32 BOOTLOADER"). On 2024 controllers the factory bootloader serves DFU itself and
enumerates as **"STM32 DownLoad Firmware Update"** (the product string of ST's DFU example), with
the same `0483:df11` IDs. Its memory map covers `0x08000000`–`0x0807FFFF` but not in the chip's
2 KB pages. The old Frame1 updater uses `STM32_Programmer_CLI -c port=USB1 -q -d <file>.hex`
against either; the official web updater (updater.frame1.gg) sends a set-address command before
every 1 KB chunk and erases by the map's sectors. An early version of the HayBox web updater
(one address per write, forced 2 KB erases) failed partway through on a 2024 controller and left
it needing the BOOT0 short, so the web updater now refuses this bootloader. Its code path for it
follows the official updater's pattern, and stays disabled until a 2024 owner confirms it.

## Going back to stock

The stock firmware is app-only (`0x08020000` onwards) and runs behind either the factory
bootloader or the boot stub; verified with v2.1b3 and 2.3.1. By default it shows up as a GameCube
adapter, "WUP-028". The latest version, `Frame1 2.3.1 Final.bin`, is only served by the official
web updater (updater.frame1.gg); the downloads page still links v2.1b3.

Enter update mode (Up behind the factory bootloader, Start behind the boot stub) and use the
official web updater, or flash the file to `0x08020000` with the commands above. Behind the boot
stub, Up no longer enters update mode under stock firmware (stock leaves that to the factory
bootloader); hold Start instead, which the boot stub handles whatever the app is.

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| Verify fails right after download | Flash wasn't erased; see "Erase first". |
| Web configurator: "STM32 BOOTLOADER" isn't in the device list | Not in DFU (hold the button while plugging in), or on Windows the WinUSB driver isn't installed (see above). |
| Web configurator: "couldn't open the controller" | Another program has it open (STM32CubeProgrammer), or the driver isn't WinUSB. |
| Comes up in DFU on every plug-in without holding anything | No valid app at `0x08020000` (e.g. an update was interrupted): run the update again. |
| "Unknown USB Device (Device Descriptor Request Failed)" when holding Start | Firmware older than the ROM-jump fix (it jumped to the ROM with interrupts off). Use the BOOT0 short once and flash a current build. |
| Firmware boots but USB never enumerates | Check the clock: the board needs an 8 MHz HSE *crystal* config, not HSE bypass and not HSI. |
| A, Up and the C-buttons don't respond | Screw the case shut; that cluster's connector only makes contact under pressure. |

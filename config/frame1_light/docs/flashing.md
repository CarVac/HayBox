# Flashing the Frame1 Light

The Frame1 Light is flashed over USB through the STM32's built-in ROM DFU bootloader, which lives
in protected system memory and can't be erased by a bad flash.

## Which image

| Build env | Linked at | Use when |
|---|---|---|
| `frame1_light` | `0x08000000` | Default. Replaces the Frame1 bootloader. |
| `frame1_light_app` | `0x08020000` | The factory Frame1 bootloader is still intact (holding **Up** on plug-in enters its DFU mode) and you want to keep it, e.g. to be able to go back to stock firmware. |

```
python -m platformio run -e frame1_light       # -> .pio/build/frame1_light/firmware.hex
```

Always flash the `.hex`, not the `.bin`: the `.hex` carries its load address, so it can't land at
the wrong offset.

## Entering DFU

Any of these, then check with `STM32_Programmer_CLI -l usb` (or Device Manager shows
"STM32 BOOTLOADER"):

1. **HayBox installed:** hold **Start** while plugging in.
2. **Configurator:** send "reboot to bootloader" from the web configurator.
3. **Factory Frame1 bootloader present:** hold **Up** while plugging in (`frame1_light_app` only).
4. **Recovery (always works):** short **BOOT0 (pin 94) to VDD (pin 100)** while plugging in, then
   remove the short. Pin 1 is at the *small* dot; pins 76–100 run along the top edge and pin 100
   is the corner pin next to pin 1. **Pin 99, right next to pin 100, is ground: shorting 99–100
   shorts the supply.**

## Flashing

The STM32CubeProgrammer CLI is bundled with the Frame1 Firmware Updater
(`C:\Program Files (x86)\Frame1\Frame1 Firmware Updater\cli\STM32_Programmer_CLI.exe`), or install
STM32CubeProgrammer from ST.

```
STM32_Programmer_CLI -c port=USB1 -e [0 31]          # erase 64 KB at 0x08000000
STM32_Programmer_CLI -c port=USB1 -d firmware.hex -v  # program and verify
STM32_Programmer_CLI -c port=USB1 -g 0x08000000       # start it (or just replug)
```

For `frame1_light_app` erase pages `[64 95]` instead (0x08020000 onward).

**Erase first.** The CLI version bundled with the Frame1 updater (v2.4.0) does *not* erase before
`-d` on this chip: it writes over the old contents, the result is the old and new data ANDed
together, and verify fails with e.g. `Data mismatch found at address 0x08000002`. The official
updater never hits this because it only writes to the app area, which was blank from the factory.

To reset the saved configuration to defaults, also erase the config area: `-e [240 255]`
(0x08078000–0x0807FFFF).

`dfu-util` works too: `dfu-util -a 0 -s 0x08000000:leave -D firmware.bin` (needs the WinUSB driver,
e.g. via Zadig; dfu-util can't take `.hex`).

## Going back to stock

Only possible while the factory Frame1 bootloader is intact (i.e. you only ever flashed
`frame1_light_app`): hold Up on plug-in and flash `Frame1_v2.1b3.hex` with the Frame1 updater.
After `frame1_light` has been flashed, the stock app is still in flash but can't start without its
bootloader.

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| Verify fails right after download | Flash wasn't erased; see "Erase first". |
| "Unknown USB Device (Device Descriptor Request Failed)" when holding Start | Firmware older than the ROM-jump fix (it jumped to the ROM with interrupts off). Use the BOOT0 short once and flash a current build. |
| Firmware boots but USB never enumerates | Check the clock: the board needs an 8 MHz HSE *crystal* config, not HSE bypass and not HSI. |
| A, Up and the C-buttons don't respond | Screw the case shut; that cluster's connector only makes contact under pressure. |

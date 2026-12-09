# HayBox for the Frame1

HayBox (CarVac's ruleset-compliant build) for the **Frame1** controllers, Light and Heavy
(STM32F303VET6; same board wiring, same firmware image). The Frame1's own firmware is closed
source and no longer maintained; this replaces it with open-source firmware that follows the
current [controller ruleset](https://github.com/CarVac/MeleeConchRuleset/blob/main/ruleset.md).

* Platform code: `HAL/stm32f3` (generic STM32F303, bare metal)
* Frame1-specific code, docs and tests: this folder

## Installing and updating

**Easiest:** open the HayBox web configurator (`configurator/`, on GitHub Pages) in Chrome or
Edge and use **Update firmware**, or **Switch to HayBox** if the controller still runs the
original Frame1 firmware. Settings are kept.

By hand:

1. Build: `python -m platformio run -e frame1 -e frame1_bootloader`
2. Enter DFU: hold **Start** while plugging in (**Up** on the original Frame1 firmware).
3. Flash the app:
   ```
   STM32_Programmer_CLI -c port=USB1 -e [64 127]
   STM32_Programmer_CLI -c port=USB1 -d .pio/build/frame1/firmware.hex -v
   ```
   Coming from a HayBox build linked at `0x08000000` (before the boot stub), also install the boot
   stub once; see [flashing](docs/flashing.md).
4. Replug.

HayBox lives at `0x08020000`, behind a small permanent boot stub (or the factory Frame1
bootloader). Updates never touch the boot stub, and it falls back to DFU when the app is missing,
so an interrupted update can always be retried.

## Using it

Same behaviour as HayBox's RP2040 builds on the `configurator` branch:

| | |
|---|---|
| Console | GameCube/Wii detected automatically (also works through a GameCube controller adapter). |
| USB | DInput gamepad (+ keyboard for keyboard modes). Dolphin profile: [dolphin/HayBox_Frame1_DInput.ini](dolphin/HayBox_Frame1_DInput.ini). XInput/Switch not implemented yet (fall back to DInput). |
| Hold **Start** on plug-in | Update mode: the STM32 ROM DFU bootloader. |
| Hold **C-Down** on plug-in | Configurator mode: a USB serial port for the HayBox web configurator. Settings are saved in flash. |
| `Mod X + Start + L / Left / Down / Right / B` | Melee / Project M / Ultimate / FGC / Rivals mode |
| `Mod Y + Start + L` | Keyboard mode (USB) |

Melee mode runs CarVac's `MeleeLimits` (travel time, coordinate fuzzing, SDI/pivot/crouch limits)
at 2 kHz, the same as the RP2040 build.

## Documentation

| Doc | Contents |
|---|---|
| [docs/hardware.md](docs/hardware.md) | Board, clocks, flash layout, full pin map, how each fact was found, open questions |
| [docs/flashing.md](docs/flashing.md) | Web updater, flash layout and boot stub, DFU entry, flashing commands, erase quirk, going back to stock, troubleshooting |
| [docs/firmware.md](docs/firmware.md) | How the port works: boot stub, single-core timing, joybus interrupt, USB, config storage, DFU jump |
| [docs/debugging-history.md](docs/debugging-history.md) | Every problem hit so far and its diagnosis (start here if something breaks) |
| [docs/reverse-engineering.md](docs/reverse-engineering.md) | How the hardware facts were read out of the stock firmware, with a reproducible script |
| [docs/ruleset-findings.md](docs/ruleset-findings.md) | Results of the automated ruleset check of the Melee mode |
| [emu/README.md](emu/README.md) | Emulator test harness (runs the compiled firmware with a simulated console) |

## Status

| Feature | Status |
|---|---|
| Buttons (all 20), USB DInput, GameCube via adapter (Dolphin), Start-hold DFU | Verified on hardware |
| Configurator protocol, config saved across reboots | Verified on hardware and in the emulator |
| Boot stub, web firmware update (incl. first install over an old `0x08000000` build) | Verified on hardware (Chrome, Windows) and in the emulator |
| Frame1 Heavy | Works (reported by a Heavy owner); developed on a Light |
| Switching from the original firmware (behind the factory bootloader) | Verified on hardware with stock 2.3.1 behind a stand-in for the newer units' factory bootloader; Frame1's real bootloader not yet exercised. 2024 units enter update mode through a DFU bootloader of their own ("STM32 DownLoad Firmware Update"), which the web updater refuses for now (see [docs/flashing.md](docs/flashing.md)) |
| XInput, Switch, N64 backends | Not implemented |

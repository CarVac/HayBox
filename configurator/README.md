# HayBox web configurator (Frame1)

A static web page for reading and changing the configuration of a controller running HayBox
(`configurator` branch firmware). It talks to the controller over USB serial with the Web Serial
API, so it needs **desktop Chrome or Edge**. Everything runs in the browser; nothing is uploaded.

The page is presented as the *HayBox Frame1 Configurator*: firmware install and updates are
Frame1 specific (Light and Heavy), while the settings editor works with any `configurator`-branch HayBox
controller (other layouts are in `js/layouts.js`).

Hosted with GitHub Pages by `.github/workflows/configurator-pages.yml` (enable it once under
Settings → Pages → Source: GitHub Actions). To run it locally, serve this folder over HTTP (Web
Serial and ES modules don't work from `file://`):

```
cd configurator
python -m http.server 8000      # then open http://localhost:8000
```

To try the updater locally, build and bundle the firmware first (from the repo root):
`pio run -e frame1 -e frame1_bootloader && python configurator/tools/bundle_firmware.py`.

## Using it

1. Plug the controller into a USB port (not through a GameCube adapter) while holding its configurator button (C-Down on the default layout,
   `BTN_RT2`). It enumerates as a USB serial port.
2. **Connect** and pick the port. The device info and current config are read automatically.
3. Edit, **Save to controller**, then **Restart controller**.

**More → Export JSON / Import JSON** save and load configs as files (enums by name, so they're
readable and diffable).

### Updating firmware

**Update firmware** (landing page, the sidebar when connected, or More) and **Switch to HayBox**
(for controllers on their original firmware) flash the controller from the browser, over WebUSB,
through the STM32 ROM DFU bootloader. Supported for controllers with a `firmware` entry in
`js/layouts.js` (currently the Frame1; RP2040 controllers update by UF2 drag-and-drop).

* The page offers the firmware bundled with it (`firmware/`, built by the Pages workflow) or a
  `.hex`/`.bin` the user picks. Files are checked against the controller's flash layout; anything
  that would write outside the app or boot area, or an old image for `0x08000000`, is refused.
* It only rewrites the app (erasing its first page first and writing it last), keeps the saved
  config, installs the boot stub only where none is present, and never touches a factory
  bootloader. See `config/frame1/docs/firmware.md` for why that makes interrupted updates
  safe.
* On 2024 Frame1s, holding Up enters a DFU bootloader in flash ("STM32 DownLoad Firmware
  Update", ST's DFU example) instead of the ROM. Its memory map doesn't use the chip's 2 KB pages,
  so erases always go by 2 KB pages, the boot area isn't read there, and leaving DFU restarts
  through that bootloader.
* Windows needs the WinUSB driver for the ROM bootloader; the page explains how to get it (Zadig)
  if the device doesn't show up.

### Layout of the page

* **Game modes:** a tab per game mode. Each has a clickable controller diagram for remapping
  (click a button, then pick what it should do), the combo that switches to the mode while
  playing, which connections start in it, and that game's options.
* **Advanced** (sidebar): startup & connections (what's picked on plug-in, hold-on-plug-in combos),
  keyboard layouts, custom modes, lighting (only shown for controllers with LEDs), and *All
  settings*, which shows every config field straight from the schema.
* **Controller layout** picks which buttons the diagram shows. It's set automatically from the
  device name the firmware reports (`frame1`, or `frame1_light` from older builds → Frame1, anything else → the generic
  B0XX-style layout); buttons the config uses that aren't on the layout are listed under it.

### Melee mode and the ruleset

The Melee tab only offers settings that keep the controller within the
[MeleeConchRuleset](https://github.com/CarVac/MeleeConchRuleset/blob/main/ruleset.md):

* SOCD isn't shown: the Melee mode always uses neutral SOCD for the stick and C-stick, as the
  ruleset requires, whatever the config says.
* The crouch-walk option select is offered; (±61, -56) is on the ruleset's exception list.
* The custom airdodge angle isn't offered, since many values break the airdodge-angle,
  quadrant-boundary or unit-circle rules. If a config already sets one, the tab says so and
  offers to remove it. (Project M keeps its custom airdodge option; it isn't covered by the
  Melee ruleset.)
* `disable_ledgedash_socd_override` isn't shown for Melee; the override it disables is commented
  out in `Melee20Button.cpp`.

## How it works

| File | Purpose |
|---|---|
| `proto/config.proto`, `proto/config.options` | Config schema and nanopb limits, copied from [HayBox-proto](https://github.com/JonnyHaystack/HayBox-proto) at the commit the firmware builds against (`5b2bb5d`, see `lib_deps` in `platformio.ini`). |
| `js/schema.js` | Parses the `.proto` at runtime with protobufjs; parses `config.options` for limits (max list lengths, string lengths, 8-bit fields). |
| `js/ui.js` | The visual editor: game mode tabs, controller diagram and button pickers, startup/keyboard/custom views. |
| `js/layouts.js` | Controller layouts (button positions, which buttons and connections each controller has), what each button does in each built-in game, keyboard key names. |
| `js/editor.js` | Generic form for any message type from the schema (the *All settings* view, and the analog parts of custom modes). |
| `js/updater.js` | The update screens (update mode instructions, device selection, progress). |
| `js/firmware.js` | Update logic: classifies what's in the boot area, writes the app (and boot stub if needed) in a safe order, verifies, restarts. Also `.hex`/`.bin` checks. |
| `js/dfu.js` | USB DFU 1.1 + ST DfuSe (set address, page erase, read, leave) over WebUSB. |
| `tools/bundle_firmware.py` | Copies built firmware into `firmware/` with a manifest (version, SHA-256); run by the Pages workflow. |
| `js/haybox-device.js` | Configurator protocol: COBS-framed packets, each a `Command` byte plus an optional Protobuf payload (get device info, get/set config, reboot, reboot to bootloader). |
| `js/cobs.js` | COBS framing. |
| `vendor/protobuf.min.js` | [protobufjs](https://github.com/protobufjs/protobuf.js) 7.4.0 (BSD-3-Clause, see `vendor/protobufjs-LICENSE`). |

The visual editor only rewrites the fields it shows, so anything else in the config is kept as
is. A new field in HayBox-proto shows up under *All settings* once the two `proto/` files are
updated (keep them at the same commit as the firmware's `HayBox-proto` dependency); a new
controller needs an entry in `LAYOUTS` in `js/layouts.js`.

## Tests

```
node configurator/test/unit.test.mjs                 # COBS, schema, encode/decode (also run in CI)
node --test configurator/test/dfu.test.mjs           # flasher vs a simulated STM32 ROM bootloader (CI)
node configurator/test/device.test.mjs COM3          # against a real controller; needs `npm install serialport`
```

`test/render.html` loads `test/fixtures/frame1-default.json` (a config read from a Frame1)
into both editors, remaps a button and resets it through the diagram and picker, renders every
view and re-encodes the result; open it from a local server and check it reports `RENDER_OK`.

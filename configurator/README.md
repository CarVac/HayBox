# HayBox web configurator

A static web page for reading and changing the configuration of a controller running HayBox
(`configurator` branch firmware). It talks to the controller over USB serial with the Web Serial
API, so it needs **desktop Chrome or Edge**. Everything runs in the browser; nothing is uploaded.

Hosted with GitHub Pages by `.github/workflows/configurator-pages.yml` (enable it once under
Settings → Pages → Source: GitHub Actions). To run it locally, serve this folder over HTTP (Web
Serial and ES modules don't work from `file://`):

```
cd configurator
python -m http.server 8000      # then open http://localhost:8000
```

## Using it

1. Plug the controller in while holding its configurator button (C-Down on the default layout,
   `BTN_RT2`). It enumerates as a USB serial port.
2. **Connect** and pick the port. The device info and current config are read automatically.
3. Edit, **Save to controller**, then **Restart controller**.

**More → Export JSON / Import JSON** save and load configs as files (enums by name, so they're
readable and diffable).

### Layout of the page

* **Game modes:** a tab per game mode. Each has a clickable controller diagram for remapping
  (click a button, then pick what it should do), the combo that switches to the mode while
  playing, which connections start in it, and that game's options.
* **Advanced** (sidebar): startup & connections (what's picked on plug-in, hold-on-plug-in combos),
  keyboard layouts, custom modes, lighting (only shown for controllers with LEDs), and *All
  settings*, which shows every config field straight from the schema.
* **Controller layout** picks which buttons the diagram shows. It's set automatically from the
  device name the firmware reports (`frame1_light` → Frame1 Light, anything else → the generic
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
node configurator/test/device.test.mjs COM3          # against a real controller; needs `npm install serialport`
```

`test/render.html` loads `test/fixtures/frame1-default.json` (a config read from a Frame1 Light)
into both editors, remaps a button and resets it through the diagram and picker, renders every
view and re-encodes the result; open it from a local server and check it reports `RENDER_OK`.

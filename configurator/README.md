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
3. Edit, **Write config**, then **Reboot**.

**Export JSON** / **Import JSON** save and load configs as files (enums by name, so they're
readable and diffable).

## How it works

| File | Purpose |
|---|---|
| `proto/config.proto`, `proto/config.options` | Config schema and nanopb limits, copied from [HayBox-proto](https://github.com/JonnyHaystack/HayBox-proto) at the commit the firmware builds against (`5b2bb5d`, see `lib_deps` in `platformio.ini`). |
| `js/schema.js` | Parses the `.proto` at runtime with protobufjs; parses `config.options` for limits (max list lengths, string lengths, 8-bit fields). |
| `js/editor.js` | Renders a form for any message type from the schema: enums as dropdowns (button positions labelled with their default role), repeated fields with add/remove up to `max_count`. |
| `js/haybox-device.js` | Configurator protocol: COBS-framed packets, each a `Command` byte plus an optional Protobuf payload (get device info, get/set config, reboot, reboot to bootloader). |
| `js/cobs.js` | COBS framing. |
| `vendor/protobuf.min.js` | [protobufjs](https://github.com/protobufjs/protobuf.js) 7.4.0 (BSD-3-Clause, see `vendor/protobufjs-LICENSE`). |

Because the form is generated from the schema, a new field in HayBox-proto only needs the two
`proto/` files updated (keep them at the same commit as the firmware's `HayBox-proto` dependency).

## Tests

```
node configurator/test/unit.test.mjs                 # COBS, schema, encode/decode (also run in CI)
node configurator/test/device.test.mjs COM3          # against a real controller; needs `npm install serialport`
```

`test/render.html` renders the editor from `test/fixtures/frame1-default.json` (a config read from
a Frame1 Light), edits a field through the DOM and re-encodes it; open it from a local server and
check it reports `RENDER_OK`.

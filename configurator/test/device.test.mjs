// End-to-end test of js/haybox-device.js against a real controller in configurator mode.
//
//   npm install serialport            (anywhere on NODE_PATH, or in this folder)
//   node configurator/test/device.test.mjs COM3
//
// Wraps node-serialport in the Web Serial port shape (open/readable/writable/close) so the exact
// browser code path is exercised. Writes one config change and then restores the original.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const require = createRequire(import.meta.url);
globalThis.protobuf = require(join(root, "vendor", "protobuf.min.js"));
const { SerialPort } = require("serialport");

const { HayBoxDevice } = await import("../js/haybox-device.js");
const { buildSchema, decodeConfig, encodeConfig } = await import("../js/schema.js");

class WebSerialShim {
    constructor(path) {
        this.path = path;
    }
    async open({ baudRate }) {
        this.port = new SerialPort({ path: this.path, baudRate, autoOpen: false });
        await new Promise((res, rej) => this.port.open((e) => (e ? rej(e) : res())));
        const port = this.port;
        this.readable = new ReadableStream({
            start(controller) {
                port.on("data", (d) => controller.enqueue(new Uint8Array(d)));
                port.on("close", () => {
                    try { controller.close(); } catch { /* already closed */ }
                });
            },
        });
        this.writable = new WritableStream({
            write: (chunk) => new Promise((res, rej) => port.write(Buffer.from(chunk), (e) => (e ? rej(e) : res()))),
        });
    }
    async close() {
        await new Promise((res) => (this.port.isOpen ? this.port.close(() => res()) : res()));
    }
}

const schema = buildSchema(
    readFileSync(join(root, "proto", "config.proto"), "utf8"),
    readFileSync(join(root, "proto", "config.options"), "utf8"),
);
const device = new HayBoxDevice(new WebSerialShim(process.argv[2] || "COM3"), schema);
await device.open();

try {
    const info = await device.getDeviceInfo();
    console.log("device info:", info);
    assert.ok(info.firmware_name);

    const originalBytes = await device.getConfigBytes();
    const config = decodeConfig(schema, originalBytes);
    console.log(`read config: ${originalBytes.length} bytes, ${config.game_mode_configs.length} game modes`);

    const flipped = !config.melee_options.crouch_walk_os;
    config.melee_options.crouch_walk_os = flipped;
    await device.setConfigBytes(encodeConfig(schema, config));
    const readBack = decodeConfig(schema, await device.getConfigBytes());
    assert.equal(readBack.melee_options.crouch_walk_os, flipped);
    console.log("write + read back: ok");

    await assert.rejects(
        device.setConfigBytes(encodeConfig(schema, { ...config, default_backend_config: 99 })),
        /Default backend ID is 99/,
    );
    console.log("device-side validation error surfaced: ok");

    await device.setConfigBytes(originalBytes);
    const restored = await device.getConfigBytes();
    assert.deepEqual([...restored], [...originalBytes]);
    console.log("original config restored: ok");
} finally {
    await device.close();
}
console.log("\nall device tests passed");

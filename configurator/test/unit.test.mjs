// Unit tests for the configurator's protocol code. Run: node configurator/test/unit.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
globalThis.protobuf = createRequire(import.meta.url)(join(root, "vendor", "protobuf.min.js"));

const { cobsDecode, cobsEncode } = await import("../js/cobs.js");
const { buildSchema, decodeConfig, encodeConfig, configToObject } = await import("../js/schema.js");

let passed = 0;
function test(name, fn) {
    fn();
    passed++;
    console.log(`ok - ${name}`);
}

test("COBS round-trips edge cases", () => {
    const cases = [
        [],
        [0],
        [0, 0],
        [1, 2, 3],
        [1, 0, 2, 0],
        Array.from({ length: 254 }, (_, i) => (i % 255) + 1),
        Array.from({ length: 255 }, (_, i) => (i % 255) + 1),
        Array.from({ length: 600 }, (_, i) => i % 256),
    ];
    for (const c of cases) {
        const enc = cobsEncode(Uint8Array.from(c));
        assert.ok(!enc.includes(0), "encoded data must contain no zeros");
        assert.deepEqual([...cobsDecode(enc)], c);
    }
});

test("COBS matches the reference encoding", () => {
    // Examples from the COBS paper / Wikipedia.
    assert.deepEqual([...cobsEncode(Uint8Array.from([0x11, 0x22, 0x00, 0x33]))], [0x03, 0x11, 0x22, 0x02, 0x33]);
    assert.deepEqual([...cobsEncode(Uint8Array.from([0x00]))], [0x01, 0x01]);
    assert.deepEqual([...cobsEncode(Uint8Array.from([0x11, 0x00, 0x00, 0x00]))], [0x02, 0x11, 0x01, 0x01, 0x01]);
});

const schema = buildSchema(
    readFileSync(join(root, "proto", "config.proto"), "utf8"),
    readFileSync(join(root, "proto", "config.options"), "utf8"),
);

test("schema loads with commands and limits", () => {
    assert.equal(schema.Command.CMD_GET_CONFIG, 3);
    assert.equal(schema.Command.CMD_SET_CONFIG, 4);
    assert.equal(schema.Command.CMD_REBOOT_BOOTLOADER, 8);
    assert.equal(schema.limits["GameModeConfig.name"].max_length, 17);
    assert.ok(schema.Config.fields.game_mode_configs.repeated);
});

test("config round-trips through the editor's object form", () => {
    const original = {
        game_mode_configs: [
            {
                mode_id: 1,
                socd_pairs: [{ button_dir1: 3, button_dir2: 1, socd_type: 2 }],
                activation_binding: [33, 49, 4],
            },
        ],
        communication_backend_configs: [{ backend_id: 1, default_mode_config: 1 }],
        default_backend_config: 1,
        default_usb_backend_config: 1,
        melee_options: { crouch_walk_os: true },
    };
    const bytes = encodeConfig(schema, configToObject(schema, schema.Config.fromObject(original)));
    const decoded = decodeConfig(schema, bytes);
    assert.equal(decoded.game_mode_configs[0].mode_id, 1);
    assert.deepEqual(decoded.game_mode_configs[0].activation_binding, [33, 49, 4]);
    assert.equal(decoded.melee_options.crouch_walk_os, true);
    assert.equal(decoded.communication_backend_configs[0].backend_id, 1);
});

test("encodeConfig rejects wrong types", () => {
    assert.throws(() => encodeConfig(schema, { default_backend_config: "one" }));
});

console.log(`\n${passed} tests passed`);

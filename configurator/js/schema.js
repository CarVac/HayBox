// Loads the HayBox config schema at runtime from config.proto (HayBox-proto) plus the nanopb
// limits in config.options, so new config fields appear in the editor without code changes.

const protobuf = globalThis.protobuf;

// Parses lines like "GameModeConfig.name max_length:17" or "AnalogModifier.buttons max_count:3".
export function parseOptions(text) {
    const limits = {};
    for (const raw of text.split("\n")) {
        const line = raw.trim();
        if (!line || line.startsWith("#")) continue;
        const [path, ...opts] = line.split(/\s+/);
        const entry = (limits[path] ??= {});
        for (const opt of opts) {
            const [key, value] = opt.split(":");
            entry[key] = /^\d+$/.test(value) ? Number(value) : value;
        }
    }
    return limits;
}

export function buildSchema(protoText, optionsText) {
    const { root } = protobuf.parse(protoText, { keepCase: true, alternateCommentMode: true });
    root.resolveAll();
    return {
        root,
        Config: root.lookupType("Config"),
        DeviceInfo: root.lookupType("DeviceInfo"),
        Command: root.lookupEnum("Command").values,
        limits: parseOptions(optionsText),
    };
}

export async function loadSchema(baseUrl = "proto/") {
    const [protoText, optionsText] = await Promise.all([
        fetch(baseUrl + "config.proto").then((r) => r.text()),
        fetch(baseUrl + "config.options").then((r) => r.text()),
    ]);
    return buildSchema(protoText, optionsText);
}

// Limits for one field, e.g. limitsFor(schema, "GameModeConfig", "name") -> { max_length: 17 }.
export function limitsFor(schema, typeName, fieldName) {
    return schema.limits[`${typeName}.${fieldName}`] ?? {};
}

// Config <-> plain object. Enums stay numeric, every field is present with its default.
export function configToObject(schema, message) {
    return schema.Config.toObject(message, {
        enums: Number,
        longs: Number,
        defaults: true,
        arrays: true,
    });
}

export function decodeConfig(schema, bytes) {
    return configToObject(schema, schema.Config.decode(bytes));
}

export function encodeConfig(schema, object) {
    const error = schema.Config.verify(object);
    if (error) throw new Error(`Invalid config: ${error}`);
    return schema.Config.encode(schema.Config.fromObject(object)).finish();
}

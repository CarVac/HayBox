import { ConfigEditor } from "./editor.js";
import { HayBoxDevice } from "./haybox-device.js";
import { configToObject, decodeConfig, encodeConfig, loadSchema } from "./schema.js";

const $ = (id) => document.getElementById(id);

let schema;
let device = null;
let editor;
let config = null;
let dirty = false;

function log(message, kind = "info") {
    const line = document.createElement("div");
    line.className = kind;
    line.textContent = `${new Date().toLocaleTimeString()}  ${message}`;
    $("log").prepend(line);
}

function setConnected(connected) {
    document.body.classList.toggle("connected", connected);
    for (const id of ["read", "write", "reboot", "bootloader", "disconnect"]) {
        $(id).disabled = !connected;
    }
    $("connect").disabled = connected;
    if (!connected) $("device").textContent = "Not connected";
}

function setConfig(object, source) {
    config = object;
    dirty = false;
    editor.render(config);
    $("editor-section").hidden = false;
    $("export").disabled = false;
    $("config-source").textContent = source;
    updateDirty();
}

function updateDirty() {
    $("dirty").hidden = !dirty;
}

async function connect() {
    if (!("serial" in navigator)) {
        log("This browser doesn't support Web Serial. Use desktop Chrome or Edge.", "error");
        return;
    }
    try {
        const port = await navigator.serial.requestPort();
        device = new HayBoxDevice(port, schema);
        await device.open();
        port.addEventListener?.("disconnect", () => {
            log("Device disconnected", "warn");
            device = null;
            setConnected(false);
        });
        setConnected(true);
        const info = await device.getDeviceInfo();
        $("device").textContent =
            `${info.device_name || "device"} - ${info.firmware_name} ${info.firmware_version}`;
        log(`Connected to ${$("device").textContent}`);
        await readConfig();
    } catch (e) {
        log(`Connect failed: ${e.message}`, "error");
        await disconnect();
    }
}

async function disconnect() {
    if (device) await device.close();
    device = null;
    setConnected(false);
}

async function readConfig() {
    if (dirty && !confirm("Discard unsaved changes and read the config from the device?")) return;
    try {
        const bytes = await device.getConfigBytes();
        setConfig(decodeConfig(schema, bytes), `Read from device (${bytes.length} bytes)`);
        log("Config read from device");
    } catch (e) {
        log(`Read failed: ${e.message}`, "error");
    }
}

async function writeConfig() {
    try {
        const bytes = encodeConfig(schema, config);
        await device.setConfigBytes(bytes);
        dirty = false;
        updateDirty();
        log(`Config saved to device (${bytes.length} bytes). Reboot for it to take effect.`, "success");
    } catch (e) {
        log(`Write failed: ${e.message}`, "error");
    }
}

async function reboot(toBootloader) {
    if (dirty && !confirm("You have unsaved changes. Reboot anyway?")) return;
    try {
        if (toBootloader) await device.rebootBootloader();
        else await device.rebootFirmware();
        log(toBootloader ? "Rebooting into the bootloader" : "Rebooting");
    } catch (e) {
        log(`Reboot failed: ${e.message}`, "error");
    }
    await disconnect();
}

function exportJson() {
    const blob = new Blob([JSON.stringify(schema.Config.toObject(schema.Config.fromObject(config), {
        enums: String,
        longs: Number,
    }), null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "haybox-config.json";
    a.click();
    URL.revokeObjectURL(a.href);
}

async function importJson(file) {
    try {
        const parsed = JSON.parse(await file.text());
        const message = schema.Config.fromObject(parsed);
        setConfig(configToObject(schema, message), `Imported from ${file.name}`);
        dirty = true;
        updateDirty();
        log(`Imported ${file.name}. Write it to the device to apply.`);
    } catch (e) {
        log(`Import failed: ${e.message}`, "error");
    }
}

async function main() {
    try {
        schema = await loadSchema();
    } catch (e) {
        log(`Failed to load config schema: ${e.message}`, "error");
        return;
    }
    editor = new ConfigEditor($("editor"), schema, () => {
        dirty = true;
        updateDirty();
    });
    setConnected(false);
    $("export").disabled = true;
    if (!("serial" in navigator)) {
        $("unsupported").hidden = false;
    }

    $("connect").addEventListener("click", connect);
    $("disconnect").addEventListener("click", disconnect);
    $("read").addEventListener("click", readConfig);
    $("write").addEventListener("click", writeConfig);
    $("reboot").addEventListener("click", () => reboot(false));
    $("bootloader").addEventListener("click", () => reboot(true));
    $("export").addEventListener("click", () => config && exportJson());
    $("import").addEventListener("change", (e) => e.target.files[0] && importJson(e.target.files[0]));
    window.addEventListener("beforeunload", (e) => {
        if (dirty) e.preventDefault();
    });
}

main();

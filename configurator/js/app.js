import { HayBoxDevice } from "./haybox-device.js";
import { LAYOUTS, layoutFor } from "./layouts.js";
import { configToObject, decodeConfig, encodeConfig, loadSchema } from "./schema.js";
import { VisualEditor } from "./ui.js";
import { Updater, loadManifest } from "./updater.js";

const $ = (id) => document.getElementById(id);

let schema;
let device = null;
let editor;
let config = null;
let dirty = false;
let deviceInfo = null;
let layoutId = "generic";
let updater;
let manifest = null;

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
    $("connect").hidden = connected;
    if (!connected) {
        $("device").textContent = "Not connected";
        deviceInfo = null;
    }
    updateFirmwareInfo();
}

// Where the page is: the landing page, the editor, or the firmware updater.
function showView(view) {
    $("welcome").hidden = view !== "welcome";
    $("workspace").hidden = view !== "workspace";
    $("updater").hidden = view !== "updater";
    window.scrollTo(0, 0);
}

function showUpdater(mode = "update") {
    showView("updater");
    updater.show({ mode });
}

function leaveUpdater() {
    showView(config ? "workspace" : "welcome");
}

function updateFirmwareInfo() {
    const box = $("firmware-info");
    const bundled = manifest?.devices?.[layoutId] ? manifest.version : null;
    if (!deviceInfo) {
        box.hidden = true;
        return;
    }
    box.hidden = false;
    const newer = bundled && bundled !== deviceInfo.firmware_version;
    box.replaceChildren(
        `Firmware ${deviceInfo.firmware_version}`,
        document.createElement("br"),
        Object.assign(document.createElement("button"), {
            className: `small${newer ? " primary" : ""}`,
            textContent: newer ? `Update to ${bundled}` : "Update firmware",
            onclick: () => showUpdater("update"),
        }),
    );
}

async function rebootToBootloaderForUpdate() {
    if (dirty && !confirm("You have unsaved changes. Restart into update mode anyway?")) return;
    try {
        await device.rebootBootloader();
        log("Restarting into update mode");
    } catch (e) {
        log(`Restart failed: ${e.message}`, "error");
    }
    await disconnect();
    updater.rebooted = true;
    updater.render();
}

function setConfig(object, source) {
    config = object;
    dirty = false;
    editor.load(config);
    showView("workspace");
    $("export").disabled = false;
    log(source);
    updateDirty();
}

function updateDirty() {
    $("dirty").hidden = !dirty;
    $("write").classList.toggle("attention", dirty);
}

function localStorageGet(key) {
    try {
        return localStorage.getItem(`haybox-configurator:${key}`);
    } catch {
        return null;
    }
}

function setLayout(id) {
    layoutId = LAYOUTS[id] ? id : "generic";
    $("layout").value = layoutId;
    editor.setLayout(layoutId);
    updateFirmwareInfo();
    try {
        localStorage.setItem("haybox-configurator:layout", layoutId);
    } catch {
        // Storage unavailable (private window etc.); the choice just isn't remembered.
    }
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
        deviceInfo = info;
        setLayout(layoutFor(info.device_name));
        $("device").textContent =
            `${LAYOUTS[layoutId].name} · ${info.firmware_name} ${info.firmware_version}`;
        updateFirmwareInfo();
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
        setConfig(decodeConfig(schema, bytes), `Config read from the controller (${bytes.length} bytes)`);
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
        log(`Saved to the controller (${bytes.length} bytes). Restart it for the changes to take effect.`, "success");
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
        setConfig(configToObject(schema, message), `Opened ${file.name}`);
        dirty = true;
        updateDirty();
        log(`Imported ${file.name}. Save it to the controller to apply.`);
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
    editor = new VisualEditor({
        main: $("main"),
        nav: $("nav"),
        schema,
        onChange: () => {
            dirty = true;
            updateDirty();
        },
    });
    for (const [id, layout] of Object.entries(LAYOUTS)) {
        $("layout").append(new Option(layout.name, id));
    }
    $("layout").addEventListener("change", (e) => setLayout(e.target.value));
    setLayout(localStorageGet("layout") ?? "generic");
    // Close the "More" menu after picking something in it.
    $("export").closest("details").addEventListener("click", (e) => {
        if (e.target.closest(".menu-items")) e.currentTarget.open = false;
    });
    setConnected(false);
    $("export").disabled = true;
    if (!("serial" in navigator)) {
        $("unsupported").hidden = false;
    }

    manifest = await loadManifest();
    updater = new Updater({
        container: $("updater"),
        manifest,
        context: () => ({ device, info: deviceInfo, layoutId }),
        log,
        onBack: leaveUpdater,
        onRebootToBootloader: rebootToBootloaderForUpdate,
    });
    const frame1 = manifest?.devices?.frame1;
    $("welcome-version").textContent = frame1
        ? `Bundled: HayBox ${manifest.version}${manifest.commit ? ` (build ${manifest.commit}, ${manifest.built})` : ""}`
        : "No firmware is bundled with this copy of the page; you can pick a file.";
    $("welcome-connect").addEventListener("click", connect);
    $("welcome-update").addEventListener("click", () => showUpdater("update"));
    $("welcome-migrate").addEventListener("click", () => showUpdater("migrate"));
    $("welcome-help").addEventListener("click", (e) => { e.preventDefault(); showUpdater("help"); });
    $("help").addEventListener("click", () => showUpdater("help"));
    $("update").addEventListener("click", () => showUpdater("update"));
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

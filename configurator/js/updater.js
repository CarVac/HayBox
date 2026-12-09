// The "Update firmware" screen: walks the user into update mode, picks the controller over
// WebUSB and runs firmware.update() with progress. Also the guide for switching from the
// original Frame1 firmware (same flow, different button).

import { DfuseDevice, STM32_DFU_FILTER } from "./dfu.js";
import { el } from "./editor.js";
import { imagesFromFile, stripDfuSuffix, update } from "./firmware.js";
import { LAYOUTS } from "./layouts.js";

// Hidden test mode for 2024 Frame1s, opened with ?allow2024=1: lets the update run through their
// DFU bootloader in flash (refused otherwise) and offers a backup of the whole flash first.
const TEST_2024 = typeof location !== "undefined" && new URLSearchParams(location.search).get("allow2024") === "1";
const FLASH_BACKUP = { start: 0x08000000, length: 512 * 1024 };

export async function loadManifest() {
    try {
        const r = await fetch("firmware/manifest.json", { cache: "no-cache" });
        return r.ok ? await r.json() : null;
    } catch {
        return null;
    }
}

export class Updater {
    // context(): { device, info, layoutId } of the configurator connection (device may be null).
    constructor({ container, manifest, context, log, onBack, onRebootToBootloader }) {
        this.container = container;
        this.manifest = manifest;
        this.context = context;
        this.log = log;
        this.onBack = onBack;
        this.onRebootToBootloader = onRebootToBootloader;
        this.file = null;
        this.busy = false;
    }

    // Controllers this page can update.
    get targets() {
        return Object.entries(LAYOUTS).filter(([, l]) => l.firmware);
    }

    bundled(layoutId) {
        const d = this.manifest?.devices?.[layoutId];
        return d ? { ...d, version: this.manifest.version, commit: this.manifest.commit, built: this.manifest.built } : null;
    }

    bundledLabel(layoutId) {
        const b = this.bundled(layoutId);
        return b ? `HayBox ${b.version}${b.commit ? ` (build ${b.commit}, ${b.built})` : ""}` : null;
    }

    show({ migrate = false } = {}) {
        this.migrate = migrate;
        this.rebooted = false;
        const ctx = this.context();
        const ids = this.targets.map(([id]) => id);
        this.layoutId = ids.includes(ctx.layoutId) ? ctx.layoutId : ids[0];
        this.state = "ready";
        this.render();
    }

    render() {
        const layout = LAYOUTS[this.layoutId];
        const fw = layout.firmware;
        const ctx = this.context();
        const connected = !!ctx.device;
        const hasWebUsb = "usb" in navigator;

        const firmwareLine = el("p", {},
            "Firmware: ",
            el("b", {}, this.file ? this.file.name : (this.bundledLabel(this.layoutId) ?? "none bundled with this page")),
            " ",
            el("label", { class: "linkish" }, this.file ? "Use a different file" : "Use a file from my computer instead",
                el("input", { type: "file", accept: ".hex,.bin", hidden: true, onchange: (e) => this.pickFile(e.target.files[0]) })),
            this.file ? el("button", { class: "small", onclick: () => { this.file = null; this.render(); } }, "Use the bundled firmware") : null);

        const targetLine = this.targets.length > 1 ? el("label", { class: "field" }, el("span", {}, "Controller"),
            el("select", { onchange: (e) => { this.layoutId = e.target.value; this.render(); } },
                ...this.targets.map(([id, l]) => el("option", { value: id, selected: id === this.layoutId }, l.name))))
            : el("p", {}, "Controller: ", el("b", {}, layout.name));

        const button = this.migrate ? fw.factoryUpdateButton : fw.updateButton;
        const step1 = el("li", { class: "step" },
            el("h3", {}, "Put the controller in update mode"),
            this.rebooted && !connected
                ? el("p", { class: "notice success" }, "It restarted into update mode. Go on to step 2.")
                : connected && !this.migrate
                ? el("div", {},
                    el("p", {}, "Your controller is connected to this page right now, so it can restart itself into update mode."),
                    el("button", { onclick: () => this.onRebootToBootloader() }, "Restart into update mode"),
                    el("p", { class: "hint" }, `Or do it by hand: unplug it, then hold ${button} while plugging it into a USB port on your computer.`))
                : el("ol", { class: "substeps" },
                    el("li", {}, "Unplug the controller."),
                    el("li", {}, "Hold ", el("b", {}, this.migrate ? `${button} (the rightmost button)` : button),
                        " and plug it into a USB port on your computer (directly, not through a GameCube adapter). Keep holding for a second, then let go."),
                    el("li", {}, "It won't work as a controller in this mode. That's expected.")),
            this.migrate ? el("p", { class: "hint" },
                "This is the original firmware's update mode, the same one the Frame1 Firmware Updater uses.") : null);

        const step2 = el("li", { class: "step" },
            el("h3", {}, "Update"),
            el("p", {}, "Click the button and pick ", el("b", {}, "STM32 BOOTLOADER"), " (it may also be called ",
                el("i", {}, "DFU in FS Mode"), ") from the list.",
                this.migrate && !TEST_2024 ? [" If it's called ", el("b", {}, "STM32 DownLoad Firmware Update"),
                    " instead (some controllers from 2024), this page can't switch it yet; leave it on the original firmware for now."] : "",
                TEST_2024 ? [" In test mode, ", el("b", {}, "STM32 DownLoad Firmware Update"), " (2024 controllers) is allowed too."] : ""),
            el("button", { class: "primary", disabled: !hasWebUsb || this.busy || (!this.file && !this.bundled(this.layoutId)), onclick: () => this.run() },
                "Select controller and update"),
            hasWebUsb ? null : el("p", { class: "notice error" }, "This browser can't update firmware. Use desktop Chrome or Edge."),
            el("p", { class: "hint" }, "Your saved settings are kept. Don't unplug the controller while it's updating."),
            this.troubleshooting());

        const progress = this.renderProgress();

        const after = this.migrate ? el("div", { class: "card" },
            el("h3", {}, "Good to know"),
            el("ul", {},
                el("li", {}, "After switching, hold ", el("b", {}, fw.updateButton), " while plugging into USB for update mode, and ",
                    el("b", {}, fw.configuratorButton), " to change settings on this page."),
                el("li", {}, "The original Frame1 bootloader is kept, so you can go back: hold ", el("b", {}, fw.factoryUpdateButton),
                    " while plugging into USB and use the official Frame1 Firmware Updater with the original firmware file."),
                el("li", {}, "Settings made with the old Frame1 remapper don't carry over; HayBox starts with its default layout."))) : null;

        this.container.replaceChildren(
            el("button", { class: "small back", onclick: () => this.onBack() }, "← Back"),
            TEST_2024 ? this.renderTestMode() : "",
            el("div", { class: "card" },
                el("h2", {}, this.migrate ? "Switch from the original Frame1 firmware" : "Update firmware"),
                this.migrate ? el("p", {}, "This installs HayBox in place of the original firmware, using the controller's built-in update mode. It takes under a minute.") : null,
                targetLine,
                firmwareLine,
                el("ol", { class: "steps big" }, step1, step2),
                progress),
            after ?? "");
    }

    renderTestMode() {
        return el("div", { class: "card" },
            el("h2", {}, "Test mode for 2024 controllers"),
            el("p", { class: "notice error" }, "Only use this if you were asked to. Updates through the 2024 Frame1 bootloader (",
                el("b", {}, "STM32 DownLoad Firmware Update"), ") are allowed here, and haven't been confirmed to work yet. ",
                "If one fails, the controller needs the BOOT0 recovery."),
            el("h3", {}, "Backup"),
            el("p", {}, "Saves a copy of the controller's whole flash (512 KB: bootloader, firmware and settings) to a file, without changing anything. ",
                "Put the controller in update mode first, then send the file and the Log below."),
            el("button", { disabled: !("usb" in navigator) || this.busy, onclick: () => this.backup() }, "Select controller and save a backup"),
            this.backupStatus ? el("p", { class: "hint" }, this.backupStatus) : null);
    }

    async backup() {
        let usbDevice;
        try {
            usbDevice = await navigator.usb.requestDevice({ filters: [STM32_DFU_FILTER] });
        } catch {
            return; // chooser cancelled
        }
        const dfu = new DfuseDevice(usbDevice);
        this.busy = true;
        this.backupStatus = "Reading…";
        this.render();
        let lastRender = 0;
        try {
            await dfu.open();
            this.log(`Backup from ${dfu.productName ? `"${dfu.productName}"` : dfu.label}${dfu.isRom === false ? " (bootloader in flash)" : " (ROM)"}, flash "${dfu.memory.text}", transfer ${dfu.transferSize}`);
            const progress = (done, total) => {
                if (performance.now() - lastRender > 200 || done === total) {
                    lastRender = performance.now();
                    this.backupStatus = `Reading… ${Math.round((100 * done) / total)}%`;
                    this.render();
                }
            };
            let start = FLASH_BACKUP.start;
            let data;
            try {
                data = await dfu.read(start, FLASH_BACKUP.length, progress);
            } catch (e) {
                // A bootloader in flash may refuse to read itself; take everything after it.
                const appStart = LAYOUTS[this.layoutId].firmware.appStart;
                if (dfu.isRom !== false) throw e;
                this.log(`It wouldn't read its own area (${e.message}); backing up from 0x${appStart.toString(16)} instead`, "warn");
                start = appStart;
                data = await dfu.read(start, FLASH_BACKUP.start + FLASH_BACKUP.length - start, progress);
            }
            const stamp = new Date().toISOString().slice(0, 16).replace(/[-:]/g, "").replace("T", "-");
            const name = `frame1-flash-backup-${dfu.isRom === false ? "dfu" : "rom"}-0x${start.toString(16)}-${stamp}.bin`;
            const a = el("a", { href: URL.createObjectURL(new Blob([data])), download: name });
            a.click();
            setTimeout(() => URL.revokeObjectURL(a.href), 10000);
            this.backupStatus = `Saved ${name}. Nothing on the controller was changed.`;
            this.log(`Backup saved: ${name} (${data.length} bytes)`, "success");
        } catch (e) {
            this.backupStatus = `The backup failed: ${e.message}`;
            this.log(`Backup failed: ${e.message}`, "error");
        } finally {
            this.busy = false;
            await dfu.close();
            this.render();
        }
    }

    troubleshooting() {
        return el("details", { class: "help" },
            el("summary", {}, "It's not in the list"),
            el("ul", {},
                el("li", {}, "Make sure it's plugged into a USB port on your computer, not a GameCube adapter, and that you held the button while plugging it in. Unplug and try again."),
                el("li", {}, el("b", {}, "Windows: "), "the controller needs the WinUSB driver in update mode. If you've ever used the Frame1 Firmware Updater ",
                    "or STM32CubeProgrammer on this computer, it's already installed. Otherwise, install it once with ",
                    el("a", { href: "https://zadig.akeo.ie/", target: "_blank", rel: "noopener" }, "Zadig"),
                    ": with the controller in update mode, open Zadig, pick ", el("b", {}, "STM32 BOOTLOADER"),
                    " (Options → List All Devices if it's missing), make sure ", el("b", {}, "WinUSB"),
                    " is selected and click Install Driver. Then try again here."),
                el("li", {}, el("b", {}, "Mac: "), "no setup needed."),
                el("li", {}, el("b", {}, "Linux: "), "allow access with a udev rule, e.g. ",
                    el("code", {}, 'SUBSYSTEM=="usb", ATTR{idVendor}=="0483", ATTR{idProduct}=="df11", TAG+="uaccess"'),
                    " in /etc/udev/rules.d/50-stm32-dfu.rules.")));
    }

    renderProgress() {
        if (this.state === "ready") return el("div");
        if (this.state === "running") {
            return el("div", { class: "progress-box" },
                el("p", {}, el("b", {}, this.stage ?? "Starting"), "…"),
                el("progress", { max: 1, value: this.fraction ?? 0 }),
                el("p", { class: "hint" }, "Don't unplug the controller."));
        }
        if (this.state === "done") {
            const fw = LAYOUTS[this.layoutId].firmware;
            return el("div", { class: "notice success" },
                el("p", {}, el("b", {}, "Done!"), ` Your controller is restarting with ${this.file ? this.file.name : this.bundledLabel(this.layoutId)}. Your settings were kept.`),
                el("p", {}, "If it doesn't come back as a controller within a few seconds, unplug it and plug it back into the USB port."),
                this.result?.boot.kind !== "stub" ? el("p", {}, "From now on: hold ", el("b", {}, fw.updateButton),
                    " while plugging into USB for update mode, ", el("b", {}, fw.configuratorButton), " for this configurator.") : null,
                el("button", { onclick: () => this.onBack() }, "Back to the configurator"));
        }
        return el("div", { class: "notice error" },
            el("p", {}, el("b", {}, "The update didn't finish: "), this.error),
            this.touched
                ? el("p", {}, "To get back to update mode, unplug the controller and hold ", el("b", {}, LAYOUTS[this.layoutId].firmware.updateButton),
                    " while plugging it into USB (", el("b", {}, LAYOUTS[this.layoutId].firmware.factoryUpdateButton),
                    " if it was still on the original Frame1 firmware), then try again. It won't work as a controller until an update finishes.")
                : null);
    }

    async pickFile(file) {
        if (!file) return;
        try {
            const images = imagesFromFile(file.name, await file.arrayBuffer(), LAYOUTS[this.layoutId].firmware);
            this.file = { name: file.name, images };
            this.log(`Using ${file.name}`);
        } catch (e) {
            this.log(e.message, "error");
            alert(e.message);
        }
        this.render();
    }

    async images() {
        if (this.file) return this.file.images;
        const b = this.bundled(this.layoutId);
        const get = async (part) => {
            const r = await fetch(`firmware/${b[part].file}`, { cache: "no-cache" });
            if (!r.ok) throw new Error(`Couldn't download the firmware (${r.status}).`);
            const bytes = new Uint8Array(await r.arrayBuffer());
            const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
            const hex = [...digest].map((x) => x.toString(16).padStart(2, "0")).join("");
            if (hex !== b[part].sha256) throw new Error("The downloaded firmware is corrupt. Reload the page and try again.");
            return stripDfuSuffix(bytes); // older bundles still carry it
        };
        return { app: await get("app"), boot: b.boot ? await get("boot") : undefined };
    }

    async run() {
        let usbDevice;
        try {
            usbDevice = await navigator.usb.requestDevice({ filters: [STM32_DFU_FILTER] });
        } catch {
            return; // chooser cancelled
        }
        const target = LAYOUTS[this.layoutId].firmware;
        const dfu = new DfuseDevice(usbDevice);
        this.busy = true;
        this.state = "running";
        this.stage = "Connecting";
        this.touched = false;
        this.render();
        let lastRender = 0;
        try {
            const images = await this.images();
            await dfu.open();
            this.log(`Update mode: ${dfu.label}, ${dfu.memory.name}`);
            this.result = await update(dfu, target, images, {
                report: (stage, done, total) => {
                    if (stage === "Erasing") this.touched = true;
                    this.stage = stage;
                    this.fraction = total ? done / total : 0;
                    if (performance.now() - lastRender > 100 || done === total) {
                        lastRender = performance.now();
                        this.render();
                    }
                },
                log: (m) => this.log(m),
                allowFlashBootloader: TEST_2024,
            });
            this.state = "done";
            this.log("Firmware update finished", "success");
        } catch (e) {
            this.state = "error";
            this.error = /access denied|SecurityError|NetworkError|Unable to claim/i.test(`${e.name} ${e.message}`)
                ? "The browser couldn't open the controller. On Windows this usually means the WinUSB driver isn't installed (see \"It's not in the list\" below). Also close any other program using it, like STM32CubeProgrammer."
                : e.message;
            this.log(`Firmware update failed: ${e.message}`, "error");
        } finally {
            this.busy = false;
            await dfu.close();
            this.render();
        }
    }
}

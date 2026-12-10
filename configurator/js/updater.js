// The "Update firmware" screen: walks the user into update mode, picks the controller over
// WebUSB and runs firmware.update() with progress (saving a backup of the flash first, unless
// unticked). Also the guide for switching from the original Frame1 firmware (same flow, different
// button), and the "Troubleshooting and recovery" screen: backup and restore, common problems,
// going back to the original firmware, and the BOOT0 recovery.

import { DfuseDevice, STM32_DFU_FILTER } from "./dfu.js";
import { el } from "./editor.js";
import { backup, imagesFromFile, restore, stripDfuSuffix, update } from "./firmware.js";
import { LAYOUTS } from "./layouts.js";

// Hidden test mode for 2024 Frame1s, opened with ?allow2024=1: lets the update run through their
// DFU bootloader in flash, which is refused otherwise.
const TEST_2024 = typeof location !== "undefined" && new URLSearchParams(location.search).get("allow2024") === "1";
const IS_WINDOWS = typeof navigator !== "undefined" && /Windows/i.test(navigator.userAgent);

const ZADIG = "https://zadig.akeo.ie/";
const FRAME1_UPDATER = "https://updater.frame1.gg/";
const FRAME1_DOWNLOADS = "https://frame1.gg/pages/downloads";

export async function loadManifest() {
    try {
        const r = await fetch("firmware/manifest.json", { cache: "no-cache" });
        return r.ok ? await r.json() : null;
    } catch {
        return null;
    }
}

const link = (href, text) => el("a", { href, target: "_blank", rel: "noopener" }, text);

function saveFile(name, data) {
    const a = el("a", { href: URL.createObjectURL(new Blob([data])), download: name });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

// The browser's device chooser. Chrome only opens it straight after a click, so call this before
// any other await or dialog. null when the user cancels; anything else is a real error.
async function chooseController() {
    try {
        return await navigator.usb.requestDevice({ filters: [STM32_DFU_FILTER] });
    } catch (e) {
        if (e.name === "NotFoundError") return null;
        throw e;
    }
}

function backupName(dfu, start) {
    const stamp = new Date().toISOString().slice(0, 16).replace(/[-:]/g, "").replace("T", "-");
    const from = start === 0x08000000 ? "" : `-from-0x${start.toString(16)}`;
    return `frame1-backup-${stamp}${from}${dfu.isRom === false ? "-dfu" : ""}.bin`;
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
        this.backupFirst = true;
    }

    // Controllers this page can update.
    get targets() {
        return Object.entries(LAYOUTS).filter(([, l]) => l.firmware);
    }

    get target() {
        return LAYOUTS[this.layoutId].firmware;
    }

    bundled(layoutId) {
        const d = this.manifest?.devices?.[layoutId];
        return d ? { ...d, version: this.manifest.version, commit: this.manifest.commit, built: this.manifest.built } : null;
    }

    bundledLabel(layoutId) {
        const b = this.bundled(layoutId);
        return b ? `HayBox ${b.version}${b.commit ? ` (build ${b.commit}, ${b.built})` : ""}` : null;
    }

    // mode: "update", "migrate" (from the original Frame1 firmware) or "help".
    show({ mode = "update" } = {}) {
        this.mode = mode;
        this.migrate = mode === "migrate";
        this.rebooted = false;
        const ctx = this.context();
        const ids = this.targets.map(([id]) => id);
        this.layoutId = ids.includes(ctx.layoutId) ? ctx.layoutId : ids[0];
        this.state = "ready";
        this.job = null;
        this.render();
    }

    render() {
        this.container.replaceChildren(...(this.mode === "help" ? this.renderHelp() : this.renderUpdate()));
    }

    // ---- update / switch ---------------------------------------------------------------------------

    renderUpdate() {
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
                "This is the original firmware's update mode, the same one the Frame1 Firmware Updater uses.") : null,
            IS_WINDOWS ? el("p", { class: "hint" }, "Windows: the first time, update mode needs the WinUSB driver. If you've used the Frame1 Firmware Updater on this computer it's already there; otherwise see ",
                el("i", {}, "It's not in the list"), " below.") : null);

        const step2 = el("li", { class: "step" },
            el("h3", {}, "Back up and update"),
            el("p", {}, "Click the button and pick ", el("b", {}, "STM32 BOOTLOADER"), " (it may also be called ",
                el("i", {}, "DFU in FS Mode"), ") from the list.",
                this.migrate && !TEST_2024 ? [" If it's called ", el("b", {}, "STM32 DownLoad Firmware Update"),
                    " instead (some controllers from 2024), this page can't switch it yet; leave it on the original firmware for now."] : "",
                TEST_2024 ? [" In test mode, ", el("b", {}, "STM32 DownLoad Firmware Update"), " (2024 controllers) is allowed too."] : ""),
            el("label", { class: "check" },
                el("input", { type: "checkbox", checked: this.backupFirst, disabled: this.busy, onchange: (e) => { this.backupFirst = e.target.checked; } }),
                " Save a backup of the controller first (recommended)"),
            el("p", { class: "hint" }, "Your browser saves it as a file. It puts the controller back exactly as it is now, ",
                this.migrate ? "original firmware and all, " : "", "with ", el("i", {}, "Troubleshooting and recovery → Restore a backup"), "."),
            el("button", { class: "primary", disabled: !hasWebUsb || this.busy || (!this.file && !this.bundled(this.layoutId)), onclick: () => this.run() },
                "Select controller and update"),
            hasWebUsb ? null : el("p", { class: "notice error" }, "This browser can't update firmware. Use desktop Chrome or Edge."),
            el("p", { class: "hint" }, "Your saved settings are kept. Don't unplug the controller while it's updating."),
            this.notInList());

        const after = this.migrate ? el("div", { class: "card" },
            el("h3", {}, "Good to know"),
            el("ul", {},
                el("li", {}, "After switching, hold ", el("b", {}, fw.updateButton), " while plugging into USB for update mode, and ",
                    el("b", {}, fw.configuratorButton), " to change settings on this page."),
                el("li", {}, "You can go back to the original firmware at any time; see ", el("i", {}, "Troubleshooting and recovery"), "."),
                el("li", {}, "Settings made with the old Frame1 remapper don't carry over; HayBox starts with its default layout."))) : null;

        return [
            el("button", { class: "small back", onclick: () => this.onBack() }, "← Back"),
            TEST_2024 ? this.renderTestMode() : "",
            el("div", { class: "card" },
                el("h2", {}, this.migrate ? "Switch from the original Frame1 firmware" : "Update firmware"),
                this.migrate ? el("p", {}, "This installs HayBox in place of the original firmware, using the controller's built-in update mode. It takes under a minute.") : null,
                targetLine,
                firmwareLine,
                el("ol", { class: "steps big" }, step1, step2),
                this.renderProgress()),
            after ?? "",
            el("p", { class: "hint" }, "Something not working? ", el("a", { href: "#", onclick: (e) => { e.preventDefault(); this.show({ mode: "help" }); } }, "Troubleshooting and recovery"), "."),
        ];
    }

    renderTestMode() {
        return el("div", { class: "card" },
            el("h2", {}, "Test mode for 2024 controllers"),
            el("p", { class: "notice error" }, "Only use this if you were asked to. Updates through the 2024 Frame1 bootloader (",
                el("b", {}, "STM32 DownLoad Firmware Update"), ") are allowed here, and haven't been confirmed to work yet. ",
                "If one fails, the controller needs the BOOT0 recovery."));
    }

    notInList() {
        return el("details", { class: "help" },
            el("summary", {}, "It's not in the list"),
            el("ul", {},
                el("li", {}, "Make sure it's plugged into a USB port on your computer, not a GameCube adapter, and that you held the button while plugging it in. Unplug and try again. ",
                    "Some USB cables only charge; if nothing at all happens, try another cable."),
                el("li", {}, el("b", {}, "Windows: "), "the controller needs the WinUSB driver in update mode. If you've ever used the Frame1 Firmware Updater ",
                    "or STM32CubeProgrammer on this computer, it's already installed. Otherwise, install it once with ",
                    link(ZADIG, "Zadig"), ": with the controller in update mode, open Zadig, pick ", el("b", {}, "STM32 BOOTLOADER"),
                    " (Options → List All Devices if it's missing), make sure ", el("b", {}, "WinUSB"),
                    " is selected and click Install Driver. Then try again here. (The driver download on the ",
                    link(FRAME1_UPDATER, "Frame1 Firmware Updater"), " page does the same.)"),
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
        const fw = this.target;
        if (this.state === "done") {
            return el("div", { class: "notice success" },
                el("p", {}, el("b", {}, "Done!"), ` Your controller is restarting with ${this.file ? this.file.name : this.bundledLabel(this.layoutId)}. Your settings were kept.`),
                this.savedBackup ? el("p", {}, `Your backup was saved as ${this.savedBackup}. Keep it somewhere safe.`) : null,
                el("p", {}, "If it doesn't come back as a controller within a few seconds, unplug it and plug it back into the USB port."),
                this.result?.boot.kind !== "stub" ? el("p", {}, "From now on: hold ", el("b", {}, fw.updateButton),
                    " while plugging into USB for update mode, ", el("b", {}, fw.configuratorButton), " for this configurator.") : null,
                el("button", { onclick: () => this.onBack() }, "Back to the configurator"));
        }
        return el("div", { class: "notice error" },
            el("p", {}, el("b", {}, "The update didn't finish: "), this.error),
            this.touched ? el("p", {}, this.recoveryText()) : el("p", {}, "Nothing on the controller was changed."),
            this.copyLogButton(),
            el("p", { class: "hint" }, "Still stuck? ", el("a", { href: "#", onclick: (e) => { e.preventDefault(); this.show({ mode: "help" }); } }, "Troubleshooting and recovery"), "."));
    }

    // What to do after an update failed partway, by what's at the start of flash.
    recoveryText() {
        const fw = this.target;
        const still = " It won't work as a controller until an update finishes.";
        if (this.bootKind === "stub" || this.bootKind === "blank" || this.bootKind === "standalone") {
            return ["Unplug it, hold ", el("b", {}, fw.updateButton), " while plugging it back in, and run the update again. ",
                "HayBox's bootloader always comes back to update mode while the firmware is incomplete.", still];
        }
        if (this.bootKind === "factory") {
            return ["Unplug it, hold ", el("b", {}, fw.factoryUpdateButton), " while plugging it back in (the Frame1 bootloader's update mode), and run the update again.", still];
        }
        return ["Unplug it, hold ", el("b", {}, fw.updateButton), " (or ", el("b", {}, fw.factoryUpdateButton),
            " if it was still on the original Frame1 firmware) while plugging it back in, and run the update again.", still];
    }

    copyLogButton() {
        return el("button", { class: "small", onclick: (e) => this.copyLog(e.currentTarget) }, "Copy the log");
    }

    async copyLog(button) {
        const lines = [...document.querySelectorAll("#log > div")].reverse().map((d) => d.textContent);
        const header = [`HayBox configurator, ${this.bundledLabel(this.layoutId) ?? "no bundled firmware"}`, navigator.userAgent, location.href];
        try {
            await navigator.clipboard.writeText([...header, "", ...lines].join("\n"));
            button.textContent = "Copied";
        } catch {
            button.textContent = "Couldn't copy; open the Log below instead";
        }
    }

    async pickFile(file) {
        if (!file) return;
        try {
            const images = imagesFromFile(file.name, await file.arrayBuffer(), this.target);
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

    // Progress callback that re-renders at most every 100 ms.
    reporter() {
        let last = 0;
        return (stage, done, total) => {
            this.stage = stage;
            this.fraction = total ? done / total : 0;
            if (performance.now() - last > 100 || done === total) {
                last = performance.now();
                this.render();
            }
        };
    }

    async run() {
        let usbDevice;
        try {
            usbDevice = await chooseController();
        } catch (e) {
            this.state = "error";
            this.error = `The browser couldn't show the controller list: ${e.message}`;
            this.log(this.error, "error");
            this.render();
            return;
        }
        if (!usbDevice) return;
        const target = this.target;
        const dfu = new DfuseDevice(usbDevice);
        this.busy = true;
        this.state = "running";
        this.stage = "Connecting";
        this.touched = false;
        this.bootKind = null;
        this.savedBackup = null;
        this.render();
        const report = this.reporter();
        try {
            const images = await this.images();
            await dfu.open();
            this.log(`Update mode: ${dfu.label}, ${dfu.memory.name}`);
            if (this.backupFirst) {
                const b = await backup(dfu, target, { report: (d, t) => report("Saving a backup", d, t), log: (m) => this.log(m) });
                this.savedBackup = backupName(dfu, b.start);
                saveFile(this.savedBackup, b.data);
                this.log(`Backup saved: ${this.savedBackup} (${b.data.length} bytes)`, "success");
            }
            this.result = await update(dfu, target, images, {
                report: (stage, done, total) => {
                    if (stage === "Erasing") this.touched = true;
                    report(stage, done, total);
                },
                log: (m) => this.log(m),
                onBootArea: (boot) => { this.bootKind = boot.kind; },
                allowFlashBootloader: TEST_2024,
            });
            this.state = "done";
            this.log("Firmware update finished", "success");
        } catch (e) {
            this.state = "error";
            this.error = this.describeError(e);
            this.log(`Firmware update failed: ${e.message}`, "error");
        } finally {
            this.busy = false;
            await dfu.close();
            this.render();
        }
    }

    describeError(e) {
        return /access denied|SecurityError|NetworkError|Unable to claim/i.test(`${e.name} ${e.message}`)
            ? "The browser couldn't open the controller. On Windows this usually means the WinUSB driver isn't installed (see \"It's not in the list\"). Also close any other program using it, like STM32CubeProgrammer."
            : e.message;
    }

    // ---- troubleshooting and recovery --------------------------------------------------------------

    renderHelp() {
        const fw = this.target;
        const hasWebUsb = "usb" in navigator;
        const toUpdate = (mode) => (e) => { e.preventDefault(); this.show({ mode }); };
        const problem = (title, ...body) => el("details", { class: "help problem" }, el("summary", {}, title), ...body);

        const backupCard = el("div", { class: "card" },
            el("h2", {}, "Back up and restore"),
            el("p", {}, "A backup is a copy of the controller's whole memory (firmware, bootloader and settings) saved as a file. ",
                "Save one before changing firmware: restoring it puts the controller back exactly as it was. ",
                "The update screen saves one for you unless you untick it."),
            el("ol", { class: "substeps" },
                el("li", {}, "Put the controller in update mode: unplug it, then hold ", el("b", {}, fw.updateButton), " (HayBox) or ",
                    el("b", {}, fw.factoryUpdateButton), " (original Frame1 firmware) while plugging it into a USB port on your computer."),
                el("li", {}, "Click a button below and pick ", el("b", {}, "STM32 BOOTLOADER"), ".")),
            el("div", { class: "actions-row" },
                el("button", { disabled: !hasWebUsb || this.busy, onclick: () => this.saveBackup() }, "Select controller and save a backup"),
                el("label", { class: "button" + (!hasWebUsb || this.busy ? " disabled" : "") }, this.restoreFile ? "Choose a different backup…" : "Choose a backup to restore…",
                    el("input", { type: "file", accept: ".bin", hidden: true, disabled: !hasWebUsb || this.busy, onchange: (e) => this.pickBackup(e.target.files[0]) }))),
            this.restoreFile ? el("div", { class: "actions-row" },
                el("span", {}, "Backup: ", el("b", {}, this.restoreFile.name)),
                el("button", { class: "primary", disabled: !hasWebUsb || this.busy, onclick: () => this.restoreBackup() }, "Select controller and restore")) : null,
            el("p", { class: "hint" }, "Restoring works in the chip's own update mode (", el("b", {}, "STM32 BOOTLOADER"),
                "), and only rewrites what differs. If the backup has a different bootloader from the one on the controller, the page asks before rewriting it."),
            hasWebUsb ? null : el("p", { class: "notice error" }, "This browser can't talk to the controller in update mode. Use desktop Chrome or Edge."),
            this.renderJob(),
            this.notInList());

        const problems = el("div", { class: "card" },
            el("h2", {}, "Common problems"),
            problem("Windows says the USB device malfunctioned or isn't recognized",
                el("p", {}, "The firmware on the controller isn't answering, often after an update that didn't finish. Unplug it and hold ", el("b", {}, fw.updateButton),
                    " while plugging it in (", el("b", {}, fw.factoryUpdateButton), " if it's on the original Frame1 firmware). If it shows up as ",
                    el("b", {}, "STM32 BOOTLOADER"), ", ", el("a", { href: "#", onclick: toUpdate("update") }, "update the firmware"),
                    " or restore a backup. If nothing you hold works, see the BOOT0 recovery at the bottom.")),
            problem("An update stopped partway",
                el("p", {}, "Don't worry. Unplug it, hold ", el("b", {}, fw.updateButton), " while plugging it back in (",
                    el("b", {}, fw.factoryUpdateButton), " if it was on the original Frame1 firmware), and run the update again. ",
                    "Use ", el("b", {}, "Copy the log"), " below if you ask for help.")),
            problem("It starts this configurator every time instead of a controller",
                el("p", {}, "No connection is picked for a PC. Connect (top right), open ", el("b", {}, "Startup & connections"),
                    ", pick a USB gamepad (DInput) as the PC default, and click ", el("b", {}, "Save to controller"), ".")),
            problem("It works in Windows but not in Dolphin, or not at all through a GameCube adapter",
                el("ul", {},
                    el("li", {}, "Through a Wii U GameCube adapter: in Dolphin, set the port to ", el("i", {}, "GameCube Adapter for Wii U"),
                        ". If it stops responding, unplug and replug the adapter."),
                    el("li", {}, "Plugged straight into USB: it's a gamepad called HayBox. Check it in ", el("i", {}, "Set up USB game controllers"),
                        " (joy.cpl), then map it in Dolphin as a standard controller."))),
            problem("Holding Up doesn't enter update mode any more",
                el("p", {}, "HayBox uses ", el("b", {}, fw.updateButton), ". ", el("b", {}, fw.factoryUpdateButton),
                    " only works through the original Frame1 bootloader, which controllers that never had HayBox's own bootloader still have.")),
            problem("My controller's update mode is called \"STM32 DownLoad Firmware Update\"",
                el("p", {}, "Some Frame1s from 2024 have their own update mode instead of the chip's. This page can't switch those yet; leave it on the original firmware for now.")),
            this.copyLogButton());

        const stock = el("div", { class: "card" },
            el("h2", {}, "Go back to the original Frame1 firmware"),
            el("p", {}, "You can go back at any time."),
            el("ol", { class: "substeps" },
                el("li", {}, "If you saved a backup before switching, restore it above: that puts back exactly what you had."),
                el("li", {}, "Otherwise, put the controller in update mode (hold ", el("b", {}, fw.updateButton), ", or ",
                    el("b", {}, fw.factoryUpdateButton), " if it has the original Frame1 bootloader) and use the official ",
                    link(FRAME1_UPDATER, "Frame1 Firmware Updater"), ". It installs the latest original firmware, and has a driver download if Windows can't find the controller."),
                el("li", {}, "Older versions and the Windows updater are on the ", link(FRAME1_DOWNLOADS, "Frame1 downloads page"), ".")),
            el("p", { class: "hint" }, "To come back to HayBox later, hold ", el("b", {}, fw.updateButton), " (or ", el("b", {}, fw.factoryUpdateButton),
                ") while plugging in and use this page."));

        const boot0 = el("div", { class: "card" },
            el("h2", {}, "Last resort: the BOOT0 recovery"),
            el("p", {}, "Only if nothing else works: the controller doesn't show up in update mode whatever button you hold. ",
                "This starts the chip's own update mode, which can't be damaged by a bad update. It means opening the controller."),
            el("div", { class: "photos" },
                el("figure", {},
                    el("img", { src: "img/frame1-board.jpg", width: 720, height: 960, loading: "lazy",
                        alt: "The Frame1's main board with the case open; the square main chip is near the middle." }),
                    el("figcaption", {}, "The main chip, with the case open.")),
                el("figure", {},
                    el("img", { src: "img/frame1-boot0-pins.jpg", width: 535, height: 713, loading: "lazy",
                        alt: "Close-up of the main chip. Red marks on its right edge near the top-right corner show pin 100 and pin 94." }),
                    el("figcaption", {}, "The two pins to connect, marked in red on the right edge."))),
            this.boot0Diagram(),
            el("ol", { class: "substeps" },
                el("li", {}, "Unplug the controller and open it. Find the main chip (square, 100 pins) and the small dot in one corner. On the Frame1 it's at the top right, as in the photo; ignore the bigger round mark in the opposite corner."),
                el("li", {}, "The pins on the right edge are numbered from the top corner by the dot: pin 100, then 99, 98 and so on down."),
                el("li", {}, "With tweezers or a wire, connect ", el("b", {}, "pin 94 (BOOT0)"), " to ", el("b", {}, "pin 100 (3.3 V)"),
                    " and plug the controller into USB while holding them connected. Let go once it's plugged in."),
                el("li", {}, "It shows up as ", el("b", {}, "STM32 BOOTLOADER"), ": restore a backup or ", el("a", { href: "#", onclick: toUpdate("update") }, "update the firmware"), " from this page.")),
            el("p", { class: "notice error" }, el("b", {}, "Never touch pin 99"), ", right next to pin 100: it's ground, and connecting it to pin 100 shorts the power supply."));

        return [
            el("button", { class: "small back", onclick: () => this.onBack() }, "← Back"),
            el("div", { class: "card" },
                el("h2", {}, "Troubleshooting and recovery"),
                el("p", {}, "Backups, common problems, going back to the original firmware, and what to do if the controller won't start.")),
            backupCard, problems, stock, boot0,
        ];
    }

    // The pin-1 corner of the LQFP100 as it sits on the Frame1 board (dot at the top right), pins
    // 100..92 down the right edge.
    boot0Diagram() {
        const ns = "http://www.w3.org/2000/svg";
        const svg = document.createElementNS(ns, "svg");
        svg.setAttribute("viewBox", "0 0 340 330");
        svg.setAttribute("class", "boot0");
        svg.setAttribute("role", "img");
        svg.setAttribute("aria-label", "The chip's top-right corner with the pin-1 dot; down the right edge from that corner: pin 100 (3.3 V), 99 (ground, don't touch), 98 to 95, 94 (BOOT0)");
        const add = (tag, attrs, text) => {
            const n = document.createElementNS(ns, tag);
            for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
            if (text) n.textContent = text;
            svg.append(n);
            return n;
        };
        // Pins stick out of the chip's right edge; their numbers are printed just inside it.
        add("rect", { x: 10, y: 30, width: 190, height: 296, rx: 4, class: "chip" });
        for (let i = 0; i < 9; i++) {
            const pin = 100 - i;
            const y = 52 + i * 30;
            const cls = pin === 100 ? "pin vdd" : pin === 94 ? "pin boot0" : pin === 99 ? "pin gnd" : "pin";
            add("rect", { x: 200, y: y - 6, width: 26, height: 12, class: cls });
            add("text", { x: 190, y: y + 5, "text-anchor": "end", class: "num" }, String(pin));
        }
        add("circle", { cx: 138, cy: 48, r: 7, class: "dot" });
        add("text", { x: 124, y: 53, "text-anchor": "end", class: "small" }, "pin 1 dot");
        add("text", { x: 22, y: 316, class: "small warn" }, "99 = ground: never touch");
        add("path", { d: "M226 52 C 272 52, 272 232, 226 232", class: "short" });
        add("text", { x: 272, y: 138, class: "small" }, "connect");
        add("text", { x: 272, y: 154, class: "small" }, "94 to 100");
        return svg;
    }

    // Progress/result of a backup or restore on the help screen.
    renderJob() {
        const j = this.job;
        if (!j) return null;
        if (j.state === "running") {
            return el("div", { class: "progress-box" },
                el("p", {}, el("b", {}, j.stage ?? "Starting"), "…"),
                el("progress", { max: 1, value: j.fraction ?? 0 }),
                el("p", { class: "hint" }, "Don't unplug the controller."));
        }
        if (j.state === "done") return el("div", { class: "notice success" }, el("p", {}, j.message));
        return el("div", { class: "notice error" }, el("p", {}, el("b", {}, j.title), j.error),
            j.touched ? el("p", {}, "Put it back in update mode and restore again. If it doesn't show up any more, use the BOOT0 recovery below.") : null,
            this.copyLogButton());
    }

    jobReporter() {
        let last = 0;
        return (stage, done, total) => {
            this.job.stage = stage;
            this.job.fraction = total ? done / total : 0;
            if (/^Restoring/.test(stage)) this.job.touched = true;
            if (performance.now() - last > 100 || done === total) {
                last = performance.now();
                this.render();
            }
        };
    }

    // Pick the controller (first, while the click still counts), optionally ask `confirmFirst`,
    // then run work(dfu, report) with progress on the help screen.
    async withController(title, work, confirmFirst = () => true) {
        let usbDevice;
        try {
            usbDevice = await chooseController();
        } catch (e) {
            this.job = { state: "error", title, error: `the browser couldn't show the controller list (${e.message}).` };
            this.log(`${title}${e.message}`, "error");
            this.render();
            return;
        }
        if (!usbDevice || !confirmFirst()) return;
        const dfu = new DfuseDevice(usbDevice);
        this.busy = true;
        this.job = { state: "running", stage: "Connecting" };
        this.render();
        try {
            await dfu.open();
            this.job.message = await work(dfu, this.jobReporter());
            this.job.state = "done";
        } catch (e) {
            this.job.state = "error";
            this.job.title = title;
            this.job.error = this.describeError(e);
            this.log(`${title} ${e.message}`, "error");
        } finally {
            this.busy = false;
            await dfu.close();
            this.render();
        }
    }

    saveBackup() {
        return this.withController("The backup failed: ", async (dfu, report) => {
            this.log(`Backup from ${dfu.productName ? `"${dfu.productName}"` : dfu.label}${dfu.isRom === false ? " (bootloader in flash)" : " (ROM)"}, flash "${dfu.memory.text}", transfer ${dfu.transferSize}`);
            const b = await backup(dfu, this.target, { report: (d, t) => report("Saving a backup", d, t), log: (m) => this.log(m) });
            const name = backupName(dfu, b.start);
            saveFile(name, b.data);
            this.log(`Backup saved: ${name} (${b.data.length} bytes)`, "success");
            return `Saved ${name}. Nothing on the controller was changed; unplug it to use it again.`;
        });
    }

    async pickBackup(file) {
        if (!file) return;
        this.restoreFile = { name: file.name, image: new Uint8Array(await file.arrayBuffer()) };
        this.job = null;
        this.render();
    }

    restoreBackup() {
        const { name, image } = this.restoreFile;
        const file = { name };
        return this.withController("The restore didn't finish: ", async (dfu, report) => {
            const r = await restore(dfu, this.target, image, {
                report,
                log: (m) => this.log(m),
                confirmBootloader: async () => confirm("This backup has a different bootloader from the one on the controller, so restoring rewrites it. " +
                    "That takes a few seconds; if it's interrupted, the controller needs the BOOT0 recovery. Continue?"),
            });
            if (r.cancelled) return "Cancelled. Nothing on the controller was changed.";
            this.log(`Restored ${file.name}`, "success");
            return r.pages ? `Restored ${file.name}. The controller is restarting; if it doesn't come back within a few seconds, unplug it and plug it back in.`
                : "The controller already matches this backup. Nothing was changed.";
        }, () => confirm(`Restore ${name}? This replaces the controller's firmware and settings with the ones in the backup.`));
    }
}

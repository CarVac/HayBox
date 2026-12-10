// Firmware updates over the STM32 ROM DFU bootloader for controllers laid out as
//   [boot stub or factory bootloader][HayBox app][saved config]
// (see config/frame1/env.ini). Updates rewrite the app only, in an order that leaves the
// boot stub able to fall back to DFU if anything is interrupted. The boot stub itself is written
// only when it's missing (an old standalone HayBox image, or blank flash). Also backs up the
// whole flash to a file and restores such a backup.

import { DfuseError } from "./dfu.js";

const BOOT_MAGIC = "HAYBOX-BOOT";
const BOOT_INFO_OFFSET = 0x40; // see g_boot_info in config/frame1/bootloader/boot.c

// ---- images ------------------------------------------------------------------------------------

// Intel HEX -> [{ address, data }] (contiguous runs merged).
export function parseHex(text) {
    const runs = [];
    let base = 0;
    let current = null;
    for (const [n, raw] of text.split(/\r?\n/).entries()) {
        const line = raw.trim();
        if (!line) continue;
        if (line[0] !== ":") throw new Error(`Line ${n + 1} isn't Intel HEX`);
        const bytes = line.slice(1).match(/../g).map((h) => parseInt(h, 16));
        const sum = bytes.reduce((a, b) => (a + b) & 0xff, 0);
        if (sum !== 0) throw new Error(`Checksum error on line ${n + 1}`);
        const [len, hi, lo, type] = bytes;
        const data = bytes.slice(4, 4 + len);
        if (type === 0) {
            const addr = base + ((hi << 8) | lo);
            if (current && current.address + current.bytes.length === addr) {
                current.bytes.push(...data);
            } else {
                current = { address: addr, bytes: [...data] };
                runs.push(current);
            }
        } else if (type === 1) {
            break;
        } else if (type === 2) {
            base = ((data[0] << 8) | data[1]) << 4;
        } else if (type === 4) {
            base = ((data[0] << 8) | data[1]) << 16;
        }
    }
    return runs.map((r) => ({ address: r.address, data: Uint8Array.from(r.bytes) }));
}

function readBootInfo(bytes) {
    if (bytes.length < BOOT_INFO_OFFSET + 20) return null;
    const magic = String.fromCharCode(...bytes.subarray(BOOT_INFO_OFFSET, BOOT_INFO_OFFSET + BOOT_MAGIC.length));
    if (magic !== BOOT_MAGIC) return null;
    const v = new DataView(bytes.buffer, bytes.byteOffset + BOOT_INFO_OFFSET + 12, 8);
    return { version: v.getUint32(0, true), appBase: v.getUint32(4, true) };
}

function vectorsLookLike(bytes, start, end) {
    if (bytes.length < 8) return false;
    const v = new DataView(bytes.buffer, bytes.byteOffset, 8);
    const sp = v.getUint32(0, true);
    const pc = v.getUint32(4, true);
    const spOk = (sp >= 0x20000400 && sp <= 0x20010000) || (sp >= 0x10000400 && sp <= 0x10004000);
    return spOk && (pc & 1) === 1 && pc > start && pc < end;
}

// PlatformIO's dfu upload support appends a DFU suffix (USB IDs, "UFD", CRC; usually 16 bytes)
// to firmware.bin. It isn't part of the image, so don't write it to flash.
export function stripDfuSuffix(bytes) {
    const n = bytes.length;
    if (n > 16 && bytes[n - 8] === 0x55 && bytes[n - 7] === 0x46 && bytes[n - 6] === 0x44 &&
        bytes[n - 5] >= 16 && bytes[n - 5] < n) {
        return bytes.subarray(0, n - bytes[n - 5]);
    }
    return bytes;
}

// Turn a user-supplied file into { app, boot } images for `target`, refusing anything that
// would land outside the app or isn't a recognisable boot stub.
export function imagesFromFile(name, buffer, target) {
    if (/\.bin$/i.test(name)) {
        const bytes = stripDfuSuffix(new Uint8Array(buffer));
        if (!vectorsLookLike(bytes, target.appStart, target.appEnd)) {
            throw new Error(`${name} doesn't look like a HayBox app for 0x${target.appStart.toString(16)}. ` +
                "Use the .hex file, or the firmware bundled with this page.");
        }
        return { app: bytes };
    }
    if (!/\.hex$/i.test(name)) throw new Error("Pick a .hex or .bin firmware file.");
    const bytes = new Uint8Array(buffer);
    const images = {};
    for (const run of parseHex(new TextDecoder().decode(bytes))) {
        const end = run.address + run.data.length;
        if (run.address >= target.appStart && end <= target.appEnd) {
            images.app = concatAt(images.app, target.appStart, run);
        } else if (run.address >= target.bootStart && end <= target.bootEnd) {
            images.boot = concatAt(images.boot, target.bootStart, run);
        } else {
            throw new Error(`${name} writes to 0x${run.address.toString(16)}, outside the firmware area.`);
        }
    }
    if (images.boot && !readBootInfo(images.boot)) {
        throw new Error(`${name} replaces the bootloader area with something other than the HayBox boot stub ` +
            "(probably an old build for 0x08000000). Use a current build.");
    }
    if (!images.app) throw new Error(`${name} has no app (nothing at 0x${target.appStart.toString(16)}).`);
    if (!vectorsLookLike(images.app, target.appStart, target.appEnd)) throw new Error(`${name}: the app's vector table looks wrong.`);
    return images;
}

function concatAt(existing, base, run) {
    const end = run.address - base + run.data.length;
    const out = new Uint8Array(Math.max(existing?.length ?? 0, end)).fill(0xff);
    if (existing) out.set(existing);
    out.set(run.data, run.address - base);
    return out;
}

// ---- what's on the controller ------------------------------------------------------------------

// Reads the boot area and classifies it:
//   stub       our boot stub (with its version)
//   blank      erased; nothing would boot
//   standalone an older HayBox image linked at 0x08000000 (no separate bootloader)
//   factory    anything else: assumed to be the factory Frame1 bootloader, never touched
export async function inspectBootArea(dfu, target, onProgress) {
    // Update mode served by DFU firmware in flash rather than the chip's ROM: that firmware is
    // the factory bootloader (2024 Frame1s). It may not let us read it, and needn't.
    if (dfu.isRom === false) return { kind: "factory" };
    const head = await dfu.read(target.bootStart, 2048);
    const info = readBootInfo(head);
    if (info) return { kind: "stub", version: info.version };
    if (head.subarray(0, 8).every((b) => b === 0xff)) return { kind: "blank" };
    const area = await dfu.read(target.bootStart, target.bootEnd - target.bootStart, onProgress);
    const needle = new TextEncoder().encode("HayBox");
    outer: for (let i = 0; i + needle.length <= area.length; i++) {
        for (let j = 0; j < needle.length; j++) if (area[i + j] !== needle[j]) continue outer;
        return { kind: "standalone" };
    }
    return { kind: "factory" };
}

// Flash where it should be, and the app area writable. Page sizes aren't checked: the 2024
// Frame1 bootloader's memory map doesn't use the chip's 2 KB pages, and erases follow whatever
// its map says, like the official Frame1 updater's.
export function checkChip(dfu, target) {
    const mem = dfu.memory;
    const appSegs = mem ? mem.segments.filter((s) => s.start < target.appEnd && s.end > target.appStart) : [];
    if (!mem || mem.start !== target.flashStart || mem.end < target.appEnd ||
        !appSegs.every((s) => s.erasable && s.writable)) {
        throw new DfuseError(`Unexpected chip or bootloader: its flash is "${mem?.text ?? "unknown"}". ` +
            "This firmware is for an STM32F303xE (512 KB flash).");
    }
}

// ---- the update --------------------------------------------------------------------------------

// images: { app: Uint8Array, boot?: Uint8Array }. report(stage, done, total) for progress,
// log(text) for the transcript. Returns what was done.
export async function update(dfu, target, images, { report = () => {}, log = () => {}, onBootArea = () => {}, allowFlashBootloader = false } = {}) {
    checkChip(dfu, target);
    // The DFU bootloader in flash on 2024 Frame1s ("STM32 DownLoad Firmware Update") took an
    // erase and then failed for a tester, leaving no app. Transfers now follow the official
    // updater's pattern, but until that's confirmed on a 2024 controller, refuse before touching
    // anything.
    if (dfu.isRom === false && !allowFlashBootloader) {
        throw new DfuseError(`This controller's update mode is the Frame1 bootloader found on 2024 controllers ("${dfu.productName}"), ` +
            "which this page can't update safely yet. Nothing was changed: unplug it and it starts its current firmware as before.");
    }
    const { app } = images;
    if (app.length > target.appEnd - target.appStart) throw new Error("The app is too big for this controller.");

    report("Checking the controller", 0, 1);
    const boot = await inspectBootArea(dfu, target, (d, t) => report("Checking the controller", d, t));
    log(`Update mode: ${dfu.isRom === false ? "factory bootloader" : "STM32 ROM bootloader"} ("${dfu.productName ?? ""}"), flash "${dfu.memory.text}"`);
    log(`Boot area: ${{ stub: `HayBox boot stub v${boot.version}`, blank: "empty", standalone: "older HayBox (no bootloader)", factory: "Frame1 bootloader" }[boot.kind]}`);
    onBootArea(boot);
    const bootImage = images.boot;
    const bootInfo = bootImage && readBootInfo(bootImage);
    const writeBoot = bootImage && (boot.kind === "blank" || boot.kind === "standalone" ||
        (boot.kind === "stub" && bootInfo.version > boot.version));
    if ((boot.kind === "blank" || boot.kind === "standalone") && !bootImage) {
        throw new Error("This controller needs the boot stub installed, but the firmware has none. Use the firmware bundled with this page or a full .hex.");
    }

    // App: erase its first page first, so the boot stub sees no valid app until the very end and
    // falls back to DFU if this is interrupted. Write the first chunk (vector table) last.
    const head = dfu.chunkSize;
    report("Erasing", 0, 1);
    await dfu.erase(target.appStart, app.length, (d, t) => report("Erasing", d, t));
    if (app.length > head) {
        await dfu.write(target.appStart + head, app.subarray(head), (d, t) => report("Writing", d, app.length));
    }
    await dfu.write(target.appStart, app.subarray(0, head), () => report("Writing", app.length, app.length));
    report("Verifying", 0, 1);
    const readBack = await dfu.read(target.appStart, app.length, (d, t) => report("Verifying", d, t));
    const mismatch = readBack.findIndex((b, i) => b !== app[i]);
    if (mismatch >= 0) throw new Error(`Verify failed at 0x${(target.appStart + mismatch).toString(16)}. Try again.`);
    log(`App written and verified (${app.length} bytes at 0x${target.appStart.toString(16)})`);

    // Boot stub, only when needed. The app above is already in place, so until these few pages
    // are rewritten the old image still boots.
    if (writeBoot) {
        report("Installing the bootloader", 0, 1);
        await dfu.erase(target.bootStart, bootImage.length);
        await dfu.write(target.bootStart, bootImage);
        const back = await dfu.read(target.bootStart, bootImage.length);
        if (back.some((b, i) => b !== bootImage[i])) throw new Error("Bootloader verify failed. Don't unplug; try again.");
        log(`Boot stub v${bootInfo.version} installed`);
    }

    // Restart through whatever is at the start of flash. A factory bootloader serving DFU
    // resets on leave whatever the address; give it the app's, which it won't refuse.
    report("Restarting", 1, 1);
    try {
        await dfu.leave(dfu.isRom === false ? target.appStart : target.bootStart);
        log("Restarting the controller");
    } catch (e) {
        log(`Couldn't restart it (${e.message}); unplug it and plug it back in.`);
    }
    return { boot, wroteBoot: !!writeBoot };
}

// ---- backup and restore ------------------------------------------------------------------------

// The whole flash: { start, data }. A bootloader in flash (2024 Frame1s) may refuse to read
// itself; then everything after it.
export async function backup(dfu, target, { report = () => {}, log = () => {} } = {}) {
    const length = target.flashEnd - target.flashStart;
    try {
        return { start: target.flashStart, data: await dfu.read(target.flashStart, length, report) };
    } catch (e) {
        if (dfu.isRom !== false) throw e;
        log(`It wouldn't read its own area (${e.message}); backing up from 0x${target.appStart.toString(16)} instead`);
        return { start: target.appStart, data: await dfu.read(target.appStart, target.flashEnd - target.appStart, report) };
    }
}

// Write a whole-flash backup back (only through the ROM bootloader). Pages that already match are
// skipped; the rest are erased and rewritten, the bootloader area last so it's in a startable state
// for as short a time as possible, and everything written is read back. confirmBootloader() is
// asked before anything is written when the bootloader area differs: an interrupted write there
// needs the BOOT0 recovery.
export async function restore(dfu, target, image, { report = () => {}, log = () => {}, confirmBootloader = async () => true } = {}) {
    checkChip(dfu, target);
    if (dfu.isRom !== true) {
        throw new DfuseError("Restoring needs the chip's own update mode (STM32 BOOTLOADER): hold " +
            "Start while plugging in, or use the BOOT0 recovery. Nothing was changed.");
    }
    const length = target.flashEnd - target.flashStart;
    if (image.length !== length) {
        throw new Error(`That isn't a full backup: it's ${image.length} bytes, a backup is ${length}. Nothing was changed.`);
    }
    const boot = image.subarray(target.bootStart - target.flashStart, target.bootEnd - target.flashStart);
    if (!vectorsLookLike(boot, target.flashStart, target.flashEnd)) {
        throw new Error("That backup has no bootloader at the start of flash, so the controller couldn't start after restoring it. Nothing was changed.");
    }
    log(`Restoring a backup through ${dfu.label}`);

    report("Comparing", 0, 1);
    const current = await dfu.read(target.flashStart, length, (d, t) => report("Comparing", d, t));
    const page = target.pageSize;
    const changed = [];
    for (let off = 0; off < length; off += page) {
        const want = image.subarray(off, off + page);
        if (want.some((b, i) => b !== current[off + i])) changed.push(target.flashStart + off);
    }
    if (!changed.length) {
        log("The controller already matches the backup; nothing to write");
        return { pages: 0 };
    }
    // Everything after the bootloader area first, then the bootloader area.
    const order = [...changed.filter((a) => a >= target.bootEnd), ...changed.filter((a) => a < target.bootEnd)];
    const bootPages = order.filter((a) => a < target.bootEnd).length;
    log(`${order.length} of ${length / page} pages differ${bootPages ? `, ${bootPages} of them in the bootloader area` : ""}`);
    if (bootPages && !(await confirmBootloader())) {
        log("Restore cancelled; nothing was changed");
        return { pages: 0, cancelled: true };
    }
    for (let i = 0; i < order.length; i++) {
        const a = order[i];
        const bytes = image.subarray(a - target.flashStart, a - target.flashStart + page);
        report(a < target.bootEnd ? "Restoring the bootloader" : "Restoring", i, order.length);
        await dfu.erasePage(a);
        if (bytes.some((b) => b !== 0xff)) await dfu.write(a, bytes);
    }
    report("Verifying", 0, 1);
    for (let i = 0; i < order.length; i++) {
        const a = order[i];
        const back = await dfu.read(a, page);
        const want = image.subarray(a - target.flashStart, a - target.flashStart + page);
        if (back.some((b, j) => b !== want[j])) {
            throw new Error(`Verify failed at 0x${a.toString(16)}. Don't unplug; try restoring again.`);
        }
        report("Verifying", i + 1, order.length);
    }
    log(`Backup restored (${order.length} pages rewritten)`);
    report("Restarting", 1, 1);
    try {
        await dfu.leave(target.bootStart);
        log("Restarting the controller");
    } catch (e) {
        log(`Couldn't restart it (${e.message}); unplug it and plug it back in.`);
    }
    return { pages: order.length };
}

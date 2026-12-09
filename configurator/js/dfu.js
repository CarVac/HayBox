// USB DFU 1.1 with ST's DfuSe extensions (set address, page erase, leave), over WebUSB. Talks to
// the STM32 ROM bootloader (AN3156) and ST's DfuSe-style DFU firmware in flash. Works with any
// object implementing the WebUSB USBDevice API, so it also runs under Node with the `usb`
// package's WebUSB, or a mock in the tests.

const REQ = { DNLOAD: 1, UPLOAD: 2, GETSTATUS: 3, CLRSTATUS: 4, ABORT: 6 };
export const STATE = {
    dfuIDLE: 2, dfuDNLOAD_SYNC: 3, dfuDNBUSY: 4, dfuDNLOAD_IDLE: 5, dfuMANIFEST_SYNC: 6,
    dfuMANIFEST: 7, dfuMANIFEST_WAIT_RESET: 8, dfuUPLOAD_IDLE: 9, dfuERROR: 10,
};
const CMD = { SET_ADDRESS: 0x21, ERASE: 0x41 };

// The STM32 ROM bootloader in DFU mode ("STM32 BOOTLOADER" / "DFU in FS Mode").
export const STM32_DFU_FILTER = { vendorId: 0x0483, productId: 0xdf11 };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// "@Internal Flash  /0x08000000/256*0002Kg" -> { name, start, segments: [...] }
export function parseMemoryMap(text) {
    const m = /^@([^/]*)\/(0x[0-9a-fA-F]+)\/(.*)$/.exec(text.trim());
    if (!m) return null;
    let addr = parseInt(m[2], 16);
    const segments = [];
    for (const part of m[3].split(",")) {
        const s = /^(\d+)\*(\d+)\s*([KM]?)\s*([a-g])$/.exec(part.trim());
        if (!s) return null;
        const count = Number(s[1]);
        const size = Number(s[2]) * ({ K: 1024, M: 1024 * 1024 }[s[3]] ?? 1);
        const mode = s[4].charCodeAt(0) - 96; // a..g = 1..7: bit0 read, bit1 erase, bit2 write
        segments.push({ start: addr, end: addr + count * size, pageSize: size, readable: !!(mode & 1), erasable: !!(mode & 2), writable: !!(mode & 4) });
        addr += count * size;
    }
    return { name: m[1].trim(), text: text.trim(), start: segments[0]?.start, end: addr, segments };
}

export class DfuseError extends Error {}

export class DfuseDevice {
    constructor(usbDevice) {
        this.dev = usbDevice;
        this.transferSize = 2048;
    }

    get label() {
        return this.dev.productName || "STM32 bootloader";
    }

    async open() {
        const dev = this.dev;
        await dev.open();
        if (!dev.configuration) await dev.selectConfiguration(1);
        // Find the internal flash alternate setting of the DFU interface. Its name holds the
        // memory map. Chrome on Windows leaves interfaceName empty, so read it from the
        // descriptors ourselves when needed.
        let names = null;
        for (const intf of dev.configuration.interfaces) {
            for (const alt of intf.alternates) {
                if (alt.interfaceClass !== 0xfe || alt.interfaceSubclass !== 0x01) continue;
                let name = alt.interfaceName;
                if (!name) {
                    names ??= await this.readInterfaceNames();
                    name = names.get(`${intf.interfaceNumber}:${alt.alternateSetting}`) ?? "";
                }
                if (name.startsWith("@Internal Flash")) {
                    this.interfaceNumber = intf.interfaceNumber;
                    this.alternateSetting = alt.alternateSetting;
                    this.memory = parseMemoryMap(name);
                }
            }
        }
        if (this.interfaceNumber === undefined || !this.memory) {
            throw new DfuseError("This doesn't look like an STM32 in update mode (no internal flash DFU interface).");
        }
        await dev.claimInterface(this.interfaceNumber);
        await dev.selectAlternateInterface(this.interfaceNumber, this.alternateSetting);
        this.transferSize = (await this.readTransferSize()) ?? 2048;
        // The chip's own ROM bootloader ("STM32  BOOTLOADER"), or DFU firmware in flash such as
        // the bootloader on 2024 Frame1s ("STM32 DownLoad Firmware Update", ST's DFU example),
        // which describes the flash its own way.
        this.productName = this.dev.productName || (await this.readProductName());
        this.isRom = this.productName ? /BOOTLOADER/i.test(this.productName)
            : this.memory.segments.length === 1 && this.memory.segments[0].pageSize === 2048;
        // Start from a clean state whatever the last session left behind.
        const st = await this.getStatus();
        if (st.state === STATE.dfuERROR) await this.clearStatus();
        if (st.state !== STATE.dfuIDLE) await this.abort();
    }

    async close() {
        try {
            await this.dev.close();
        } catch {
            // Already gone (e.g. after leaving DFU).
        }
    }

    async getDescriptor(type, index, length, langId = 0) {
        const r = await this.dev.controlTransferIn(
            { requestType: "standard", recipient: "device", request: 6, value: (type << 8) | index, index: langId }, length);
        if (r.status !== "ok") throw new DfuseError(`Reading descriptor ${type}/${index} failed (${r.status})`);
        return new Uint8Array(r.data.buffer, r.data.byteOffset, r.data.byteLength);
    }

    // Each descriptor in the configuration descriptor: [length, type, ...].
    async configDescriptors() {
        const d = await this.getDescriptor(2, 0, 512);
        const out = [];
        for (let i = 0; i + 1 < d.length && d[i] > 0; i += d[i]) out.push(d.subarray(i, i + d[i]));
        return out;
    }

    async readProductName() {
        try {
            const iProduct = (await this.getDescriptor(1, 0, 18))[15];
            return iProduct ? await this.readString(iProduct) : "";
        } catch {
            return "";
        }
    }

    async readString(index) {
        const langs = await this.getDescriptor(3, 0, 255);
        const langId = langs.length >= 4 ? langs[2] | (langs[3] << 8) : 0x0409;
        const s = await this.getDescriptor(3, index, 255, langId);
        let str = "";
        for (let i = 2; i + 1 < s.length; i += 2) str += String.fromCharCode(s[i] | (s[i + 1] << 8));
        return str;
    }

    // "interface:alternate" -> interface name, from the interface and string descriptors.
    async readInterfaceNames() {
        const names = new Map();
        for (const desc of await this.configDescriptors()) {
            if (desc[1] !== 4 || desc.length < 9 || !desc[8]) continue; // interface with iInterface
            names.set(`${desc[2]}:${desc[3]}`, await this.readString(desc[8]));
        }
        return names;
    }

    // wTransferSize from the DFU functional descriptor in the configuration descriptor.
    async readTransferSize() {
        try {
            for (const desc of await this.configDescriptors()) {
                if (desc[1] === 0x21 && desc.length >= 7) return desc[5] | (desc[6] << 8);
            }
        } catch {
            // Fall back to the default.
        }
        return null;
    }

    setup(request, value) {
        return { requestType: "class", recipient: "interface", request, value, index: this.interfaceNumber };
    }

    async out(request, value, data = new Uint8Array(0)) {
        const r = await this.dev.controlTransferOut(this.setup(request, value), data);
        if (r.status !== "ok") throw new DfuseError(`DFU request ${request} failed (${r.status})`);
    }

    async in(request, value, length) {
        const r = await this.dev.controlTransferIn(this.setup(request, value), length);
        if (r.status !== "ok") throw new DfuseError(`DFU request ${request} failed (${r.status})`);
        return new Uint8Array(r.data.buffer, r.data.byteOffset, r.data.byteLength);
    }

    async getStatus() {
        const d = await this.in(REQ.GETSTATUS, 0, 6);
        return { status: d[0], pollTimeout: d[1] | (d[2] << 8) | (d[3] << 16), state: d[4] };
    }

    clearStatus() {
        return this.out(REQ.CLRSTATUS, 0);
    }

    abort() {
        return this.out(REQ.ABORT, 0);
    }

    // After a DNLOAD: GETSTATUS starts the operation; poll until it finishes.
    async waitForDownload(what) {
        for (let i = 0; i < 1000; i++) {
            const st = await this.getStatus();
            if (st.status !== 0) {
                await this.clearStatus().catch(() => {});
                throw new DfuseError(`${what} failed (DFU status ${st.status})`);
            }
            if (st.state === STATE.dfuDNLOAD_IDLE || st.state === STATE.dfuIDLE) return;
            if (st.state === STATE.dfuMANIFEST || st.state === STATE.dfuMANIFEST_WAIT_RESET) return;
            await sleep(Math.max(st.pollTimeout, 1));
        }
        throw new DfuseError(`${what} timed out`);
    }

    async command(cmd, address, what) {
        const data = new Uint8Array([cmd, address & 0xff, (address >>> 8) & 0xff, (address >>> 16) & 0xff, (address >>> 24) & 0xff]);
        await this.out(REQ.DNLOAD, 0, data);
        await this.waitForDownload(what);
    }

    setAddress(address) {
        return this.command(CMD.SET_ADDRESS, address, `Set address 0x${address.toString(16)}`);
    }

    erasePage(address) {
        return this.command(CMD.ERASE, address, `Erase 0x${address.toString(16)}`);
    }

    segmentAt(address) {
        return this.memory.segments.find((s) => address >= s.start && address < s.end);
    }

    // Erase every page (sector, in the memory map's terms) overlapping [start, start + length),
    // one erase command at the start of each, with the sizes the bootloader's own map gives.
    async erase(start, length, onProgress) {
        const pages = [];
        for (let a = start; a < start + length;) {
            const seg = this.segmentAt(a);
            if (!seg || !seg.erasable) throw new DfuseError(`Address 0x${a.toString(16)} isn't erasable`);
            const page = a - ((a - seg.start) % seg.pageSize);
            pages.push(page);
            a = page + seg.pageSize;
        }
        for (let i = 0; i < pages.length; i++) {
            await this.erasePage(pages[i]);
            onProgress?.(i + 1, pages.length);
        }
    }

    // The ROM takes one address command, then numbered blocks: block n lands at address +
    // (n - 2) * transferSize. DFU firmware in flash (the 2024 Frame1 bootloader) gets chunks of at
    // most 1 KB, each with its own address command and block 2, the way the official Frame1
    // updater talks to it: that doesn't depend on it turning block numbers into addresses with the
    // transfer size it reports. Slower (an extra command per chunk), so the ROM keeps its way.
    get perChunkAddress() {
        return this.isRom === false;
    }

    get chunkSize() {
        return this.perChunkAddress ? Math.min(this.transferSize, 1024) : this.transferSize;
    }

    // Program already-erased flash. Data is padded with 0xFF to a multiple of 4 bytes.
    async write(address, bytes, onProgress) {
        const padded = new Uint8Array((bytes.length + 3) & ~3).fill(0xff);
        padded.set(bytes);
        const xfer = this.chunkSize;
        if (!this.perChunkAddress) await this.setAddress(address);
        for (let off = 0, block = 2; off < padded.length; off += xfer, block++) {
            if (this.perChunkAddress) {
                await this.setAddress(address + off);
                block = 2;
            }
            await this.out(REQ.DNLOAD, block, padded.subarray(off, off + xfer));
            await this.waitForDownload(`Write 0x${(address + off).toString(16)}`);
            onProgress?.(Math.min(off + xfer, padded.length), padded.length);
        }
    }

    async read(address, length, onProgress) {
        const out = new Uint8Array(length);
        const xfer = this.chunkSize;
        // UPLOAD needs dfuIDLE, and the ROM refuses DNLOAD (commands) until an upload is ended
        // with ABORT.
        if (!this.perChunkAddress) {
            await this.setAddress(address);
            await this.abort();
        }
        try {
            for (let off = 0, block = 2; off < length; off += xfer, block++) {
                if (this.perChunkAddress) {
                    await this.setAddress(address + off);
                    await this.abort();
                    block = 2;
                }
                out.set(await this.in(REQ.UPLOAD, block, Math.min(xfer, length - off)), off);
                if (this.perChunkAddress) await this.abort();
                onProgress?.(Math.min(off + xfer, length), length);
            }
        } finally {
            await this.abort();
        }
        return out;
    }

    // Leave DFU and run the code at `address` (DfuSe: set address, then a zero-length DNLOAD).
    async leave(address) {
        await this.setAddress(address);
        await this.out(REQ.DNLOAD, 0);
        try {
            await this.getStatus(); // triggers the manifest phase; the device then goes away
        } catch {
            // Expected: it may disconnect before answering.
        }
    }
}

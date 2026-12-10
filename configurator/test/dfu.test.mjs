// The DFU flasher against a simulated STM32F303 ROM bootloader (DfuSe state machine, 2 KB pages,
// flash that can only clear bits, so a missed erase shows up as a verify failure), and against the
// DFU bootloader in flash on 2024 Frame1s (ST's DFU example: its own memory map, 1 KB transfers).
import test from "node:test";
import assert from "node:assert/strict";
import { DfuseDevice, parseMemoryMap } from "../js/dfu.js";
import { backup, imagesFromFile, parseHex, restore, stripDfuSuffix, update } from "../js/firmware.js";
import { LAYOUTS } from "../js/layouts.js";

const target = LAYOUTS.frame1.firmware;
const FLASH = 0x08000000;
const SIZE = 512 * 1024;
const PAGE = 2048;
const CONFIG = 0x08078000;
const STRINGS = { 4: "@Internal Flash  /0x08000000/256*0002Kg", 5: "@Option Bytes  /0x1FFFF800/01*016 e" };

// Options for the factory bootloader on 2024 Frame1s. The real one's memory map is still unknown
// beyond its name and range; this one uses page sizes other than 2 KB, like the report showed,
// erases whole map sectors, and (the worst case for the old once-per-write addressing) reports
// a transfer size other than the one it turns block numbers into addresses with.
const FACTORY = {
    productName: "STM32 DownLoad Firmware Update",
    map: "@Internal Flash   /0x08000000/04*016Ka,01*064Ka,03*128Kg",
    transferSize: 2048,
    blockSize: 1024,
    eraseByMap: true,
    protectedBelow: 0x08020000, // refuses to read, erase or point at itself
};

class MockStm32Dfu {
    constructor(flashInit, { interfaceNames = true, productName = "STM32  BOOTLOADER", map = STRINGS[4],
        transferSize = 2048, blockSize = transferSize, eraseByMap = false, protectedBelow = 0 } = {}) {
        this.interfaceNames = interfaceNames;
        this.strings = { ...STRINGS, 4: map };
        this.transferSize = transferSize;
        this.blockSize = blockSize; // what block numbers advance the address by, and the buffer size
        this.map = parseMemoryMap(map);
        this.eraseByMap = eraseByMap;
        this.protectedBelow = protectedBelow;
        this.flash = new Uint8Array(SIZE).fill(0xff);
        if (flashInit) flashInit(this.flash);
        this.state = 2;
        this.status = 0;
        this.pointer = FLASH;
        this.pending = null;
        this.erased = [];
        this.left = null;
        this.log = [];
        this.productName = productName;
        this.configuration = null;
    }

    async open() {}
    async close() {}
    async claimInterface() {}
    async selectAlternateInterface() {}

    async selectConfiguration() {
        this.configuration = {
            interfaces: [{
                interfaceNumber: 0,
                alternates: [
                    { alternateSetting: 0, interfaceClass: 0xfe, interfaceSubclass: 1, interfaceName: this.interfaceNames ? this.strings[4] : null },
                    { alternateSetting: 1, interfaceClass: 0xfe, interfaceSubclass: 1, interfaceName: this.interfaceNames ? STRINGS[5] : null },
                ],
            }],
        };
    }

    ok(data) {
        return { status: "ok", data: data ? new DataView(Uint8Array.from(data).buffer) : undefined };
    }

    async controlTransferIn(setup, length) {
        if (setup.requestType === "standard") {
            const type = setup.value >> 8;
            const index = setup.value & 0xff;
            if (type === 2) {
                // Configuration: DFU interface with two alternates (iInterface 4 and 5) and a DFU
                // functional descriptor with wTransferSize.
                const desc = [9, 2, 36, 0, 1, 1, 0, 0xc0, 50,
                    9, 4, 0, 0, 0, 0xfe, 1, 2, 4,
                    9, 4, 0, 1, 0, 0xfe, 1, 2, 5,
                    9, 0x21, 0x0b, 0xff, 0, this.transferSize & 0xff, this.transferSize >> 8, 0x1a, 0x01];
                return this.ok(desc.slice(0, length));
            }
            if (type === 3 && index === 0) return this.ok([4, 3, 0x09, 0x04]);
            if (type === 3) {
                const str = this.strings[index];
                const bytes = [2 + 2 * str.length, 3];
                for (const ch of str) bytes.push(ch.charCodeAt(0), 0);
                return this.ok(bytes.slice(0, length));
            }
            throw new Error(`unexpected descriptor ${type}`);
        }
        if (setup.request === 3) { // GETSTATUS runs a pending download
            if (this.pending) {
                const run = this.pending;
                this.pending = null;
                try {
                    run();
                    this.state = this.state === 6 ? 8 : 5;
                } catch {
                    this.status = 0x0a;
                    this.state = 10;
                }
            }
            return this.ok([this.status, 5, 0, 0, this.state, 0]);
        }
        if (setup.request === 2) { // UPLOAD
            assert.ok(this.state === 2 || this.state === 9, `UPLOAD in state ${this.state}`);
            const addr = this.pointer + (setup.value - 2) * this.blockSize;
            if (addr < this.protectedBelow || length > this.blockSize) return { status: "stall" };
            this.state = 9;
            return this.ok(this.flash.subarray(addr - FLASH, addr - FLASH + length));
        }
        throw new Error(`unexpected IN request ${setup.request}`);
    }

    async controlTransferOut(setup, data = new Uint8Array(0)) {
        const d = new Uint8Array(data.buffer ?? data, data.byteOffset ?? 0, data.byteLength ?? data.length);
        if (setup.request === 6) { // ABORT
            this.state = 2;
            return { status: "ok" };
        }
        if (setup.request === 4) { // CLRSTATUS
            this.state = 2;
            this.status = 0;
            return { status: "ok" };
        }
        assert.equal(setup.request, 1);
        // Like the real ROM: DNLOAD only from dfuIDLE / dfuDNLOAD_IDLE (stalls after an UPLOAD).
        if (this.state !== 2 && this.state !== 5) return { status: "stall" };
        if (setup.value === 0 && d.length === 0) { // leave DFU
            this.left = this.pointer;
            this.state = 6;
            this.pending = () => {};
            return { status: "ok" };
        }
        if (setup.value === 0) {
            const a = (d[1] | (d[2] << 8) | (d[3] << 16) | (d[4] << 24)) >>> 0;
            if (d[0] === 0x21) {
                this.pending = () => {
                    assert.ok(a >= this.protectedBelow, "address in the bootloader");
                    this.pointer = a;
                };
            } else {
                assert.equal(d[0], 0x41);
                assert.equal(d.length, 5, "no mass erase");
                const seg = this.map.segments.find((g) => a >= g.start && a < g.end);
                const size = this.eraseByMap ? seg.pageSize : PAGE;
                this.pending = () => {
                    assert.equal((a - seg.start) % size, 0, "erase must be page aligned");
                    assert.ok(a >= this.protectedBelow, "erase in the bootloader");
                    this.flash.fill(0xff, a - FLASH, a - FLASH + size);
                    this.erased.push(a);
                    this.log.push(["erase", a]);
                };
            }
        } else {
            const addr = this.pointer + (setup.value - 2) * this.blockSize;
            const bytes = Uint8Array.from(d);
            if (bytes.length > this.blockSize) return { status: "stall" };
            this.pending = () => {
                for (let i = 0; i < bytes.length; i++) this.flash[addr - FLASH + i] &= bytes[i];
                this.log.push(["write", addr, bytes.length]);
            };
        }
        this.state = 4;
        return { status: "ok" };
    }
}

function fakeApp(size = 60000) {
    const app = new Uint8Array(size);
    for (let i = 0; i < size; i++) app[i] = (i * 7 + 3) & 0xff;
    const v = new DataView(app.buffer);
    v.setUint32(0, 0x20010000, true);
    v.setUint32(4, 0x08021001, true);
    return app;
}

function fakeBoot(version = 1) {
    const b = new Uint8Array(836).fill(0x11);
    const v = new DataView(b.buffer);
    v.setUint32(0, 0x20010000, true);
    v.setUint32(4, 0x080002ad, true);
    b.set(new TextEncoder().encode("HAYBOX-BOOT\0"), 0x40);
    v.setUint32(0x4c, version, true);
    v.setUint32(0x50, 0x08020000, true);
    return b;
}

async function run(mock, images, options) {
    const dfu = new DfuseDevice(mock);
    await dfu.open();
    assert.equal(dfu.transferSize, mock.transferSize);
    return update(dfu, target, images, options);
}

const withConfig = (f) => f.fill(0x42, CONFIG - FLASH, CONFIG - FLASH + 64);

test("memory map parsing", () => {
    const m = parseMemoryMap("@Internal Flash  /0x08000000/256*0002Kg");
    assert.equal(m.end, 0x08080000);
    assert.equal(m.segments[0].pageSize, 2048);
    assert.ok(m.segments[0].writable && m.segments[0].erasable && m.segments[0].readable);
    assert.equal(parseMemoryMap("@Option Bytes  /0x1FFFF800/01*016 e").segments[0].pageSize, 16);
});

test("update behind the boot stub: app only, config kept, vector page erased first and written last", async () => {
    const app = fakeApp();
    const boot = fakeBoot();
    const mock = new MockStm32Dfu((f) => {
        f.set(boot, 0);
        f.fill(0x00, 0x20000, 0x20000 + 70000);
        withConfig(f);
    });
    const r = await run(mock, { app, boot });
    assert.equal(r.boot.kind, "stub");
    assert.equal(r.wroteBoot, false);
    assert.deepEqual(mock.flash.subarray(0x20000, 0x20000 + app.length), app);
    assert.deepEqual(mock.flash.subarray(0, boot.length), boot);
    assert.equal(mock.flash[CONFIG - FLASH], 0x42, "config kept");
    assert.ok(mock.erased.every((a) => a >= 0x08020000 && a < CONFIG), "only app pages erased");
    assert.deepEqual(mock.log.find((e) => e[0] === "erase"), ["erase", 0x08020000]);
    assert.equal(mock.log.filter((e) => e[0] === "write").at(-1)[1], 0x08020000);
    assert.equal(mock.left, 0x08000000);
    const writes = mock.log.filter((e) => e[0] === "write");
    assert.ok(writes.slice(0, -2).every((e) => e[2] === 2048), "ROM gets full 2 KB transfers");
});

test("standalone HayBox: app written first, then the boot stub", async () => {
    const app = fakeApp();
    const boot = fakeBoot();
    const mock = new MockStm32Dfu((f) => {
        f.fill(0x55, 0, 60000);
        f.set(new TextEncoder().encode("HayBox"), 30000);
        withConfig(f);
    });
    const r = await run(mock, { app, boot });
    assert.equal(r.boot.kind, "standalone");
    assert.equal(r.wroteBoot, true);
    assert.deepEqual(mock.flash.subarray(0, boot.length), boot);
    assert.deepEqual(mock.flash.subarray(0x20000, 0x20000 + app.length), app);
    const firstBootErase = mock.log.findIndex((e) => e[0] === "erase" && e[1] < 0x08020000);
    const lastAppWrite = mock.log.findLastIndex((e) => e[0] === "write" && e[1] >= 0x08020000);
    assert.ok(firstBootErase > lastAppWrite, "boot area only touched once the app is in place");
    assert.equal(mock.flash[CONFIG - FLASH], 0x42);
});

test("factory Frame1 bootloader is never touched", async () => {
    const app = fakeApp();
    const factory = new Uint8Array(40000).map((_, i) => (i * 13) & 0xff);
    const mock = new MockStm32Dfu((f) => f.set(factory, 0));
    const r = await run(mock, { app, boot: fakeBoot() });
    assert.equal(r.boot.kind, "factory");
    assert.equal(r.wroteBoot, false);
    assert.deepEqual(mock.flash.subarray(0, factory.length), factory);
    assert.deepEqual(mock.flash.subarray(0x20000, 0x20000 + app.length), app);
});

test("2024 Frame1 factory bootloader serving DFU: refused before anything is erased", async () => {
    const mock = new MockStm32Dfu((f) => f.fill(0, 0x20000, 0x20000 + 90000), FACTORY);
    await assert.rejects(run(mock, { app: fakeApp(), boot: fakeBoot() }), /can't update safely yet/);
    assert.equal(mock.erased.length, 0);
    assert.equal(mock.log.length, 0);
});

// The update path behind that bootloader, for when it's re-enabled.
test("2024 Frame1 factory bootloader serving DFU (when allowed): map sectors, 1 KB chunks, never read or touched", async () => {
    const app = fakeApp();
    const factory = new Uint8Array(40000).map((_, i) => (i * 13) & 0xff);
    const mock = new MockStm32Dfu((f) => { f.set(factory, 0); f.fill(0, 0x20000, 0x20000 + 90000); withConfig(f); }, FACTORY);
    const r = await run(mock, { app, boot: fakeBoot() }, { allowFlashBootloader: true });
    assert.equal(r.boot.kind, "factory");
    assert.equal(r.wroteBoot, false);
    assert.deepEqual(mock.flash.subarray(0, factory.length), factory);
    assert.deepEqual(mock.flash.subarray(0x20000, 0x20000 + app.length), app);
    assert.equal(mock.flash[CONFIG - FLASH], 0x42, "config kept");
    assert.deepEqual(mock.erased, [0x08020000], "one erase per map sector");
    assert.ok(mock.log.filter((e) => e[0] === "write").every((e) => e[2] <= 1024), "1 KB chunks");
    assert.equal(mock.left, 0x08020000);
});

test("unexpected flash is refused with the full memory map in the message", async () => {
    const mock = new MockStm32Dfu(null, { map: "@Internal Flash  /0x08000000/128*0002Kg" });
    const dfu = new DfuseDevice(mock);
    await dfu.open();
    await assert.rejects(update(dfu, target, { app: fakeApp() }), /0x08000000\/128\*0002Kg/);
});

test("a newer boot stub replaces an older one; the same version doesn't", async () => {
    const older = new MockStm32Dfu((f) => f.set(fakeBoot(1), 0));
    assert.equal((await run(older, { app: fakeApp(), boot: fakeBoot(2) })).wroteBoot, true);
    assert.equal(new DataView(older.flash.buffer).getUint32(0x4c, true), 2);
    const same = new MockStm32Dfu((f) => f.set(fakeBoot(2), 0));
    assert.equal((await run(same, { app: fakeApp(), boot: fakeBoot(2) })).wroteBoot, false);
});

test("interface names read from string descriptors when the browser leaves them empty (Chrome on Windows)", async () => {
    const app = fakeApp();
    const mock = new MockStm32Dfu((f) => f.set(fakeBoot(), 0), { interfaceNames: false });
    const dfu = new DfuseDevice(mock);
    await dfu.open();
    assert.equal(dfu.memory.name, "Internal Flash");
    assert.equal(dfu.alternateSetting, 0);
    await update(dfu, target, { app, boot: fakeBoot() });
    assert.deepEqual(mock.flash.subarray(0x20000, 0x20000 + app.length), app);
});

test("DFU suffix from PlatformIO's firmware.bin is stripped", () => {
    const app = fakeApp(4096);
    const suffix = Uint8Array.from([0xff, 0xff, 0x11, 0xdf, 0x83, 0x04, 0x00, 0x01, 0x55, 0x46, 0x44, 16, 1, 2, 3, 4]);
    const withSuffix = new Uint8Array(app.length + 16);
    withSuffix.set(app);
    withSuffix.set(suffix, app.length);
    assert.deepEqual(stripDfuSuffix(withSuffix), app);
    assert.deepEqual(stripDfuSuffix(app), app);
    assert.deepEqual(imagesFromFile("firmware.bin", withSuffix.buffer, target).app, app);
});

test("blank chip without a boot stub image is refused", async () => {
    await assert.rejects(run(new MockStm32Dfu(), { app: fakeApp() }), /boot stub/);
});

test("hex files: app accepted, old standalone 0x08000000 builds and bad .bin refused", () => {
    const hexLine = (addr, bytes, type = 0) => {
        const rec = [bytes.length, (addr >> 8) & 0xff, addr & 0xff, type, ...bytes];
        const sum = (-rec.reduce((a, b) => a + b, 0)) & 0xff;
        return ":" + [...rec, sum].map((b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
    };
    const toHex = (base, data) => {
        const lines = [hexLine(0, [(base >>> 24) & 0xff, (base >>> 16) & 0xff], 4)];
        for (let i = 0; i < data.length; i += 16) lines.push(hexLine((base & 0xffff) + i, [...data.subarray(i, i + 16)]));
        return lines.join("\n") + "\n:00000001FF\n";
    };
    const app = fakeApp(4096);
    const appHex = new TextEncoder().encode(toHex(0x08020000, app));
    assert.equal(parseHex(new TextDecoder().decode(appHex))[0].address, 0x08020000);
    assert.deepEqual(imagesFromFile("fw.hex", appHex.buffer, target).app, app);
    const standalone = new TextEncoder().encode(toHex(0x08000000, app));
    assert.throws(() => imagesFromFile("old.hex", standalone.buffer, target), /boot stub/);
    assert.throws(() => imagesFromFile("x.bin", new Uint8Array(64).buffer, target), /doesn't look like/);
});

// ---- backup and restore ----

async function opened(mock) {
    const dfu = new DfuseDevice(mock);
    await dfu.open();
    return dfu;
}

function stockFlash(f) {
    f.set(new Uint8Array(40000).map((_, i) => (i * 13) & 0xff), 0);
    new DataView(f.buffer).setUint32(0, 0x20010000, true);
    new DataView(f.buffer).setUint32(4, 0x08000101, true);
    f.set(fakeApp(43000), 0x20000);
    f.fill(0x33, CONFIG - FLASH, CONFIG - FLASH + 100);
}

test("backup reads the whole flash", async () => {
    const mock = new MockStm32Dfu((f) => { f.set(fakeBoot(), 0); f.set(fakeApp(), 0x20000); withConfig(f); });
    const b = await backup(await opened(mock), target);
    assert.equal(b.start, FLASH);
    assert.deepEqual(b.data, mock.flash);
});

test("backup behind the 2024 bootloader falls back to everything after it", async () => {
    const mock = new MockStm32Dfu((f) => f.set(fakeApp(), 0x20000), FACTORY);
    const b = await backup(await opened(mock), target);
    assert.equal(b.start, 0x08020000);
    assert.deepEqual(b.data, mock.flash.subarray(0x20000));
});

test("restore puts a stock controller back: app and settings first, bootloader area last, all verified", async () => {
    const original = new MockStm32Dfu(stockFlash);
    const image = (await backup(await opened(original), target)).data;
    const mock = new MockStm32Dfu((f) => { f.set(fakeBoot(), 0); f.set(fakeApp(), 0x20000); withConfig(f); });
    let asked = 0;
    const r = await restore(await opened(mock), target, image, { confirmBootloader: async () => (asked++, true) });
    assert.equal(asked, 1);
    assert.deepEqual(mock.flash, image);
    assert.ok(r.pages > 0);
    const firstBoot = mock.log.findIndex((e) => e[0] === "erase" && e[1] < 0x08020000);
    const lastOther = mock.log.findLastIndex((e) => e[0] === "erase" && e[1] >= 0x08020000);
    assert.ok(firstBoot > lastOther, "bootloader area rewritten last");
    assert.equal(mock.left, 0x08000000);
});

test("restore of an identical backup writes nothing; a cancelled one changes nothing", async () => {
    const mock = new MockStm32Dfu(stockFlash);
    const image = Uint8Array.from(mock.flash);
    assert.equal((await restore(await opened(mock), target, image)).pages, 0);
    assert.equal(mock.erased.length, 0);
    const other = new MockStm32Dfu((f) => { f.set(fakeBoot(), 0); f.set(fakeApp(), 0x20000); });
    const before = Uint8Array.from(other.flash);
    const r = await restore(await opened(other), target, image, { confirmBootloader: async () => false });
    assert.equal(r.cancelled, true);
    assert.equal(other.erased.length, 0);
    assert.deepEqual(other.flash, before);
});

test("restore refuses the 2024 bootloader, partial files and images that couldn't start", async () => {
    const image = Uint8Array.from(new MockStm32Dfu(stockFlash).flash);
    const factory = new MockStm32Dfu(null, FACTORY);
    await assert.rejects(restore(await opened(factory), target, image), /STM32 BOOTLOADER/);
    const rom = new MockStm32Dfu();
    await assert.rejects(restore(await opened(rom), target, image.subarray(0x20000)), /isn't a full backup/);
    const noBoot = Uint8Array.from(image).fill(0xff, 0, 0x20000);
    await assert.rejects(restore(await opened(rom), target, noBoot), /no bootloader/);
    assert.equal(rom.erased.length + factory.erased.length, 0);
});

// HayBox configurator protocol over a serial port (Web Serial API, or anything with the same
// shape: open({ baudRate }), readable, writable, close()).
//
// Every packet is COBS-framed and terminated by 0x00; its first byte is a Command (config.proto)
// followed by an optional Protobuf payload.

import { cobsDecode, cobsEncode } from "./cobs.js";

export class HayBoxDevice {
    constructor(port, schema) {
        this.port = port;
        this.schema = schema;
        this.reader = null;
        this.rx = [];
        this.packets = [];
        this.waiters = [];
        this.reading = null;
    }

    async open() {
        await this.port.open({ baudRate: 115200 });
        this.reading = this.readLoop();
    }

    async close() {
        try {
            await this.reader?.cancel();
        } catch {
            // Already gone (e.g. the device rebooted).
        }
        await this.reading?.catch(() => {});
        try {
            await this.port.close();
        } catch {
            // Already closed.
        }
    }

    async readLoop() {
        this.reader = this.port.readable.getReader();
        try {
            while (true) {
                const { value, done } = await this.reader.read();
                if (done) break;
                for (const byte of value) {
                    if (byte !== 0) {
                        this.rx.push(byte);
                        continue;
                    }
                    const frame = Uint8Array.from(this.rx);
                    this.rx = [];
                    if (frame.length === 0) continue;
                    let packet;
                    try {
                        packet = cobsDecode(frame);
                    } catch {
                        continue;
                    }
                    const waiter = this.waiters.shift();
                    if (waiter) waiter.resolve(packet);
                    else this.packets.push(packet);
                }
            }
        } finally {
            this.reader.releaseLock();
            for (const waiter of this.waiters.splice(0)) {
                waiter.reject(new Error("Serial port closed"));
            }
        }
    }

    nextPacket(timeoutMs) {
        if (this.packets.length) return Promise.resolve(this.packets.shift());
        return new Promise((resolve, reject) => {
            const waiter = { resolve, reject };
            this.waiters.push(waiter);
            setTimeout(() => {
                const i = this.waiters.indexOf(waiter);
                if (i >= 0) {
                    this.waiters.splice(i, 1);
                    reject(new Error("No response from device"));
                }
            }, timeoutMs);
        });
    }

    async send(command, payload = new Uint8Array()) {
        const raw = new Uint8Array(payload.length + 1);
        raw[0] = command;
        raw.set(payload, 1);
        const framed = cobsEncode(raw);
        const writer = this.port.writable.getWriter();
        try {
            await writer.write(Uint8Array.from([...framed, 0]));
        } finally {
            writer.releaseLock();
        }
    }

    // Sends a command and waits for the reply. Throws with the device's message on CMD_ERROR.
    async request(command, payload, timeoutMs = 3000) {
        this.packets = [];
        await this.send(command, payload);
        const reply = await this.nextPacket(timeoutMs);
        const C = this.schema.Command;
        if (reply[0] === C.CMD_ERROR) {
            throw new Error(new TextDecoder().decode(reply.slice(1)).replace(/\0+$/, ""));
        }
        return { command: reply[0], payload: reply.slice(1) };
    }

    async getDeviceInfo() {
        const { command, payload } = await this.request(this.schema.Command.CMD_GET_DEVICE_INFO);
        if (command !== this.schema.Command.CMD_SET_DEVICE_INFO) throw new Error("Unexpected reply");
        return this.schema.DeviceInfo.toObject(this.schema.DeviceInfo.decode(payload));
    }

    // Returns the raw encoded config; decode with schema.js.
    async getConfigBytes() {
        const { command, payload } = await this.request(this.schema.Command.CMD_GET_CONFIG);
        if (command !== this.schema.Command.CMD_SET_CONFIG) throw new Error("Unexpected reply");
        return payload;
    }

    async setConfigBytes(bytes) {
        const { command } = await this.request(this.schema.Command.CMD_SET_CONFIG, bytes, 10000);
        if (command !== this.schema.Command.CMD_SUCCESS) throw new Error("Unexpected reply");
    }

    async rebootFirmware() {
        await this.send(this.schema.Command.CMD_REBOOT_FIRMWARE);
    }

    async rebootBootloader() {
        await this.send(this.schema.Command.CMD_REBOOT_BOOTLOADER);
    }
}

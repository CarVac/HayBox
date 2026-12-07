// Consistent Overhead Byte Stuffing, as used to frame HayBox configurator packets. A packet on the
// wire is cobsEncode(data) followed by a single 0x00 delimiter.

export function cobsEncode(data) {
    const out = [];
    let codeIndex = out.push(0) - 1;
    let code = 1;
    for (const byte of data) {
        if (byte === 0) {
            out[codeIndex] = code;
            codeIndex = out.push(0) - 1;
            code = 1;
            continue;
        }
        out.push(byte);
        code++;
        if (code === 0xff) {
            out[codeIndex] = code;
            codeIndex = out.push(0) - 1;
            code = 1;
        }
    }
    out[codeIndex] = code;
    return Uint8Array.from(out);
}

// Decodes one packet (without its 0x00 delimiter). Throws on malformed input.
export function cobsDecode(data) {
    const out = [];
    let i = 0;
    while (i < data.length) {
        const code = data[i++];
        if (code === 0 || i + code - 1 > data.length) {
            throw new Error("Malformed COBS packet");
        }
        for (let j = 1; j < code; j++) {
            out.push(data[i++]);
        }
        if (code !== 0xff && i < data.length) {
            out.push(0);
        }
    }
    return Uint8Array.from(out);
}

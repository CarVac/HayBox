"""Disassemble the stock Frame1 firmware for hardware research.

Usage:
    pip install capstone
    python disasm_stock.py Frame1_v2.1b3.hex > stock.txt

Takes the official .hex (from https://frame1.gg/pages/downloads; it is not redistributed here),
prints the vector table and a Thumb disassembly with literal-pool values resolved, and lists
references to peripheral base addresses. See reverse-engineering.md for the routines of interest.
"""

import collections
import struct
import sys

import capstone

PERIPHERALS = {
    0x40021000: "RCC", 0x40022000: "FLASH", 0x40010000: "SYSCFG", 0x40010400: "EXTI",
    0x48000000: "GPIOA", 0x48000400: "GPIOB", 0x48000800: "GPIOC", 0x48000C00: "GPIOD",
    0x48001000: "GPIOE", 0x48001400: "GPIOF", 0x40005400: "I2C1", 0x40005C00: "USB",
    0x40006000: "USB_PMA", 0x40012C00: "TIM1", 0x40000000: "TIM2", 0x40014000: "TIM15",
    0x40003000: "IWDG", 0x50000000: "ADC1", 0x40007000: "PWR", 0xE000ED00: "SCB",
}


def load_hex(path):
    """Minimal Intel HEX reader: returns (base address, bytes)."""
    upper, chunks = 0, {}
    for line in open(path):
        line = line.strip()
        if not line.startswith(":"):
            continue
        raw = bytes.fromhex(line[1:])
        count, addr, rtype = raw[0], (raw[1] << 8) | raw[2], raw[3]
        data = raw[4:4 + count]
        if rtype == 0:
            chunks[upper + addr] = data
        elif rtype == 4:
            upper = ((data[0] << 8) | data[1]) << 16
    base = min(chunks)
    image = bytearray(max(a + len(d) for a, d in chunks.items()) - base)
    for a, d in chunks.items():
        image[a - base:a - base + len(d)] = d
    return base, bytes(image)


def main():
    base, img = load_hex(sys.argv[1])
    vectors = struct.unpack_from("<102I", img, 0)
    print(f"image base {base:#010x}, {len(img)} bytes")
    print(f"initial SP {vectors[0]:#010x}, reset {vectors[1]:#010x}")
    default = collections.Counter(vectors[16:]).most_common(1)[0][0]
    for irq, v in enumerate(vectors[16:]):
        if v and v != default:
            print(f"  IRQ {irq}: handler {v:#010x}")

    refs = collections.Counter()
    for off in range(0, len(img) - 3, 4):
        w = struct.unpack_from("<I", img, off)[0]
        for b, name in PERIPHERALS.items():
            if b <= w < b + 0x400:
                refs[name] += 1
    print("peripheral literal references:", dict(refs))

    md = capstone.Cs(capstone.CS_ARCH_ARM, capstone.CS_MODE_THUMB | capstone.CS_MODE_MCLASS)
    md.skipdata = True
    start = 16 * 4 + len(vectors[16:]) * 4
    for ins in md.disasm(img[start:], base + start):
        extra = ""
        if ins.mnemonic.startswith("ldr") and "[pc" in ins.op_str and "#" in ins.op_str:
            try:
                off = int(ins.op_str.split("#")[-1].rstrip("]"), 16)
                lit = ((ins.address + 4) & ~3) + off - base
                value = struct.unpack_from("<I", img, lit)[0]
                extra = f"  ; ={value:#010x}"
                for b, name in PERIPHERALS.items():
                    if b <= value < b + 0x400:
                        extra += f" ({name}+{value - b:#x})"
            except (ValueError, struct.error):
                pass
        print(f"{ins.address:08x}: {ins.mnemonic:8s} {ins.op_str}{extra}")


if __name__ == "__main__":
    main()

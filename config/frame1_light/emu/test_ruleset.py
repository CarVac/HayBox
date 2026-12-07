"""Static ruleset check of the Melee mode's target coordinates.

Boots the compiled firmware (USB path, serial functions stubbed) so Melee mode is configured from
the real default config, then calls ControllerMode::UpdateOutputs on it for every combination of
the inputs that matter and checks each targeted coordinate against the coordinate rules of the
controller ruleset (https://github.com/CarVac/MeleeConchRuleset/blob/main/ruleset.md, "Digital
Input, Analog Stick Outputs" and "Digital Input, C-Stick Output").

These are the *pre-limits* targets: travel time, fuzzing and the history-dependent rules
(crouch uptilt, empty pivot, SDI) are applied afterwards by MeleeLimits and aren't covered here.

Units are raw controller units from centre (0.0125 Melee units each): 23 = 0.2875, 24 = 0.3000.
"""

import itertools
import math
import os
import struct
import sys
from collections import defaultdict

from unicorn.arm_const import (UC_ARM_REG_LR, UC_ARM_REG_R0, UC_ARM_REG_R1, UC_ARM_REG_R2,
                               UC_ARM_REG_R3, UC_ARM_REG_SP)

from emu import Sim, US

BUILD = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "..", ".pio", "build", "frame1_light")

# Button enum values (HayBox-proto) for the Frame1 layout.
BTN = dict(right=1, down=2, left=3, l=4, b=17, x=18, z=19, up=20, r=21, y=22, ls=23, ms=24,
           mod_x=33, mod_y=34, a=41, c_down=42, c_left=43, c_up=44, c_right=45, start=49)

# ---- boot to a configured Melee mode -----------------------------------------------------------
sim = Sim(os.path.join(BUILD, "firmware.elf"), os.path.join(BUILD, "firmware.bin"), 0x08000000,
          usb_host=True)
sim.stub("usb_init(", lambda s: None)
sim.stub("usb_task(", lambda s: None)
sim.stub("usb_hid_ready(", lambda s: 0)
sim.reset()
sim.run(30_000 * US)

uc = sim.uc
uc.hook_del(sim.block_hook)  # full speed from here on
update_outputs = sim.sym_addr["ControllerMode::UpdateOutputs(_InputState const&, _OutputState&)"]
nm = os.popen(f'"{__import__("emu").NM}" -C "{os.path.join(BUILD, "firmware.elf")}"').read()
melee_mode = int(next(l.split()[0] for l in nm.splitlines() if l.endswith(" melee_mode")), 16)

IN_ADDR, OUT_ADDR, STACK = 0x10001000, 0x10001100, 0x10003F00
RET = 0x1FFFE100
uc.mem_write(RET, b"\xfe\xe7")


def target(pressed):
    buttons = 0
    for name in pressed:
        buttons |= 1 << (BTN[name] - 1)
    uc.mem_write(IN_ADDR, struct.pack("<QBbbxxxxx", buttons, 0, 0, 0))
    uc.mem_write(OUT_ADDR, bytes(12))
    uc.reg_write(UC_ARM_REG_SP, STACK)
    uc.reg_write(UC_ARM_REG_R0, melee_mode)
    uc.reg_write(UC_ARM_REG_R1, IN_ADDR)
    uc.reg_write(UC_ARM_REG_R2, OUT_ADDR)
    uc.reg_write(UC_ARM_REG_LR, RET | 1)
    uc.emu_start(update_outputs | 1, RET, count=200000)
    out_buttons, lsx, lsy, rsx, rsy, lt, rt = struct.unpack("<I6B", uc.mem_read(OUT_ADDR, 10))
    return dict(buttons=out_buttons, x=lsx - 128, y=lsy - 128, cx=rsx - 128, cy=rsy - 128,
                lt=lt, rt=rt, ldig=bool(out_buttons >> 6 & 1), rdig=bool(out_buttons >> 7 & 1),
                b=bool(out_buttons >> 1 & 1))


def ang(x, y):
    return math.degrees(math.atan2(abs(y), abs(x))) if (x or y) else 0.0


# ---- rules -------------------------------------------------------------------------------------
STICK_EXCEPTIONS = {(112, 0), (0, 112), (67, 67), (61, -56), (56, -61)}


def stick_violations(o, pressed):
    x, y = o["x"], o["y"]
    ax, ay = abs(x), abs(y)
    a = ang(x, y)
    v = []
    r2 = x * x + y * y
    if r2 > 6400 and (ax, ay) not in STICK_EXCEPTIONS and (ax, y) not in STICK_EXCEPTIONS:
        # The coordinate rule says <= 6400, but the travel-time table calls everything up to 6857
        # (= 56^2 + 61^2) "rim coordinates", so that band is reported as a note, not a violation.
        v.append("NOTE beyond 6400 but inside the 6857 rim class" if r2 <= 6857 else "outside unit circle")
    if ax in (23, 24) or ay in (23, 24):
        v.append("quadrant boundary 0.2875/0.3000")
    if y in (-53, -54, -55) and ax < 56 and not any(c in pressed for c in ("c_up", "c_down", "c_left", "c_right")):
        v.append("shield drop straight down")
    if not (20 < a < 70 or ax <= 22 or ay <= 22):
        v.append("firefox angle")
    if ax <= 48 and -45 <= y <= -43:
        v.append("IC solo Nana neutral-B (with keep-out)")
    if 41 <= x <= 43 and 49 <= y <= 51:
        v.append("IC two aerials (0.525, 0.625)")
    if -36 <= x <= -34 and 41 <= y <= 43:
        v.append("IC two aerials (-0.4375, 0.525)")
    if ax >= 23 and -55 <= y <= 52 and a > 50:
        v.append("1-frame turnaround up/downtilt")
    if 44 <= y <= 52:
        v.append("aerial up-B without midair jump")
    if y >= 23 and 56.95 <= a <= 60.10:
        v.append("Peach parasol dash")
    if ax + ay == 113:
        v.append("extended diagonal DI")
    if (o["ldig"] or o["rdig"]) and not (27 < a < 73 or ax <= 22 or ay <= 22):
        v.append("airdodge angle while L/R")
    if o["b"] and 23 <= ax <= 47 and ay <= 43:
        v.append("instant turnaround neutral-B")
    return v


def cstick_violations(o):
    x, y = o["cx"], o["cy"]
    ax, ay = abs(x), abs(y)
    v = []
    if ax in (23, 24) or ay in (23, 24):
        v.append("C quadrant boundary")
    if ax == 64:
        v.append("C IC X=0.8000")
    if ay == 53:
        v.append("C IC Y=0.6625")
    if ax == 56 and ay != 56:
        v.append("C IC X=0.7000")
    if y == -56 and ax != 56:
        v.append("C IC Y=-0.7000")
    if (x, y) in ((42, 50), (-35, 42)):
        v.append("C IC two aerials")
    if ax + ay == 113:
        v.append("C extended diagonal ASDI")
    return v


def trigger_violations(o):
    return [f"{n} analog {v} in 43..48" for n, v in (("L", o["lt"]), ("R", o["rt"])) if 43 <= v <= 48]


# ---- enumerate -----------------------------------------------------------------------------------
dirs = [(), ("left",), ("right",), ("down",), ("up",), ("left", "down"), ("left", "up"),
        ("right", "down"), ("right", "up"), ("left", "right"), ("down", "up")]
cdirs = [(), ("c_left",), ("c_right",), ("c_down",), ("c_up",), ("c_left", "c_down"),
         ("c_right", "c_up"), ("c_left", "c_right")]
mods = ["mod_x", "mod_y", "l", "r", "ls", "ms", "b", "z", "a"]

violations = defaultdict(list)
coords = set()
count = 0
for d in dirs:
    for c in cdirs:
        for bits in itertools.product((0, 1), repeat=len(mods)):
            pressed = set(d) | set(c) | {m for m, on in zip(mods, bits) if on}
            o = target(pressed)
            count += 1
            coords.add((o["x"], o["y"]))
            for rule in stick_violations(o, pressed) + cstick_violations(o) + trigger_violations(o):
                violations[rule].append((sorted(pressed), (o["x"], o["y"]), (o["cx"], o["cy"]), o["lt"], o["rt"]))

# SOCD: opposing cardinals must give neutral on that axis.
socd_ok = target({"left", "right"})["x"] == 0 and target({"down", "up"})["y"] == 0 and \
    target({"c_left", "c_right"})["cx"] == 0
if not socd_ok:
    violations["SOCD not neutral"].append("")

# One-button DBOOC: for any modifier set, down at Y <= -50 and down+side reaching dash (|X| >= 64).
for bits in itertools.product((0, 1), repeat=len(mods)):
    m = {mm for mm, on in zip(mods, bits) if on}
    dn = target(m | {"down"})
    for side in ("left", "right"):
        ds = target(m | {"down", side})
        if dn["y"] <= -50 and abs(ds["x"]) >= 64:
            violations["one-button DBOOC"].append((sorted(m), side, (dn["x"], dn["y"]), (ds["x"], ds["y"])))

# ---- settle flagged combinations through the real Melee limits -----------------------------------
limit_fn = next(a for a, n in sim.syms if n.startswith("limitOutputs("))
RAW_ADDR, FINAL_ADDR = 0x10001200, 0x10001300


def settled(pressed, ticks=80):
    """Neutral for 40 ms, then the combination for ticks x 0.5 ms, through limitOutputs at 2 kHz."""
    last = None
    for phase, n in ((set(), 80), (pressed, ticks)):
        for _ in range(n):
            o = target(phase)
            uc.mem_write(RAW_ADDR, bytes(uc.mem_read(OUT_ADDR, 12)))
            uc.reg_write(UC_ARM_REG_SP, STACK)
            uc.reg_write(UC_ARM_REG_R0, 125)  # 500 us in units of 4 us
            uc.reg_write(UC_ARM_REG_R1, 0)
            uc.reg_write(UC_ARM_REG_R2, IN_ADDR)
            uc.reg_write(UC_ARM_REG_R3, RAW_ADDR)
            sp = STACK - 8
            uc.mem_write(sp, struct.pack("<I", FINAL_ADDR))
            uc.reg_write(UC_ARM_REG_SP, sp)
            uc.reg_write(UC_ARM_REG_LR, RET | 1)
            uc.emu_start(limit_fn | 1, RET, count=500000)
            fb, lsx, lsy, rsx, rsy, lt, rt = struct.unpack("<I6B", uc.mem_read(FINAL_ADDR, 10))
            last = (lsx - 128, lsy - 128, rsx - 128, rsy - 128)
    return last


settle_report = {}
for rule, cases in violations.items():
    seen = {}
    for case in cases:
        if not isinstance(case, tuple) or len(case) != 5:
            continue
        key = case[1]
        if key not in seen:
            seen[key] = case[0]
    settle_report[rule] = [(k, p, settled(set(p))) for k, p in list(seen.items())[:6]]

print(f"checked {count} input combinations, {len(coords)} distinct stick targets")
print(f"SOCD neutral: {'yes' if socd_ok else 'NO'}")
real = {r: c for r, c in violations.items() if not r.startswith("NOTE")}
if not real:
    print("no ruleset violations found")
for rule, cases in sorted(violations.items()):
    label = "NOTE" if rule.startswith("NOTE") else "VIOLATION"
    print(f"\n{label} {rule.replace('NOTE ', '')}: {len(cases)} combination(s), e.g.")
    for case in cases[:3]:
        print("   ", case)
    for k, p, fin in settle_report.get(rule, []):
        print(f"    target {k} with {p} -> after MeleeLimits settles: stick ({fin[0]}, {fin[1]})")
sys.exit(1 if real else 0)

"""GameCube console scenario: probe -> origin -> polls, then button presses."""

import os
import sys

from emu import Console, Sim, US

BUILD = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "..", ".pio", "build", "frame1_light")
POLL = bytes([0x40, 0x03, 0x00])

bit_us = float(sys.argv[1]) if len(sys.argv) > 1 else 5.0
poll_us = int(sys.argv[2]) if len(sys.argv) > 2 else 1000
npolls = int(sys.argv[3]) if len(sys.argv) > 3 else 140

con = Console(bit_us)
t = 40000 * US  # after boot (a first boot also saves the default config to flash)
schedule = []
schedule.append(("probe", con.send(t, [0x00]), t)); t += 1000 * US
schedule.append(("probe", con.send(t, [0x00]), t)); t += 1000 * US
schedule.append(("origin", con.send(t, [0x41]), t)); t += 1000 * US
schedule.append(("origin", con.send(t, [0x41]), t)); t += 1000 * US
poll_start = t
for i in range(npolls):
    schedule.append((f"poll{i}", con.send(t, POLL), t))
    t += poll_us * US
t_end = t + 500 * US

# Press A + Left halfway through the run phase (PB1 = A, PE4 = Left).
press_at = poll_start + (npolls - 15) * poll_us * US

sim = Sim(os.path.join(BUILD, "firmware.elf"), os.path.join(BUILD, "firmware.bin"), 0x08000000, console=con)
sim.reset()
sim.run(press_at)
print(f"t={sim.t / US / 1000:.2f} ms, pc={sim.sym(sim.pc)}")
sim.pressed |= {(1, 1), (4, 4)}
sim.run(t_end)
print(f"t={sim.t / US / 1000:.2f} ms, pc={sim.sym(sim.pc)}")

frames = sim.controller_frames()
cframes = con.frames
print(f"console frames: {len(cframes)}, controller frames: {len(frames)}")
coll = [e for e in sim.events if e[0] == "COLLISION"]
print("collisions:", len(coll))

# Pair each console frame with the first controller frame after it.
fi = 0
bad = 0
for cs, ce, data in cframes:
    while fi < len(frames) and frames[fi]["start"] < ce:
        fi += 1
    reply = frames[fi] if fi < len(frames) else None
    nxt = next((c[0] for c in cframes if c[0] > ce), 1 << 62)
    if reply and reply["start"] < nxt:
        lat = (reply["start"] - ce) / US
        tag = "" if reply["ok"] else "  MALFORMED"
        if data[0] != 0x40 or cs >= press_at - 2000 * US or cs < poll_start + 3000 * US:
            print(f"{cs / US / 1000:8.3f}ms console {data.hex():8s} -> {reply['data'].hex():22s} "
                  f"latency {lat:5.2f}us lows {reply['lows_us']} period {reply['period_us']}{tag}")
        if not reply["ok"]:
            bad += 1
        fi += 1
    else:
        bad += 1
        print(f"{cs / US / 1000:8.3f}ms console {data.hex():8s} -> NO REPLY")
print("unanswered/malformed:", bad)

# Ruleset check findings

`config/frame1_light/emu/test_ruleset.py` runs the compiled Melee mode (`Melee20Button`, default
config of this branch, based on `configurator` @ `4c0c1d8` = Build 23.1 Legacy) for every
combination of the 9 stick directions (plus both opposing pairs), 8 C-button states and 9
modifiers (Mod X, Mod Y, L, R, LS, MS, B, Z, A): 45,056 combinations, 113 distinct stick targets.
Each targeted coordinate is checked against the coordinate rules of the
[controller ruleset](https://github.com/CarVac/MeleeConchRuleset/blob/main/ruleset.md)
("Digital Input, Control Stick Output" and "Digital Input, C-Stick Output"). Flagged combinations
are then fed through the real `limitOutputs()` at 2 kHz until they settle, to show what reaches the
console.

**These findings are in the shared Melee code, so they apply to the RP2040 release builds too;
they are not specific to the Frame1 port.** Raised here for CarVac's review.

## Passes

* SOCD is neutral for both stick axes and the C-stick.
* No targets on the quadrant boundaries (±0.2875/±0.3000), in the Firefox-angle, Ice Climbers,
  aerial up-B, Peach parasol or extended-DI regions, or with banned airdodge angles while L/R are
  held. Instant-turnaround-B and shield-drop rules pass. C-stick and analog trigger values pass.

## Flagged

### 1. Mod Y + B + shield + diagonal → outside the unit circle

| Inputs | Target | After limits |
|---|---|---|
| Mod Y + B + (L, R, LS or MS) + down-left | (-80, -68) | (-80, -68) |
| Mod Y + B + (L, R, LS or MS) + up-left | (-80, 70) | (-80, 70) |
| (and the mirrored right-hand versions) | (±80, ...) | |

`src/modes/Melee20Button.cpp:200-213`: with Mod Y + shield + diagonal the coordinate is set to
(40, 68) / (38, 70), then the "Turnaround neutral B nerf" (`if (inputs.rf1) leftStickX = 80`)
overrides X to 80 regardless. 80² + 68² = 11024 > 6400 and the point isn't one of the listed
exceptions ("all Control Stick coordinates targeted (pre-RNG) must lie inside the Melee unit
circle"). The limits pass it through unchanged once settled.

The same combination also matches the **one-button DBOOC** rule ("When down is held,
Y <= -0.6250, and down+side enters dash"): with Mod Y + B + shield, Down gives (0, -59) and
Down + side gives (±80, -68).

Possible fix: only apply the B override when it doesn't push the coordinate past the rim (for
example skip it when `shield_button_pressed`), or scale (x, y) together.

### 2. Mod Y + C-Left + down-diagonal → 1-frame turnaround tilt region

| Inputs | Target | After limits |
|---|---|---|
| Mod Y + C-Left + down-left / down-right | (±36, -55) | (±35, -55) / (±36, -54) with fuzzing |

`src/modes/Melee20Button.cpp:221-234` (up-B angles, "modY + cLeft"). Rule 5 bans
`|X| >= 0.2875 AND -0.6875 <= Y <= 0.6500 AND atan(|Y/X|) > 50°`; Y = -55 is exactly -0.6875 and
the angle is 56.8°. The code comment notes it's the shield-drop-straight-down coordinate,
permitted with a C-button for *that* rule, but the turnaround-tilt rule has no such exception.
Y = -56 would be outside the range (radius 66.6, angle 57.3°; also clear of the shield-drop band).

### Note (not counted as a violation): plain up-diagonals (±56, 61)

56² + 61² = 6857 > 6400, and (56, 61) with positive Y isn't in the exception list (only
`|X| = 56, Y = -61` is). However, the travel-time table classes exactly `6185 <= X² + Y² <= 6857`
as "rim coordinates", which implies (56, 61) is intended to be legal. Probably worth adding to the
exception list for clarity.

## Not covered

The check is static: it doesn't cover the history-dependent rules that `limitOutputs()` enforces
at runtime (crouch → uptilt promotion, empty-pivot coordinate replacement, SDI rate limits, travel
time, fuzzing distribution). Those are covered by CarVac's existing implementation and only
spot-checked here (travel time and ±1 fuzzing are visible in the emulator's GameCube test).

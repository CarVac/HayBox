# Debugging history

Problems hit while bringing HayBox up on the Frame1 (on a Light), with the diagnosis and fix for each.
Most of these will bite anyone porting other firmware to this board.

## 1. Every build "crashed" immediately (earlier Arduino/STM32duino attempt)

**Symptom:** even a minimal GPIO toggle firmware appeared to hang or reboot-loop after flashing.

**Causes (several at once):**

* **Wrong clock source.** The `disco_f303vc` STM32duino board configures *HSE bypass* (external
  clock from an ST-Link). The Frame1 has an 8 MHz *crystal*, so HSE never became ready and the
  HAL's `Error_Handler` spun forever. Switching to HSI booted, but HSI can't produce an accurate
  48 MHz USB clock. **Fix:** HSE on (not bypass), PLL x9, USB = PLL/1.5, exactly what the stock
  firmware's `SystemClock_Config` does.
* **USB is gated by board circuitry.** USB D+/D- go through an analog switch that also carries the
  GameCube data line (PC9/PC11), and the D+ pull-up is switched (PC14). Firmware that doesn't
  drive these never enumerates. **Fix:** replicate the stock power-on sequence; see
  [hardware.md](hardware.md).
* **Variant mismatch.** The board is an F303**VE** (512 KB/64 KB), not the F303VC (256 KB/40 KB)
  the Discovery board definition describes.

## 2. Stock firmware isn't at the start of flash

The stock image's vector table is at `0x08020000`; a 128 KB Frame1 bootloader sits in front of it
and handles the hold-Up-for-DFU entry. The official updater only rewrites the app area. The
first builds of this port were linked at `0x08000000`, replacing that bootloader. The port now
keeps the same split: HayBox at `0x08020000`, behind either the factory bootloader or HayBox's
own boot stub (see [firmware.md](firmware.md)).

## 3. Flash verify failed after a "successful" download

**Symptom:** `Error: Data mismatch found at address 0x08000002 (byte = 0x00 instead of 0x01)`,
and a 28 KB download "completed" in 0.18 s.

**Cause:** the STM32CubeProgrammer CLI v2.4.0 bundled with the Frame1 updater doesn't erase before
`-d` on this device. Flash bits can only be programmed 1→0, so the result was old AND new data.

**Fix:** explicit page erase first (`-e [0 31]`), see [flashing.md](flashing.md).

## 4. Hold-Start didn't enter DFU ("Device Descriptor Request Failed")

**Cause:** the firmware's jump into the ROM bootloader happened from `Reset_Handler`, which runs
with interrupts disabled and VTOR pointing at the firmware's vector table. The ROM's USB DFU is
interrupt driven and assumes reset state, so it enumerated but never answered.

**Fix:** set VTOR = 0 and enable interrupts immediately before the jump (all NVIC lines are still
disabled at that point). The emulator test now checks both.

## 5. Missed console polls (Build 23 port)

**Symptom (emulator):** after the sample scheduler left its detection phase, the firmware missed
polls, which also sent it back into un-limited detection mode.

**Cause:** the RP2040 receives the poll in PIO hardware, so a sample finishing slightly after the
poll starts costs nothing. A bit-banged receiver has to be listening when the poll begins.

**Fix (Build 23 port):** anchor the sample schedule to the last poll's arrival. **Build 23.1
port:** moot, since the console is answered from the pin interrupt and sampling runs independently
at 2 kHz.

## 6. First-bit decode with interrupt latency

**Symptom (emulator):** occasional misread first bit with 4 µs console bits.

**Cause:** the first bit's sample time was computed from an *estimated* edge time. The emulator's
interrupt latency (it can only interrupt between basic blocks) exceeded the estimate; real latency
is ~0.2 µs, but a short interrupts-off window could add some.

**Fix:** decode the first bit by how long the line stays low after the interrupt fires (robust to
~1.75 µs of delay).

## 7. A, Up and the C-buttons "didn't work"

The right-thumb cluster's connector only makes contact with the case screwed shut. Not a firmware
problem.

## 8. Select/Home and Start pin confusion

The original multimeter notes had Start on PD1 and no Select/Home. The stock firmware configures
22 pulled-up inputs; PD1 isn't one of them, PD2 is (Start, confirmed). The other two, PB12/PB13,
turned out to be **configuration straps**, not buttons: the stock scan XORs every button with them
(both low = active-high switches).

## 9. Web updater on real hardware

The WebUSB DfuSe flasher (`configurator/js/dfu.js`) passed its tests against a simulated ROM
bootloader but hit two differences on hardware:

* **DNLOAD stalls after an UPLOAD.** After reading flash, the ROM is in `dfuUPLOAD_IDLE` and stalls
  every DNLOAD (including "set address") until an ABORT returns it to `dfuIDLE`. The simulator
  allowed it. **Fix:** every read ends with ABORT; the simulator now stalls like the ROM.
* **Chrome on Windows leaves `interfaceName` empty.** The flasher found the flash alternate
  setting by its name (`@Internal Flash /0x08000000/256*0002Kg`), which Node's `usb` package fills
  in but Chrome on Windows doesn't. **Fix:** read the configuration and string descriptors directly
  when the name is missing (as webdfu does).

## 10. Smaller things

* `min`/`max` helpers returning `decltype(a < b ? a : b)` returned a reference to a by-value
  parameter (dangling). GCC's `-Wdangling-pointer` caught it; they now return by value.
* `stm32f303xe.h` `#define`s `USBWakeUp_IRQn`/`USBWakeUp_IRQHandler` to the *remapped* vector, so
  the non-remapped wakeup vector (42) needs its own name in the vector table.
* The first boot saves the default config to flash (~50 ms on hardware), which delays console
  detection once; consoles keep re-probing, so it's harmless.

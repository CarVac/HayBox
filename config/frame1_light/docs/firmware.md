# Firmware architecture (STM32F303 port)

How the HayBox port for the Frame1 Light is put together, for anyone changing it. Platform code is
in `HAL/stm32f3` (generic STM32F303), board-specific code in `config/frame1_light`.

## Layout

```
HAL/stm32f3/
  src/startup.c              reset handler, vector table
  src/board.cpp              clocks, TIM2/DWT timebase, ROM DFU jump, C runtime glue
  src/gpio.cpp               pin config (pins encoded as port*16 + n, PA(n)..PF(n) macros)
  src/joybus_gc.cpp          GameCube protocol, interrupt driven
  src/usb.cpp                TinyUSB glue: D+ pull-up hook, IRQ handlers, HID/CDC helpers
  src/usb_descriptors.cpp    HID (gamepad + keyboard) and CDC (configurator) descriptors
  src/flash.cpp              internal flash erase/program
  src/core/Persistence.cpp   config storage
  src/core/KeyboardMode.cpp  keyboard modes on the HID keyboard report
  src/comms/*.cpp            backends (GameCube, DInput, configurator), backend_init, console detection
  ld/                        linker scripts (common.ld + stm32f303xe.ld)
  tinyusb/                   TinyUSB 0.17.0 (vendored, MIT)
  include/cmsis/             CMSIS core + ST device headers (vendored)
config/frame1_light/
  config.cpp                 button map, straps, main loop
  board.cpp, frame1_board.hpp  board hooks: line switch, USB pull-up, parked outputs
  frame1_bootloader_app.ld   linker script for the 0x08020000 app slot
  emu/                       emulator test harness
```

No Arduino or STM32Cube framework is used: the build is bare metal, with PlatformIO's
`ststm32` platform providing the toolchain (GCC 12; CMSIS 6 headers need a newer GCC than the
platform default 7.2.1, hence the pinned `platform_packages`).

## Startup

The image may be entered from the factory Frame1 bootloader, the ROM bootloader's "go" command,
or a clean reset, so `Reset_Handler` assumes nothing: it reloads MSP, points VTOR at its own
table, disables and clears every NVIC interrupt, stops SysTick, then copies `.data` and clears
`.bss`. Clock setup first drops to HSI and stops the PLL in case a bootloader left it running.

## Timing model: one core instead of two

The RP2040 build of this branch reads buttons and runs `LimitOutputs()` (the Melee nerfs: travel
time, coordinate fuzzing, SDI and pivot limits) at exactly 2 kHz on its second core, while core 0
talks to the console.

The F303 has one core, so:

* **Console:** every joybus command is handled inside the PD3 falling-edge interrupt (EXTI3,
  highest priority), like the stock Frame1 firmware. A poll plus reply takes ~400 µs.
* **Main loop:** runs the 2 kHz scan on a fixed 500 µs grid (`config/frame1_light/config.cpp`),
  always passing the same 500 µs interval to `LimitOutputs()`. A tick delayed by a console
  transaction catches up on the grid rather than drifting.
* **Hand-off:** the main loop publishes each new report with `GamecubeConsole::SetReport()`, which
  copies 8 bytes with interrupts briefly disabled; the interrupt always sends the latest complete
  report.

USB works the same way: `SendReport()` never blocks. It services TinyUSB and sends a report when
the endpoint is free (1 kHz).

## Joybus

`HAL/stm32f3/src/joybus_gc.cpp`. The pin is an open-drain output with the pull-up on: writing 1
releases it to the console's pull-up, and IDR still reads the true line level. Timing uses the DWT
cycle counter (72 cycles/µs), and the bit loops run from SRAM (`.ramfunc`) so flash wait states
can't add jitter.

* Console → controller bits are ~5 µs (4 µs on some consoles), read 2 µs after each falling edge.
* The **first** bit of a command is decoded by pulse width instead: by the time the interrupt runs
  the edge has already passed by an unknown amount (interrupt latency, or a short interrupts-off
  window), so "still low more than 1.25 µs after waking" = 0. This tolerates up to ~1.75 µs of
  wake-up delay.
* Replies (4 µs bits, 1 µs low = 1, 3 µs low = 0, then a 1 µs stop bit) start 2 µs after the
  console's stop bit.
* Probe/reset → `09 00 03`; origin/recalibrate → neutral origin; poll → 8-byte report in mode 3
  (the poll's reading-mode byte is ignored, as in joybus-pio).

## USB

TinyUSB's `stm32_fsdev` driver, with the USB interrupts remapped (`SYSCFG_CFGR1.USB_IT_RMP`) like
the stock firmware. The F303 has no internal D+ pull-up, so TinyUSB's `dcd_connect()` is provided
by the platform and calls the board's `board_usb_pullup()` hook. `usb_init()` waits 1 s between
initialising the stack and connecting.

Two personalities, chosen at boot:

* **HID** (DInput backend): one interface, report 1 = gamepad (TUGamepad layout, so the HayBox
  Dolphin profile works), report 2 = 6KRO keyboard for keyboard modes.
* **CDC** (configurator backend): a serial port.

XInput and Switch backends aren't implemented yet and fall back to DInput.

## Console detection and backends

`HAL/stm32f3/src/comms/backend_init.cpp` follows the RP2040 version except that console detection
runs *before* the USB backend is created: on the Frame1 the joybus pin and USB share a data line,
and bringing USB up first would take the line away from the console. Detection returns
`COMMS_BACKEND_XINPUT` for "USB host", the same convention as the RP2040 code.

## Config storage

`HAL/stm32f3/src/core/Persistence.cpp`. The last 32 KB of flash (`0x08078000`, reserved by the
linker scripts) hold a 12-byte header (`magic "HBCF"`, size, CRC32) followed by the
Protobuf-encoded `Config`. The header is written last, so an interrupted save leaves an invalid
header that is ignored (defaults are used). Unchanged configs aren't rewritten. The first boot
writes the defaults, which adds ~50 ms once.

## Configurator protocol

`HAL/stm32f3/src/comms/ConfiguratorBackend.cpp`: COBS-framed packets over the CDC serial port,
each a `Command` byte plus optional Protobuf payload (HayBox-proto `config.proto`). Same commands
and validation as the RP2040 version: get device info, get config, set config (validated, then
saved), reboot to firmware, reboot to bootloader. Packets are buffered whole in a 12 KB buffer.

## Rebooting into the ROM bootloader

`reboot_to_dfu()` stores a magic value in CCM RAM (which neither our startup code nor the Frame1
bootloader touches) and resets. Early in `Reset_Handler`, before RAM is initialised, the magic is
checked; if present, the core is put back into reset-default state and jumps into system memory
at `0x1FFFD800`:

* RCC back to HSI with the PLL and HSE off, peripherals reset;
* system memory mapped at `0x00000000` (`SYSCFG_CFGR1.MEM_MODE = 01`);
* **VTOR = 0 and interrupts enabled.** The ROM bootloader's USB DFU is interrupt driven and never
  sets VTOR or PRIMASK itself. Jumping with interrupts still disabled (as `Reset_Handler` leaves
  them) gives "Device Descriptor Request Failed" on the host.

## Testing

`config/frame1_light/emu/` runs the compiled firmware on the Unicorn CPU emulator with simulated
peripherals: a GameCube console driving PD3, USB bring-up, DFU entry, the configurator protocol
(real packets, emulated flash controller), and a static ruleset check of the Melee mode. See its
README.

# Frame1 firmware emulation tests

Runs the compiled Frame1 firmware on the Unicorn CPU emulator with simulated STM32F303
peripherals and a GameCube console on PD3. It loads the app at `0x08020000` and the boot stub
at `0x08000000` and boots through the stub, like the hardware. Build both first
(`pio run -e frame1_light -e frame1_light_bootloader`), then:

```
pip install unicorn
python test_gc.py [console_bit_us] [poll_interval_us] [polls]   # e.g. 4.0 8000 125
python test_usb.py [x]                                          # USB bring-up (x = adapter mode)
python test_dfu.py                                              # boot stub: app / Start / flag / no app -> ROM DFU
python test_configurator.py                                     # configurator protocol + flash
python test_ruleset.py                                          # Melee targets vs ruleset
```

`test_configurator.py` also needs `pip install cobs protobuf grpcio-tools` and the Python
bindings for the config proto:

```
python -m grpc_tools.protoc -I ../../../.pio/libdeps/frame1_light/HayBox-proto --python_out=. config.proto
```

Expected: every console command answered, no collisions.

`test_ruleset.py` calls the compiled Melee mode for every combination of directions, C-buttons
and modifiers and checks each targeted stick coordinate against the coordinate rules of
https://github.com/CarVac/MeleeConchRuleset/blob/main/ruleset.md. Flagged combinations are then
run through the real `limitOutputs` at 2 kHz to show what actually reaches the console. It
exercises the shared Melee code, so findings apply to every HayBox platform, not just this one.

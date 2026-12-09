#include "comms/backend_init.hpp"
#include "config_defaults.hpp"
#include "core/CommunicationBackend.hpp"
#include "core/KeyboardMode.hpp"
#include "core/Persistence.hpp"
#include "core/mode_selection.hpp"
#include "core/pinout.hpp"
#include "core/state.hpp"
#include "frame1_board.hpp"
#include "gpio.hpp"
#include "input/GpioButtonInput.hpp"
#include "input/debounce.hpp"
#include "util/state_util.hpp"
#include "reboot.hpp"
#include "stdlib.hpp"

#include <config.pb.h>

/* Frame1 Light and Heavy (STM32F303VET6). Button pins were traced with a multimeter on a Light V2
 * and match the stock firmware's button scan; the Heavy uses the same pins (its optical switches
 * are active high, see the polarity straps in frame1_board.hpp). No Select/Home buttons. */

Config config = default_config;

GpioButtonMapping button_mappings[] = {
    { BTN_LF1, PE(2)  }, // Right
    { BTN_LF2, PE(3)  }, // Down
    { BTN_LF3, PE(4)  }, // Left
    { BTN_LF4, PE(5)  }, // L

    { BTN_LT1, PC(4)  }, // Mod X
    { BTN_LT2, PC(5)  }, // Mod Y

    { BTN_MB1, PD(2)  }, // Start

    { BTN_RT1, PB(1)  }, // A
    { BTN_RT2, PB(0)  }, // C-Down
    { BTN_RT3, PB(2)  }, // C-Left
    { BTN_RT4, PE(8)  }, // C-Up
    { BTN_RT5, PE(7)  }, // C-Right

    { BTN_RF1, PE(15) }, // B
    { BTN_RF2, PE(13) }, // X
    { BTN_RF3, PE(11) }, // Z
    { BTN_RF4, PE(9)  }, // Up

    { BTN_RF5, PB(10) }, // R
    { BTN_RF6, PE(14) }, // Y
    { BTN_RF7, PE(12) }, // Lightshield
    { BTN_RF8, PE(10) }, // Midshield
};
const size_t button_count = sizeof(button_mappings) / sizeof(GpioButtonMapping);

/* PB12/PB13 (PIN_STRAP_A/B) are board configuration straps, not buttons. The stock firmware reads them before
 * every scan: if both are low the switches are active-high, otherwise active-low (the usual
 * case). Otherwise this behaves exactly like DebouncedGpioButtonInput. */
class Frame1ButtonInput : public InputSource {
  public:
    Frame1ButtonInput(const GpioButtonMapping *mappings, size_t count, uint32_t debounce_ms = 5)
        : _mappings(mappings), _count(count), _debounce_ms(debounce_ms) {
        for (size_t i = 0; i < _count; i++) {
            gpio::init_pin(_mappings[i].pin, gpio::GpioMode::GPIO_INPUT_PULLUP);
        }
        gpio::init_pin(PIN_STRAP_A, gpio::GpioMode::GPIO_INPUT_PULLUP);
        gpio::init_pin(PIN_STRAP_B, gpio::GpioMode::GPIO_INPUT_PULLUP);
        delay_us(10);
        _active_high = !gpio::read_digital(PIN_STRAP_A) && !gpio::read_digital(PIN_STRAP_B);
    }

    InputScanSpeed ScanSpeed() {
        return InputScanSpeed::FAST;
    }

    void UpdateInputs(InputState &inputs) {
        for (size_t i = 0; i < _count; i++) {
            bool pressed = gpio::read_digital(_mappings[i].pin) == _active_high;
            if (update_debounce_state(_debounce[i], pressed, _debounce_ms)) {
                set_button(inputs.buttons, _mappings[i].button, pressed);
            }
        }
    }

  private:
    const GpioButtonMapping *_mappings;
    size_t _count;
    uint32_t _debounce_ms;
    bool _active_high;
    DebounceState _debounce[sizeof(button_mappings) / sizeof(GpioButtonMapping)];
};

static Frame1ButtonInput *gpio_input = nullptr;

const Pinout pinout = {
    .joybus_data = PIN_JOYBUS,
    .nes_data = 0,
    .nes_clock = 0,
    .nes_latch = 0,
    .mux = -1,
    .nunchuk_detect = -1,
    .nunchuk_sda = -1,
    .nunchuk_scl = -1,
};

CommunicationBackend **backends = nullptr;
size_t backend_count;
KeyboardMode *current_kb_mode = nullptr;

void setup() {
    static InputState inputs;

    // Create GPIO input source and use it to read button states for checking button holds.
    gpio_input = new Frame1ButtonInput(button_mappings, button_count);
    gpio_input->UpdateInputs(inputs);

    // Check bootloader button hold as early as possible for safety.
    if (inputs.mb1) {
        reboot_bootloader();
    }

    // Attempt to load config, or write default config to flash if failed to load config.
    if (!persistence.LoadConfig(config)) {
        persistence.SaveConfig(config);
    }

    // Buttons are read directly by the main loop below, like the RP2040 build's second core.
    static InputSource *input_sources[] = {};
    size_t input_source_count = 0;

    backend_count =
        initialize_backends(backends, inputs, input_sources, input_source_count, config, pinout);

    setup_mode_activation_bindings(config.game_mode_configs, config.game_mode_configs_count);
}

/* The RP2040 build splits work over two cores: core 0 talks to the console/USB, core 1 reads the
 * buttons and, in Melee mode, runs the outputs through the Melee limits at exactly 2 kHz. Here
 * the console is served from the joybus pin interrupt, so one loop does both: the 2 kHz tick
 * stays on a fixed 500 us grid (catching up after a console transaction delays it) and every
 * tick passes the same 500 us interval to LimitOutputs(). */
static constexpr uint32_t limit_interval_us = 500;
static constexpr uint32_t limit_quarter_interval = limit_interval_us / 4; // units of 4 us

void loop() {
    static uint32_t next_tick = micros();

    select_mode(backends, backend_count, config);

    bool melee = false;
    for (size_t i = 0; i < backend_count; i++) {
        if (backends[i]->isMelee()) {
            melee = true;
        }
    }

    if (!melee) {
        gpio_input->UpdateInputs(backends[0]->GetInputs());
        next_tick = micros();
    } else if ((int32_t)(micros() - next_tick) >= 0) {
        next_tick += limit_interval_us;
        // If we fell far behind (e.g. a long USB stall), resync instead of bursting.
        if ((int32_t)(micros() - next_tick) > (int32_t)(4 * limit_interval_us)) {
            next_tick = micros() + limit_interval_us;
        }
        gpio_input->UpdateInputs(backends[0]->GetInputs());
        for (size_t i = 0; i < backend_count; i++) {
            backends[i]->ScanInputs();
            backends[i]->UpdateOutputs();
            backends[i]->LimitOutputs(limit_quarter_interval);
        }
    }

    for (size_t i = 0; i < backend_count; i++) {
        backends[i]->SendReport();
    }

    if (current_kb_mode != nullptr) {
        current_kb_mode->SendReport(backends[0]->GetInputs());
    }
}

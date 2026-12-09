#include "comms/console_detection.hpp"

#include "core/pinout.hpp"
#include "gpio.hpp"
#include "joybus_gc.hpp"

#include <config.pb.h>

/* The Frame1's joybus pin shares a USB-C data line with the USB PHY through an analog switch. At
 * power-on the switch is in the console position and the line level tells the two apart: a USB
 * host's 15k pull-downs hold it low, a console idles it high and sends probe commands.
 *
 * Returns COMMS_BACKEND_XINPUT for "USB host", the same convention as HAL/pico. */
CommunicationBackendId detect_console(const Pinout &pinout) {
    const uint pin = pinout.joybus_data;
    board_select_gamecube_line();
    gpio::init_pin(pin, gpio::GpioMode::GPIO_INPUT_PULLUP);
    delay_us(100);

    // Give up after 1 s and assume USB, so an unexpected line state can never leave the
    // controller dead.
    uint32_t start = micros();
    while (micros() - start < 1000000) {
        // Held low for 1 ms: USB host. Joybus bits are at most ~4 us low.
        uint32_t low_since = micros();
        bool held_low = true;
        while (micros() - low_since < 1000) {
            if (gpio::read_digital(pin)) {
                held_low = false;
                break;
            }
        }
        if (held_low) {
            return COMMS_BACKEND_XINPUT;
        }

        GamecubeConsole probe(pin);
        bool found = probe.Detect();
        gpio::init_pin(pin, gpio::GpioMode::GPIO_INPUT_PULLUP);
        if (found) {
            return COMMS_BACKEND_GAMECUBE;
        }
    }
    return COMMS_BACKEND_XINPUT;
}

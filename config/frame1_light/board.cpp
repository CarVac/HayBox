/* Board hooks for the Frame1 Light (see board.hpp in HAL/stm32f3). */

#include "frame1_board.hpp"
#include "gpio.hpp"

extern "C" void board_gpio_init(void) {
    RCC->AHBENR |= RCC_AHBENR_GPIOAEN | RCC_AHBENR_GPIOBEN | RCC_AHBENR_GPIOCEN |
                   RCC_AHBENR_GPIODEN | RCC_AHBENR_GPIOEEN | RCC_AHBENR_GPIOFEN;

    // Match the stock firmware's power-on output state. PA0-7, PC0-3, PC13 and PF2/9/10 are
    // open-drain outputs the stock firmware only drives in its passthrough mode; parking them
    // released (high) is what it does at boot.
    for (int i = 0; i < 8; i++) {
        gpio::init_open_drain(PA(i), true);
    }
    for (int i = 0; i < 4; i++) {
        gpio::init_open_drain(PC(i), true);
    }
    gpio::init_open_drain(PC(13), true);
    gpio::init_open_drain(PF(2), true);
    gpio::init_open_drain(PF(9), true);
    gpio::init_open_drain(PF(10), true);

    // EEPROM write protect (24C64 on I2C1 PB8/PB9) held released, as stock does.
    gpio::init_open_drain(PIN_EEPROM_WP, true);

    gpio::write_digital(PIN_AUX_PC10, false);
    gpio::init_pin(PIN_AUX_PC10, gpio::GpioMode::GPIO_OUTPUT);
    gpio::write_digital(PIN_USB_PULLUP, false);
    gpio::init_pin(PIN_USB_PULLUP, gpio::GpioMode::GPIO_OUTPUT);
    gpio::init_open_drain(PIN_LINE_SEL_USB, false);
    gpio::write_digital(PIN_LINE_SEL_GC, true);
    gpio::init_pin(PIN_LINE_SEL_GC, gpio::GpioMode::GPIO_OUTPUT);

    gpio::init_pin(PIN_JOYBUS, gpio::GpioMode::GPIO_INPUT_PULLUP);
}

extern "C" void board_select_gamecube_line(void) {
    gpio::write_digital(PIN_LINE_SEL_USB, false);
    gpio::write_digital(PIN_LINE_SEL_GC, true);
}

extern "C" void board_select_usb_line(void) {
    gpio::write_digital(PIN_LINE_SEL_GC, false);
    gpio::write_digital(PIN_LINE_SEL_USB, true);
}

extern "C" void board_usb_pullup(bool enable) {
    gpio::write_digital(PIN_USB_PULLUP, enable);
}

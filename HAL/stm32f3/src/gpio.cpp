#include "gpio.hpp"

namespace gpio {
    void init_pin(uint pin, GpioMode mode) {
        GPIO_TypeDef *port = port_of(pin);
        uint n = pin & 0xF;
        uint32_t moder = 0, pupdr = 0;
        switch (mode) {
            case GpioMode::GPIO_OUTPUT:
                moder = 1;
                break;
            case GpioMode::GPIO_INPUT:
                break;
            case GpioMode::GPIO_INPUT_PULLUP:
                pupdr = 1;
                break;
            case GpioMode::GPIO_INPUT_PULLDOWN:
                pupdr = 2;
                break;
        }
        port->OTYPER &= ~(1u << n);
        port->PUPDR = (port->PUPDR & ~(3u << (n * 2))) | (pupdr << (n * 2));
        port->MODER = (port->MODER & ~(3u << (n * 2))) | (moder << (n * 2));
    }

    void init_open_drain(uint pin, bool initial_high) {
        GPIO_TypeDef *port = port_of(pin);
        uint n = pin & 0xF;
        write_digital(pin, initial_high);
        port->OTYPER |= (1u << n);
        port->PUPDR &= ~(3u << (n * 2));
        port->MODER = (port->MODER & ~(3u << (n * 2))) | (1u << (n * 2));
    }
}

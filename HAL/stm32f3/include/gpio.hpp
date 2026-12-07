#ifndef _GPIO_HPP
#define _GPIO_HPP

#include "stdlib.hpp"

#include <stm32f3xx.h>

namespace gpio {
    enum class GpioMode {
        GPIO_OUTPUT,
        GPIO_INPUT,
        GPIO_INPUT_PULLUP,
        GPIO_INPUT_PULLDOWN,
    };

    inline GPIO_TypeDef *port_of(uint pin) {
        return (GPIO_TypeDef *)(GPIOA_BASE + (pin >> 4) * 0x400);
    }

    void init_pin(uint pin, GpioMode mode);
    void init_open_drain(uint pin, bool initial_high);

    inline bool read_digital(uint pin) {
        return port_of(pin)->IDR & (1u << (pin & 0xF));
    }

    inline void write_digital(uint pin, bool value) {
        port_of(pin)->BSRR = value ? (1u << (pin & 0xF)) : (1u << ((pin & 0xF) + 16));
    }
}

#endif

#include "reboot.hpp"

#include "stdlib.hpp"

#include <stm32f3xx.h>

void reboot_firmware() {
    __disable_irq();
    board_usb_pullup(false);
    NVIC_SystemReset();
}

void reboot_bootloader() {
    reboot_to_dfu();
}

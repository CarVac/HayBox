#ifndef _HAL_BOARD_HPP
#define _HAL_BOARD_HPP

#include <stdbool.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* Pins are encoded as port * 16 + pin number, so PE5 = 4 * 16 + 5. */
#define PIN(port, n) (((port) - 'A') * 16 + (n))

#define PA(n) PIN('A', n)
#define PB(n) PIN('B', n)
#define PC(n) PIN('C', n)
#define PD(n) PIN('D', n)
#define PE(n) PIN('E', n)
#define PF(n) PIN('F', n)

extern uint32_t g_cpu_hz;
extern bool g_hse_ok;

/* Brings up clocks (8 MHz HSE x9 = 72 MHz, USB 48 MHz; falls back to 64 MHz from HSI if the
 * crystal doesn't start), the microsecond timebase, the DWT cycle counter, and then calls
 * board_gpio_init(). Called from main() before setup(). */
void board_init(void);

uint32_t micros(void);
uint32_t millis(void);
void delay_us(uint32_t us);
void delay(uint32_t ms);

static inline uint32_t cycles(void) {
    return *(volatile uint32_t *)0xE0001004; /* DWT->CYCCNT */
}

/* Board-specific hooks, implemented by the device config (e.g. config/frame1_light/board.cpp). */

/* Puts every board-specific pin in its power-on state. */
void board_gpio_init(void);
/* Routes a joybus data line shared with USB (if any) to the console or to the USB PHY. */
void board_select_gamecube_line(void);
void board_select_usb_line(void);
/* The F303 has no internal D+ pull-up; boards switch an external one. */
void board_usb_pullup(bool enable);

/* Resets into the STM32 system-memory (ROM) DFU bootloader. Never returns. */
void reboot_to_dfu(void) __attribute__((noreturn));

#ifdef __cplusplus
}
#endif

#endif

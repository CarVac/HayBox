#ifndef _FRAME1_BOARD_HPP
#define _FRAME1_BOARD_HPP

#include "board.hpp"

/* Frame1 board wiring, traced on a Light V2 (FRA-95-500011-000, LIGHT REV R10); the Heavy is the
 * same apart from the switch polarity. See docs/hardware.md for how each of these was determined.
 *
 * The joybus data line shares a USB-C data line with the USB PHY through an analog switch:
 *   console position (power-on default): PC9 = 1, PC11 = 0
 *   USB position:                        PC9 = 0, PC11 = 1, then PC14 = 1 to connect */
#define PIN_JOYBUS        PD(3)
#define PIN_LINE_SEL_GC   PC(9)
#define PIN_LINE_SEL_USB  PC(11)
#define PIN_USB_PULLUP    PC(14)
#define PIN_AUX_PC10      PC(10)
#define PIN_EEPROM_WP     PB(7)

/* Board configuration straps read by the stock firmware: both low = active-high switches. */
#define PIN_STRAP_A       PB(12)
#define PIN_STRAP_B       PB(13)

#endif

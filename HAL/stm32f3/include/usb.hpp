#ifndef _HAL_USB_HPP
#define _HAL_USB_HPP

#include "stdlib.hpp"

/* Two USB personalities, chosen at boot:
 *
 * HID: one HID interface carrying two reports, like HayBox's TUCompositeHID on the RP2040:
 *   report 1: gamepad (same layout as TUGamepad, so dolphin/HayBox_DInput.ini applies)
 *   report 2: 6-key keyboard (for keyboard modes)
 *
 * CDC: a USB serial port for the configurator protocol. */
enum class UsbMode {
    HID,
    CDC,
};

static constexpr uint8_t USB_REPORT_ID_GAMEPAD = 1;
static constexpr uint8_t USB_REPORT_ID_KEYBOARD = 2;

/* Switches the shared data line to the USB PHY, initialises TinyUSB and connects the D+ pull-up.
 * Returns once the host has configured the device. */
void usb_init(UsbMode mode);

UsbMode usb_mode();

/* Services the USB stack. Must be called regularly. */
void usb_task();

/* True when the HID IN endpoint can take another report. */
bool usb_hid_ready();

bool usb_send_report(uint8_t report_id, const void *report, uint16_t len);

/* Serial port (CDC mode). */
size_t usb_cdc_available();
int usb_cdc_read();
size_t usb_cdc_write(const uint8_t *data, size_t len);
void usb_cdc_flush();

#endif

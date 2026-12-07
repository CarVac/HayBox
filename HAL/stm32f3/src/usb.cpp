#include "usb.hpp"

#include "board.hpp"

#include <stm32f3xx.h>
#include <tusb.h>

static bool s_started = false;
static UsbMode s_mode = UsbMode::HID;

UsbMode usb_mode() {
    return s_mode;
}

/* ---- Board hooks for TinyUSB's fsdev driver (the F303 has no internal D+ pull-up) ---------- */

extern "C" void dcd_connect(uint8_t rhport) {
    (void)rhport;
    // dcd_init() calls this as part of tusb_init(); hold off until usb_init() has waited.
    if (s_started) {
        board_usb_pullup(true);
    }
}

extern "C" void dcd_disconnect(uint8_t rhport) {
    (void)rhport;
    board_usb_pullup(false);
}

/* With SYSCFG USB_IT_RMP set the USB interrupts get their own vectors; the shared CAN/USB ones
 * are routed too in case the remap is ever cleared. */
extern "C" void USB_HP_IRQHandler(void) {
    tud_int_handler(0);
}
extern "C" void USB_LP_IRQHandler(void) {
    tud_int_handler(0);
}
extern "C" void USBWakeUp_RMP_IRQHandler(void) {
    tud_int_handler(0);
}
extern "C" void USB_HP_CAN_TX_IRQHandler(void) {
    tud_int_handler(0);
}
extern "C" void USB_LP_CAN_RX0_IRQHandler(void) {
    tud_int_handler(0);
}
extern "C" void USBWakeUp_NoRemap_IRQHandler(void) {
    tud_int_handler(0);
}

void usb_init(UsbMode mode) {
    s_mode = mode;
    board_select_usb_line();
    board_usb_pullup(false);

    // USB clock = PLL / 1.5 = 48 MHz (set up in clock_init). Reset the peripheral in case a
    // bootloader left it running, and remap its interrupts like the stock firmware does.
    RCC->APB2ENR |= RCC_APB2ENR_SYSCFGEN;
    SYSCFG->CFGR1 |= SYSCFG_CFGR1_USB_IT_RMP;
    RCC->APB1ENR |= RCC_APB1ENR_USBEN;
    RCC->APB1RSTR |= RCC_APB1RSTR_USBRST;
    RCC->APB1RSTR &= ~RCC_APB1RSTR_USBRST;

    tusb_init();

    // Required on this board: starting USB without this delay hangs the device (see CLAUDE.md).
    delay(1000);

    s_started = true;
    __enable_irq();
    tud_connect();

    while (!tud_mounted()) {
        tud_task();
    }
}

void usb_task() {
    tud_task();
}

bool usb_hid_ready() {
    return tud_hid_ready();
}

bool usb_send_report(uint8_t report_id, const void *report, uint16_t len) {
    return tud_hid_report(report_id, report, len);
}

size_t usb_cdc_available() {
    return tud_cdc_available();
}

int usb_cdc_read() {
    return tud_cdc_read_char();
}

size_t usb_cdc_write(const uint8_t *data, size_t len) {
    size_t written = 0;
    uint32_t start = millis();
    while (written < len && tud_cdc_connected()) {
        uint32_t n = tud_cdc_write(data + written, len - written);
        written += n;
        if (n == 0) {
            // TX FIFO full: let the stack drain it, but don't hang if the host stopped reading.
            tud_cdc_write_flush();
            tud_task();
            if (millis() - start > 1000) {
                break;
            }
        }
    }
    return written;
}

void usb_cdc_flush() {
    tud_cdc_write_flush();
}

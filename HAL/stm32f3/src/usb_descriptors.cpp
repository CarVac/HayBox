#include "usb.hpp"

#include <tusb.h>

// Gamepad: same layout as HayBox's TUGamepad (lib/TUCompositeHID): six 16-bit axes (X, Y, Z, Rz,
// Rx, Ry), an 8-bit hat and 16 buttons.
#define GAMEPAD_REPORT_DESC(...)                                                                    \
    HID_USAGE_PAGE(HID_USAGE_PAGE_DESKTOP), HID_USAGE(HID_USAGE_DESKTOP_GAMEPAD),                   \
        HID_COLLECTION(HID_COLLECTION_APPLICATION), __VA_ARGS__                                     \
        HID_USAGE_PAGE(HID_USAGE_PAGE_DESKTOP), HID_USAGE(HID_USAGE_DESKTOP_X),                     \
        HID_USAGE(HID_USAGE_DESKTOP_Y), HID_USAGE(HID_USAGE_DESKTOP_Z),                             \
        HID_USAGE(HID_USAGE_DESKTOP_RZ), HID_USAGE(HID_USAGE_DESKTOP_RX),                           \
        HID_USAGE(HID_USAGE_DESKTOP_RY), HID_LOGICAL_MIN(0), HID_LOGICAL_MAX_N(0xffff, 3),          \
        HID_REPORT_COUNT(6), HID_REPORT_SIZE(16),                                                   \
        HID_INPUT(HID_DATA | HID_VARIABLE | HID_ABSOLUTE),                                          \
                                                                                                    \
        HID_USAGE_PAGE(HID_USAGE_PAGE_DESKTOP), HID_USAGE(HID_USAGE_DESKTOP_HAT_SWITCH),            \
        HID_LOGICAL_MIN(1), HID_LOGICAL_MAX(8), HID_PHYSICAL_MIN(0), HID_PHYSICAL_MAX_N(315, 2),    \
        HID_REPORT_COUNT(1), HID_REPORT_SIZE(8),                                                    \
        HID_INPUT(HID_DATA | HID_VARIABLE | HID_ABSOLUTE),                                          \
                                                                                                    \
        HID_USAGE_PAGE(HID_USAGE_PAGE_BUTTON), HID_USAGE_MIN(1), HID_USAGE_MAX(16),                 \
        HID_LOGICAL_MIN(0), HID_LOGICAL_MAX(1), HID_REPORT_COUNT(16), HID_REPORT_SIZE(1),           \
        HID_INPUT(HID_DATA | HID_VARIABLE | HID_ABSOLUTE), HID_COLLECTION_END

static const uint8_t hid_report_desc[] = {
    GAMEPAD_REPORT_DESC(HID_REPORT_ID(USB_REPORT_ID_GAMEPAD)),
    TUD_HID_REPORT_DESC_KEYBOARD(HID_REPORT_ID(USB_REPORT_ID_KEYBOARD)),
};

static const tusb_desc_device_t device_desc = {
    .bLength = sizeof(tusb_desc_device_t),
    .bDescriptorType = TUSB_DESC_DEVICE,
    .bcdUSB = 0x0200,
    .bDeviceClass = 0x00,
    .bDeviceSubClass = 0x00,
    .bDeviceProtocol = 0x00,
    .bMaxPacketSize0 = CFG_TUD_ENDPOINT0_SIZE,
    // pid.codes test VID/PID, fine for personal use. Replace before distributing builds.
    .idVendor = 0x1209,
    .idProduct = 0x0001,
    .bcdDevice = 0x0100,
    .iManufacturer = 1,
    .iProduct = 2,
    .iSerialNumber = 0,
    .bNumConfigurations = 1,
};

#define HID_CONFIG_LEN (TUD_CONFIG_DESC_LEN + TUD_HID_DESC_LEN)

static const uint8_t hid_config_desc[] = {
    TUD_CONFIG_DESCRIPTOR(1, 1, 0, HID_CONFIG_LEN, 0x00, 500),
    TUD_HID_DESCRIPTOR(0, 0, HID_ITF_PROTOCOL_NONE, sizeof(hid_report_desc), 0x81, 32, 1),
};

/* Configurator mode: a single CDC ACM serial port (two interfaces tied together with an IAD). */
static const tusb_desc_device_t cdc_device_desc = {
    .bLength = sizeof(tusb_desc_device_t),
    .bDescriptorType = TUSB_DESC_DEVICE,
    .bcdUSB = 0x0200,
    .bDeviceClass = TUSB_CLASS_MISC,
    .bDeviceSubClass = MISC_SUBCLASS_COMMON,
    .bDeviceProtocol = MISC_PROTOCOL_IAD,
    .bMaxPacketSize0 = CFG_TUD_ENDPOINT0_SIZE,
    .idVendor = 0x1209,
    .idProduct = 0x0001,
    .bcdDevice = 0x0100,
    .iManufacturer = 1,
    .iProduct = 2,
    .iSerialNumber = 0,
    .bNumConfigurations = 1,
};

#define CDC_CONFIG_LEN (TUD_CONFIG_DESC_LEN + TUD_CDC_DESC_LEN)

static const uint8_t cdc_config_desc[] = {
    TUD_CONFIG_DESCRIPTOR(1, 2, 0, CDC_CONFIG_LEN, 0x00, 500),
    TUD_CDC_DESCRIPTOR(0, 0, 0x81, 8, 0x02, 0x82, 64),
};

extern "C" uint8_t const *tud_descriptor_device_cb(void) {
    return (uint8_t const *)(usb_mode() == UsbMode::CDC ? &cdc_device_desc : &device_desc);
}

extern "C" uint8_t const *tud_descriptor_configuration_cb(uint8_t index) {
    (void)index;
    return usb_mode() == UsbMode::CDC ? cdc_config_desc : hid_config_desc;
}

extern "C" uint8_t const *tud_hid_descriptor_report_cb(uint8_t instance) {
    (void)instance;
    return hid_report_desc;
}

extern "C" uint16_t const *tud_descriptor_string_cb(uint8_t index, uint16_t langid) {
    (void)langid;
    static uint16_t desc[32];

    const char *str;
    if (index == 0) {
        desc[1] = 0x0409;
        desc[0] = (TUSB_DESC_STRING << 8) | 4;
        return desc;
    } else if (index == 1) {
        str = "HayBox";
    } else if (index == 2) {
        str = usb_mode() == UsbMode::CDC ? "Frame1 HayBox Configurator" : "Frame1 HayBox";
    } else {
        return nullptr;
    }

    uint8_t len = 0;
    while (str[len] && len < 31) {
        desc[1 + len] = str[len];
        len++;
    }
    desc[0] = (TUSB_DESC_STRING << 8) | (2 * len + 2);
    return desc;
}

extern "C" uint16_t tud_hid_get_report_cb(
    uint8_t instance,
    uint8_t report_id,
    hid_report_type_t report_type,
    uint8_t *buffer,
    uint16_t reqlen
) {
    (void)instance;
    (void)report_id;
    (void)report_type;
    (void)buffer;
    (void)reqlen;
    return 0;
}

extern "C" void tud_hid_set_report_cb(
    uint8_t instance,
    uint8_t report_id,
    hid_report_type_t report_type,
    uint8_t const *buffer,
    uint16_t bufsize
) {
    // Keyboard LED reports land here; nothing to do.
    (void)instance;
    (void)report_id;
    (void)report_type;
    (void)buffer;
    (void)bufsize;
}

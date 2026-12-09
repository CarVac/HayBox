#include "core/KeyboardMode.hpp"

#include "core/InputMode.hpp"
#include "usb.hpp"

KeyboardMode::KeyboardMode() : InputMode() {}

void KeyboardMode::SendReport(const InputState &inputs) {
    InputState remapped_inputs = inputs;
    HandleRemap(inputs, remapped_inputs);
    HandleSocd(remapped_inputs);
    UpdateKeys(inputs);

    if (memcmp(_keys, _sent_keys, sizeof(_keys)) != 0) {
        _dirty = true;
    }
    // Only send on change, and only when the shared HID endpoint is free; an unsent change stays
    // dirty and goes out on a later call.
    if (_dirty && usb_hid_ready()) {
        uint8_t report[8] = { 0, 0 };
        memcpy(&report[2], _keys, sizeof(_keys));
        if (usb_send_report(USB_REPORT_ID_KEYBOARD, report, sizeof(report))) {
            memcpy(_sent_keys, _keys, sizeof(_keys));
            _dirty = false;
        }
    }
}

void KeyboardMode::Press(uint8_t keycode, bool press) {
    int free_slot = -1;
    for (int i = 0; i < 6; i++) {
        if (_keys[i] == keycode) {
            if (!press) {
                _keys[i] = 0;
            }
            return;
        }
        if (_keys[i] == 0 && free_slot < 0) {
            free_slot = i;
        }
    }
    if (press && free_slot >= 0) {
        _keys[free_slot] = keycode;
    }
}

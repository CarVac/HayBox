#include "comms/DInputBackend.hpp"

#include "core/CommunicationBackend.hpp"
#include "core/state.hpp"
#include "usb.hpp"

#include <tusb.h>

typedef struct __attribute__((packed)) {
    uint16_t x;
    uint16_t y;
    uint16_t z;
    uint16_t rz;
    uint16_t rx;
    uint16_t ry;
    uint8_t hat;
    uint16_t buttons;
} gamepad_report_t;

DInputBackend::DInputBackend(
    InputState &inputs,
    InputSource **input_sources,
    size_t input_source_count
)
    : CommunicationBackend(inputs, input_sources, input_source_count) {
    usb_init(UsbMode::HID);
}

CommunicationBackendId DInputBackend::BackendId() {
    return COMMS_BACKEND_DINPUT;
}

static uint8_t hat_position(bool left, bool right, bool down, bool up) {
    uint8_t angle = GAMEPAD_HAT_CENTERED;
    if (right && !left) {
        angle = GAMEPAD_HAT_RIGHT;
        if (down)
            angle = GAMEPAD_HAT_DOWN_RIGHT;
        if (up)
            angle = GAMEPAD_HAT_UP_RIGHT;
    } else if (left && !right) {
        angle = GAMEPAD_HAT_LEFT;
        if (down)
            angle = GAMEPAD_HAT_DOWN_LEFT;
        if (up)
            angle = GAMEPAD_HAT_UP_LEFT;
    } else if (down && !up) {
        angle = GAMEPAD_HAT_DOWN;
    } else if (up && !down) {
        angle = GAMEPAD_HAT_UP;
    }
    return angle;
}

void DInputBackend::SendReport() {
    usb_task();
    if (!usb_hid_ready()) {
        return;
    }

    // Melee mode: the main loop's 2 kHz scan has already run the limits into _finalOutputs.
    if (!_gamemode->isMelee()) {
        ScanInputs(InputScanSpeed::SLOW);
        ScanInputs(InputScanSpeed::MEDIUM);
        ScanInputs(InputScanSpeed::FAST);
        UpdateOutputs();
    }
    const OutputState &out = _gamemode->isMelee() ? _finalOutputs : _outputs;

    // Button numbering and axis conventions match the RP2040 DInputBackend.
    const bool buttons[13] = {
        out.b,       out.a,           out.y,         out.x,
        out.buttonR, out.triggerRDigital, out.buttonL, out.triggerLDigital,
        out.select,  out.start,       out.rightStickClick, out.leftStickClick,
        out.home,
    };
    gamepad_report_t report = {};
    for (uint i = 0; i < 13; i++) {
        if (buttons[i]) {
            report.buttons |= (1u << i);
        }
    }
    report.x = out.leftStickX * 257;
    report.y = (255 - out.leftStickY) * 257;
    report.rx = out.rightStickX * 257;
    report.ry = (255 - out.rightStickY) * 257;
    report.z = (uint8_t)(out.triggerLAnalog + 1) * 257;
    report.rz = (uint8_t)(out.triggerRAnalog + 1) * 257;
    report.hat = hat_position(out.dpadLeft, out.dpadRight, out.dpadDown, out.dpadUp);

    usb_send_report(USB_REPORT_ID_GAMEPAD, &report, sizeof(report));
}

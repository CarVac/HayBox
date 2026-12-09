#include "comms/GamecubeBackend.hpp"

#include "core/InputSource.hpp"

GamecubeBackend::GamecubeBackend(
    InputState &inputs,
    InputSource **input_sources,
    size_t input_source_count,
    uint data_pin
)
    : CommunicationBackend(inputs, input_sources, input_source_count),
      _gamecube(data_pin) {
    _report = default_gc_report;
    _gamecube.SetReport(_report);
    _gamecube.Start();
}

CommunicationBackendId GamecubeBackend::BackendId() {
    return COMMS_BACKEND_GAMECUBE;
}

void GamecubeBackend::SendReport() {
    // Melee mode: the main loop's 2 kHz scan has already run the limits into _finalOutputs.
    // Other modes are scanned here, like the RP2040 version does on poll.
    if (!_gamemode->isMelee()) {
        ScanInputs(InputScanSpeed::SLOW);
        ScanInputs(InputScanSpeed::MEDIUM);
        ScanInputs(InputScanSpeed::FAST);
        UpdateOutputs();
    }
    const OutputState &out = _gamemode->isMelee() ? _finalOutputs : _outputs;

    // Digital outputs
    _report.a = out.a;
    _report.b = out.b;
    _report.x = out.x;
    _report.y = out.y;
    _report.z = out.buttonR;
    _report.l = out.triggerLDigital;
    _report.r = out.triggerRDigital;
    _report.start = out.start;
    _report.dpad_left = out.dpadLeft | out.select;
    _report.dpad_right = out.dpadRight | out.home;
    _report.dpad_down = out.dpadDown;
    _report.dpad_up = out.dpadUp;

    // Analog outputs
    _report.stick_x = out.leftStickX;
    _report.stick_y = out.leftStickY;
    _report.cstick_x = out.rightStickX;
    _report.cstick_y = out.rightStickY;
    _report.l_analog = out.triggerLAnalog;
    _report.r_analog = out.triggerRAnalog;

    _gamecube.SetReport(_report);
}

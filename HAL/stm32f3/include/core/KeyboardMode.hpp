#ifndef _CORE_KEYBOARDMODE_HPP
#define _CORE_KEYBOARDMODE_HPP

#include "core/InputMode.hpp"
#include "core/socd.hpp"
#include "core/state.hpp"

#include <config.pb.h>
#include <tusb.h> // HID_KEY_* keycodes used by the keyboard modes

/* Keyboard modes send on the keyboard report of the composite HID interface (see usb.hpp).
 * 6-key rollover, like a boot keyboard. */
class KeyboardMode : public InputMode {
  public:
    KeyboardMode();
    void SendReport(const InputState &inputs);
    void UpdateOutputs(const InputState &inputs, OutputState &outputs) {}

  protected:
    void Press(uint8_t keycode, bool press);

  private:
    uint8_t _keys[6] = {};
    uint8_t _sent_keys[6] = {};
    bool _dirty = false;

    virtual void UpdateKeys(const InputState &inputs) = 0;
};

#endif

#ifndef _HAL_JOYBUS_GC_HPP
#define _HAL_JOYBUS_GC_HPP

#include "stdlib.hpp"

/* GameCube controller side of the joybus protocol, bit-banged on one open-drain pin with the DWT
 * cycle counter for timing.
 *
 * Once Start() is called, every console command is handled inside the pin's falling-edge
 * interrupt (EXTI), the same structure as the stock Frame1 firmware. That leaves the main loop
 * free to scan inputs and run the Melee limits at a fixed 2 kHz, which is what the RP2040 build
 * does on its second core. The main loop hands over each new report with SetReport(). */

typedef struct __attribute__((packed)) {
    bool a : 1;
    bool b : 1;
    bool x : 1;
    bool y : 1;
    bool start : 1;
    bool origin : 1;
    uint8_t reserved0 : 2;

    bool dpad_left : 1;
    bool dpad_right : 1;
    bool dpad_down : 1;
    bool dpad_up : 1;
    bool z : 1;
    bool r : 1;
    bool l : 1;
    uint8_t reserved1 : 1;

    uint8_t stick_x;
    uint8_t stick_y;
    uint8_t cstick_x;
    uint8_t cstick_y;
    uint8_t l_analog;
    uint8_t r_analog;
} gc_report_t;

static constexpr gc_report_t default_gc_report = {
    .a = 0,
    .b = 0,
    .x = 0,
    .y = 0,
    .start = 0,
    .origin = 0,
    .reserved0 = 0,
    .dpad_left = 0,
    .dpad_right = 0,
    .dpad_down = 0,
    .dpad_up = 0,
    .z = 0,
    .r = 0,
    .l = 0,
    .reserved1 = 1,
    .stick_x = 128,
    .stick_y = 128,
    .cstick_x = 128,
    .cstick_y = 128,
    .l_analog = 0,
    .r_analog = 0,
};

class GamecubeConsole {
  public:
    explicit GamecubeConsole(uint pin);

    /* Polls the line for up to ~100 ms, answering probes. Returns true once the console sends a
     * GameCube-only command (origin, recalibrate or poll). Call before Start(). */
    bool Detect();

    /* Hands command handling over to the pin interrupt. */
    void Start();

    /* Publishes the report sent in reply to the next poll. Safe to call from the main loop at any
     * time; the copy is atomic with respect to the interrupt. */
    void SetReport(const gc_report_t &report);

    /* Rumble bit from the most recent poll. */
    bool RumbleOn();

    /* Number of polls answered so far (for diagnostics). */
    uint32_t PollCount();

  private:
    uint _pin;
};

#endif

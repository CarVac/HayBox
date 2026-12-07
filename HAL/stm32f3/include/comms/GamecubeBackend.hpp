#ifndef _COMMS_GAMECUBEBACKEND_HPP
#define _COMMS_GAMECUBEBACKEND_HPP

#include "core/CommunicationBackend.hpp"
#include "joybus_gc.hpp"

/* Console commands are answered from the joybus pin interrupt (see joybus_gc.hpp), so unlike the
 * RP2040 version SendReport() never blocks: it only publishes the latest outputs. */
class GamecubeBackend : public CommunicationBackend {
  public:
    GamecubeBackend(
        InputState &inputs,
        InputSource **input_sources,
        size_t input_source_count,
        uint data_pin
    );
    CommunicationBackendId BackendId();
    void SendReport();

  private:
    GamecubeConsole _gamecube;
    gc_report_t _report;
};

#endif

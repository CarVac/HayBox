#ifndef _COMMS_DINPUTBACKEND_HPP
#define _COMMS_DINPUTBACKEND_HPP

#include "core/CommunicationBackend.hpp"
#include "core/InputSource.hpp"
#include "stdlib.hpp"

/* HID gamepad with the same report layout and button numbering as the RP2040 DInputBackend.
 * SendReport() never blocks: it services USB and sends when the endpoint is free, so the main
 * loop can keep its 2 kHz scan going. */
class DInputBackend : public CommunicationBackend {
  public:
    DInputBackend(InputState &inputs, InputSource **input_sources, size_t input_source_count);
    CommunicationBackendId BackendId();
    void SendReport();
};

#endif

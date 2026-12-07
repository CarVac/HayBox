#ifndef _COMMS_CONFIGURATORBACKEND_HPP
#define _COMMS_CONFIGURATORBACKEND_HPP

#include "core/CommunicationBackend.hpp"

#include <config.pb.h>

/* HayBox configurator protocol over a USB serial port: COBS-framed packets, each a Command byte
 * followed by an optional Protobuf payload. Same commands and validation as HAL/pico's
 * ConfiguratorBackend; packets are buffered whole instead of streamed. */
class ConfiguratorBackend : public CommunicationBackend {
  public:
    ConfiguratorBackend(
        InputState &inputs,
        InputSource **input_sources,
        size_t input_source_count,
        Config &config
    );
    CommunicationBackendId BackendId();
    void SendReport();

  private:
    void HandlePacket(const uint8_t *packet, size_t len);
    bool WritePacket(Command command_id, const uint8_t *buffer, size_t len);
    bool WriteError(const char *errmsg, size_t len);
    bool HandleUnknownCommand(Command command);
    bool HandleGetDeviceInfo();
    bool HandleGetConfig();
    bool HandleSetConfig(const uint8_t *payload, size_t len);

    Config &_config;
    size_t _rx_len = 0;
    bool _rx_overflow = false;
};

#endif

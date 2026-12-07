#ifndef _CORE_PERSISTENCE_HPP
#define _CORE_PERSISTENCE_HPP

#include "stdlib.hpp"

#include <config.pb.h>

/* Config storage in a reserved region at the end of internal flash (see the linker scripts):
 * a header with the encoded size and CRC32, followed by the Protobuf-encoded Config. Same
 * contract as HAL/pico's LittleFS-backed Persistence. */
class Persistence {
  public:
    typedef struct _ConfigHeader {
        uint32_t magic;
        uint32_t config_size;
        uint32_t config_crc;
    } ConfigHeader;

    bool SaveConfig(Config &config);
    bool LoadConfig(Config &config);
    bool CheckSavedConfig();

    /* Raw encoded config as stored, for sending to the configurator. Only valid after
     * CheckSavedConfig() returns true. */
    const uint8_t *SavedConfigData(size_t &size);

    static constexpr uint32_t config_magic = 0x48424346; // "HBCF"
};

extern Persistence persistence;

/* Scratch buffer big enough for an encoded Config, shared with the configurator backend (both only
 * run in configurator mode or at boot). */
static constexpr size_t config_buffer_size = 12 * 1024;
extern uint8_t config_buffer[config_buffer_size];

uint32_t crc32(const uint8_t *data, size_t len);

#endif

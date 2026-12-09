#include "core/Persistence.hpp"

#include "flash.hpp"

#include <pb_decode.h>
#include <pb_encode.h>

Persistence persistence;
uint8_t config_buffer[config_buffer_size];

// Reserved by the linker scripts.
extern "C" uint8_t _config_storage_start[];
extern "C" uint8_t _config_storage_end[];

static const Persistence::ConfigHeader *stored_header() {
    return (const Persistence::ConfigHeader *)_config_storage_start;
}

static const uint8_t *stored_data() {
    return _config_storage_start + sizeof(Persistence::ConfigHeader);
}

static size_t storage_capacity() {
    return (size_t)(_config_storage_end - _config_storage_start) - sizeof(Persistence::ConfigHeader);
}

uint32_t crc32(const uint8_t *data, size_t len) {
    uint32_t crc = 0xFFFFFFFF;
    for (size_t i = 0; i < len; i++) {
        crc ^= data[i];
        for (int b = 0; b < 8; b++) {
            crc = (crc >> 1) ^ (0xEDB88320 & -(crc & 1));
        }
    }
    return ~crc;
}

bool Persistence::CheckSavedConfig() {
    const ConfigHeader *header = stored_header();
    if (header->magic != config_magic || header->config_size == 0 ||
        header->config_size > storage_capacity()) {
        return false;
    }
    return crc32(stored_data(), header->config_size) == header->config_crc;
}

const uint8_t *Persistence::SavedConfigData(size_t &size) {
    size = stored_header()->config_size;
    return stored_data();
}

bool Persistence::LoadConfig(Config &config) {
    if (!CheckSavedConfig()) {
        return false;
    }
    // Decode into a scratch copy so a bad stored config can't leave a half-overwritten one.
    static Config decoded;
    decoded = Config_init_default;
    pb_istream_t istream = pb_istream_from_buffer(stored_data(), stored_header()->config_size);
    if (!pb_decode(&istream, Config_fields, &decoded)) {
        return false;
    }
    config = decoded;
    return true;
}

bool Persistence::SaveConfig(Config &config) {
    pb_ostream_t ostream = pb_ostream_from_buffer(config_buffer, config_buffer_size);
    if (!pb_encode(&ostream, Config_fields, &config)) {
        return false;
    }
    size_t size = ostream.bytes_written;
    if (size == 0 || size > storage_capacity()) {
        return false;
    }

    // Skip the erase/program cycle if nothing changed.
    ConfigHeader header = { config_magic, (uint32_t)size, crc32(config_buffer, size) };
    if (CheckSavedConfig() && stored_header()->config_size == header.config_size &&
        stored_header()->config_crc == header.config_crc) {
        return true;
    }

    // Header goes last, so an interrupted save leaves an invalid (ignored) config rather than a
    // valid-looking corrupt one.
    uint32_t base = (uint32_t)_config_storage_start;
    return flash_erase(base, sizeof(ConfigHeader) + size) &&
           flash_program(base + sizeof(ConfigHeader), config_buffer, size) &&
           flash_program(base, (const uint8_t *)&header, sizeof(header));
}

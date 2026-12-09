#include "comms/ConfiguratorBackend.hpp"

#include "core/InputSource.hpp"
#include "core/Persistence.hpp"
#include "reboot.hpp"
#include "usb.hpp"

#include <pb_decode.h>
#include <pb_encode.h>
#include <stdio.h>

/* ---- COBS framing ------------------------------------------------------------------------- */

/* Streams one COBS-encoded packet to the serial port. Data is buffered per COBS block (at most 254
 * bytes), so arbitrarily long payloads need no large buffer. */
class CobsWriter {
  public:
    void Write(uint8_t byte) {
        if (byte == 0) {
            FlushBlock(false);
            return;
        }
        _block[_len++] = byte;
        if (_len == 254) {
            FlushBlock(true);
        }
    }

    void Write(const uint8_t *data, size_t len) {
        for (size_t i = 0; i < len; i++) {
            Write(data[i]);
        }
    }

    /* Ends the packet. Returns false if the host stopped reading. */
    bool End() {
        FlushBlock(false);
        uint8_t delimiter = 0;
        usb_cdc_write(&delimiter, 1);
        usb_cdc_flush();
        return _ok;
    }

  private:
    uint8_t _block[254];
    size_t _len = 0;
    bool _ok = true;

    /* Emits the current block. Its code byte is length + 1; a full block (code 0xFF) carries no
     * implied zero, any shorter one is followed by an implied zero unless it ends the packet. */
    void FlushBlock(bool full) {
        (void)full;
        uint8_t code = _len + 1;
        _ok &= usb_cdc_write(&code, 1) == 1;
        _ok &= usb_cdc_write(_block, _len) == _len;
        _len = 0;
    }
};

/* Decodes a COBS packet in place (without the trailing delimiter). Returns the decoded length, or
 * SIZE_MAX if malformed. */
static size_t cobs_decode_in_place(uint8_t *buf, size_t len) {
    size_t in = 0, out = 0;
    while (in < len) {
        uint8_t code = buf[in++];
        if (code == 0 || in + code - 1 > len) {
            return SIZE_MAX;
        }
        for (uint8_t i = 1; i < code; i++) {
            buf[out++] = buf[in++];
        }
        if (code != 0xFF && in < len) {
            buf[out++] = 0;
        }
    }
    return out;
}

static bool pb_write_cobs(pb_ostream_t *stream, const pb_byte_t *buf, size_t count) {
    ((CobsWriter *)stream->state)->Write(buf, count);
    return true;
}

/* ---- Backend ------------------------------------------------------------------------------ */

ConfiguratorBackend::ConfiguratorBackend(
    InputState &inputs,
    InputSource **input_sources,
    size_t input_source_count,
    Config &config
)
    : CommunicationBackend(inputs, input_sources, input_source_count),
      _config(config) {
    usb_init(UsbMode::CDC);
}

CommunicationBackendId ConfiguratorBackend::BackendId() {
    return COMMS_BACKEND_CONFIGURATOR;
}

void ConfiguratorBackend::SendReport() {
    usb_task();
    // Incoming packets are collected in the shared config buffer; nothing else uses it while the
    // configurator backend is active.
    while (usb_cdc_available()) {
        int c = usb_cdc_read();
        if (c < 0) {
            break;
        }
        if (c != 0) {
            if (_rx_len < config_buffer_size) {
                config_buffer[_rx_len++] = c;
            } else {
                _rx_overflow = true;
            }
            continue;
        }

        // Packet delimiter.
        if (_rx_overflow) {
            char errmsg[] = "Packet too large";
            WriteError(errmsg, sizeof(errmsg));
        } else if (_rx_len > 0) {
            size_t len = cobs_decode_in_place(config_buffer, _rx_len);
            if (len == SIZE_MAX) {
                char errmsg[] = "Malformed packet";
                WriteError(errmsg, sizeof(errmsg));
            } else if (len > 0) {
                HandlePacket(config_buffer, len);
            }
        }
        _rx_len = 0;
        _rx_overflow = false;
    }
}

void ConfiguratorBackend::HandlePacket(const uint8_t *packet, size_t len) {
    Command command = (Command)packet[0];
    switch (command) {
        case CMD_GET_DEVICE_INFO:
            HandleGetDeviceInfo();
            break;
        case CMD_GET_CONFIG:
            HandleGetConfig();
            break;
        case CMD_SET_CONFIG:
            HandleSetConfig(packet + 1, len - 1);
            break;
        case CMD_REBOOT_FIRMWARE:
            reboot_firmware();
            break;
        case CMD_REBOOT_BOOTLOADER:
            reboot_bootloader();
            break;
        case CMD_UNSPECIFIED:
        default:
            HandleUnknownCommand(command);
            break;
    }
}

bool ConfiguratorBackend::WritePacket(Command command_id, const uint8_t *buffer, size_t len) {
    CobsWriter out;
    out.Write((uint8_t)command_id);
    out.Write(buffer, len);
    return out.End();
}

bool ConfiguratorBackend::WriteError(const char *errmsg, size_t len) {
    return WritePacket(CMD_ERROR, (const uint8_t *)errmsg, len);
}

bool ConfiguratorBackend::HandleGetDeviceInfo() {
    static const DeviceInfo device_info = {
        FIRMWARE_NAME,
        FIRMWARE_VERSION,
        DEVICE_NAME,
    };

    // Ensure device info encodes correctly.
    size_t size;
    if (!pb_get_encoded_size(&size, DeviceInfo_fields, &device_info)) {
        char errmsg[] = "Failed to encode device info";
        return WriteError(errmsg, sizeof(errmsg));
    }

    CobsWriter out;
    out.Write((uint8_t)CMD_SET_DEVICE_INFO);
    pb_ostream_t ostream = { &pb_write_cobs, &out, SIZE_MAX, 0, nullptr };
    pb_encode(&ostream, DeviceInfo_fields, &device_info);
    return out.End();
}

bool ConfiguratorBackend::HandleGetConfig() {
    if (!persistence.CheckSavedConfig()) {
        char errmsg[] = "Config file is invalid";
        return WriteError(errmsg, sizeof(errmsg));
    }

    // Write raw config data to output stream.
    size_t size;
    const uint8_t *data = persistence.SavedConfigData(size);
    return WritePacket(CMD_SET_CONFIG, data, size);
}

bool ConfiguratorBackend::HandleSetConfig(const uint8_t *payload, size_t len) {
    // Reset config defaults first, so config is completely replaced rather than merged.
    _config = Config_init_default;
    pb_istream_t istream = pb_istream_from_buffer(payload, len);
    if (!pb_decode(&istream, Config_fields, &_config)) {
        char errmsg[100];
        size_t errmsg_len =
            snprintf(errmsg, sizeof(errmsg), "Failed to decode config: %s", PB_GET_ERROR(&istream));
        WriteError(errmsg, errmsg_len);
        // Restore old config.
        persistence.LoadConfig(_config);
        return false;
    }

    // Validation, identical to HAL/pico.
    if (_config.default_backend_config > _config.communication_backend_configs_count) {
        char errmsg[75];
        size_t errmsg_len = snprintf(
            errmsg,
            sizeof(errmsg),
            "Default backend ID is %d but only %d backend configs are defined",
            (uint8_t)_config.default_backend_config,
            (uint8_t)_config.communication_backend_configs_count
        );
        return WriteError(errmsg, errmsg_len);
    }

    for (size_t i = 0; i < _config.communication_backend_configs_count; i++) {
        uint8_t default_mode_id = _config.communication_backend_configs[i].default_mode_config;
        if (default_mode_id > _config.game_mode_configs_count) {
            char errmsg[75];
            size_t errmsg_len = snprintf(
                errmsg,
                sizeof(errmsg),
                "Default mode ID is %d for backend %d but only %d modes are defined",
                (uint8_t)default_mode_id,
                (uint8_t)i + 1,
                (uint8_t)_config.game_mode_configs_count
            );
            return WriteError(errmsg, errmsg_len);
        }
    }

    for (size_t i = 0; i < _config.game_mode_configs_count; i++) {
        const GameModeConfig &gamemode_config = _config.game_mode_configs[i];
        uint8_t keyboard_mode_id = gamemode_config.keyboard_mode_config;
        uint8_t custom_mode_id = gamemode_config.custom_mode_config;
        if (keyboard_mode_id > 0 && gamemode_config.mode_id != MODE_KEYBOARD) {
            char errmsg[80];
            size_t errmsg_len = snprintf(
                errmsg,
                sizeof(errmsg),
                "keyboard_mode_id is set for game mode %d but mode_id is not MODE_KEYBOARD",
                (uint8_t)i + 1
            );
            return WriteError(errmsg, errmsg_len);
        }
        if (custom_mode_id > 0 && gamemode_config.mode_id != MODE_CUSTOM) {
            char errmsg[75];
            size_t errmsg_len = snprintf(
                errmsg,
                sizeof(errmsg),
                "custom_mode_id is set for game mode %d but mode_id is not MODE_CUSTOM",
                (uint8_t)i + 1
            );
            return WriteError(errmsg, errmsg_len);
        }
        if (keyboard_mode_id > _config.keyboard_modes_count) {
            char errmsg[85];
            size_t errmsg_len = snprintf(
                errmsg,
                sizeof(errmsg),
                "Keyboard mode ID %d is for game mode %d but only %d keyboard modes are defined",
                (uint8_t)keyboard_mode_id,
                (uint8_t)i + 1,
                (uint8_t)_config.keyboard_modes_count
            );
            return WriteError(errmsg, errmsg_len);
        }
        if (custom_mode_id > _config.custom_modes_count) {
            char errmsg[85];
            size_t errmsg_len = snprintf(
                errmsg,
                sizeof(errmsg),
                "Custom mode ID %d is for game mode config %d but only %d custom modes are defined",
                (uint8_t)custom_mode_id,
                (uint8_t)i + 1,
                (uint8_t)_config.custom_modes_count
            );
            return WriteError(errmsg, errmsg_len);
        }
    }

    if (!persistence.SaveConfig(_config)) {
        char errmsg[] = "Failed to save config to memory";
        return WriteError(errmsg, sizeof(errmsg));
    }

    return WritePacket(CMD_SUCCESS, nullptr, 0);
}

bool ConfiguratorBackend::HandleUnknownCommand(Command command) {
    char errmsg[50];
    size_t errmsg_len =
        snprintf(errmsg, sizeof(errmsg), "Unknown command ID: %d", (uint8_t)command);
    return WriteError(errmsg, errmsg_len);
}

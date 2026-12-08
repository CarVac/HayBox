"""Copies built firmware into configurator/firmware/ with a manifest, so the web updater can
offer it. Run from the repo root after building, e.g.

    pio run -e frame1_light -e frame1_light_bootloader
    python configurator/tools/bundle_firmware.py

Controllers whose build output is missing are skipped (the page then only offers "use a file").
The flash addresses live in configurator/js/layouts.js; this only says which file is which.
"""
import configparser
import datetime
import hashlib
import json
import os
import shutil
import subprocess

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
OUT = os.path.join(ROOT, "configurator", "firmware")

# id (matches LAYOUTS in js/layouts.js) -> PlatformIO envs for the app and the boot stub.
DEVICES = {
    "frame1_light": {"name": "Frame1 Light", "app": "frame1_light", "boot": "frame1_light_bootloader"},
}


def strip_dfu_suffix(data):
    """PlatformIO's dfu upload support appends a 16-byte DFU suffix (USB IDs, "UFD", CRC) to
    firmware.bin. It's not part of the image; drop it so it isn't written to flash."""
    if len(data) > 16 and data[-8:-5] == b"UFD" and data[-5] >= 16 and data[-5] < len(data):
        return data[:-data[-5]]
    return data


def firmware_version():
    ini = configparser.ConfigParser(interpolation=None, strict=False)
    ini.read(os.path.join(ROOT, "platformio.ini"))
    return ini.get("env", "custom_firmware_version", fallback="unknown")


def git_commit():
    try:
        return subprocess.run(["git", "rev-parse", "--short", "HEAD"], cwd=ROOT, capture_output=True,
                              text=True, check=True).stdout.strip()
    except (OSError, subprocess.CalledProcessError):
        return ""


def main():
    shutil.rmtree(OUT, ignore_errors=True)
    os.makedirs(OUT)
    manifest = {
        "version": firmware_version(),
        "commit": git_commit(),
        "built": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%d"),
        "devices": {},
    }
    for device_id, device in DEVICES.items():
        entry = {"name": device["name"]}
        for part in ("app", "boot"):
            src = os.path.join(ROOT, ".pio", "build", device[part], "firmware.bin")
            if not os.path.exists(src):
                break
            data = strip_dfu_suffix(open(src, "rb").read())
            name = f"{device_id}-{part}.bin"
            open(os.path.join(OUT, name), "wb").write(data)
            entry[part] = {"file": name, "size": len(data), "sha256": hashlib.sha256(data).hexdigest()}
        else:
            manifest["devices"][device_id] = entry
            print(f"bundled {device_id}: app {entry['app']['size']} B, boot stub {entry['boot']['size']} B")
            continue
        print(f"skipped {device_id}: build output missing")
    with open(os.path.join(OUT, "manifest.json"), "w") as f:
        json.dump(manifest, f, indent=2)


if __name__ == "__main__":
    main()

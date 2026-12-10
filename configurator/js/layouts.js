// Controller layouts, per-game button labels and keyboard key names used by the visual editor.

// Button positions on a B0XX-style box, in button-widths from the top-left (the buttons span
// 14 x 5.45, see DIAGRAM_* in ui.js). Shared by every layout; a layout picks which it has.
const POSITIONS = {
    BTN_LF4: [0.0, 1.2], BTN_LF3: [1.1, 0.4], BTN_LF2: [2.2, 0.0], BTN_LF1: [3.3, 0.45],
    BTN_LT1: [3.4, 3.5], BTN_LT2: [4.5, 4.2],
    BTN_MB3: [5.6, 0.9], BTN_MB1: [6.7, 0.9], BTN_MB2: [7.8, 0.9],
    // Right thumb: two rows slanting down to the left, C-Up/C-Left above C-Right/A/C-Down.
    BTN_RT4: [10.2, 2.6], BTN_RT3: [9.2, 3.15],
    BTN_RT5: [11.25, 3.33], BTN_RT1: [10.25, 3.88], BTN_RT2: [9.25, 4.43],
    BTN_RF5: [9.7, 0.45], BTN_RF6: [10.8, 0.0], BTN_RF7: [11.9, 0.4], BTN_RF8: [13.0, 1.2],
    BTN_RF1: [9.7, 1.55], BTN_RF2: [10.8, 1.1], BTN_RF3: [11.9, 1.5], BTN_RF4: [13.0, 2.3],
};

const STANDARD_20 = [
    "BTN_LF4", "BTN_LF3", "BTN_LF2", "BTN_LF1", "BTN_LT1", "BTN_LT2", "BTN_MB1",
    "BTN_RT1", "BTN_RT2", "BTN_RT3", "BTN_RT4", "BTN_RT5",
    "BTN_RF1", "BTN_RF2", "BTN_RF3", "BTN_RF4", "BTN_RF5", "BTN_RF6", "BTN_RF7", "BTN_RF8",
];

const BACKENDS_ALL = [
    "COMMS_BACKEND_DINPUT", "COMMS_BACKEND_XINPUT", "COMMS_BACKEND_NINTENDO_SWITCH",
    "COMMS_BACKEND_GAMECUBE", "COMMS_BACKEND_N64", "COMMS_BACKEND_NES", "COMMS_BACKEND_SNES",
    "COMMS_BACKEND_CONFIGURATOR",
];

// Keyed by DeviceInfo.device_name (the firmware's PlatformIO environment name).
export const LAYOUTS = {
    frame1: {
        name: "Frame1",
        buttons: STANDARD_20,
        backends: ["COMMS_BACKEND_DINPUT", "COMMS_BACKEND_GAMECUBE", "COMMS_BACKEND_CONFIGURATOR"],
        rgb: false,
        // Firmware updates over DFU: the STM32 ROM bootloader, or the factory bootloader on 2024
        // units (js/firmware.js). Flash layout from config/frame1/env.ini.
        firmware: {
            method: "stm32-dfu",
            flashStart: 0x08000000,
            bootStart: 0x08000000, bootEnd: 0x08020000,
            appStart: 0x08020000, appEnd: 0x08078000,
            flashEnd: 0x08080000, // saved config from appEnd to here
            pageSize: 2048,
            updateButton: "Start",
            factoryUpdateButton: "Up",
            configuratorButton: "C-Down",
        },
    },
    generic: {
        name: "Generic HayBox (B0XX layout)",
        buttons: [...STANDARD_20, "BTN_MB2", "BTN_MB3"],
        backends: BACKENDS_ALL,
        rgb: true,
    },
};

export function layoutFor(deviceName) {
    if (LAYOUTS[deviceName]) return deviceName;
    if (deviceName && deviceName.startsWith("frame1")) return "frame1"; // incl. "frame1_light" (older builds)
    return "generic";
}

// Order of the remap picker's grid: stick, C-stick, face buttons, shoulders, modifiers, menu.
export const PICKER_ORDER = [
    "BTN_LF3", "BTN_LF1", "BTN_RF4", "BTN_LF2",
    "BTN_RT3", "BTN_RT5", "BTN_RT4", "BTN_RT2",
    "BTN_RT1", "BTN_RF1", "BTN_RF2", "BTN_RF6", "BTN_RF3",
    "BTN_LF4", "BTN_RF5", "BTN_RF7", "BTN_RF8",
    "BTN_LT1", "BTN_LT2", "BTN_MB1", "BTN_MB2", "BTN_MB3",
];

export function buttonPosition(button) {
    return POSITIONS[button];
}

// What each button does in each built-in game, from src/modes/*.cpp. Buttons that do nothing in a
// game are left out.
const MELEE = {
    BTN_LF1: "Right", BTN_LF2: "Down", BTN_LF3: "Left", BTN_LF4: "L",
    BTN_LT1: "Mod X", BTN_LT2: "Mod Y", BTN_MB1: "Start",
    BTN_RT1: "A", BTN_RT2: "C-Down", BTN_RT3: "C-Left", BTN_RT4: "C-Up", BTN_RT5: "C-Right",
    BTN_RF1: "B", BTN_RF2: "X", BTN_RF3: "Z", BTN_RF4: "Up",
    BTN_RF5: "R", BTN_RF6: "Y", BTN_RF7: "Light shield", BTN_RF8: "Mid shield",
};

export const MODE_ROLES = {
    MODE_MELEE: MELEE,
    MODE_PROJECT_M: MELEE,
    MODE_ULTIMATE: {
        ...MELEE, BTN_MB2: "Home", BTN_MB3: "Select", BTN_RF7: "Shield", BTN_RF8: "Z",
    },
    MODE_RIVALS_OF_AETHER: {
        ...MELEE, BTN_MB2: "Home", BTN_MB3: "Select", BTN_RF7: "L-stick click",
        BTN_RF8: "R-stick click",
    },
    MODE_FGC: {
        BTN_LF1: "Right", BTN_LF2: "Down", BTN_LF3: "Left", BTN_LT1: "Up",
        BTN_LT2: "L-stick click", BTN_MB1: "Start",
        BTN_RT1: "R-stick click", BTN_RT2: "Home", BTN_RT3: "Select",
        BTN_RF1: "A", BTN_RF2: "B", BTN_RF3: "RT", BTN_RF4: "LT",
        BTN_RF5: "X", BTN_RF6: "Y", BTN_RF7: "RB", BTN_RF8: "LB",
    },
};

// Short names for HayBox's positional button IDs, for buttons without a role.
export function positionName(button) {
    const id = button.replace("BTN_", "");
    const kinds = { LF: "Left finger", RF: "Right finger", LT: "Left thumb", RT: "Right thumb", MB: "Middle" };
    const kind = kinds[id.slice(0, 2)];
    return kind ? `${kind} ${id.slice(2)}` : id;
}

export const MODE_NAMES = {
    MODE_MELEE: "Melee",
    MODE_PROJECT_M: "Project M / P+",
    MODE_ULTIMATE: "Ultimate",
    MODE_FGC: "Fighting games",
    MODE_RIVALS_OF_AETHER: "Rivals of Aether",
    MODE_KEYBOARD: "Keyboard",
    MODE_CUSTOM: "Custom",
};

export const BACKEND_NAMES = {
    COMMS_BACKEND_DINPUT: "USB gamepad (DInput)",
    COMMS_BACKEND_XINPUT: "USB gamepad (XInput)",
    COMMS_BACKEND_NINTENDO_SWITCH: "Nintendo Switch (USB)",
    COMMS_BACKEND_GAMECUBE: "GameCube / Wii",
    COMMS_BACKEND_N64: "N64",
    COMMS_BACKEND_NES: "NES",
    COMMS_BACKEND_SNES: "SNES",
    COMMS_BACKEND_CONFIGURATOR: "Configurator (this page)",
};

export const SOCD_NAMES = {
    SOCD_UNSPECIFIED: "No cleaning (both pressed)",
    SOCD_NEUTRAL: "Neutral (cancel out)",
    SOCD_2IP: "Last pressed wins",
    SOCD_2IP_NO_REAC: "Last pressed wins, no reactivation",
    SOCD_DIR1_PRIORITY: "First button always wins",
    SOCD_DIR2_PRIORITY: "Second button always wins",
};

export const DIGITAL_OUTPUT_NAMES = {
    GP_A: "A", GP_B: "B", GP_X: "X", GP_Y: "Y", GP_LB: "LB", GP_RB: "RB", GP_LT: "LT", GP_RT: "RT",
    GP_START: "Start", GP_SELECT: "Select", GP_HOME: "Home", GP_CAPTURE: "Capture",
    GP_DPAD_UP: "D-pad up", GP_DPAD_DOWN: "D-pad down", GP_DPAD_LEFT: "D-pad left",
    GP_DPAD_RIGHT: "D-pad right", GP_LSTICK_CLICK: "L-stick click", GP_RSTICK_CLICK: "R-stick click",
};

export const STICK_DIRECTION_NAMES = {
    SD_LSTICK_UP: "Left stick up", SD_LSTICK_DOWN: "Left stick down",
    SD_LSTICK_LEFT: "Left stick left", SD_LSTICK_RIGHT: "Left stick right",
    SD_RSTICK_UP: "Right stick up", SD_RSTICK_DOWN: "Right stick down",
    SD_RSTICK_LEFT: "Right stick left", SD_RSTICK_RIGHT: "Right stick right",
};

// HID keyboard usage IDs (USB HID Usage Tables, page 0x07) that fit the config's 8-bit keycode.
export const KEYCODES = (() => {
    const keys = { 0: "None" };
    for (let i = 0; i < 26; i++) keys[0x04 + i] = String.fromCharCode(65 + i);
    "1234567890".split("").forEach((c, i) => { keys[0x1e + i] = c; });
    Object.assign(keys, {
        0x28: "Enter", 0x29: "Escape", 0x2a: "Backspace", 0x2b: "Tab", 0x2c: "Space",
        0x2d: "-", 0x2e: "=", 0x2f: "[", 0x30: "]", 0x31: "\\", 0x33: ";", 0x34: "'",
        0x35: "`", 0x36: ",", 0x37: ".", 0x38: "/", 0x39: "Caps Lock",
        0x46: "Print Screen", 0x47: "Scroll Lock", 0x48: "Pause", 0x49: "Insert", 0x4a: "Home",
        0x4b: "Page Up", 0x4c: "Delete", 0x4d: "End", 0x4e: "Page Down",
        0x4f: "Right arrow", 0x50: "Left arrow", 0x51: "Down arrow", 0x52: "Up arrow",
        0x53: "Num Lock", 0x54: "Keypad /", 0x55: "Keypad *", 0x56: "Keypad -",
        0x57: "Keypad +", 0x58: "Keypad Enter", 0x63: "Keypad .",
        0xe0: "Left Ctrl", 0xe1: "Left Shift", 0xe2: "Left Alt", 0xe3: "Left Win",
        0xe4: "Right Ctrl", 0xe5: "Right Shift", 0xe6: "Right Alt", 0xe7: "Right Win",
    });
    for (let i = 0; i < 9; i++) keys[0x59 + i] = `Keypad ${i + 1}`;
    keys[0x62] = "Keypad 0";
    for (let i = 0; i < 12; i++) keys[0x3a + i] = `F${i + 1}`;
    for (let i = 0; i < 12; i++) keys[0x68 + i] = `F${i + 13}`;
    return keys;
})();

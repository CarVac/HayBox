// Visual config editor: a tab per game mode with a clickable controller diagram, and a sidebar
// for the less common settings. Edits the same plain config object as the raw editor
// (enums as numbers, see schema.configToObject); fields it doesn't show are left untouched.

import { ConfigEditor, el } from "./editor.js";
import { limitsFor } from "./schema.js";
import {
    BACKEND_NAMES, DIGITAL_OUTPUT_NAMES, KEYCODES, LAYOUTS, MODE_NAMES, MODE_ROLES, SOCD_NAMES,
    PICKER_ORDER, STICK_DIRECTION_NAMES, buttonPosition, positionName,
} from "./layouts.js";

// Connections that make the controller a USB gamepad (candidates for the PC default).
const USB_GAMEPAD_BACKENDS = ["COMMS_BACKEND_XINPUT", "COMMS_BACKEND_DINPUT", "COMMS_BACKEND_NINTENDO_SWITCH"];

// Diagram extent in button-widths, including a margin around the buttons (see style.css .diagram).
const DIAGRAM_MARGIN = 0.3;
const DIAGRAM_W = 14 + 2 * DIAGRAM_MARGIN;
const DIAGRAM_H = 5.45 + 2 * DIAGRAM_MARGIN;

export class VisualEditor {
    constructor({ main, nav, schema, onChange }) {
        this.main = main;
        this.nav = nav;
        this.schema = schema;
        this.onChange = onChange || (() => {});
        this.raw = new ConfigEditor(document.createElement("div"), schema, () => this.changed());
        this.layoutId = "generic";
        this.view = "modes";
        this.modeIndex = 0;

        const root = schema.root;
        this.E = {};
        for (const name of ["Button", "GameModeId", "CommunicationBackendId", "SocdType",
            "DigitalOutput", "StickDirectionButton"]) {
            this.E[name] = root.lookupEnum(name);
        }
    }

    // ---- helpers -------------------------------------------------------------------------------

    changed() {
        this.onChange(this.config);
    }

    id(enumName, name) {
        return this.E[enumName].values[name];
    }

    name(enumName, id) {
        return this.E[enumName].valuesById[id];
    }

    max(type, field) {
        return limitsFor(this.schema, type, field).max_count ?? Infinity;
    }

    get layout() {
        return LAYOUTS[this.layoutId];
    }

    // Layout buttons plus any others the config refers to, so nothing in the config is hidden.
    buttons(extra = []) {
        const list = [...this.layout.buttons];
        for (const b of extra) {
            const n = typeof b === "number" ? this.name("Button", b) : b;
            if (n && n !== "BTN_UNSPECIFIED" && !list.includes(n)) list.push(n);
        }
        return list;
    }

    // Default (Melee) label of a physical button: what's printed on most boxes.
    physicalLabel(button) {
        return MODE_ROLES.MODE_MELEE[button] ?? positionName(button);
    }

    roleLabel(modeIdName, button) {
        const roles = MODE_ROLES[modeIdName];
        if (!roles) return this.physicalLabel(button);
        return roles[button] ?? null;
    }

    modeTitle(mode, i) {
        return mode.name || MODE_NAMES[this.name("GameModeId", mode.mode_id)] || `Mode ${i + 1}`;
    }

    // ---- rendering -----------------------------------------------------------------------------

    setLayout(layoutId) {
        this.layoutId = layoutId;
        if (this.config) this.render();
    }

    load(config) {
        this.config = config;
        this.modeIndex = Math.min(this.modeIndex, Math.max(0, config.game_mode_configs.length - 1));
        this.render();
    }

    show(view, modeIndex) {
        this.view = view;
        if (modeIndex !== undefined) this.modeIndex = modeIndex;
        this.render();
        this.main.scrollIntoView?.({ block: "nearest" });
    }

    render() {
        this.renderNav();
        const views = {
            modes: () => this.renderModes(),
            startup: () => this.renderStartup(),
            keyboard: () => this.renderKeyboardModes(),
            custom: () => this.renderCustomModes(),
            rgb: () => this.renderRgb(),
            all: () => this.renderAll(),
        };
        this.main.replaceChildren(...[].concat((views[this.view] ?? views.modes)()));
    }

    renderNav() {
        const item = (view, label, hint) => el("button", {
            class: `nav-item${this.view === view ? " active" : ""}`,
            onclick: () => this.show(view),
        }, el("span", {}, label), hint ? el("small", {}, hint) : null);
        const items = [
            item("modes", "Game modes", `${this.config.game_mode_configs.length} modes`),
            el("div", { class: "nav-heading" }, "Advanced"),
            item("startup", "Startup & connections", "Console, USB, hold-on-plug-in"),
            item("keyboard", "Keyboard layouts", `${this.config.keyboard_modes.length} defined`),
            item("custom", "Custom modes", `${this.config.custom_modes.length} defined`),
        ];
        if (this.layout.rgb || this.config.rgb_configs.length) {
            items.push(item("rgb", "Lighting", `${this.config.rgb_configs.length} defined`));
        }
        items.push(item("all", "All settings", "Every field, unformatted"));
        this.nav.replaceChildren(...items);
    }

    // ---- controller diagram --------------------------------------------------------------------

    // label(button) -> { main, sub, cls, title }; onPick(button) on click.
    diagram(buttons, label, onPick, { compact = false } = {}) {
        const board = el("div", { class: `diagram${compact ? " compact" : ""}` });
        const extras = el("div", { class: "diagram-extras" });
        for (const button of buttons) {
            const info = label(button);
            const node = el("button", {
                class: `pad ${info.cls ?? ""}`,
                title: info.title ?? "",
                "data-button": button,
                type: "button",
                onclick: () => onPick(button),
            }, el("span", { class: "pad-main" }, info.main ?? ""),
            info.sub ? el("span", { class: "pad-sub" }, info.sub) : null);
            const pos = buttonPosition(button);
            if (pos && this.layout.buttons.includes(button)) {
                node.style.left = `${((pos[0] + DIAGRAM_MARGIN) / DIAGRAM_W) * 100}%`;
                node.style.top = `${((pos[1] + DIAGRAM_MARGIN) / DIAGRAM_H) * 100}%`;
                board.append(node);
            } else {
                node.classList.add("loose");
                extras.append(node);
            }
        }
        const wrap = el("div", { class: "diagram-wrap" }, board);
        if (extras.childElementCount) {
            wrap.append(el("div", { class: "hint" }, "Not on this controller's layout:"), extras);
        }
        return wrap;
    }

    // Modal with a diagram for picking one button (multi = false) or several (up to max).
    pickButtons({ title, text, selected = [], multi = false, max = 1, labelFor, extraActions = [], grid = false }) {
        return new Promise((resolve) => {
            const chosen = new Set(selected);
            const dialog = el("dialog", { class: "modal" });
            const counter = el("span", { class: "hint" });
            const done = (value) => {
                dialog.close();
                dialog.remove();
                resolve(value);
            };
            const draw = () => {
                if (grid) {
                    body.replaceChildren(this.buttonGrid(this.buttons(selected), labelFor, chosen, (b) => done([b])));
                    return;
                }
                const board = this.diagram(this.buttons(selected), (b) => ({
                    ...labelFor(b),
                    cls: `${labelFor(b).cls ?? ""} ${chosen.has(b) ? "selected" : ""}`,
                }), (b) => {
                    if (!multi) return done([b]);
                    if (chosen.has(b)) chosen.delete(b);
                    else if (chosen.size < max) chosen.add(b);
                    draw();
                });
                body.replaceChildren(board);
                if (multi) counter.textContent = `${chosen.size} of up to ${max} selected`;
            };
            const body = el("div");
            dialog.append(
                el("h3", {}, title),
                text ? el("p", { class: "hint" }, text) : null,
                body,
                el("div", { class: "actions" },
                    multi ? counter : null,
                    el("span", { class: "spacer" }),
                    ...extraActions.map(([label, value]) => el("button", { onclick: () => done(value) }, label)),
                    multi ? el("button", { onclick: () => done([]) }, "Clear") : null,
                    el("button", { autofocus: true, onclick: () => done(null) }, "Cancel"),
                    multi ? el("button", { class: "primary", onclick: () => done([...chosen]) }, "Done") : null),
            );
            dialog.addEventListener("cancel", (e) => { e.preventDefault(); done(null); });
            document.body.append(dialog);
            draw();
            dialog.showModal();
        });
    }

    // Plain grid of buttons (for picking a function, where positions don't mean anything).
    buttonGrid(buttons, labelFor, chosen, onPick) {
        const rank = (b) => {
            const i = PICKER_ORDER.indexOf(b);
            const unused = (labelFor(b).cls ?? "").includes("unused");
            return (unused ? 1000 : 0) + (i < 0 ? 500 : i);
        };
        return el("div", { class: "button-grid" }, ...[...buttons].sort((a, b) => rank(a) - rank(b)).map((b) => {
            const info = labelFor(b);
            return el("button", {
                type: "button",
                class: `grid-item ${info.cls ?? ""} ${chosen.has(b) ? "selected" : ""}`,
                "data-button": b,
                onclick: () => onPick(b),
            }, info.main || positionName(b));
        }));
    }

    chips(buttonIds, labelFor) {
        if (!buttonIds.length) return el("span", { class: "hint" }, "None");
        return el("span", { class: "chips" }, ...buttonIds.map((id, i) => [
            i ? el("span", { class: "plus" }, "+") : null,
            el("span", { class: "chip" }, labelFor(this.name("Button", id))),
        ]));
    }

    // Button-combo field (mode switch or hold-on-plug-in), using physical labels.
    comboEditor(list, max, { title, text }) {
        const wrap = el("div", { class: "combo" });
        const draw = () => wrap.replaceChildren(
            this.chips(list, (b) => this.physicalLabel(b)),
            el("button", {
                class: "small",
                onclick: async () => {
                    const picked = await this.pickButtons({
                        title, text, multi: true, max,
                        selected: list.map((id) => this.name("Button", id)),
                        labelFor: (b) => ({ main: this.physicalLabel(b) }),
                    });
                    if (picked === null) return;
                    list.splice(0, list.length, ...picked.map((b) => this.id("Button", b)));
                    draw();
                    this.changed();
                },
            }, "Change"),
        );
        draw();
        return wrap;
    }

    // ---- game mode tabs ------------------------------------------------------------------------

    renderModes() {
        const modes = this.config.game_mode_configs;
        const tabs = el("div", { class: "tabs", role: "tablist" },
            ...modes.map((mode, i) => el("button", {
                class: `tab${i === this.modeIndex ? " active" : ""}`,
                role: "tab",
                onclick: () => this.show("modes", i),
            }, this.modeTitle(mode, i),
            this.startupBackendsFor(i).length ? el("span", { class: "dot", title: "Starts in this mode" }) : null)),
            el("button", {
                class: "tab add",
                disabled: modes.length >= this.max("Config", "game_mode_configs"),
                onclick: () => this.addMode(),
            }, "+ Add mode"));
        if (!modes.length) {
            return [tabs, el("p", { class: "hint" }, "No game modes. Add one to get started.")];
        }
        return [tabs, this.renderMode(modes[this.modeIndex], this.modeIndex)];
    }

    startupBackendsFor(index) {
        return this.config.communication_backend_configs.filter(
            (b) => b.default_mode_config === index + 1 &&
                this.name("CommunicationBackendId", b.backend_id) !== "COMMS_BACKEND_CONFIGURATOR");
    }

    addMode() {
        const sub = this.schema.root.lookupType("GameModeConfig");
        const mode = sub.toObject(sub.create(), { defaults: true, arrays: true, enums: Number });
        mode.mode_id = this.id("GameModeId", "MODE_MELEE");
        this.config.game_mode_configs.push(mode);
        this.changed();
        this.show("modes", this.config.game_mode_configs.length - 1);
    }

    deleteMode(index) {
        const title = this.modeTitle(this.config.game_mode_configs[index], index);
        if (!confirm(`Delete the "${title}" mode?`)) return;
        this.config.game_mode_configs.splice(index, 1);
        // Keep the startup references pointing at the same modes.
        for (const b of this.config.communication_backend_configs) {
            if (b.default_mode_config === index + 1) b.default_mode_config = this.config.game_mode_configs.length ? 1 : 0;
            else if (b.default_mode_config > index + 1) b.default_mode_config--;
        }
        this.changed();
        this.show("modes", Math.max(0, index - 1));
    }

    renderMode(mode, index) {
        const modeName = this.name("GameModeId", mode.mode_id);
        const panel = el("div", { class: "mode" });

        // Header: name, game, delete.
        const gameSelect = el("select", {
            onchange: (e) => {
                mode.mode_id = Number(e.target.value);
                this.changed();
                this.render();
            },
        });
        for (const [n, id] of Object.entries(this.E.GameModeId.values)) {
            if (n === "MODE_UNSPECIFIED" && mode.mode_id !== id) continue;
            gameSelect.append(el("option", { value: id, selected: id === mode.mode_id }, MODE_NAMES[n] ?? n));
        }
        const nameMax = (limitsFor(this.schema, "GameModeConfig", "name").max_length ?? 17) - 1;
        panel.append(el("div", { class: "card mode-header" },
            el("label", { class: "field" }, el("span", {}, "Game"), gameSelect),
            el("label", { class: "field" }, el("span", {}, "Tab name (optional)"),
                el("input", {
                    type: "text", value: mode.name, maxlength: nameMax,
                    placeholder: MODE_NAMES[modeName] ?? "",
                    oninput: (e) => { mode.name = e.target.value; this.changed(); this.renderNavTabsLater(); },
                })),
            el("button", { class: "danger small", onclick: () => this.deleteMode(index) }, "Delete mode"),
        ));

        panel.append(this.renderStartupChoice(index));

        if (modeName === "MODE_KEYBOARD") {
            panel.append(this.renderIndexChoice(mode, "keyboard_mode_config", this.config.keyboard_modes,
                "Keyboard layout", (i) => `Keyboard layout ${i + 1}`, "keyboard",
                "Keyboard modes only work over USB."));
        } else if (modeName === "MODE_CUSTOM") {
            panel.append(this.renderIndexChoice(mode, "custom_mode_config", this.config.custom_modes,
                "Custom mode", (i) => `Custom mode ${i + 1}`, "custom"));
        }

        panel.append(this.renderRemaps(mode, modeName));
        panel.append(this.renderModeSwitch(mode));

        if (modeName === "MODE_MELEE") panel.append(this.renderMeleeOptions());
        else if (modeName === "MODE_PROJECT_M") panel.append(this.renderProjectMOptions());
        if (modeName !== "MODE_MELEE" && modeName !== "MODE_KEYBOARD") panel.append(this.renderSocd(mode, modeName));

        if (this.layout.rgb || mode.rgb_config) {
            panel.append(this.renderIndexChoice(mode, "rgb_config", this.config.rgb_configs,
                "Lighting", (i) => `Lighting profile ${i + 1}`, "rgb"));
        }
        return panel;
    }

    // Update tab labels as the name is typed, without re-rendering the input.
    renderNavTabsLater() {
        clearTimeout(this._tabTimer);
        this._tabTimer = setTimeout(() => {
            const tab = this.main.querySelectorAll(".tab")[this.modeIndex];
            const mode = this.config.game_mode_configs[this.modeIndex];
            if (tab && mode) tab.firstChild.textContent = this.modeTitle(mode, this.modeIndex);
        }, 150);
    }

    renderStartupChoice(index) {
        const backends = this.config.communication_backend_configs;
        const rows = backends
            .map((b, bi) => ({ b, bi, n: this.name("CommunicationBackendId", b.backend_id) }))
            .filter(({ n }) => n !== "COMMS_BACKEND_CONFIGURATOR");
        const card = el("div", { class: "card" }, el("h3", {}, "Start in this mode"));
        if (!rows.length) {
            card.append(el("p", { class: "hint" }, "No connections are set up (see Startup & connections)."));
            return card;
        }
        card.append(el("p", { class: "hint" },
            "Which mode the controller is in right after you plug it in, per connection. Switch modes while playing with the button combo below."));
        const list = el("div", { class: "checks" });
        for (const { b, n } of rows) {
            const on = b.default_mode_config === index + 1;
            const current = b.default_mode_config > 0 ? this.config.game_mode_configs[b.default_mode_config - 1] : null;
            list.append(el("label", { class: "check", title: on ? "To change this, open the mode it should start in and tick it there." : "" },
                el("input", {
                    type: "checkbox", checked: on, disabled: on,
                    onchange: () => { b.default_mode_config = index + 1; this.changed(); this.render(); },
                }),
                el("span", {}, BACKEND_NAMES[n] ?? n),
                !on && current ? el("small", { class: "hint" }, ` (now: ${this.modeTitle(current, b.default_mode_config - 1)})`) : null));
        }
        card.append(list);
        return card;
    }

    renderIndexChoice(mode, field, list, label, itemName, view, note) {
        const select = el("select", {
            onchange: (e) => { mode[field] = Number(e.target.value); this.changed(); },
        }, el("option", { value: 0, selected: !mode[field] }, "None"),
        ...list.map((_, i) => el("option", { value: i + 1, selected: mode[field] === i + 1 }, itemName(i))));
        return el("div", { class: "card" },
            el("h3", {}, label),
            el("div", { class: "inline" }, select,
                el("button", { class: "small", onclick: () => this.show(view) }, `Edit ${label.toLowerCase()}s`)),
            note ? el("p", { class: "hint" }, note) : null);
    }

    // ---- remapping -----------------------------------------------------------------------------

    renderRemaps(mode, modeName) {
        const card = el("div", { class: "card" });
        const remaps = mode.button_remapping;
        const targetOf = (b) => {
            const r = remaps.find((m) => this.name("Button", m.physical_button) === b);
            return r ? this.name("Button", r.activates) : b;
        };
        const funcLabel = (b) => this.roleLabel(modeName, b) ?? positionName(b);
        const buttons = this.buttons(remaps.flatMap((r) => [r.physical_button, r.activates]));

        const unused = buttons.filter((b) => this.roleLabel(modeName, b) &&
            !buttons.some((p) => targetOf(p) === b));

        card.append(
            el("div", { class: "card-title" },
                el("h3", {}, "Button layout"),
                remaps.length ? el("button", {
                    class: "small",
                    onclick: () => { remaps.length = 0; this.changed(); this.render(); },
                }, "Reset all") : null),
            el("p", { class: "hint" }, "Click a button to choose what it does in this mode."),
            this.diagram(buttons, (b) => {
                const t = targetOf(b);
                const moved = t !== b;
                return {
                    main: funcLabel(t) ?? "",
                    sub: moved ? `was ${funcLabel(b) ?? positionName(b)}` : null,
                    cls: `${moved ? "remapped" : ""} ${this.roleLabel(modeName, t) ? "" : "unused"}`,
                    title: moved ? `Remapped: does ${funcLabel(t)} instead of ${funcLabel(b)}` : positionName(b),
                };
            }, async (b) => {
                const picked = await this.pickButtons({
                    title: `What should the "${funcLabel(targetOf(b))}" button do?`,
                    text: "Pick a function. Its original button keeps working too.",
                    grid: true,
                    selected: [targetOf(b)],
                    labelFor: (f) => ({ main: funcLabel(f) ?? "", cls: this.roleLabel(modeName, f) ? "" : "unused" }),
                    extraActions: targetOf(b) !== b ? [["Reset to default", [b]]] : [],
                });
                if (!picked) return;
                const target = picked[0];
                const i = remaps.findIndex((m) => this.name("Button", m.physical_button) === b);
                if (i >= 0) remaps.splice(i, 1);
                if (target !== b) {
                    remaps.push({ physical_button: this.id("Button", b), activates: this.id("Button", target) });
                }
                this.changed();
                this.render();
            }),
        );
        if (unused.length) {
            card.append(el("p", { class: "notice warn" },
                `No button is set to: ${unused.map(funcLabel).join(", ")}.`));
        }
        return card;
    }

    renderModeSwitch(mode) {
        const max = limitsFor(this.schema, "GameModeConfig", "activation_binding").max_count ?? 4;
        return el("div", { class: "card" },
            el("h3", {}, "Switch to this mode while playing"),
            el("p", { class: "hint" },
                "Press these buttons together. Uses the physical buttons (default labels), ignoring remaps."),
            this.comboEditor(mode.activation_binding, max, {
                title: "Mode switch combo",
                text: `Pick up to ${max} buttons to press together.`,
            }));
    }

    renderSocd(mode, modeName) {
        const pairs = mode.socd_pairs;
        const max = this.max("GameModeConfig", "socd_pairs");
        const card = el("div", { class: "card" },
            el("h3", {}, "Opposite directions (SOCD)"),
            el("p", { class: "hint" }, "What happens when both buttons of a pair are held, e.g. Left and Right."));
        const buttonSelect = (obj, key) => {
            const s = el("select", { onchange: (e) => { obj[key] = Number(e.target.value); this.changed(); } });
            for (const b of this.buttons([obj[key]])) {
                const id = this.id("Button", b);
                s.append(el("option", { value: id, selected: id === obj[key] }, this.roleLabel(modeName, b) ?? positionName(b)));
            }
            return s;
        };
        const table = el("div", { class: "socd" });
        pairs.forEach((pair, i) => {
            const type = el("select", { onchange: (e) => { pair.socd_type = Number(e.target.value); this.changed(); } });
            for (const [n, id] of Object.entries(this.E.SocdType.values)) {
                type.append(el("option", { value: id, selected: id === pair.socd_type }, SOCD_NAMES[n] ?? n));
            }
            table.append(el("div", { class: "socd-row" },
                buttonSelect(pair, "button_dir1"), el("span", {}, "+"), buttonSelect(pair, "button_dir2"),
                type,
                el("button", { class: "small danger", onclick: () => { pairs.splice(i, 1); this.changed(); this.render(); } }, "Remove")));
        });
        card.append(table, el("button", {
            class: "small",
            disabled: pairs.length >= max,
            onclick: () => {
                pairs.push({ button_dir1: this.id("Button", "BTN_LF3"), button_dir2: this.id("Button", "BTN_LF1"), socd_type: this.id("SocdType", "SOCD_2IP") });
                this.changed();
                this.render();
            },
        }, "Add pair"));
        return card;
    }

    // ---- per-game options ----------------------------------------------------------------------

    toggle(obj, key, label, help) {
        return el("label", { class: "check" },
            el("input", { type: "checkbox", checked: !!obj[key], onchange: (e) => { obj[key] = e.target.checked; this.changed(); } }),
            el("span", {}, label, help ? el("small", { class: "hint block" }, help) : null));
    }

    ensure(key) {
        if (!this.config[key]) {
            const type = this.schema.Config.fields[key].resolvedType;
            this.config[key] = type.toObject(type.create(), { defaults: true, arrays: true, enums: Number });
        }
        return this.config[key];
    }

    renderMeleeOptions() {
        const opts = this.ensure("melee_options");
        const card = el("div", { class: "card" },
            el("h3", {}, "Melee options"),
            el("p", { class: "hint" }, "Shared by every Melee mode. Left + Right and Up + Down always cancel out (neutral SOCD), as the ruleset requires."),
            this.toggle(opts, "crouch_walk_os", "Crouch-walk option select",
                "Down-diagonals use (61, -56) even without shield, so getting hit while crouching puts you in walk instead of crouch. The ruleset lists this coordinate as allowed."));
        if (opts.custom_airdodge) {
            card.append(el("p", { class: "notice warn" },
                `This config sets a custom airdodge angle (${opts.custom_airdodge.x}, ${opts.custom_airdodge.y}). ` +
                "It isn't offered here because many values break the ruleset's airdodge angle rules. ",
                el("button", { class: "small", onclick: () => { opts.custom_airdodge = null; this.changed(); this.render(); } }, "Use the default angle")));
        }
        return card;
    }

    renderProjectMOptions() {
        const opts = this.ensure("project_m_options");
        const card = el("div", { class: "card" },
            el("h3", {}, "Project M / P+ options"),
            el("p", { class: "hint" }, "Shared by every Project M mode."),
            this.toggle(opts, "true_z_press", "True Z press",
                "Z sends a real Z press instead of the shield + A grab macro (the macro lets you L-cancel with Z without tech lockout; Mod X + Z still gives true Z)."),
            this.toggle(opts, "disable_ledgedash_socd_override", "Disable ledgedash SOCD override",
                "Turns off the full-horizontal override when Left and Right are both held."));
        const custom = !!opts.custom_airdodge;
        const coords = el("div", { class: "inline" });
        const coordInput = (k) => el("label", { class: "field small" }, el("span", {}, k.toUpperCase()),
            el("input", {
                type: "number", min: 0, max: 100, value: opts.custom_airdodge?.[k] ?? 0,
                onchange: (e) => {
                    const v = Math.max(0, Math.min(100, Math.round(Number(e.target.value)) || 0));
                    e.target.value = v;
                    opts.custom_airdodge[k] = v;
                    this.changed();
                },
            }));
        if (custom) coords.append(coordInput("x"), coordInput("y"));
        card.append(el("label", { class: "check" },
            el("input", {
                type: "checkbox", checked: custom,
                onchange: (e) => { opts.custom_airdodge = e.target.checked ? { x: 0, y: 0 } : null; this.changed(); this.render(); },
            }),
            el("span", {}, "Custom airdodge angle", el("small", { class: "hint block" }, "Mod X + shield + diagonal. Values 0 to 100."))), coords);
        return card;
    }

    // ---- startup & connections -----------------------------------------------------------------

    renderStartup() {
        const cfg = this.config;
        const backends = cfg.communication_backend_configs;
        const maxBackends = this.max("Config", "communication_backend_configs");
        const backendLabel = (b, i) => `${BACKEND_NAMES[this.name("CommunicationBackendId", b.backend_id)] ?? "Unset"} (#${i + 1})`;
        const refSelect = (key, emptyLabel) => el("select", {
            onchange: (e) => { cfg[key] = Number(e.target.value); this.changed(); },
        }, el("option", { value: 0, selected: !cfg[key] }, emptyLabel),
        ...backends.map((b, i) => el("option", { value: i + 1, selected: cfg[key] === i + 1 }, backendLabel(b, i))));

        const intro = el("div", { class: "card" },
            el("h2", {}, "Startup & connections"),
            el("p", {}, "When you plug the controller in, it picks a connection like this:"),
            el("ol", { class: "steps" },
                el("li", {}, "If you're holding one of the button combos below, it uses that connection."),
                el("li", {}, "Otherwise it detects what it's plugged into. A GameCube, Wii or GameCube adapter uses the GameCube entry; a PC or other USB host uses ",
                    refSelect("default_usb_backend_config", "(not set)"), "."),
                el("li", {}, "If that doesn't find one, it uses ", refSelect("default_backend_config", "(not set)"), "."),
            ),
            !cfg.default_usb_backend_config && !cfg.default_backend_config
                ? el("p", { class: "notice error" }, "No connection is picked for a PC, so plugging into USB starts this configurator instead of a gamepad. Pick one above.")
                : null,
            el("p", { class: "hint" }, "The mode it starts in is picked per connection, here or in each game mode's tab."));

        const list = el("div", { class: "card" }, el("h3", {}, "Connections"));
        const supported = this.layout.backends;
        backends.forEach((b, i) => {
            const current = this.name("CommunicationBackendId", b.backend_id);
            const typeSelect = el("select", {
                onchange: (e) => { b.backend_id = Number(e.target.value); this.changed(); this.render(); },
            });
            for (const n of supported.includes(current) || current === "COMMS_BACKEND_UNSPECIFIED" ? supported : [...supported, current]) {
                const id = this.id("CommunicationBackendId", n);
                typeSelect.append(el("option", { value: id, selected: id === b.backend_id },
                    `${BACKEND_NAMES[n] ?? n}${supported.includes(n) ? "" : " (not supported on this controller)"}`));
            }
            const modeSelect = el("select", {
                onchange: (e) => { b.default_mode_config = Number(e.target.value); this.changed(); },
            }, el("option", { value: 0, selected: !b.default_mode_config }, "No mode"),
            ...cfg.game_mode_configs.map((m, mi) => el("option", { value: mi + 1, selected: b.default_mode_config === mi + 1 }, this.modeTitle(m, mi))));
            const holdMax = limitsFor(this.schema, "CommunicationBackendConfig", "activation_binding").max_count ?? 2;
            const isConfigurator = current === "COMMS_BACKEND_CONFIGURATOR";
            list.append(el("div", { class: "backend" },
                el("label", { class: "field" }, el("span", {}, "Connection"), typeSelect),
                el("div", { class: "field" }, el("span", {}, "Hold while plugging in"),
                    this.comboEditor(b.activation_binding, holdMax, {
                        title: `Hold to start as ${BACKEND_NAMES[current] ?? current}`,
                        text: `Pick up to ${holdMax} buttons to hold while plugging in.`,
                    })),
                isConfigurator ? el("span") : el("label", { class: "field" }, el("span", {}, "Starts in mode"), modeSelect),
                el("button", { class: "small danger", onclick: () => this.removeBackend(i) }, "Remove")));
        });
        list.append(el("button", {
            class: "small",
            disabled: backends.length >= maxBackends,
            onclick: () => {
                const t = this.schema.root.lookupType("CommunicationBackendConfig");
                const b = t.toObject(t.create(), { defaults: true, arrays: true, enums: Number });
                b.backend_id = this.id("CommunicationBackendId", supported[0]);
                b.default_mode_config = cfg.game_mode_configs.length ? 1 : 0;
                backends.push(b);
                this.changed();
                this.render();
            },
        }, "Add connection"));
        list.append(el("p", { class: "hint" },
            "Holding Start while plugging into USB always enters the firmware-update bootloader, whatever is set here."));
        return [intro, list];
    }

    removeBackend(index) {
        const cfg = this.config;
        const n = this.name("CommunicationBackendId", cfg.communication_backend_configs[index].backend_id);
        if (n === "COMMS_BACKEND_CONFIGURATOR" &&
            !confirm("Without a configurator connection you can't get back to this page by holding a button. Remove it anyway?")) {
            return;
        }
        cfg.communication_backend_configs.splice(index, 1);
        for (const key of ["default_backend_config", "default_usb_backend_config"]) {
            if (cfg[key] === index + 1) cfg[key] = 0;
            else if (cfg[key] > index + 1) cfg[key]--;
        }
        // Removing the PC default would leave USB with nothing to start (the firmware then falls
        // back to the configurator): move it to the first remaining USB gamepad connection.
        if (!cfg.default_usb_backend_config) {
            const usb = cfg.communication_backend_configs.findIndex((b) => USB_GAMEPAD_BACKENDS.includes(this.name("CommunicationBackendId", b.backend_id)));
            if (usb >= 0) cfg.default_usb_backend_config = usb + 1;
        }
        this.changed();
        this.render();
    }

    // ---- keyboard layouts ----------------------------------------------------------------------

    removeIndexed(listKey, refKey, index) {
        this.config[listKey].splice(index, 1);
        for (const m of this.config.game_mode_configs) {
            if (m[refKey] === index + 1) m[refKey] = 0;
            else if (m[refKey] > index + 1) m[refKey]--;
        }
        this.changed();
        this.render();
    }

    usedBy(refKey, index) {
        const names = this.config.game_mode_configs
            .map((m, i) => (m[refKey] === index + 1 ? this.modeTitle(m, i) : null)).filter(Boolean);
        return names.length ? `Used by: ${names.join(", ")}` : "Not used by any game mode";
    }

    addIndexed(listKey, typeName) {
        const t = this.schema.root.lookupType(typeName);
        this.config[listKey].push(t.toObject(t.create(), { defaults: true, arrays: true, enums: Number }));
        this.changed();
        this.render();
    }

    renderKeyboardModes() {
        const modes = this.config.keyboard_modes;
        const out = [el("div", { class: "card" },
            el("h2", {}, "Keyboard layouts"),
            el("p", { class: "hint" }, "Make the controller type keys instead of acting as a gamepad (USB only). Use one from a game mode with the game set to Keyboard."))];
        modes.forEach((km, i) => {
            const keyOf = (b) => km.buttons_to_keycodes.find((m) => this.name("Button", m.button) === b);
            const buttons = this.buttons(km.buttons_to_keycodes.map((m) => m.button));
            out.push(el("div", { class: "card" },
                el("div", { class: "card-title" },
                    el("h3", {}, `Keyboard layout ${i + 1}`),
                    el("button", { class: "small danger", onclick: () => this.removeIndexed("keyboard_modes", "keyboard_mode_config", i) }, "Delete")),
                el("p", { class: "hint" }, `${this.usedBy("keyboard_mode_config", i)}. Click a button to set its key.`),
                this.diagram(buttons, (b) => {
                    const m = keyOf(b);
                    return { main: m && m.keycode ? KEYCODES[m.keycode] ?? `0x${m.keycode.toString(16)}` : "", sub: this.physicalLabel(b), cls: m && m.keycode ? "" : "unused" };
                }, async (b) => {
                    const code = await this.pickKey(this.physicalLabel(b), keyOf(b)?.keycode ?? 0);
                    if (code === null) return;
                    const idx = km.buttons_to_keycodes.findIndex((m) => this.name("Button", m.button) === b);
                    if (idx >= 0) km.buttons_to_keycodes.splice(idx, 1);
                    if (code) km.buttons_to_keycodes.push({ button: this.id("Button", b), keycode: code });
                    this.changed();
                    this.render();
                })));
        });
        out.push(el("button", {
            class: "small",
            disabled: modes.length >= this.max("Config", "keyboard_modes"),
            onclick: () => this.addIndexed("keyboard_modes", "KeyboardModeConfig"),
        }, "Add keyboard layout"));
        return out;
    }

    pickKey(buttonLabel, current) {
        return new Promise((resolve) => {
            const select = el("select", { size: 12, class: "keylist" },
                ...Object.entries(KEYCODES).map(([code, name]) => el("option", { value: code, selected: Number(code) === current }, name)));
            const dialog = el("dialog", { class: "modal narrow" });
            const done = (v) => { dialog.close(); dialog.remove(); resolve(v); };
            select.addEventListener("dblclick", () => done(Number(select.value)));
            dialog.append(el("h3", {}, `Key for "${buttonLabel}"`), select,
                el("div", { class: "actions" }, el("span", { class: "spacer" }),
                    el("button", { onclick: () => done(null) }, "Cancel"),
                    el("button", { class: "primary", onclick: () => done(Number(select.value)) }, "OK")));
            dialog.addEventListener("cancel", (e) => { e.preventDefault(); done(null); });
            document.body.append(dialog);
            dialog.showModal();
            select.focus();
        });
    }

    // ---- custom modes --------------------------------------------------------------------------

    renderCustomModes() {
        const modes = this.config.custom_modes;
        const type = this.schema.root.lookupType("CustomModeConfig");
        const out = [el("div", { class: "card" },
            el("h2", {}, "Custom modes"),
            el("p", { class: "hint" }, "Build a gamepad mode from scratch. Use one from a game mode with the game set to Custom. Not covered by the Melee ruleset."))];
        modes.forEach((cm, i) => {
            const mappingTable = (field, enumName, names) => {
                const list = cm[field];
                const outputs = Object.entries(this.E[enumName].values).filter(([n]) => !n.endsWith("UNSPECIFIED"));
                const grid = el("div", { class: "mapping-grid" });
                outputs.forEach(([n], oi) => {
                    const s = el("select", {
                        onchange: (e) => {
                            while (list.length <= oi) list.push(0);
                            list[oi] = Number(e.target.value);
                            while (list.length && !list[list.length - 1]) list.pop();
                            this.changed();
                        },
                    }, el("option", { value: 0 }, "—"),
                    ...this.buttons(list).map((b) => {
                        const id = this.id("Button", b);
                        return el("option", { value: id, selected: list[oi] === id }, this.physicalLabel(b));
                    }));
                    grid.append(el("label", { class: "field" }, el("span", {}, names[n] ?? n), s));
                });
                return grid;
            };
            const rest = el("div", { class: "fields" });
            for (const f of ["stick_range", "analog_trigger_mappings", "modifiers", "button_combo_mappings"]) {
                rest.append(this.raw.renderField(type, type.fields[f], cm));
            }
            out.push(el("div", { class: "card" },
                el("div", { class: "card-title" },
                    el("h3", {}, `Custom mode ${i + 1}`),
                    el("button", { class: "small danger", onclick: () => this.removeIndexed("custom_modes", "custom_mode_config", i) }, "Delete")),
                el("p", { class: "hint" }, this.usedBy("custom_mode_config", i)),
                el("h4", {}, "Buttons"), mappingTable("digital_button_mappings", "DigitalOutput", DIGITAL_OUTPUT_NAMES),
                el("h4", {}, "Stick directions"), mappingTable("stick_direction_mappings", "StickDirectionButton", STICK_DIRECTION_NAMES),
                el("h4", {}, "Analog"), rest));
        });
        out.push(el("button", {
            class: "small",
            disabled: modes.length >= this.max("Config", "custom_modes"),
            onclick: () => this.addIndexed("custom_modes", "CustomModeConfig"),
        }, "Add custom mode"));
        return out;
    }

    // ---- lighting and raw ----------------------------------------------------------------------

    renderRgb() {
        const type = this.schema.Config;
        return el("div", { class: "card" },
            el("h2", {}, "Lighting"),
            this.layout.rgb ? null : el("p", { class: "notice warn" }, "This controller has no per-key LEDs."),
            el("div", { class: "fields" },
                this.raw.renderField(type, type.fields.rgb_brightness, this.config),
                this.raw.renderField(type, type.fields.rgb_configs, this.config)));
    }

    renderAll() {
        const box = el("div");
        this.raw.container = box;
        this.raw.render(this.config);
        return el("div", { class: "card" },
            el("h2", {}, "All settings"),
            el("p", { class: "hint" },
                "Every field in the config, straight from the schema. Buttons use HayBox's position names. " +
                "Fields that point at another list are 1-based positions in it (0 = none)."),
            box);
    }
}

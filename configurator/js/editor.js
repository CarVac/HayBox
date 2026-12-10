// Schema-driven config editor: renders any protobufjs Type as a form bound to a plain object
// (as produced by schema.configToObject). Repeated fields get add/remove controls limited by
// config.options max_count, strings by max_length.

import { limitsFor } from "./schema.js";

// The standard HayBox/B0XX positional names, and what each one is on the default layout.
export const BUTTON_ROLES = {
    BTN_LF1: "Right", BTN_LF2: "Down", BTN_LF3: "Left", BTN_LF4: "L",
    BTN_LT1: "Mod X", BTN_LT2: "Mod Y",
    BTN_MB1: "Start", BTN_MB2: "Home", BTN_MB3: "Select",
    BTN_RT1: "A", BTN_RT2: "C-Down", BTN_RT3: "C-Left", BTN_RT4: "C-Up", BTN_RT5: "C-Right",
    BTN_RF1: "B", BTN_RF2: "X", BTN_RF3: "Z", BTN_RF4: "Up",
    BTN_RF5: "R", BTN_RF6: "Y", BTN_RF7: "Lightshield", BTN_RF8: "Midshield",
};

const INT_RANGES = {
    int32: [-2147483648, 2147483647], sint32: [-2147483648, 2147483647],
    sfixed32: [-2147483648, 2147483647], uint32: [0, 4294967295], fixed32: [0, 4294967295],
    int64: [Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER],
    sint64: [Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER],
    uint64: [0, Number.MAX_SAFE_INTEGER],
};

function humanize(name) {
    return name.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
}

function enumLabel(enumType, name) {
    const role = BUTTON_ROLES[name];
    if (role) return `${name.replace("BTN_", "")} (${role})`;
    // Drop the common prefix (MODE_, COMMS_BACKEND_, SOCD_, GP_, ...) for readability.
    const prefixes = Object.keys(enumType.values).map((n) => n.split("_")[0]);
    const common = prefixes.every((p) => p === prefixes[0]) ? prefixes[0] + "_" : "";
    return name.startsWith(common) ? name.slice(common.length) : name;
}

function comment(field) {
    return (field.comment || "").replace(/\s+/g, " ").trim();
}

export function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
        if (k === "class") node.className = v;
        else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
        else if (v !== undefined && v !== null && v !== false) node.setAttribute(k, v);
    }
    for (const child of children.flat()) {
        if (child !== null && child !== undefined) {
            node.append(child instanceof Node ? child : document.createTextNode(child));
        }
    }
    return node;
}

export class ConfigEditor {
    constructor(container, schema, onChange) {
        this.container = container;
        this.schema = schema;
        this.onChange = onChange || (() => {});
    }

    render(object) {
        this.object = object;
        this.container.replaceChildren(this.renderMessage(this.schema.Config, object, true));
    }

    changed() {
        this.onChange(this.object);
    }

    renderMessage(type, obj, open = false) {
        const body = el("div", { class: "fields" });
        for (const field of type.fieldsArray) {
            body.append(this.renderField(type, field, obj));
        }
        return body;
    }

    renderField(type, field, obj) {
        const label = humanize(field.name);
        const help = comment(field);
        const limits = limitsFor(this.schema, type.name, field.name);

        if (field.repeated) {
            return this.renderRepeated(type, field, obj, label, help, limits);
        }
        if (field.resolvedType && field.resolvedType.fieldsArray) {
            const sub = field.resolvedType;
            const box = el("details", { class: "message" });
            const summary = el("summary", { title: help }, label);
            box.append(summary);
            if (obj[field.name] === null || obj[field.name] === undefined) {
                box.append(
                    el("button", {
                        class: "small",
                        onclick: () => {
                            obj[field.name] = sub.toObject(sub.create(), { defaults: true, arrays: true, enums: Number });
                            box.replaceWith(this.renderField(type, field, obj));
                            this.changed();
                        },
                    }, `Add ${label.toLowerCase()}`),
                );
            } else {
                box.append(this.renderMessage(sub, obj[field.name]));
            }
            return box;
        }
        return el("label", { class: "row", title: help },
            el("span", { class: "name" }, label),
            this.renderScalar(field, () => obj[field.name], (v) => { obj[field.name] = v; this.changed(); }, limits),
            help ? el("small", { class: "help" }, help) : null,
        );
    }

    renderRepeated(type, field, obj, label, help, limits) {
        const list = obj[field.name] ?? (obj[field.name] = []);
        const max = limits.max_count;
        const box = el("details", { class: "message repeated" });
        const count = el("span", { class: "count" });
        box.append(el("summary", { title: help }, label, " ", count));
        if (help) box.append(el("small", { class: "help" }, help));
        const items = el("ol", { class: "items" });
        box.append(items);

        const isMessage = field.resolvedType && field.resolvedType.fieldsArray;
        const addButton = el("button", { class: "small" }, "Add");

        const refresh = () => {
            count.textContent = `(${list.length}${max ? ` / ${max}` : ""})`;
            addButton.disabled = max !== undefined && list.length >= max;
            items.replaceChildren(
                ...list.map((value, i) => {
                    const remove = el("button", {
                        class: "small danger",
                        title: "Remove",
                        onclick: (e) => {
                            e.preventDefault();
                            list.splice(i, 1);
                            refresh();
                            this.changed();
                        },
                    }, "Remove");
                    if (isMessage) {
                        const sub = field.resolvedType;
                        const item = el("details", { class: "message item" },
                            el("summary", {}, this.itemSummary(sub, value, i), " ", remove),
                            this.renderMessage(sub, value));
                        return el("li", {}, item);
                    }
                    return el("li", { class: "row" },
                        this.renderScalar(field, () => list[i], (v) => { list[i] = v; this.changed(); }, limits),
                        remove);
                }),
            );
        };

        addButton.addEventListener("click", (e) => {
            e.preventDefault();
            if (isMessage) {
                const sub = field.resolvedType;
                list.push(sub.toObject(sub.create(), { defaults: true, arrays: true, enums: Number }));
            } else if (field.resolvedType) {
                list.push(Object.values(field.resolvedType.values)[0]);
            } else {
                list.push(field.type === "bool" ? false : field.type === "string" ? "" : 0);
            }
            refresh();
            this.changed();
        });
        box.append(addButton);
        refresh();
        return box;
    }

    // A short title for an item in a repeated message list, e.g. "#1 MELEE" for a game mode.
    itemSummary(type, value, index) {
        const parts = [`#${index + 1}`];
        for (const key of ["name", "mode_id", "backend_id", "physical_button", "button_dir1", "button"]) {
            const field = type.fields[key];
            if (!field || value[key] === undefined || value[key] === "" || value[key] === 0) continue;
            if (field.resolvedType && !field.resolvedType.fieldsArray) {
                const name = field.resolvedType.valuesById[value[key]];
                parts.push(name ? enumLabel(field.resolvedType, name) : value[key]);
            } else {
                parts.push(String(value[key]));
            }
            break;
        }
        return parts.join(" ");
    }

    renderScalar(field, get, set, limits) {
        const value = get();
        if (field.resolvedType && !field.resolvedType.fieldsArray) {
            const enumType = field.resolvedType;
            const select = el("select", {
                onchange: (e) => set(Number(e.target.value)),
            });
            for (const [name, id] of Object.entries(enumType.values)) {
                select.append(el("option", { value: id, selected: id === value }, enumLabel(enumType, name)));
            }
            if (!(value in enumType.valuesById)) {
                select.append(el("option", { value, selected: true }, `Unknown (${value})`));
            }
            return select;
        }
        switch (field.type) {
            case "bool":
                return el("input", {
                    type: "checkbox",
                    checked: value,
                    onchange: (e) => set(e.target.checked),
                });
            case "string":
                return el("input", {
                    type: "text",
                    value,
                    maxlength: limits.max_length ? limits.max_length - 1 : undefined,
                    oninput: (e) => set(e.target.value),
                });
            case "bytes":
                return el("input", { type: "text", value: String(value ?? ""), disabled: true });
            case "float":
            case "double":
                return el("input", {
                    type: "number",
                    step: "any",
                    value,
                    onchange: (e) => set(Number(e.target.value)),
                });
            default: {
                let [min, max] = INT_RANGES[field.type] ?? [0, 255];
                if (limits.int_size === "IS_8") [min, max] = min < 0 ? [-128, 127] : [0, 255];
                if (limits.int_size === "IS_16") [min, max] = min < 0 ? [-32768, 32767] : [0, 65535];
                const input = el("input", {
                    type: "number",
                    step: 1,
                    min,
                    max,
                    value,
                    onchange: (e) => {
                        const v = Math.round(Number(e.target.value));
                        const clamped = Math.min(max, Math.max(min, Number.isFinite(v) ? v : 0));
                        e.target.value = clamped;
                        set(clamped);
                    },
                });
                return input;
            }
        }
    }
}

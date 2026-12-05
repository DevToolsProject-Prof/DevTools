import { formatBytes, formatDuration } from "../lib/core.mjs";

export { formatBytes, formatDuration };
export const $ = (selector, root = document) => root.querySelector(selector);
export const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

/** Tiny hyperscript helper. Strings are always inserted as text, never as HTML. */
export function h(tag, props = {}, ...children) {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(props || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (name === "class") element.className = value;
    else if (name === "dataset") Object.assign(element.dataset, value);
    else if (name === "value") element.value = value;
    else if (name === "checked" || name === "disabled" || name === "hidden") element[name] = Boolean(value);
    else if (name.startsWith("on") && typeof value === "function") element.addEventListener(name.slice(2).toLowerCase(), value);
    else element.setAttribute(name, value === true ? "" : String(value));
  }
  append(element, children);
  return element;
}

export function append(parent, children) {
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    parent.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return parent;
}

export function icon(name, extra = "") {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", `i ${extra}`.trim());
  svg.setAttribute("aria-hidden", "true");
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", `#i-${name}`);
  svg.append(use);
  return svg;
}

export function iconButton({ name, label, onClick, cls = "", pressed } = {}) {
  const button = h("button", { type: "button", class: `ibtn ${cls}`.trim(), title: label, "aria-label": label }, icon(name));
  if (pressed !== undefined) button.setAttribute("aria-pressed", String(Boolean(pressed)));
  if (onClick) button.addEventListener("click", (event) => onClick(event, button));
  return button;
}

export function textButton(label, onClick, cls = "btn", iconName = "") {
  const button = h("button", { type: "button", class: cls }, iconName ? icon(iconName, "sm") : null, label);
  if (onClick) button.addEventListener("click", (event) => onClick(event, button));
  return button;
}

/** A destructive button that arms on the first tap and fires on the second. */
export function trashButton({ label, onConfirm, cls = "ibtn danger", text = "", confirmLabel = "Tap again to confirm" }) {
  const button = h("button", { type: "button", class: cls, title: label, "aria-label": label }, icon("trash", text ? "sm" : ""), text || null);
  let timer = 0;
  const disarm = () => {
    clearTimeout(timer);
    button.classList.remove("is-armed");
    button.title = label;
    button.setAttribute("aria-label", label);
  };
  button.addEventListener("click", async (event) => {
    event.stopPropagation();
    if (!button.classList.contains("is-armed")) {
      button.classList.add("is-armed");
      button.title = confirmLabel;
      button.setAttribute("aria-label", confirmLabel);
      toast(confirmLabel);
      timer = window.setTimeout(disarm, 3200);
      return;
    }
    disarm();
    try { await onConfirm(); } catch (error) { toast(error.message, true); }
  });
  return button;
}

export function chip({ label, count, active, tone = "", onClick }) {
  const element = h("button", { type: "button", class: `chip${tone ? ` tone-${tone}` : ""}${active ? " is-active" : ""}`, "aria-pressed": String(Boolean(active)) }, label);
  if (count !== undefined && count !== null) element.append(h("span", { class: "n" }, count));
  element.addEventListener("click", onClick);
  return element;
}

export function emptyState({ iconName = "info", title, text = "", action = null }) {
  return h("div", { class: "empty" },
    h("div", { class: "ring" }, icon(iconName)),
    h("strong", {}, title),
    text ? h("p", {}, text) : null,
    action);
}

export function card({ title, count, actions = [], body, flush = true }) {
  const head = h("div", { class: "card-h" }, h("h2", {}, title), count !== undefined ? h("span", { class: "count" }, count) : null, ...actions);
  return h("section", { class: "card" }, head, body ? h("div", { class: flush ? "card-b" : "card-b card-p" }, body) : null);
}

let toastTimer = 0;
export function toast(message, isError = false) {
  const node = $("#toast");
  if (!node) return;
  node.textContent = message;
  node.dataset.state = isError ? "error" : "normal";
  node.classList.add("is-visible");
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => node.classList.remove("is-visible"), isError ? 3600 : 2000);
}

export async function copyText(value, label = "Copied") {
  const text = String(value ?? "");
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const area = h("textarea", { style: "position:fixed;left:-9999px;top:0;opacity:0" });
    area.value = text;
    document.body.append(area);
    area.select();
    area.setSelectionRange(0, text.length);
    let copied = false;
    try { copied = document.execCommand("copy"); } catch { copied = false; }
    area.remove();
    if (!copied) {
      toast("Clipboard is blocked here. Long-press the text to copy it.", true);
      return false;
    }
  }
  toast(label);
  return true;
}

export function downloadBlob(filename, blob) {
  const url = URL.createObjectURL(blob);
  const anchor = h("a", { href: url, download: filename });
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  toast(`${filename} exported`);
}

export function downloadText(filename, mime, value) {
  downloadBlob(filename, new Blob([String(value ?? "")], { type: mime }));
}

export function downloadBase64(filename, base64, mime = "application/octet-stream") {
  const binary = atob(String(base64 || ""));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  downloadBlob(filename, new Blob([bytes], { type: mime }));
}

export function timeLabel(timestamp) {
  const value = Number(timestamp);
  if (!Number.isFinite(value)) return "--:--:--";
  return new Date(value).toLocaleTimeString([], { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

export function hostOf(url) {
  try { return new URL(url).host; } catch { return ""; }
}

export function pathOf(url) {
  try {
    const parsed = new URL(url);
    return `${parsed.pathname}${parsed.search}` || "/";
  } catch { return String(url || ""); }
}

/** Wrap matches of `query` in <mark>. Returns a DocumentFragment. */
export function highlight(text, query, regex = false) {
  const fragment = document.createDocumentFragment();
  const source = String(text ?? "");
  if (!query) { fragment.append(source); return fragment; }
  let pattern;
  try {
    pattern = new RegExp(regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
  } catch { fragment.append(source); return fragment; }
  let last = 0;
  let match;
  let guard = 0;
  while ((match = pattern.exec(source)) && guard++ < 400) {
    if (!match[0]) { pattern.lastIndex += 1; continue; }
    if (match.index > last) fragment.append(source.slice(last, match.index));
    fragment.append(h("mark", {}, match[0]));
    last = match.index + match[0].length;
  }
  fragment.append(source.slice(last));
  return fragment;
}

export function prettyText(value) {
  const text = String(value ?? "");
  const trimmed = text.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try { return JSON.stringify(JSON.parse(trimmed), null, 2); } catch { return text; }
  }
  return text;
}

export function kvRows(entries, { copy = true } = {}) {
  const list = document.createDocumentFragment();
  for (const [key, value] of entries) {
    const text = value === null || value === undefined || value === "" ? "—" : String(value);
    const row = h(copy ? "button" : "div", { class: "kv", type: copy ? "button" : undefined, title: copy ? "Tap to copy" : undefined },
      h("dt", {}, key), h("dd", {}, text));
    if (copy) row.addEventListener("click", () => copyText(`${key}: ${text}`, `${key} copied`));
    list.append(row);
  }
  return list;
}

/* ── Popover menu ─────────────────────────────────── */
let closeActiveMenu = null;
export function openMenu(anchor, items) {
  closeActiveMenu?.();
  const scrim = h("div", { class: "menu-scrim" });
  const menu = h("div", { class: "menu", role: "menu" });
  for (const item of items) {
    if (item === "-") { menu.append(h("hr")); continue; }
    const button = h("button", { type: "button", role: "menuitem", class: item.danger ? "danger" : "" },
      item.icon ? icon(item.icon, "sm") : null, item.label, item.checked ? icon("check", "sm ck") : null);
    button.addEventListener("click", async () => {
      close();
      try { await item.run?.(); } catch (error) { toast(error.message, true); }
    });
    menu.append(button);
  }
  const close = () => {
    scrim.remove();
    menu.remove();
    document.removeEventListener("keydown", onKey, true);
    closeActiveMenu = null;
  };
  const onKey = (event) => { if (event.key === "Escape") { event.stopPropagation(); close(); } };
  scrim.addEventListener("pointerdown", close);
  document.addEventListener("keydown", onKey, true);
  document.body.append(scrim, menu);
  const rect = anchor.getBoundingClientRect();
  const width = menu.offsetWidth;
  const height = menu.offsetHeight;
  const left = Math.max(10, Math.min(window.innerWidth - width - 10, rect.right - width));
  const below = rect.bottom + 6;
  const top = below + height > window.innerHeight - 10 ? Math.max(10, rect.top - height - 6) : below;
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
  closeActiveMenu = close;
  return close;
}

/* ── Modal sheet ──────────────────────────────────── */
export function openModal({ title, body, actions = [], flush = false, onClose } = {}) {
  const dialog = $("#modal");
  $("#modal-title").textContent = title || "";
  const bodyNode = $("#modal-body");
  bodyNode.replaceChildren();
  bodyNode.classList.toggle("flush", flush);
  append(bodyNode, [body]);
  const foot = $("#modal-foot");
  foot.replaceChildren();
  append(foot, actions);
  const finish = () => { dialog.removeEventListener("close", finish); onClose?.(); };
  dialog.addEventListener("close", finish);
  if (!dialog.open) dialog.showModal();
  return { close: () => dialog.close(), dialog };
}

export function closeModal() {
  const dialog = $("#modal");
  if (dialog?.open) dialog.close();
}

export function valueClass(text) {
  const value = String(text);
  if (/^"/.test(value)) return "v-str";
  if (/^-?\d/.test(value) || /^(NaN|Infinity|-Infinity)$/.test(value)) return "v-num";
  if (/^(true|false|null|undefined)$/.test(value)) return "v-kw";
  return "";
}

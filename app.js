import { ctx } from "./ui/ctx.js";
import { $, h, icon, toast, openModal, closeModal } from "./ui/kit.js";
import consoleModule from "./ui/console.js";
import networkModule from "./ui/network.js";
import elementsModule from "./ui/elements.js";
import storageModule from "./ui/storage.js";
import sourcesModule from "./ui/sources.js";
import { performance as performanceModule, security as securityModule, intelligence as intelligenceModule } from "./ui/insights.js";
import readerModule from "./ui/reader.js";
import workbenchModule from "./ui/workbench.js";
import aiModule from "./ui/ai.js";

const params = new URLSearchParams(location.search);
const embedded = params.get("embedded") === "1";
if (embedded) document.documentElement.classList.add("embedded");

const MODULES = [consoleModule, networkModule, elementsModule, storageModule, sourcesModule, performanceModule, securityModule, intelligenceModule, readerModule, workbenchModule, aiModule];
const modules = Object.fromEntries(MODULES.map((module) => [module.id, module]));
const PAGE_MODULES = new Set(["sources", "performance", "security", "intelligence", "reader"]);

const state = {
  tabId: Number(params.get("tabId")) || null,
  tab: null,
  module: Object.hasOwn(modules, params.get("module")) ? params.get("module") : "console",
  data: { logs: [], network: [], pageInfo: null, debuggerCapture: { active: false } },
  liveInfo: null,
  settings: { preserveLog: true },
  siteStatus: null,
  selected: null,
  lastSelectedAt: undefined,
  lastCookieStamp: null,
  browserCookies: null,
  pageStorage: null,
  workspaces: [], bookmarks: [], glossary: [], openTabs: [], note: "", workbenchLoaded: false,
  readerEnabled: false, readerProgress: null, speaking: false,
  requestState: "loading",
  error: "",
  ui: {
    console: { filter: "", level: "all", regex: false, group: true, stamps: true, searchOpen: false, expanded: new Set(), limit: 300, history: [], historyIndex: -1 },
    network: { filter: "", type: "all", errorsOnly: false, searchOpen: false, selectedId: null, detailTab: "headers", body: null, bodyVersion: 0, bodyLoadingId: null, bodySearch: "", wrap: true, showFull: false, limit: 200, listScroll: 0, detailScroll: 0, detailCache: null },
    elements: { computedFilter: "", allComputed: null },
    storage: { filter: "", searchOpen: false },
    sources: { filter: "", searchOpen: false, viewing: null },
    performance: { baseline: 0 }
  }
};

let clearSeq = 0;
let refreshSeq = 0;

/* ── Messaging ────────────────────────────────────── */
async function send(payload) {
  if (String(payload?.type || "").startsWith("CLEAR_")) clearSeq += 1;
  const response = await chrome.runtime.sendMessage(payload);
  if (!response?.ok) throw new Error(response?.error || "The extension could not complete that action.");
  return response;
}

async function pageCommand(command, args = {}) {
  const response = await send({ type: "PAGE_COMMAND", tabId: state.tabId, command, args });
  return response.result === undefined ? response : response.result;
}

function notifyParent(action, extra = {}) {
  if (!embedded || window.parent === window) return;
  window.parent.postMessage({ channel: "NEYY_INSPECTOR_FLOATING", action, ...extra }, "*");
}

/* ── Rendering ────────────────────────────────────── */
const view = $("#view");
const toolsRoot = $("#tools");
const dock = $("#dock");
const jump = $("#jump");
const scrollMemory = {};
let renderedModule = null;
let lastSignature = "";
let lastToolsSignature = "";
let dirtyWhileEditing = false;

const current = () => modules[state.module];
const isFlush = (module) => (typeof module.flush === "function" ? module.flush() : Boolean(module.flush));
const nearBottom = () => view.scrollHeight - view.scrollTop - view.clientHeight < 56;

function buildNav() {
  const nav = $("#modnav");
  nav.replaceChildren();
  for (const module of MODULES) {
    const button = h("button", { type: "button", class: "mod", dataset: { module: module.id }, "aria-label": module.label }, icon(module.icon, "sm"), h("span", {}, module.label));
    button.addEventListener("click", () => setModule(module.id));
    nav.append(button);
  }
  nav.append(h("button", { type: "button", class: "mod cmd", "aria-label": "Command palette", title: "Command palette", onClick: openPalette }, icon("command", "sm")));
}

function updateNav() {
  for (const button of document.querySelectorAll(".mod[data-module]")) {
    const module = modules[button.dataset.module];
    const active = module.id === state.module;
    button.classList.toggle("is-active", active);
    if (active) button.setAttribute("aria-current", "page"); else button.removeAttribute("aria-current");
    const badge = module.badge?.();
    let node = button.querySelector(".n");
    if (badge?.count) {
      if (!node) { node = h("span", { class: "n" }); button.append(node); }
      node.textContent = badge.count > 99 ? "99+" : String(badge.count);
      node.classList.toggle("is-error", Boolean(badge.error));
    } else node?.remove();
  }
}

function renderTools() {
  const module = current();
  toolsRoot.replaceChildren();
  const hidden = module.toolsHidden?.() ?? false;
  toolsRoot.hidden = hidden;
  lastToolsSignature = module.toolsSignature?.() ?? "";
  if (!hidden) module.tools(toolsRoot);
}

function renderDock() {
  const module = current();
  dock.replaceChildren();
  const shown = module.dock ? module.dock(dock) : false;
  dock.hidden = !shown;
  document.documentElement.style.setProperty("--dock-h", shown ? `${dock.offsetHeight}px` : "0px");
}

function setFlush() {
  view.toggleAttribute("data-flush", isFlush(current()));
}

function renderView(options = {}) {
  const module = current();
  const sameModule = renderedModule === module.id;
  const previousTop = view.scrollTop;
  const wasAtBottom = nearBottom();
  if (renderedModule && !sameModule) scrollMemory[renderedModule] = previousTop;
  setFlush();
  view.replaceChildren();
  view.dataset.module = module.id;
  lastSignature = module.signature?.() ?? "";
  dirtyWhileEditing = false;
  if (state.requestState === "loading") {
    view.append(h("div", { class: "empty" }, h("strong", {}, "Connecting"), h("p", {}, "Loading the inspected tab.")));
    renderedModule = module.id;
    return;
  }
  try {
    module.view(view);
  } catch (error) {
    console.error(error);
    view.replaceChildren(h("div", { class: "empty" }, h("div", { class: "ring" }, icon("alert")), h("strong", {}, "This panel hit an error"), h("p", {}, error.message)));
  }
  renderedModule = module.id;
  if (module.tail) {
    if (!sameModule || wasAtBottom || options.stick) {
      view.scrollTop = view.scrollHeight;
      jump.hidden = true;
    } else {
      view.scrollTop = previousTop;
      if (options.auto && !nearBottom()) jump.hidden = false;
    }
  } else if (sameModule) {
    view.scrollTop = previousTop;
  } else {
    view.scrollTop = scrollMemory[module.id] || 0;
    jump.hidden = true;
  }
}

function renderAll() {
  const stick = Boolean(current().tail) && nearBottom();
  updateNav();
  renderTools();
  renderDock();
  renderView({ stick });
}

function setModule(name) {
  if (!modules[name]) return;
  if (name === state.module && renderedModule === name) return;
  if (renderedModule) scrollMemory[renderedModule] = view.scrollTop;
  state.module = name;
  notifyParent("module-change", { module: name });
  jump.hidden = true;
  renderAll();
  document.querySelector(".mod.is-active")?.scrollIntoView?.({ inline: "center", block: "nearest" });
  modules[name].onEnter?.();
  if (PAGE_MODULES.has(name) && state.siteStatus?.enabled) refreshPageSnapshot().catch(() => undefined);
}

/* ── Data ─────────────────────────────────────────── */
function isEditingInView() {
  const active = document.activeElement;
  return Boolean(active && view.contains(active) && active.matches("input,textarea,select,[contenteditable='true']"));
}

async function refreshData({ force = false } = {}) {
  if (!state.tabId) return;
  const seq = ++refreshSeq;
  const startedClearSeq = clearSeq;
  const [tab, tabData, settings] = await Promise.all([
    chrome.tabs.get(state.tabId),
    send({ type: "GET_TAB_DATA", tabId: state.tabId }),
    send({ type: "GET_SETTINGS" })
  ]);
  if (seq !== refreshSeq || startedClearSeq !== clearSeq) return;
  state.tab = tab;
  const incoming = tabData.data || state.data;
  if (state.liveInfo && (!incoming.pageInfo || incoming.pageInfo.url === state.liveInfo.url)) incoming.pageInfo = state.liveInfo;
  else if (incoming.pageInfo && state.liveInfo && incoming.pageInfo.url !== state.liveInfo.url) state.liveInfo = null;
  state.data = incoming;
  state.settings = settings.settings || state.settings;

  let selectionChanged = false;
  if (state.data.selectedElementAt !== state.lastSelectedAt) {
    selectionChanged = state.lastSelectedAt !== undefined;
    state.lastSelectedAt = state.data.selectedElementAt;
    state.selected = state.data.selectedElement || null;
  }
  const stamp = state.data.browserCookiesCapturedAt ?? null;
  if (stamp !== state.lastCookieStamp) {
    state.lastCookieStamp = stamp;
    state.browserCookies = stamp ? (state.data.browserCookies || []) : state.browserCookies;
  }

  updateNav();
  const module = current();
  module.onData?.();
  const toolsSignature = module.toolsSignature?.() ?? "";
  if (force || toolsSignature !== lastToolsSignature) renderTools();
  const signature = module.signature?.() ?? "";
  const changed = force || signature !== lastSignature || (selectionChanged && module.id === "elements");
  if (!changed) return;
  if (!force && isEditingInView()) { dirtyWhileEditing = true; return; }
  renderView({ auto: !force });
  if (selectionChanged && module.id !== "elements" && state.selected) updateNav();
}

async function refreshPageSnapshot() {
  const snapshot = await pageCommand("GET_PAGE_INFO");
  state.liveInfo = snapshot;
  state.data.pageInfo = snapshot;
  updateNav();
  renderView({ auto: false });
  return snapshot;
}

/* ── Command palette ──────────────────────────────── */
function paletteCommands() {
  const tab = state.tabId;
  const clear = (type, message) => async () => { await send({ type, tabId: tab }); await refreshData({ force: true }); toast(message); };
  const commands = MODULES.map((module) => ({ label: `Open ${module.label}`, group: "Go to", icon: module.icon, run: () => setModule(module.id) }));
  commands.push(
    { label: "Pick an element", group: "Page", icon: "pick", run: async () => { setModule("elements"); await pageCommand("START_INSPECTOR", { reopen: !ctx.isStandalone }); notifyParent("minimize"); } },
    { label: "Refresh page snapshot", group: "Page", icon: "refresh", run: async () => { await refreshPageSnapshot(); toast("Snapshot refreshed"); } },
    { label: state.data.debuggerCapture?.active ? "Stop network recording" : "Start network recording", group: "Network", icon: state.data.debuggerCapture?.active ? "stop" : "record", run: async () => {
      await send({ type: state.data.debuggerCapture?.active ? "STOP_DEBUGGER_CAPTURE" : "START_DEBUGGER_CAPTURE", tabId: tab });
      await refreshData({ force: true });
    } },
    { label: "Clear console", group: "Clear", icon: "trash", run: clear("CLEAR_CONSOLE", "Console cleared") },
    { label: "Clear network log", group: "Clear", icon: "trash", run: clear("CLEAR_NETWORK", "Network log cleared") },
    { label: "Clear element selection", group: "Clear", icon: "trash", run: async () => { await send({ type: "CLEAR_ELEMENT", tabId: tab }); state.selected = null; await refreshData({ force: true }); toast("Selection cleared"); } },
    { label: "Clear everything for this tab", group: "Clear", icon: "trash", run: clear("CLEAR_TAB_DATA", "Console, network and selection cleared") }
  );
  return commands;
}

function openPalette() {
  const list = h("div");
  const input = h("input", { class: "inp", type: "search", placeholder: "Search modules and actions", autocomplete: "off", "aria-label": "Search commands" });
  const paint = () => {
    const needle = input.value.trim().toLowerCase();
    const matches = paletteCommands().filter((command) => `${command.label} ${command.group}`.toLowerCase().includes(needle));
    list.replaceChildren(...(matches.length ? matches.map((command) => {
      const button = h("button", { type: "button", class: "cmd-item" }, icon(command.icon), command.label, h("small", {}, command.group));
      button.addEventListener("click", async () => {
        closeModal();
        try { await command.run(); } catch (error) { toast(error.message, true); }
      });
      return button;
    }) : [h("div", { class: "empty" }, h("strong", {}, "No matching commands"))]));
  };
  input.addEventListener("input", paint);
  paint();
  openModal({ title: "Commands", body: h("div", {}, h("div", { style: "padding:12px 16px" }, input), list), flush: true });
  requestAnimationFrame(() => input.focus());
}

/* ── Events ───────────────────────────────────────── */
let lastModalClose = 0;
$("#modal").addEventListener("close", () => { lastModalClose = Date.now(); });
$("#modal-close").addEventListener("click", closeModal);
$("#modal").addEventListener("click", (event) => { if (event.target === $("#modal")) closeModal(); });

jump.addEventListener("click", () => { view.scrollTop = view.scrollHeight; jump.hidden = true; });
view.addEventListener("scroll", () => { if (!jump.hidden && nearBottom()) jump.hidden = true; }, { passive: true });
view.addEventListener("focusout", () => {
  setTimeout(() => { if (dirtyWhileEditing && !isEditingInView()) renderView(); }, 60);
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && embedded && !$("#modal").open && Date.now() - lastModalClose > 200) notifyParent("minimize");
  if (event.ctrlKey && event.shiftKey && event.key.toLowerCase() === "k") { event.preventDefault(); openPalette(); }
  if (event.altKey && /^[1-3]$/.test(event.key)) setModule(["console", "network", "elements"][Number(event.key) - 1]);
});

window.addEventListener("message", (event) => {
  if (event.source !== window.parent || event.data?.channel !== "NEYY_INSPECTOR_PARENT") return;
  const { action, module } = event.data;
  if (action === "select-module" && modules[module]) setModule(module);
  else if (action === "quick-inspect") {
    setModule("elements");
    pageCommand("START_INSPECTOR", { reopen: true }).then(() => notifyParent("minimize")).catch((error) => toast(error.message, true));
  }
});

let changeTimer = 0;
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.settings) state.settings = { ...state.settings, ...(changes.settings.newValue ?? {}) };
  if (area === "session" && Object.keys(changes).some((key) => key === `tabdata:${state.tabId}`)) {
    clearTimeout(changeTimer);
    changeTimer = setTimeout(() => refreshData().catch(() => undefined), 250);
  }
});

window.addEventListener("beforeunload", () => {
  if ("speechSynthesis" in window) speechSynthesis.cancel();
});

/* ── Boot ─────────────────────────────────────────── */
Object.assign(ctx, {
  state, send, pageCommand, refreshData, refreshPageSnapshot, renderView, renderTools, renderAll, setModule, setFlush,
  isStandalone: !embedded
});

async function initialize() {
  buildNav();
  state.requestState = "loading";
  updateNav();
  renderTools();
  renderView();
  try {
    const stored = await chrome.storage.local.get("replHistory");
    if (Array.isArray(stored.replHistory)) state.ui.console.history = stored.replHistory.slice(0, 40);
  } catch { /* History is optional. */ }
  if (!state.tabId) {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    state.tabId = tab?.id ?? null;
  }
  if (!state.tabId) throw new Error("No active browser tab is available.");
  state.tab = await chrome.tabs.get(state.tabId);
  state.requestState = "ready";
  await refreshData({ force: true });
  state.lastSelectedAt = state.data.selectedElementAt;
  state.selected = state.data.selectedElement || null;
  try { state.siteStatus = await send({ type: "GET_SITE_STATUS", tabId: state.tabId }); } catch (error) { state.error = error.message; }
  if (state.siteStatus?.enabled) { try { await refreshPageSnapshot(); } catch (error) { state.error = error.message; } }
  renderAll();
  document.querySelector(".mod.is-active")?.scrollIntoView?.({ inline: "center", block: "nearest" });
  current().onEnter?.();
  notifyParent("module-change", { module: state.module });
  if (params.get("action") === "inspect" && state.siteStatus?.enabled) {
    try { await pageCommand("START_INSPECTOR", { reopen: true }); notifyParent("minimize"); } catch (error) { toast(error.message, true); }
  }
  setInterval(() => { refreshData().catch((error) => { state.error = error.message; }); }, 1800);
}

initialize().catch((error) => {
  state.requestState = "ready";
  state.error = error.message;
  view.replaceChildren(h("div", { class: "empty" }, h("div", { class: "ring" }, icon("alert")), h("strong", {}, "Page connection unavailable"), h("p", {}, error.message)));
});

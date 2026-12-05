import { sanitizeUrl } from "../lib/core.mjs";
import { ctx } from "./ctx.js";
import { h, icon, iconButton, chip, emptyState, openMenu, copyText, downloadText, timeLabel, highlight, valueClass, toast } from "./kit.js";

const LEVEL_GROUPS = {
  all: () => true,
  error: (entry) => entry.level === "error",
  warn: (entry) => entry.level === "warn",
  info: (entry) => entry.level === "info" || entry.level === "debug",
  log: (entry) => entry.level === "log" || entry.level === "trace"
};

function ui() { return ctx.state.ui.console; }
function logs() { return ctx.state.data.logs || []; }

function textMatcher() {
  const { filter, regex } = ui();
  if (!filter) return () => true;
  if (regex) {
    try {
      const pattern = new RegExp(filter, "i");
      return (entry) => pattern.test(`${entry.message ?? ""}\n${entry.source ?? ""}\n${entry.stack ?? ""}`);
    } catch { return () => true; }
  }
  const needle = filter.toLowerCase();
  return (entry) => `${entry.message ?? ""} ${entry.source ?? ""} ${entry.stack ?? ""}`.toLowerCase().includes(needle);
}

function visibleEntries() {
  const levelMatch = LEVEL_GROUPS[ui().level] || LEVEL_GROUPS.all;
  const textMatch = textMatcher();
  const matched = logs().filter((entry) => levelMatch(entry) && textMatch(entry));
  if (!ui().group) return matched.map((entry) => ({ entry, count: 1 }));
  const grouped = [];
  for (const entry of matched) {
    const previous = grouped[grouped.length - 1];
    const plain = entry.level !== "input" && entry.level !== "result";
    if (previous && plain && previous.entry.level === entry.level && previous.entry.message === entry.message && previous.entry.source === entry.source) previous.count += 1;
    else grouped.push({ entry, count: 1 });
  }
  return grouped;
}

function counts() {
  const result = { all: 0, error: 0, warn: 0, info: 0, log: 0 };
  for (const entry of logs()) {
    result.all += 1;
    for (const key of ["error", "warn", "info", "log"]) if (LEVEL_GROUPS[key](entry)) result[key] += 1;
  }
  return result;
}

const GLYPH = { error: "x-circle", warn: "alert", info: "info", debug: "info", input: "chevron", result: "arrow-left", trace: "code" };

function renderRow(entry, count) {
  const level = entry.level || "log";
  const message = entry.message || "(empty message)";
  const long = message.length > 700 || message.split("\n").length > 9;
  const expanded = ui().expanded.has(entry.id);
  const row = h("article", { class: `log log-${level}${long && !expanded ? " is-clamped" : ""}`, dataset: { id: entry.id } });
  row.append(h("div", { class: "g" }, GLYPH[level] ? icon(GLYPH[level]) : null));

  const body = h("div", { class: `log-msg${level === "result" ? ` ${valueClass(message)}` : ""}` });
  if (count > 1) body.append(h("span", { class: "dup" }, `×${count}`));
  body.append(level === "input" ? message : highlight(message, ui().filter, ui().regex));
  row.append(body);

  if (long) {
    row.append(h("button", { type: "button", class: "log-more", onClick: () => { expanded ? ui().expanded.delete(entry.id) : ui().expanded.add(entry.id); ctx.renderView({ keepScroll: true }); } }, expanded ? "Show less" : "Show more"));
  }

  const meta = h("div", { class: "log-meta" });
  if (ui().stamps) meta.append(h("time", {}, timeLabel(entry.timestamp)));
  const origin = entry.eventType && entry.eventType.startsWith("repl") ? "" : sanitizeUrl(entry.source && entry.source !== "page" ? entry.source : "");
  if (origin || entry.line) {
    const short = origin.length > 64 ? `…${origin.slice(-62)}` : origin;
    meta.append(h("span", { class: "src", title: origin }, `${short}${entry.line ? `:${entry.line}` : ""}${entry.column ? `:${entry.column}` : ""}`));
  }
  const acts = h("span", { class: "acts" });
  acts.append(iconButton({ name: "copy", label: "Copy message", cls: "ibtn ghost sm", onClick: () => copyText(entry.stack ? `${message}\n${entry.stack}` : message, "Message copied") }));
  meta.append(acts);
  row.append(meta);

  const stack = entry.stack || entry.detail;
  if (stack && level !== "result") {
    const key = `s:${entry.id}`;
    const open = ui().expanded.has(key);
    row.append(h("button", { type: "button", class: "log-more", onClick: () => { open ? ui().expanded.delete(key) : ui().expanded.add(key); ctx.renderView({ keepScroll: true }); } }, open ? "Hide stack" : entry.stack ? "Stack trace" : "Details"));
    if (open) row.append(h("pre", { class: "log-stack" }, stack));
  }
  return row;
}

async function clearConsole() {
  ctx.state.data.logs = [];
  ui().expanded.clear();
  ui().limit = 300;
  ctx.renderTools();
  ctx.renderView();
  toast("Console cleared");
  await ctx.send({ type: "CLEAR_CONSOLE", tabId: ctx.state.tabId });
  await ctx.refreshData({ force: true });
}

function exportEntries(entries) {
  return JSON.stringify(entries.map(({ entry }) => entry), null, 2);
}

function plainEntries(entries) {
  return entries.map(({ entry, count }) => `[${timeLabel(entry.timestamp)}] ${(entry.level || "log").toUpperCase()}${count > 1 ? ` ×${count}` : ""} ${entry.message}${entry.stack ? `\n${entry.stack}` : ""}`).join("\n");
}

function openOptions(anchor) {
  const flip = (key) => () => { ui()[key] = !ui()[key]; ctx.renderView({ keepScroll: true }); };
  openMenu(anchor, [
    { label: "Use regular expression", icon: "code", checked: ui().regex, run: flip("regex") },
    { label: "Group similar messages", icon: "sliders", checked: ui().group, run: flip("group") },
    { label: "Show timestamps", icon: "history", checked: ui().stamps, run: flip("stamps") },
    { label: "Preserve log", icon: "bookmark", checked: ctx.state.settings.preserveLog, run: async () => {
      const response = await ctx.send({ type: "SET_SETTINGS", settings: { preserveLog: !ctx.state.settings.preserveLog } });
      ctx.state.settings = response.settings;
      toast(response.settings.preserveLog ? "Preserve log on" : "Preserve log off");
    } },
    "-",
    { label: "Copy visible messages", icon: "copy", run: () => copyText(plainEntries(visibleEntries()), "Messages copied") },
    { label: "Export JSON", icon: "download", run: () => downloadText("neyy-console.json", "application/json", exportEntries(visibleEntries())) }
  ]);
}

export default {
  id: "console",
  label: "Console",
  icon: "terminal",
  tail: true,

  signature() {
    const list = logs();
    return `${list.length}:${list[list.length - 1]?.id ?? ""}`;
  },

  toolsSignature() {
    const c = counts();
    return ui().searchOpen ? "search" : `${c.all}:${c.error}:${c.warn}:${c.info}:${c.log}:${ui().level}`;
  },

  badge() {
    const errors = counts().error;
    return errors ? { count: errors, error: true } : null;
  },

  tools(root) {
    const state = ui();
    if (state.searchOpen) {
      const input = h("input", { type: "search", placeholder: state.regex ? "Filter (regex)" : "Filter messages", value: state.filter, "aria-label": "Filter console messages", autocomplete: "off", spellcheck: "false" });
      let timer = 0;
      input.addEventListener("input", () => {
        clearTimeout(timer);
        timer = setTimeout(() => { state.filter = input.value; ctx.renderView({ keepScroll: true }); }, 110);
      });
      root.append(h("div", { class: "search" }, icon("search"), input),
        iconButton({ name: "close", label: "Close search", onClick: () => { state.searchOpen = false; state.filter = ""; ctx.renderTools(); ctx.renderView(); } }));
      requestAnimationFrame(() => input.focus());
      return;
    }
    const c = counts();
    const chips = h("div", { class: "chips grow" },
      chip({ label: "All", count: c.all, active: state.level === "all", onClick: () => setLevel("all") }),
      chip({ label: "Errors", count: c.error, tone: "red", active: state.level === "error", onClick: () => setLevel("error") }),
      chip({ label: "Warnings", count: c.warn, tone: "amber", active: state.level === "warn", onClick: () => setLevel("warn") }),
      chip({ label: "Info", count: c.info, active: state.level === "info", onClick: () => setLevel("info") }),
      chip({ label: "Logs", count: c.log, active: state.level === "log", onClick: () => setLevel("log") }));
    root.append(
      iconButton({ name: "search", label: "Search console", cls: state.filter ? "is-on" : "", onClick: () => { state.searchOpen = true; ctx.renderTools(); } }),
      chips,
      iconButton({ name: "trash", label: "Clear console", cls: "danger", onClick: () => clearConsole().catch((error) => toast(error.message, true)) }),
      iconButton({ name: "more", label: "Console options", onClick: (event, button) => openOptions(button) }));
  },

  view(root) {
    const entries = visibleEntries();
    if (!entries.length) {
      root.append(logs().length
        ? emptyState({ iconName: "filter", title: "No matching messages", text: "Change the level or search filter to see other entries." })
        : emptyState({ iconName: "terminal", title: "Console is empty", text: ctx.state.data.pageInfo ? "Page logs, errors and navigation appear here. Run JavaScript from the prompt below." : "Enable this site from the extension popup, then reload the page to capture console output." }));
      return;
    }
    const limit = ui().limit;
    if (entries.length > limit) {
      root.append(h("div", { class: "more-row" }, h("button", { type: "button", class: "btn sm", onClick: () => { ui().limit += 300; ctx.renderView({ keepScroll: true }); } }, `Show ${Math.min(300, entries.length - limit)} older (${entries.length - limit} hidden)`)));
    }
    const fragment = document.createDocumentFragment();
    for (const { entry, count } of entries.slice(-limit)) fragment.append(renderRow(entry, count));
    root.append(fragment);
  },

  dock(root) {
    const state = ui();
    const area = h("textarea", { rows: "1", placeholder: "Run JavaScript on this page", "aria-label": "JavaScript expression", autocapitalize: "off", autocorrect: "off", spellcheck: "false", enterkeyhint: "send" });
    const autosize = () => { area.style.height = "auto"; area.style.height = `${Math.min(118, area.scrollHeight)}px`; };
    const pushHistory = (text) => {
      state.history = [text, ...state.history.filter((item) => item !== text)].slice(0, 40);
      state.historyIndex = -1;
      chrome.storage.local.set({ replHistory: state.history }).catch(() => undefined);
    };
    const run = async () => {
      const expression = area.value.trim();
      if (!expression) return;
      pushHistory(expression);
      area.value = "";
      autosize();
      try {
        await ctx.send({ type: "EVAL_IN_PAGE", tabId: ctx.state.tabId, expression });
      } catch (error) {
        toast(error.message, true);
      }
      await ctx.refreshData({ force: true });
    };
    area.addEventListener("input", autosize);
    area.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        run();
      } else if (event.key === "ArrowUp" && !area.value.includes("\n") && state.history.length) {
        event.preventDefault();
        state.historyIndex = Math.min(state.history.length - 1, state.historyIndex + 1);
        area.value = state.history[state.historyIndex];
      } else if (event.key === "ArrowDown" && state.historyIndex >= 0) {
        event.preventDefault();
        state.historyIndex -= 1;
        area.value = state.historyIndex >= 0 ? state.history[state.historyIndex] : "";
      }
    });
    root.append(h("form", { class: "repl", onSubmit: (event) => { event.preventDefault(); run(); } },
      h("span", { class: "prompt", "aria-hidden": "true" }, "›"),
      area,
      iconButton({ name: "history", label: "Command history", onClick: (event, button) => {
        if (!state.history.length) { toast("No history yet"); return; }
        openMenu(button, state.history.slice(0, 12).map((item) => ({ label: item.length > 44 ? `${item.slice(0, 43)}…` : item, run: () => { area.value = item; autosize(); area.focus(); } })));
      } }),
      iconButton({ name: "arrow-right", label: "Run", cls: "run", onClick: run })));
    return true;
  }
};

function setLevel(level) {
  ui().level = level;
  ctx.renderTools();
  ctx.renderView();
}

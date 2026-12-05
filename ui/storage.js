import { ctx } from "./ctx.js";
import { h, icon, iconButton, emptyState, card, trashButton, openMenu, openModal, closeModal, copyText, downloadText, highlight, prettyText, toast } from "./kit.js";

function ui() { return ctx.state.ui.storage; }
const AREAS = { local: "Local storage", session: "Session storage" };

async function load() {
  try {
    ctx.state.pageStorage = await ctx.pageCommand("GET_STORAGE", { reveal: true });
  } catch (error) {
    ctx.state.pageStorage = { error: error.message };
  }
  ctx.renderView({ keepScroll: true });
}

async function run(task, success) {
  try {
    await task();
    if (success) toast(success);
    await load();
  } catch (error) {
    toast(error.message, true);
  }
}

function matches(text) {
  const needle = ui().filter.toLowerCase();
  return !needle || String(text).toLowerCase().includes(needle);
}

function openItemEditor(area, existing) {
  const keyField = h("input", { class: "inp mono", value: existing?.key || "", placeholder: "key", autocapitalize: "off", spellcheck: "false", disabled: Boolean(existing) });
  const valueField = h("textarea", { class: "inp", placeholder: "value", spellcheck: "false", style: "min-height:160px" });
  valueField.value = existing?.value ?? "";
  if (existing) {
    ctx.pageCommand("GET_STORAGE_ITEM", { area, key: existing.key }).then((result) => { if (result?.value !== null && result?.value !== undefined) valueField.value = result.value; }).catch(() => undefined);
  }
  const save = h("button", { type: "button", class: "btn primary", onClick: async () => {
    const key = keyField.value.trim();
    if (!key) { toast("Enter a key first.", true); return; }
    closeModal();
    await run(() => ctx.pageCommand("SET_STORAGE_ITEM", { area, key, value: valueField.value }), "Saved");
  } }, "Save");
  const actions = [save];
  if (existing) {
    actions.unshift(h("button", { type: "button", class: "btn danger", onClick: async () => {
      closeModal();
      await run(() => ctx.pageCommand("REMOVE_STORAGE_ITEM", { area, key: existing.key }), "Deleted");
    } }, icon("trash", "sm"), "Delete"));
  }
  openModal({
    title: existing ? `Edit ${AREAS[area].toLowerCase()} item` : `Add to ${AREAS[area].toLowerCase()}`,
    body: h("div", { style: "display:grid;gap:12px" },
      h("label", { class: "field" }, "Key", keyField),
      h("label", { class: "field" }, "Value",
        valueField,
        h("div", { style: "display:flex;gap:8px;margin-top:2px" },
          h("button", { type: "button", class: "btn sm", onClick: () => { valueField.value = prettyText(valueField.value); } }, "Format JSON"),
          h("button", { type: "button", class: "btn sm", onClick: () => copyText(valueField.value, "Value copied") }, icon("copy", "sm"), "Copy")))),
    actions
  });
}

function openCookieEditor(existing) {
  const nameField = h("input", { class: "inp mono", value: existing?.key || "", placeholder: "name", autocapitalize: "off", spellcheck: "false", disabled: Boolean(existing) });
  const valueField = h("textarea", { class: "inp", placeholder: "value", spellcheck: "false" });
  valueField.value = existing?.value ?? "";
  const actions = [h("button", { type: "button", class: "btn primary", onClick: async () => {
    const name = nameField.value.trim();
    if (!name) { toast("Enter a cookie name first.", true); return; }
    closeModal();
    await run(() => ctx.pageCommand("SET_COOKIE", { name, value: valueField.value }), "Cookie saved");
  } }, "Save")];
  if (existing) {
    actions.unshift(h("button", { type: "button", class: "btn danger", onClick: async () => {
      closeModal();
      await run(() => ctx.pageCommand("REMOVE_COOKIE", { name: existing.key }), "Cookie deleted");
    } }, icon("trash", "sm"), "Delete"));
  }
  openModal({
    title: existing ? "Edit cookie" : "Add cookie",
    body: h("div", { style: "display:grid;gap:12px" }, h("label", { class: "field" }, "Name", nameField), h("label", { class: "field" }, "Value", valueField),
      h("p", { class: "faint", style: "margin:0;font-size:11.5px;line-height:1.5" }, "Saved for this path as a session cookie. HttpOnly cookies are not editable from page scripts.")),
    actions
  });
}

function openJarCookie(cookie) {
  openModal({
    title: cookie.name || "Cookie",
    body: h("pre", { class: "code", style: "border-radius:12px" }, JSON.stringify(cookie, null, 2)),
    actions: [h("button", { type: "button", class: "btn", onClick: () => copyText(JSON.stringify(cookie, null, 2), "Cookie copied") }, icon("copy", "sm"), "Copy JSON"), h("button", { type: "button", class: "btn", onClick: () => copyText(cookie.value ?? "", "Value copied") }, "Copy value")]
  });
}

function itemRows(items, onOpen) {
  const rows = items.filter((item) => matches(`${item.key} ${item.value}`));
  if (!rows.length) return h("div", { class: "pad faint" }, items.length ? "No entries match the search." : "Nothing stored here.");
  return h("div", {}, ...rows.map((item) => {
    const row = h("button", { type: "button", class: "row" },
      h("span", { class: "k", title: item.key }, highlight(item.key, ui().filter)),
      h("span", { class: "v" }, item.value === "" ? "(empty)" : highlight(item.value, ui().filter)),
      icon("chevron", "sm go"));
    row.addEventListener("click", () => onOpen(item));
    return row;
  }));
}

function areaCard(area, store) {
  if (store?.error) return card({ title: AREAS[area], body: h("div", { class: "pad faint" }, store.error) });
  const items = store?.items || [];
  return card({
    title: AREAS[area], count: items.length,
    actions: [
      iconButton({ name: "plus", label: `Add ${AREAS[area].toLowerCase()} item`, cls: "ibtn ghost sm", onClick: () => openItemEditor(area, null) }),
      trashButton({ label: `Clear ${AREAS[area].toLowerCase()}`, cls: "ibtn ghost sm danger", onConfirm: () => run(() => ctx.pageCommand("CLEAR_STORAGE", { area }), `${AREAS[area]} cleared`) })
    ],
    body: itemRows(items, (item) => openItemEditor(area, item))
  });
}

function cookieCard(cookies) {
  const items = Array.isArray(cookies) ? cookies : cookies?.items || [];
  return card({
    title: "Cookies (page)", count: items.length,
    actions: [
      iconButton({ name: "plus", label: "Add cookie", cls: "ibtn ghost sm", onClick: () => openCookieEditor(null) }),
      trashButton({ label: "Clear page cookies", cls: "ibtn ghost sm danger", onConfirm: () => run(() => ctx.pageCommand("CLEAR_STORAGE", { area: "cookies" }), "Cookies cleared") })
    ],
    body: cookies?.error ? h("div", { class: "pad faint" }, cookies.error) : itemRows(items, openCookieEditor)
  });
}

function jarCard() {
  const jar = ctx.state.browserCookies;
  const read = async () => {
    try {
      const response = await ctx.send({ type: "GET_BROWSER_COOKIES", tabId: ctx.state.tabId });
      ctx.state.browserCookies = response.cookies || [];
      ctx.renderView({ keepScroll: true });
      toast(`${ctx.state.browserCookies.length} cookies loaded`);
    } catch (error) { toast(error.message, true); }
  };
  const actions = [iconButton({ name: "refresh", label: "Read browser cookie jar", cls: "ibtn ghost sm", onClick: read })];
  if (Array.isArray(jar)) {
    actions.push(iconButton({ name: "download", label: "Export cookie jar", cls: "ibtn ghost sm", onClick: () => downloadText("neyy-browser-cookies.json", "application/json", JSON.stringify(jar, null, 2)) }));
    actions.push(iconButton({ name: "trash", label: "Clear cookie snapshot from this view", cls: "ibtn ghost sm danger", onClick: async () => {
      try {
        await ctx.send({ type: "CLEAR_COOKIE_SNAPSHOT", tabId: ctx.state.tabId });
        ctx.state.browserCookies = null;
        await ctx.refreshData({ force: true });
        ctx.renderView({ keepScroll: true });
        toast("Cookie snapshot cleared");
      } catch (error) { toast(error.message, true); }
    } }));
  }
  let body;
  if (!Array.isArray(jar)) {
    body = h("div", { class: "pad faint" }, "Includes HttpOnly cookies. Start recording in Network, then tap refresh to read the full browser jar.");
  } else if (!jar.length) {
    body = h("div", { class: "pad faint" }, "The browser returned no cookies.");
  } else {
    const rows = jar.filter((cookie) => matches(`${cookie.name} ${cookie.domain} ${cookie.value}`));
    body = h("div", {}, ...rows.map((cookie) => {
      const flags = [cookie.httpOnly ? "HttpOnly" : "", cookie.secure ? "Secure" : "", cookie.sameSite || ""].filter(Boolean).join(" · ");
      const row = h("button", { type: "button", class: "row" },
        h("span", { class: "k", title: cookie.name }, highlight(cookie.name || "", ui().filter)),
        h("span", { class: "v" }, `${cookie.domain || ""}${cookie.path || ""}${flags ? `  ${flags}` : ""}`),
        icon("chevron", "sm go"));
      row.addEventListener("click", () => openJarCookie(cookie));
      return row;
    }));
  }
  return card({ title: "Browser cookie jar", count: Array.isArray(jar) ? jar.length : "", actions, body });
}

function indexedDbCard(info) {
  let body;
  if (info?.error) body = h("div", { class: "pad faint" }, info.error);
  else if (!info?.supported) body = h("div", { class: "pad faint" }, "This browser cannot list IndexedDB databases.");
  else if (!info.names?.length) body = h("div", { class: "pad faint" }, "No named databases.");
  else {
    body = h("div", {}, ...info.names.filter((item) => matches(item.name)).map((item) => h("div", { class: "item" },
      h("div", { class: "main" }, h("strong", {}, highlight(item.name, ui().filter)), h("p", {}, `version ${item.version ?? "unknown"}`)),
      trashButton({ label: `Delete database ${item.name}`, cls: "ibtn ghost sm danger", onConfirm: () => run(async () => {
        const result = await ctx.pageCommand("DELETE_INDEXEDDB", { name: item.name });
        if (result?.blocked) throw new Error("Deletion is blocked by an open connection. Reload the page and try again.");
      }, "Database deleted") }))));
  }
  return card({ title: "IndexedDB", count: info?.names?.length ?? "", body });
}

export default {
  id: "storage",
  label: "Storage",
  icon: "database",

  signature() { return `${ctx.state.pageStorage ? 1 : 0}`; },
  toolsSignature() { return ui().searchOpen ? "s" : "c"; },

  onEnter() { load(); },

  tools(root) {
    const state = ui();
    if (state.searchOpen) {
      const input = h("input", { type: "search", placeholder: "Filter keys and values", value: state.filter, "aria-label": "Filter storage", autocomplete: "off", spellcheck: "false" });
      let timer = 0;
      input.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(() => { state.filter = input.value; ctx.renderView({ keepScroll: true }); }, 110); });
      root.append(h("div", { class: "search" }, icon("search"), input),
        iconButton({ name: "close", label: "Close search", onClick: () => { state.searchOpen = false; state.filter = ""; ctx.renderTools(); ctx.renderView(); } }));
      requestAnimationFrame(() => input.focus());
      return;
    }
    root.append(
      iconButton({ name: "search", label: "Search storage", cls: state.filter ? "is-on" : "", onClick: () => { state.searchOpen = true; ctx.renderTools(); } }),
      h("div", { class: "grow title" }, "Storage"),
      iconButton({ name: "refresh", label: "Reload storage", onClick: () => load().then(() => toast("Storage reloaded")) }),
      trashButton({ label: "Clear all page storage", confirmLabel: "Tap again to clear local, session and cookies", onConfirm: async () => {
        await run(async () => {
          for (const area of ["local", "session", "cookies"]) await ctx.pageCommand("CLEAR_STORAGE", { area });
        }, "Local, session and cookies cleared");
      } }),
      iconButton({ name: "more", label: "Storage options", onClick: (event, button) => openMenu(button, [
        { label: "Export page storage", icon: "download", run: () => downloadText("neyy-storage.json", "application/json", JSON.stringify(ctx.state.pageStorage || {}, null, 2)) },
        { label: "Read browser cookie jar", icon: "database", run: async () => {
          const response = await ctx.send({ type: "GET_BROWSER_COOKIES", tabId: ctx.state.tabId });
          ctx.state.browserCookies = response.cookies || [];
          ctx.renderView({ keepScroll: true });
        } }
      ]) }));
  },

  view(root) {
    const storage = ctx.state.pageStorage;
    if (!storage) {
      root.append(emptyState({ iconName: "database", title: "Reading storage", text: "Loading local storage, session storage, cookies and IndexedDB names." }));
      return;
    }
    if (storage.error) {
      root.append(emptyState({ iconName: "alert", title: "Storage inspection failed", text: storage.error, action: h("button", { type: "button", class: "btn", onClick: load }, "Try again") }));
      return;
    }
    root.append(areaCard("local", storage.localStorage), areaCard("session", storage.sessionStorage), cookieCard(storage.cookies), jarCard(), indexedDbCard(storage.indexedDB));
  }
};

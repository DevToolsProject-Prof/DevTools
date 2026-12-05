import { sanitizeUrl } from "../lib/core.mjs";
import { ctx } from "./ctx.js";
import { h, icon, iconButton, card, trashButton, copyText, toast } from "./kit.js";

async function load() {
  const [workspaces, bookmarks, glossary, tabs, note] = await Promise.all([
    ctx.send({ type: "GET_WORKSPACES" }),
    ctx.send({ type: "GET_BOOKMARKS" }),
    ctx.send({ type: "GET_GLOSSARY" }),
    chrome.tabs.query({ currentWindow: true }),
    ctx.send({ type: "GET_NOTE", url: ctx.state.tab?.url || ctx.state.data.pageInfo?.url || "" })
  ]);
  const state = ctx.state;
  state.workspaces = workspaces.workspaces || [];
  state.bookmarks = bookmarks.bookmarks || [];
  state.glossary = glossary.glossary || [];
  state.openTabs = tabs || [];
  state.note = note.note?.text || "";
  state.workbenchLoaded = true;
}

async function act(task, message) {
  try {
    await task();
    await load();
    ctx.renderView({ keepScroll: true });
    if (message) toast(message);
  } catch (error) {
    toast(error.message, true);
  }
}

const pageUrl = () => ctx.state.tab?.url || ctx.state.data.pageInfo?.url || "";

export default {
  id: "workbench",
  label: "Notes",
  icon: "notes",
  signature() { return `${ctx.state.workbenchLoaded ? 1 : 0}`; },
  toolsSignature() { return "static"; },

  onEnter() { load().then(() => ctx.renderView({ keepScroll: true })).catch((error) => toast(error.message, true)); },

  tools(root) {
    root.append(h("div", { class: "grow title" }, "Notes & workspace"),
      iconButton({ name: "bookmark", label: "Bookmark current page", onClick: () => act(() => ctx.send({ type: "SAVE_BOOKMARK", url: ctx.state.tab?.url || "", title: ctx.state.tab?.title || "" }), "Page bookmarked") }));
  },

  view(root) {
    const state = ctx.state;
    if (!state.workbenchLoaded) {
      root.append(h("div", { class: "empty" }, h("strong", {}, "Loading workspace")));
      return;
    }
    const area = h("textarea", { class: "inp", placeholder: "Write a note for this page…", "aria-label": "Page note", style: "min-height:140px" });
    area.value = state.note;
    const saveNote = () => act(() => ctx.send({ type: "SAVE_NOTE", url: pageUrl(), text: area.value }), "Note saved");
    root.append(card({
      title: "Page note",
      actions: [
        iconButton({ name: "copy", label: "Copy page URL", cls: "ibtn ghost sm", onClick: () => copyText(state.tab?.url || "", "URL copied") }),
        trashButton({ label: "Delete page note", cls: "ibtn ghost sm danger", onConfirm: () => act(() => ctx.send({ type: "DELETE_NOTE", url: pageUrl() }), "Note deleted") })
      ],
      body: h("div", { class: "stack-v" }, area, h("button", { type: "button", class: "btn primary", onClick: saveNote }, "Save note"))
    }));

    const duplicates = new Map();
    for (const tab of state.openTabs) {
      const key = sanitizeUrl(tab.url || "");
      duplicates.set(key, (duplicates.get(key) || 0) + 1);
    }
    root.append(card({ title: "Open tabs", count: state.openTabs.length, body: state.openTabs.length
      ? h("div", {}, ...state.openTabs.map((tab) => h("div", { class: "item" },
        h("div", { class: "main" }, h("strong", {}, `${tab.active ? "Active · " : ""}${tab.title || "Untitled tab"}`), h("p", {}, sanitizeUrl(tab.url || "")), duplicates.get(sanitizeUrl(tab.url || "")) > 1 ? h("p", { style: "color:var(--amber)" }, "Duplicate URL") : null),
        tab.active ? null : h("button", { type: "button", class: "btn sm", onClick: () => chrome.tabs.update(tab.id, { active: true }).then(() => toast("Switched tab")).catch((error) => toast(error.message, true)) }, "Switch"))))
      : h("div", { class: "pad faint" }, "No tabs in this window.") }));

    const name = h("input", { class: "inp", placeholder: "Workspace name", "aria-label": "Workspace name" });
    root.append(card({
      title: "Tab workspaces", count: state.workspaces.length,
      body: h("div", {},
        h("div", { class: "stack-v" }, name, h("button", { type: "button", class: "btn", onClick: () => act(() => ctx.send({ type: "SAVE_WORKSPACE", name: name.value.trim() }), "Tabs saved as a workspace") }, "Save current tabs")),
        ...state.workspaces.map((item) => h("div", { class: "item" },
          h("div", { class: "main" }, h("strong", {}, item.name), h("p", {}, `${item.tabs?.length || 0} tabs · ${new Date(item.createdAt).toLocaleString()}`)),
          h("button", { type: "button", class: "btn sm", onClick: () => act(() => ctx.send({ type: "RESTORE_WORKSPACE", id: item.id }), "Workspace tabs opened") }, "Restore"),
          trashButton({ label: `Delete workspace ${item.name}`, cls: "ibtn ghost sm danger", onConfirm: () => act(() => ctx.send({ type: "DELETE_WORKSPACE", id: item.id }), "Workspace deleted") }))))
    }));

    const term = h("input", { class: "inp", placeholder: "Original term", maxlength: "160", "aria-label": "Glossary term" });
    const meaning = h("input", { class: "inp", placeholder: "Preferred meaning", maxlength: "500", "aria-label": "Glossary meaning" });
    root.append(card({
      title: "Glossary", count: state.glossary.length,
      body: h("div", {},
        h("div", { class: "stack-v" }, term, meaning, h("button", { type: "button", class: "btn", onClick: () => {
          if (!term.value.trim() || !meaning.value.trim()) { toast("Fill in both the term and its meaning.", true); return; }
          act(() => ctx.send({ type: "SAVE_GLOSSARY_ENTRY", term: term.value.trim(), meaning: meaning.value.trim() }), "Term saved");
        } }, icon("plus", "sm"), "Add term")),
        ...state.glossary.map((entry) => h("div", { class: "item" },
          h("div", { class: "main" }, h("strong", {}, entry.term), h("p", {}, entry.meaning)),
          trashButton({ label: `Delete ${entry.term}`, cls: "ibtn ghost sm danger", onConfirm: () => act(() => ctx.send({ type: "DELETE_GLOSSARY_ENTRY", id: entry.id })) }))))
    }));

    root.append(card({ title: "Bookmarks", count: state.bookmarks.length, body: state.bookmarks.length
      ? h("div", {}, ...state.bookmarks.map((item) => h("div", { class: "item" },
        h("div", { class: "main" }, h("strong", {}, item.title), h("p", {}, sanitizeUrl(item.url))),
        h("button", { type: "button", class: "btn sm", onClick: () => ctx.send({ type: "OPEN_URL", url: item.url }).then(() => toast("Bookmark opened")).catch((error) => toast(error.message, true)) }, "Open"),
        trashButton({ label: `Delete bookmark ${item.title}`, cls: "ibtn ghost sm danger", onConfirm: () => act(() => ctx.send({ type: "DELETE_BOOKMARK", id: item.id })) }))))
      : h("div", { class: "pad faint" }, "Use the bookmark button above to save the current page.") }));
  }
};

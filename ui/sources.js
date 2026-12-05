import { sanitizeUrl } from "../lib/core.mjs";
import { ctx } from "./ctx.js";
import { h, icon, iconButton, emptyState, card, openMenu, copyText, downloadText, highlight, formatBytes, formatDuration, toast } from "./kit.js";

function ui() { return ctx.state.ui.sources; }
function info() { return ctx.state.data.pageInfo; }
const matches = (text) => !ui().filter || String(text).toLowerCase().includes(ui().filter.toLowerCase());
const isHttp = (url) => /^https?:\/\//i.test(String(url || ""));

async function openViewer(entry) {
  const viewing = { ...entry, loading: true, text: "", error: "", search: "" };
  ui().viewing = viewing;
  ctx.setFlush();
  ctx.renderTools();
  ctx.renderView();
  try {
    if (entry.inlineIndex !== undefined) {
      const result = await ctx.pageCommand("GET_INLINE_SCRIPT", { index: entry.inlineIndex });
      viewing.text = result.text;
    } else {
      const result = await ctx.send({ type: "FETCH_RESOURCE_TEXT", url: entry.url });
      viewing.text = result.text;
      viewing.status = result.status;
      viewing.contentType = result.contentType;
      viewing.truncated = result.truncated;
      viewing.size = result.size;
    }
  } catch (error) {
    viewing.error = error.message;
  }
  viewing.loading = false;
  if (ui().viewing === viewing) ctx.renderView();
}

function closeViewer() {
  ui().viewing = null;
  ctx.setFlush();
  ctx.renderTools();
  ctx.renderView();
}

function row(label, url, meta, entry) {
  const button = h("button", { type: "button", class: "srow" },
    icon(entry.inlineIndex !== undefined ? "code" : "file"),
    h("div", {}, h("div", { class: "u" }, highlight(label, ui().filter)), meta ? h("div", { class: "m" }, meta) : null),
    icon("chevron", "sm"));
  button.addEventListener("click", () => {
    if (!isHttp(entry.url) && entry.inlineIndex === undefined) { toast("Only HTTP and HTTPS resources can be opened.", true); return; }
    openViewer(entry);
  });
  return button;
}

function renderViewer(root) {
  const viewing = ui().viewing;
  const code = h("div", { class: "viewer-grid" });
  const body = h("div", { class: "viewer-body" }, code);
  const count = h("span", { class: "tag blue", hidden: true });
  const paint = () => {
    code.replaceChildren();
    if (viewing.loading) { code.replaceWith(emptyState({ iconName: "download", title: "Loading source", text: "Fetching the resource with the extension's page access." })); return; }
    if (viewing.error) { body.replaceChildren(emptyState({ iconName: "alert", title: "Could not load this source", text: viewing.error })); return; }
    const lines = viewing.text.split("\n");
    const shown = lines.slice(0, 6000);
    const text = shown.join("\n");
    const numbers = h("pre", { class: "ln" }, shown.map((_, index) => index + 1).join("\n"));
    const source = h("pre", { class: "src" }, viewing.text.length <= 300000 && viewing.search ? highlight(text, viewing.search) : text);
    code.append(numbers, source);
    const matchCount = viewing.search ? source.querySelectorAll("mark").length : 0;
    count.hidden = !viewing.search;
    count.textContent = `${matchCount} match${matchCount === 1 ? "" : "es"}`;
    if (lines.length > shown.length) body.append(h("div", { class: "pad faint" }, `Showing the first ${shown.length} of ${lines.length} lines. Download for the rest.`));
    return source;
  };
  const input = h("input", { class: "inp", type: "search", placeholder: "Search in source", autocomplete: "off", spellcheck: "false", "aria-label": "Search in source", style: "min-height:40px" });
  input.addEventListener("input", () => {
    viewing.search = input.value;
    const source = paint();
    source?.querySelector("mark")?.scrollIntoView({ block: "center", inline: "center" });
  });
  const meta = [viewing.status ? `HTTP ${viewing.status}` : "", viewing.size ? formatBytes(viewing.size) : "", viewing.truncated ? "truncated to 400 KB" : ""].filter(Boolean).join(" · ");
  root.append(h("div", { class: "viewer" },
    h("div", { class: "det-top" },
      h("div", { class: "det-bar" },
        iconButton({ name: "back", label: "Back to sources", onClick: closeViewer }),
        h("div", { class: "ttl" }, h("span", { class: "mth" }, viewing.kind || "SRC"), h("span", { class: "faint", style: "font-size:11px" }, meta)),
        iconButton({ name: "copy", label: "Copy source", onClick: () => viewing.text ? copyText(viewing.text, "Source copied") : toast("Nothing loaded yet.", true) }),
        iconButton({ name: "download", label: "Download source", onClick: () => viewing.text && downloadText(String(viewing.title || "source").split("/").pop().split("?")[0] || "source.txt", "text/plain;charset=utf-8", viewing.text) })),
      h("div", { style: "display:flex;gap:8px;align-items:center" }, input, count)),
    h("div", { class: "det-url", style: "padding-bottom:8px" }, sanitizeUrl(viewing.title || "")),
    body));
  paint();
}

export default {
  id: "sources",
  label: "Sources",
  icon: "file",
  flush() { return Boolean(ui().viewing); },

  signature() {
    const page = info();
    return page ? `${page.url}|${page.scripts?.length}|${page.stylesheets?.length}|${page.resources?.length}` : "none";
  },
  toolsSignature() { return `${ui().searchOpen ? "s" : "c"}:${ui().viewing ? "v" : "l"}`; },
  toolsHidden() { return Boolean(ui().viewing); },

  tools(root) {
    const state = ui();
    if (state.searchOpen) {
      const input = h("input", { type: "search", placeholder: "Filter scripts and resources", value: state.filter, "aria-label": "Filter sources", autocomplete: "off", spellcheck: "false" });
      let timer = 0;
      input.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(() => { state.filter = input.value; ctx.renderView({ keepScroll: true }); }, 110); });
      root.append(h("div", { class: "search" }, icon("search"), input),
        iconButton({ name: "close", label: "Close search", onClick: () => { state.searchOpen = false; state.filter = ""; ctx.renderTools(); ctx.renderView(); } }));
      requestAnimationFrame(() => input.focus());
      return;
    }
    root.append(
      iconButton({ name: "search", label: "Search sources", cls: state.filter ? "is-on" : "", onClick: () => { state.searchOpen = true; ctx.renderTools(); } }),
      h("div", { class: "grow title" }, "Sources"),
      iconButton({ name: "refresh", label: "Refresh page snapshot", onClick: () => ctx.refreshPageSnapshot().then(() => toast("Snapshot refreshed")) }),
      iconButton({ name: "trash", label: "Clear resource timing entries", cls: "danger", onClick: async () => {
        try {
          await ctx.pageCommand("CLEAR_RESOURCE_TIMINGS");
          await ctx.refreshPageSnapshot();
          toast("Resource timing entries cleared");
        } catch (error) { toast(error.message, true); }
      } }),
      iconButton({ name: "more", label: "Source options", onClick: (event, button) => openMenu(button, [
        { label: "Export resource list", icon: "download", run: () => downloadText("neyy-sources.json", "application/json", JSON.stringify({ scripts: info()?.scripts, stylesheets: info()?.stylesheets, resources: info()?.resources }, null, 2)) }
      ]) }));
  },

  view(root) {
    if (ui().viewing) { renderViewer(root); return; }
    const page = info();
    if (!page) {
      root.append(emptyState({ iconName: "file", title: "Page resources unavailable", text: "Enable this site from the extension popup, then refresh the snapshot." }));
      return;
    }
    const scripts = (page.scripts || []).filter((item) => matches(`${item.url} ${item.type}`));
    root.append(card({ title: "Scripts", count: scripts.length, body: scripts.length
      ? h("div", {}, ...scripts.map((script) => {
        const inline = !script.url || script.url === "(inline script)";
        return row(script.url || "Inline script", script.url, `${script.type || "text/javascript"} · ${script.async ? "async" : "ordered"}${script.defer ? " · defer" : ""}`,
          inline ? { title: `Inline script #${script.index}`, kind: "JS", inlineIndex: script.index } : { title: script.url, url: script.url, kind: "JS" });
      }))
      : h("div", { class: "pad faint" }, "No matching scripts.") }));
    const styles = (page.stylesheets || []).filter((url) => matches(url));
    root.append(card({ title: "Stylesheets", count: styles.length, body: styles.length
      ? h("div", {}, ...styles.map((url) => row(sanitizeUrl(url), url, "", { title: url, url, kind: "CSS" })))
      : h("div", { class: "pad faint" }, "No matching stylesheets.") }));
    const resources = (page.resources || []).filter((item) => matches(`${item.name} ${item.initiatorType}`)).slice(-150).reverse();
    root.append(card({ title: "Resource timing", count: resources.length, body: resources.length
      ? h("div", {}, ...resources.map((item) => row(sanitizeUrl(item.name), item.name, `${item.initiatorType || "other"} · ${formatDuration(item.duration)} · ${formatBytes(item.transferSize)}`, { title: item.name, url: item.name, kind: (item.initiatorType || "RES").toUpperCase().slice(0, 4) })))
      : h("div", { class: "pad faint" }, "No timing entries. Browsers hide some entries for cross-origin resources.") }));
  }
};

import { sanitizeUrl } from "../lib/core.mjs";
import { ctx } from "./ctx.js";
import { h, icon, iconButton, emptyState, card, kvRows, openMenu, copyText, downloadText, highlight, formatBytes, formatDuration, toast } from "./kit.js";

function info() { return ctx.state.data.pageInfo; }
const noPage = (title, text) => emptyState({ iconName: "info", title, text });
const refreshButton = () => iconButton({ name: "refresh", label: "Refresh page snapshot", onClick: () => ctx.refreshPageSnapshot().then(() => toast("Snapshot refreshed")) });

function pageSignature() {
  const page = info();
  return page ? [page.url, page.title, page.resources?.length, page.scripts?.length, page.longTasks?.length, page.wordCount, page.domNodes].join("|") : "none";
}

/* ── Performance ──────────────────────────────────── */
const TYPE_COLORS = ["#6cc6ff", "#ffc857", "#4ade9a", "#b79cff", "#ff9d6b", "#7db4ff", "#ff6b6b", "#a6adbf"];

function grade(value, good, mid) {
  if (value === null || value === undefined) return "";
  return value <= good ? "good" : value <= mid ? "mid" : "poor";
}

function metric(label, value, tone = "") {
  return h("div", { class: `metric ${tone}` }, h("span", {}, label), h("strong", {}, value));
}

export const performance = {
  id: "performance",
  label: "Performance",
  icon: "gauge",
  signature: pageSignature,
  toolsSignature: () => "static",

  tools(root) {
    root.append(h("div", { class: "grow title" }, "Performance"), refreshButton(),
      iconButton({ name: "trash", label: "Clear resource timings and long tasks", cls: "danger", onClick: async () => {
        try {
          const tasks = info()?.longTasks || [];
          ctx.state.ui.performance.baseline = tasks.length ? Math.max(...tasks.map((task) => Number(task.startTime) || 0)) : 0;
          await ctx.pageCommand("CLEAR_RESOURCE_TIMINGS");
          await ctx.refreshPageSnapshot();
          toast("Performance entries cleared");
        } catch (error) { toast(error.message, true); }
      } }));
  },

  view(root) {
    const page = info();
    if (!page) { root.append(noPage("Performance data unavailable", "Enable this site and refresh the snapshot to collect timing entries.")); return; }
    const timings = page.timings || {};
    const vitals = page.vitals || {};
    const resources = page.resources || [];
    const baseline = ctx.state.ui.performance.baseline || 0;
    const tasks = (page.longTasks || []).filter((task) => Number(task.startTime) > baseline);
    const ms = (value) => (value === null || value === undefined ? "—" : formatDuration(value));

    root.append(h("div", { class: "section-label" }, "Web vitals"));
    root.append(h("div", { class: "mgrid" },
      metric("First contentful paint", ms(vitals.fcp), grade(vitals.fcp, 1800, 3000)),
      metric("Largest contentful paint", ms(vitals.lcp), grade(vitals.lcp, 2500, 4000)),
      metric("Layout shift", vitals.cls === undefined ? "—" : String(vitals.cls), grade(vitals.cls, 0.1, 0.25)),
      metric("Time to first byte", ms(vitals.ttfb), grade(vitals.ttfb, 800, 1800))));

    const transfer = resources.reduce((sum, item) => sum + (Number(item.transferSize) || 0), 0);
    root.append(h("div", { class: "section-label" }, "Page"));
    root.append(h("div", { class: "mgrid" },
      metric("DNS lookup", ms(timings.dns)), metric("Connection", ms(timings.connection)), metric("Response", ms(timings.response)),
      metric("DOM interactive", ms(timings.domInteractive)), metric("Page load", ms(timings.load)), metric("Transferred", formatBytes(transfer)),
      metric("Resources", String(resources.length)), metric("Long tasks", String(tasks.length), tasks.length > 5 ? "poor" : tasks.length ? "mid" : "good"),
      metric("DOM nodes", page.domNodes === undefined ? "—" : String(page.domNodes), grade(page.domNodes, 1500, 3000)),
      page.memory ? metric("JS heap", `${formatBytes(page.memory.used)} / ${formatBytes(page.memory.limit)}`) : null));

    const byType = new Map();
    for (const item of resources) {
      const key = item.initiatorType || "other";
      const entry = byType.get(key) || { count: 0, size: 0 };
      entry.count += 1;
      entry.size += Number(item.transferSize) || 0;
      byType.set(key, entry);
    }
    const groups = [...byType.entries()].sort((a, b) => b[1].size - a[1].size || b[1].count - a[1].count);
    const totalWeight = groups.reduce((sum, [, entry]) => sum + (entry.size || entry.count), 0) || 1;
    if (groups.length) {
      const bar = h("div", { class: "stack" }, ...groups.map(([, entry], index) => h("i", { style: `width:${(((entry.size || entry.count) / totalWeight) * 100).toFixed(2)}%;background:${TYPE_COLORS[index % TYPE_COLORS.length]}` })));
      const legend = h("div", { class: "legend" }, ...groups.map(([name, entry], index) => h("span", { style: `--c:${TYPE_COLORS[index % TYPE_COLORS.length]}` }, `${name} ${entry.count} · ${formatBytes(entry.size)}`)));
      root.append(card({ title: "Resources by initiator", count: resources.length, body: h("div", {}, bar, legend) }));
    }
    const slowest = [...resources].sort((a, b) => b.duration - a.duration).slice(0, 8);
    if (slowest.length) {
      root.append(card({ title: "Slowest resources", body: h("div", {}, ...slowest.map((item) => h("div", { class: "item" },
        h("div", { class: "main" }, h("strong", { class: "mono", style: "font-weight:500" }, sanitizeUrl(item.name)), h("p", {}, `${item.initiatorType || "other"} · ${formatBytes(item.transferSize)}`)),
        h("span", { class: "tag amber" }, formatDuration(item.duration))))) }));
    }
    root.append(card({ title: "Long tasks (50 ms+)", count: tasks.length, body: tasks.length
      ? h("div", {}, ...tasks.map((task) => h("div", { class: "item" }, h("div", { class: "main" }, h("strong", {}, `Started at ${Number(task.startTime).toFixed(0)} ms`)), h("span", { class: "tag red" }, formatDuration(task.duration)))))
      : h("div", { class: "pad faint" }, "No long tasks observed.") }));
  }
};

/* ── Security ─────────────────────────────────────── */
export const security = {
  id: "security",
  label: "Security",
  icon: "shield",
  signature: pageSignature,
  toolsSignature: () => "static",
  tools(root) { root.append(h("div", { class: "grow title" }, "Security"), refreshButton()); },

  view(root) {
    const page = info();
    if (!page) { root.append(noPage("Security checks unavailable", "Enable this site and refresh the snapshot to inspect visible resources and forms.")); return; }
    const checks = page.security || {};
    const findings = [];
    if (!checks.isSecure) findings.push({ tone: "bad", title: "Page uses HTTP", text: "The document is not served over HTTPS. Forms and scripts can be read in transit." });
    for (const url of checks.mixedContent || []) findings.push({ tone: "bad", title: "Mixed-content resource", text: sanitizeUrl(url) });
    for (const form of checks.insecureForms || []) findings.push({ tone: "bad", title: "Form submits over HTTP", text: `${String(form.method || "GET").toUpperCase()} ${sanitizeUrl(form.action)}` });
    if (checks.passwordForms > 0) findings.push({ tone: "bad", title: "Password field on a non-HTTPS page", text: `${checks.passwordForms} password field(s) found.` });
    root.append(h("div", { class: "finding warn" }, icon("info"), h("div", {}, h("p", {}, "Limited checks against the current document and its resource timing. This is not a full security audit."))));
    if (!findings.length) root.append(h("div", { class: "finding good" }, icon("shield"), h("div", {}, h("h3", {}, "No findings from available checks"), h("p", {}, "No mixed HTTP resources, insecure form actions or password fields on an HTTP page."))));
    for (const finding of findings) root.append(h("div", { class: `finding ${finding.tone}` }, icon("alert"), h("div", {}, h("h3", {}, finding.title), h("p", {}, finding.text))));
    root.append(card({ title: "Document context", body: kvRows([
      ["Protocol", page.protocol], ["Hostname", page.hostname], ["Password fields", checks.passwordForms ?? 0],
      ["Mixed-content URLs", checks.mixedContent?.length ?? 0], ["Insecure form actions", checks.insecureForms?.length ?? 0]
    ], { copy: false }) }));
  }
};

/* ── Intelligence ─────────────────────────────────── */
export const intelligence = {
  id: "intelligence",
  label: "Intel",
  icon: "scan",
  signature: pageSignature,
  toolsSignature: () => "static",

  tools(root) {
    const page = () => info();
    root.append(h("div", { class: "grow title" }, "Page analysis"), refreshButton(),
      iconButton({ name: "more", label: "Export options", onClick: (event, button) => openMenu(button, [
        { label: "Export page JSON", icon: "download", run: () => downloadText("neyy-page-analysis.json", "application/json", JSON.stringify(page(), null, 2)) },
        { label: "Export Markdown", icon: "file", run: () => {
          const data = page();
          if (!data) throw new Error("No page snapshot yet.");
          const outline = (data.headings || []).map((heading) => `${"#".repeat(Math.max(1, Number(heading.level?.slice(1)) || 2))} ${heading.text}`).join("\n");
          downloadText("neyy-page-analysis.md", "text/markdown", `# ${data.title || "Untitled page"}\n\nSource: ${sanitizeUrl(data.url)}\n\n## Document outline\n\n${outline}\n\n## Extracted text\n\n${data.text || ""}`);
        } },
        { label: "Copy extracted text", icon: "copy", run: () => copyText(page()?.text || "", "Text copied") }
      ]) }));
  },

  view(root) {
    const page = info();
    if (!page) { root.append(noPage("No page snapshot yet", "Enable this site, then refresh to extract metadata and the document outline.")); return; }
    const description = page.meta?.find((item) => ["description", "og:description", "twitter:description"].includes(item.name?.toLowerCase()))?.content || "";
    root.append(h("div", { class: "mgrid" }, metric("Words", String(page.wordCount || 0)), metric("Headings", String(page.headings?.length || 0)), metric("Links", String(page.links?.length || 0)), metric("Forms", String(page.forms?.length || 0))));
    root.append(card({ title: "Metadata", body: kvRows([["Title", page.title], ["Description", description], ["Canonical", page.canonical], ["Language", page.language], ["Charset", page.charset], ["Protocol", page.protocol]]) }));
    root.append(card({ title: "Document outline", count: page.headings?.length || 0, body: page.headings?.length
      ? h("div", {}, ...page.headings.map((heading) => h("div", { class: "item", style: `padding-left:${14 + (Number(heading.level?.slice(1)) - 1) * 14}px` }, h("div", { class: "main" }, heading.text), h("span", { class: "tag" }, heading.level))))
      : h("div", { class: "pad faint" }, "No h1, h2 or h3 elements found.") }));

    const list = h("div");
    const input = h("input", { class: "inp", type: "search", placeholder: "Filter links", autocomplete: "off", "aria-label": "Filter links", style: "min-height:40px" });
    const paint = () => {
      const needle = input.value.toLowerCase();
      const rows = (page.links || []).filter((item) => `${item.text} ${item.href}`.toLowerCase().includes(needle)).slice(0, 100);
      list.replaceChildren(...(rows.length ? rows.map((item) => h("div", { class: "item" },
        h("div", { class: "main" }, h("strong", {}, highlight(item.text || "Untitled link", needle)), h("p", {}, sanitizeUrl(item.href))),
        iconButton({ name: "copy", label: "Copy URL", cls: "ibtn ghost sm", onClick: () => copyText(sanitizeUrl(item.href), "URL copied") }))) : [h("div", { class: "pad faint" }, "No matching links.")]));
    };
    input.addEventListener("input", paint);
    paint();
    root.append(card({ title: "Links", count: page.links?.length || 0, body: h("div", {}, h("div", { class: "pad" }, input), list) }));

    root.append(card({ title: "Forms", count: page.forms?.length || 0, body: page.forms?.length
      ? h("div", {}, ...page.forms.map((form, index) => h("div", { class: "item" }, h("div", { class: "main" }, h("strong", {}, `Form ${index + 1} · ${form.method}`), h("p", {}, sanitizeUrl(form.action)), h("p", {}, (form.fields || []).map((field) => `${field.name} (${field.type})`).join(" · ") || "No named fields")))))
      : h("div", { class: "pad faint" }, "No form elements found.") }));
  }
};

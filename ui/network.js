import { ctx } from "./ctx.js";
import {
  h, icon, iconButton, chip, emptyState, openMenu, copyText, downloadText, downloadBase64, highlight,
  prettyText, kvRows, formatBytes, formatDuration, hostOf, pathOf, toast, timeLabel
} from "./kit.js";

const TYPES = [
  ["all", "All"], ["fetch", "Fetch"], ["js", "JS"], ["css", "CSS"], ["img", "Img"], ["doc", "Doc"], ["ws", "WS"], ["other", "Other"]
];

const TYPE_GROUP = {
  xhr: "fetch", fetch: "fetch", eventsource: "fetch", ping: "fetch", preflight: "fetch", cspviolationreport: "fetch",
  script: "js", stylesheet: "css", image: "img", document: "doc", websocket: "ws"
};

function ui() { return ctx.state.ui.network; }
function items() { return ctx.state.data.network || []; }
function captureActive() { return Boolean(ctx.state.data.debuggerCapture?.active); }
function isWide() { return window.innerWidth >= 860; }
function groupOf(item) { return TYPE_GROUP[String(item.type || "").toLowerCase()] || "other"; }
function isBad(item) { return Boolean(item.error) || Number(item.statusCode) >= 400; }
function tone(item) {
  if (item.error) return "bad";
  const code = Number(item.statusCode);
  if (!code) return "pending";
  if (code >= 400) return "bad";
  if (code >= 300) return "redirect";
  return "good";
}
function statusLabel(item) { return item.error ? "ERR" : item.statusCode || "…"; }
function sizeLabel(item) {
  if (item.fromCache || item.fromDiskCache) return "cache";
  const size = item.encodedDataLength || item.size;
  return size ? formatBytes(size) : "";
}

function visibleRows() {
  const needle = ui().filter.toLowerCase();
  return items()
    .filter((item) => {
      if (ui().type !== "all" && groupOf(item) !== ui().type) return false;
      if (ui().errorsOnly && !isBad(item)) return false;
      if (!needle) return true;
      return `${item.url ?? ""} ${item.method ?? ""} ${item.statusCode ?? ""} ${item.type ?? ""} ${item.mimeType ?? ""}`.toLowerCase().includes(needle);
    })
    .sort((a, b) => Number(b.timestamp) - Number(a.timestamp));
}

function selectedItem() {
  return ui().selectedId ? items().find((item) => item.id === ui().selectedId) || null : null;
}

/* ── Request builders ─────────────────────────────── */
const shellQuote = (value) => `'${String(value).replace(/'/g, `'\\''`)}'`;

function usableHeaders(item) {
  return Object.entries(item.requestHeaders || {}).filter(([name]) => !name.startsWith(":") && !/^(host|content-length|connection)$/i.test(name));
}

function toCurl(item, body) {
  const parts = [`curl ${shellQuote(item.url)}`];
  const method = (item.method || "GET").toUpperCase();
  if (method !== "GET") parts.push(`-X ${method}`);
  let compressed = false;
  for (const [name, value] of usableHeaders(item)) {
    if (/^accept-encoding$/i.test(name)) { compressed = true; continue; }
    parts.push(`-H ${shellQuote(`${name}: ${value}`)}`);
  }
  if (compressed) parts.push("--compressed");
  if (body?.requestBody) parts.push(`--data-raw ${shellQuote(body.requestBody)}`);
  return parts.join(" \\\n  ");
}

function toFetch(item, body) {
  const init = { method: (item.method || "GET").toUpperCase(), headers: Object.fromEntries(usableHeaders(item)) };
  if (body?.requestBody) init.body = body.requestBody;
  init.credentials = "include";
  return `fetch(${JSON.stringify(item.url)}, ${JSON.stringify(init, null, 2)});`;
}

/* ── Actions ──────────────────────────────────────── */
async function loadBody(id) {
  const state = ui();
  if (state.bodyLoadingId === id) return;
  state.bodyLoadingId = id;
  try {
    const response = await ctx.send({ type: "GET_NETWORK_BODY", tabId: ctx.state.tabId, id });
    if (state.selectedId === id) {
      state.body = response.body || null;
      state.bodyVersion += 1;
      ctx.renderView({ keepScroll: true });
    }
  } catch (error) {
    toast(error.message, true);
  } finally {
    state.bodyLoadingId = null;
  }
}

function selectItem(item) {
  const state = ui();
  state.listScroll = state.listScroll || 0;
  state.selectedId = item.id;
  state.detailTab = "headers";
  state.body = null;
  state.bodyVersion += 1;
  state.showFull = false;
  state.bodySearch = "";
  state.detailScroll = 0;
  state.detailCache = null;
  ctx.renderTools();
  ctx.renderView();
  loadBody(item.id);
}

function closeDetail() {
  ui().selectedId = null;
  ui().detailCache = null;
  ctx.renderTools();
  ctx.renderView();
}

async function toggleCapture() {
  const active = captureActive();
  await ctx.send({ type: active ? "STOP_DEBUGGER_CAPTURE" : "START_DEBUGGER_CAPTURE", tabId: ctx.state.tabId });
  await ctx.refreshData({ force: true });
  toast(active ? "Recording stopped" : "Recording started. New requests include raw data.");
  ctx.renderTools();
  ctx.renderView();
}

async function clearNetwork() {
  const state = ui();
  ctx.state.data.network = [];
  state.selectedId = null;
  state.body = null;
  state.detailCache = null;
  state.limit = 200;
  ctx.renderTools();
  ctx.renderView();
  toast("Network log cleared");
  await ctx.send({ type: "CLEAR_NETWORK", tabId: ctx.state.tabId });
  await ctx.refreshData({ force: true });
}

function listMenu(anchor) {
  openMenu(anchor, [
    { label: "Errors only", icon: "alert", checked: ui().errorsOnly, run: () => { ui().errorsOnly = !ui().errorsOnly; ctx.renderTools(); ctx.renderView(); } },
    { label: "Preserve log", icon: "bookmark", checked: ctx.state.settings.preserveLog, run: async () => {
      const response = await ctx.send({ type: "SET_SETTINGS", settings: { preserveLog: !ctx.state.settings.preserveLog } });
      ctx.state.settings = response.settings;
      toast(response.settings.preserveLog ? "Preserve log on" : "Preserve log off");
    } },
    "-",
    { label: "Export visible as JSON", icon: "download", run: () => downloadText("neyy-network.json", "application/json", JSON.stringify(visibleRows().reverse(), null, 2)) },
    { label: "Copy visible URLs", icon: "copy", run: () => copyText(visibleRows().map((item) => `${item.method || "GET"} ${item.url}`).join("\n"), "URLs copied") }
  ]);
}

function detailMenu(anchor, item) {
  const body = ui().body;
  openMenu(anchor, [
    { label: "Copy URL", icon: "link", run: () => copyText(item.url || "", "URL copied") },
    { label: "Copy as cURL", icon: "terminal", run: () => copyText(toCurl(item, body), "cURL copied") },
    { label: "Copy as fetch()", icon: "code", run: () => copyText(toFetch(item, body), "fetch() copied") },
    "-",
    { label: "Copy response body", icon: "copy", run: () => {
      if (body?.responseBody === undefined) throw new Error("No response body was captured.");
      return copyText(body.responseBody, "Response copied");
    } },
    { label: "Download response", icon: "download", run: () => downloadResponse(item, body) },
    { label: "Export request bundle", icon: "file", run: () => downloadText("neyy-network-request.json", "application/json", JSON.stringify({ request: item, body: body || null }, null, 2)) },
    "-",
    { label: "Open URL in new tab", icon: "external", run: () => ctx.send({ type: "OPEN_URL", url: item.url }) }
  ]);
}

function downloadResponse(item, body) {
  if (body?.responseBody === undefined) throw new Error("No response body was captured.");
  const name = `response-${String(item.id).replace(/[^a-z0-9_-]/gi, "_")}`;
  const mime = body.mimeType || item.mimeType || "application/octet-stream";
  if (body.responseBase64Encoded) downloadBase64(name, body.responseBody, mime);
  else downloadText(name, mime || "text/plain;charset=utf-8", body.responseBody);
}

/* ── List ─────────────────────────────────────────── */
function renderRow(item) {
  const state = tone(item);
  const url = String(item.url || "");
  const row = h("button", { type: "button", class: `req${isBad(item) ? " is-bad" : ""}${ui().selectedId === item.id ? " is-selected" : ""}`, dataset: { id: item.id } },
    h("div", { class: "req-top" },
      h("span", { class: "mth" }, item.method || "GET"),
      h("span", { class: `st ${state}` }, statusLabel(item)),
      h("span", { class: "req-name", title: url }, pathOf(url) || "(unknown URL)")),
    h("div", { class: "req-sub" },
      h("span", { class: "host" }, item.error ? item.error : hostOf(url) || "—"),
      h("span", { class: "dot" }, item.type || item.mimeType || "—"),
      sizeLabel(item) ? h("span", { class: "dot" }, sizeLabel(item)) : null,
      item.duration != null ? h("span", { class: "dot" }, formatDuration(item.duration)) : null));
  row.addEventListener("click", () => selectItem(item));
  return row;
}

function renderList(pane, rows) {
  const state = ui();
  if (!captureActive()) {
    pane.append(h("div", { class: "banner warn" },
      icon("record"),
      h("div", { class: "txt" }, h("strong", {}, "Full capture is off"), "Start recording to see headers, payloads and response bodies for new requests."),
      h("button", { type: "button", class: "btn primary sm", onClick: () => toggleCapture().catch((error) => toast(error.message, true)) }, "Record")));
  }
  const total = rows.reduce((sum, item) => sum + (Number(item.encodedDataLength) || 0), 0);
  const failed = rows.filter(isBad).length;
  pane.append(h("div", { class: "net-sum" },
    h("span", {}, h("b", {}, rows.length), " requests"),
    h("span", {}, h("b", {}, formatBytes(total)), " transferred"),
    failed ? h("span", { style: "color:var(--red)" }, h("b", {}, failed), " failed") : null));
  if (!rows.length) {
    pane.append(items().length
      ? emptyState({ iconName: "filter", title: "No matching requests", text: "Change the type chip or search filter." })
      : emptyState({ iconName: "network", title: "No requests yet", text: captureActive() ? "Recording is on. Reload the page or trigger a request to fill this list." : "Press Record, then reload the page to capture traffic." }));
    return;
  }
  const shown = rows.slice(0, state.limit);
  const fragment = document.createDocumentFragment();
  for (const item of shown) fragment.append(renderRow(item));
  pane.append(fragment);
  if (rows.length > state.limit) {
    pane.append(h("div", { class: "more-row" }, h("button", { type: "button", class: "btn sm", onClick: () => { state.limit += 200; ctx.renderView({ keepScroll: true }); } }, `Show more (${rows.length - state.limit} hidden)`)));
  }
}

/* ── Detail ───────────────────────────────────────── */
const PHASE_COLORS = { DNS: "#7db4ff", Connect: "#ffc857", SSL: "#b79cff", Send: "#4ade9a", Wait: "#6cc6ff", Download: "#ff9d6b" };

function phasesOf(item) {
  const timing = item.timing;
  if (!timing) return { phases: [], total: Number(item.duration) || 0 };
  const valid = (value) => typeof value === "number" && value >= 0;
  const out = [];
  const add = (label, start, end) => { if (valid(start) && valid(end) && end >= start) out.push({ label, start, end }); };
  add("DNS", timing.dnsStart, timing.dnsEnd);
  add("Connect", timing.connectStart, valid(timing.sslStart) ? timing.sslStart : timing.connectEnd);
  add("SSL", timing.sslStart, timing.sslEnd);
  add("Send", timing.sendStart, timing.sendEnd);
  add("Wait", timing.sendEnd, timing.receiveHeadersEnd);
  const total = Math.max(Number(item.duration) || 0, valid(timing.receiveHeadersEnd) ? timing.receiveHeadersEnd : 0);
  if (valid(timing.receiveHeadersEnd) && total > timing.receiveHeadersEnd) add("Download", timing.receiveHeadersEnd, total);
  return { phases: out, total: total || Math.max(1, ...out.map((phase) => phase.end)) };
}

function headerSection(title, headers, raw) {
  const entries = Object.entries(headers || {});
  const fragment = document.createDocumentFragment();
  fragment.append(h("div", { class: "sub-h" }, h("span", {}, `${title} (${entries.length})`), h("span", { class: "sp" }),
    entries.length ? h("button", { type: "button", class: "btn ghost sm", onClick: () => copyText(entries.map(([key, value]) => `${key}: ${value}`).join("\n"), `${title} copied`) }, "Copy all") : null));
  if (entries.length) fragment.append(kvRows(entries));
  else fragment.append(h("div", { class: "pad faint" }, "Nothing reported by the browser."));
  if (raw) {
    fragment.append(h("div", { class: "sub-h" }, "Raw block"), h("pre", { class: "code boxed" }, raw));
  }
  return fragment;
}

function tabHeaders(item) {
  const fragment = document.createDocumentFragment();
  fragment.append(h("div", { class: "sub-h" }, "General"));
  fragment.append(kvRows([
    ["Method", item.method], ["Status", `${item.statusCode ?? "Pending"} ${item.statusText || ""}`.trim()],
    ["Type", item.type], ["MIME type", item.mimeType], ["Protocol", item.protocol],
    ["Remote address", item.remoteIPAddress ? `${item.remoteIPAddress}:${item.remotePort || ""}` : ""],
    ["Priority", item.resourcePriority], ["Referrer policy", item.referrerPolicy],
    ["Served from", item.fromServiceWorker ? "Service worker" : item.fromDiskCache ? "Disk cache" : item.fromCache ? "Cache" : "Network"],
    ["Error", item.error], ["Redirect to", item.redirectTo]
  ].filter(([, value]) => value)));
  let params = [];
  try { params = [...new URL(item.url).searchParams.entries()]; } catch { params = []; }
  if (params.length) {
    fragment.append(h("div", { class: "sub-h" }, `Query parameters (${params.length})`), kvRows(params));
  }
  fragment.append(headerSection("Request headers", item.requestHeaders, item.requestHeadersText));
  fragment.append(headerSection("Response headers", item.responseHeaders, item.responseHeadersText));
  return fragment;
}

function tabPayload(item) {
  const body = ui().body;
  const fragment = document.createDocumentFragment();
  let any = false;
  if (body?.requestBody !== undefined) {
    any = true;
    const contentType = String(Object.entries(item.requestHeaders || {}).find(([name]) => name.toLowerCase() === "content-type")?.[1] || "");
    fragment.append(h("div", { class: "sub-h" }, h("span", {}, "Request payload"), h("span", { class: "sp" }),
      h("button", { type: "button", class: "btn ghost sm", onClick: () => copyText(body.requestBody, "Payload copied") }, "Copy"),
      h("button", { type: "button", class: "btn ghost sm", onClick: () => downloadText("request-payload.txt", "text/plain;charset=utf-8", body.requestBody) }, "Save")));
    if (/x-www-form-urlencoded/i.test(contentType)) {
      try { fragment.append(kvRows([...new URLSearchParams(body.requestBody).entries()])); } catch { /* fall through to raw */ }
    }
    fragment.append(h("pre", { class: "code boxed" }, prettyText(body.requestBody)));
  }
  if (body?.requestPostDataEntries?.length) {
    any = true;
    fragment.append(h("div", { class: "sub-h" }, "Raw post-data entries"), h("pre", { class: "code boxed" }, JSON.stringify(body.requestPostDataEntries, null, 2)));
  }
  if (!any) {
    fragment.append(item.hasPostData
      ? emptyState({ iconName: "alert", title: "Payload unavailable", text: "The browser reported a request body but did not keep a readable copy." })
      : emptyState({ iconName: "file", title: "No request payload", text: "This request did not send a body." }));
  }
  return fragment;
}

function tabResponse(item) {
  const state = ui();
  const body = state.body;
  const fragment = document.createDocumentFragment();
  if (!body && !item.responseBodyError) {
    fragment.append(emptyState({ iconName: "download", title: "Loading response", text: "The body is requested from the browser once the request finishes." }));
    return fragment;
  }
  if (item.responseBodyError && body?.responseBody === undefined) {
    fragment.append(emptyState({ iconName: "alert", title: "Response body unavailable", text: item.responseBodyError }));
    return fragment;
  }
  if (body?.responseBody === undefined) {
    fragment.append(emptyState({ iconName: "file", title: "No response body", text: "The browser did not return a body for this request." }));
    return fragment;
  }
  const raw = body.responseBody;
  const mime = body.mimeType || item.mimeType || "application/octet-stream";
  const bytes = body.responseBase64Encoded ? Math.floor(raw.length * 0.75) : new TextEncoder().encode(raw).length;
  fragment.append(h("div", { class: "net-sum" },
    h("span", {}, h("b", {}, mime)), h("span", {}, h("b", {}, formatBytes(bytes))), h("span", {}, body.responseBase64Encoded ? "Base64 transport" : "Decoded")));
  fragment.append(h("div", { class: "row-actions" },
    h("button", { type: "button", class: "btn sm", onClick: () => copyText(raw, "Response copied") }, icon("copy", "sm"), "Copy"),
    h("button", { type: "button", class: "btn sm", onClick: () => { try { downloadResponse(item, body); } catch (error) { toast(error.message, true); } } }, icon("download", "sm"), "Download")));
  if (body.responseBase64Encoded) {
    if (/^image\//i.test(mime)) fragment.append(h("img", { class: "img-prev", alt: "Response preview", src: `data:${mime};base64,${raw}` }));
    else fragment.append(emptyState({ iconName: "file", title: "Binary response", text: "The full bytes are stored. Download to open them with a matching viewer." }));
    return fragment;
  }
  const limited = raw.length > 2_000_000 && !state.showFull;
  const text = limited ? `${raw.slice(0, 2_000_000)}\n\n[Preview limited to 2 MB. Download for the full body.]` : prettyText(raw);
  const code = h("pre", { class: `code boxed${state.wrap ? "" : " nowrap"}` });
  const count = h("span", { class: "tag blue", hidden: true });
  const paint = () => {
    code.replaceChildren(text.length <= 300_000 ? highlight(text, state.bodySearch) : text);
    const matches = state.bodySearch && text.length <= 300_000 ? code.querySelectorAll("mark").length : 0;
    count.hidden = !state.bodySearch;
    count.textContent = `${matches} match${matches === 1 ? "" : "es"}`;
    return matches;
  };
  const input = h("input", { type: "search", class: "inp", placeholder: "Search in response", value: state.bodySearch, "aria-label": "Search in response", autocomplete: "off", style: "min-height:40px" });
  input.addEventListener("input", () => {
    state.bodySearch = input.value;
    if (paint()) code.querySelector("mark")?.scrollIntoView({ block: "center" });
  });
  fragment.append(h("div", { class: "row-actions", style: "padding-top:0;flex-wrap:nowrap;align-items:center" }, input, count,
    iconButton({ name: "wrap", label: state.wrap ? "Disable line wrap" : "Enable line wrap", cls: state.wrap ? "is-on" : "", onClick: () => { state.wrap = !state.wrap; ctx.renderView({ keepScroll: true }); } })));
  paint();
  fragment.append(code);
  if (raw.length > 2_000_000) {
    fragment.append(h("div", { class: "row-actions" }, h("button", { type: "button", class: "btn sm", onClick: () => { state.showFull = !state.showFull; ctx.renderView({ keepScroll: true }); } }, state.showFull ? "Use compact preview" : "Render full response")));
  }
  return fragment;
}

function parseCookies(header) {
  return String(header || "").split(/;\s*/).filter(Boolean).map((part) => {
    const index = part.indexOf("=");
    return [index < 0 ? part : part.slice(0, index), index < 0 ? "" : part.slice(index + 1)];
  });
}

function tabCookies(item) {
  const fragment = document.createDocumentFragment();
  const requestCookie = item.requestHeaders?.cookie ?? item.requestHeaders?.Cookie;
  const setCookie = item.responseHeaders?.["set-cookie"] ?? item.responseHeaders?.["Set-Cookie"];
  const sent = parseCookies(requestCookie);
  const received = String(setCookie || "").split("\n").filter(Boolean);
  fragment.append(h("div", { class: "sub-h" }, `Request cookies (${sent.length})`));
  fragment.append(sent.length ? kvRows(sent) : h("div", { class: "pad faint" }, "No Cookie header was sent."));
  fragment.append(h("div", { class: "sub-h" }, `Set-Cookie (${received.length})`));
  fragment.append(received.length ? kvRows(received.map((line, index) => [`#${index + 1}`, line])) : h("div", { class: "pad faint" }, "The response did not set cookies."));
  for (const [title, list] of [["Associated cookies", item.associatedCookies], ["Blocked cookies", item.blockedCookies], ["Exempted cookies", item.exemptedCookies]]) {
    if (list?.length) fragment.append(h("div", { class: "sub-h" }, `${title} (${list.length})`), h("pre", { class: "code boxed" }, JSON.stringify(list, null, 2)));
  }
  return fragment;
}

function tabTiming(item) {
  const fragment = document.createDocumentFragment();
  const { phases, total } = phasesOf(item);
  fragment.append(h("div", { class: "sub-h" }, "Phases"));
  if (!phases.length) fragment.append(h("div", { class: "pad faint" }, "The browser did not report phase timing for this request."));
  for (const phase of phases) {
    const left = (phase.start / total) * 100;
    const width = Math.max(1, ((phase.end - phase.start) / total) * 100);
    fragment.append(h("div", { class: "phase" }, h("span", {}, phase.label),
      h("div", { class: "bar" }, h("i", { style: `left:${left.toFixed(2)}%;width:${width.toFixed(2)}%;background:${PHASE_COLORS[phase.label]}` })),
      h("span", { class: "t" }, formatDuration(phase.end - phase.start))));
  }
  fragment.append(h("div", { class: "sub-h" }, "Summary"));
  fragment.append(kvRows([
    ["Started", item.timestamp ? timeLabel(item.timestamp) : ""], ["Total", item.duration != null ? formatDuration(item.duration) : "Pending"],
    ["Transferred", item.encodedDataLength != null ? formatBytes(item.encodedDataLength) : ""],
    ["From cache", item.fromCache || item.fromDiskCache ? "Yes" : "No"], ["Service worker", item.fromServiceWorker ? "Yes" : "No"]
  ].filter(([, value]) => value !== "")));
  for (const [title, value] of [["Initiator", item.initiator], ["Security details", item.securityDetails], ["Raw timing", item.timing]]) {
    if (value && Object.keys(value).length) fragment.append(h("div", { class: "sub-h" }, title), h("pre", { class: "code boxed" }, JSON.stringify(value, null, 2)));
  }
  return fragment;
}

function tabMessages() {
  const frames = ui().body?.webSocketFrames || [];
  if (!frames.length) return emptyState({ iconName: "network", title: "No WebSocket frames", text: "Frames sent or received while recording appear here." });
  const fragment = document.createDocumentFragment();
  fragment.append(h("div", { class: "sub-h" }, `Frames (${frames.length})`));
  for (const frame of [...frames].reverse()) {
    const out = frame.direction === "sent";
    const text = String(frame.payloadData ?? "");
    const row = h("button", { type: "button", class: `frame-row kv ${out ? "out" : "in"}`, style: "display:grid;grid-template-columns:18px minmax(0,1fr);width:100%;text-align:left;background:transparent;border-width:0 0 1px" },
      icon(out ? "arrow-up" : "arrow-down", "sm"), h("span", { style: "overflow-wrap:anywhere;white-space:pre-wrap" }, text.length > 600 ? `${text.slice(0, 600)}…` : text));
    row.addEventListener("click", () => copyText(text, "Frame copied"));
    fragment.append(row);
  }
  return fragment;
}

function renderDetail(item) {
  const state = ui();
  const wrap = h("div", { class: "det" });
  const tabs = [["headers", "Headers"], ["payload", "Payload"], ["response", "Response"], ["cookies", "Cookies"], ["timing", "Timing"]];
  if (item.type === "WebSocket") tabs.push(["messages", "Messages"]);
  wrap.append(h("div", { class: "det-top" },
    h("div", { class: "det-bar" },
      iconButton({ name: "back", label: "Back to requests", cls: "back", onClick: closeDetail }),
      h("div", { class: "ttl" }, h("span", { class: "mth" }, item.method || "GET"), h("span", { class: `st ${tone(item)}` }, `${statusLabel(item)} ${item.statusText || ""}`.trim())),
      iconButton({ name: "copy", label: "Copy URL", onClick: () => copyText(item.url || "", "URL copied") }),
      iconButton({ name: "more", label: "Request actions", onClick: (event, button) => detailMenu(button, item) })),
    h("div", { class: "seg", role: "tablist" }, ...tabs.map(([key, label]) => h("button", {
      type: "button", role: "tab", class: `seg-i${state.detailTab === key ? " is-active" : ""}`, "aria-selected": String(state.detailTab === key),
      onClick: () => { state.detailTab = key; state.detailCache = null; state.detailScroll = 0; ctx.renderView(); }
    }, label)))));
  wrap.append(h("div", { class: "det-url" }, String(item.url || "")));
  const builders = { headers: tabHeaders, payload: tabPayload, response: tabResponse, cookies: tabCookies, timing: tabTiming, messages: tabMessages };
  wrap.append((builders[state.detailTab] || tabHeaders)(item));
  return wrap;
}

function detailKey(item) {
  const state = ui();
  return [item.id, state.detailTab, state.bodyVersion, item.statusCode, item.finished ? 1 : 0, item.error || "", item.encodedDataLength || 0, state.wrap, state.showFull].join("|");
}

export default {
  id: "network",
  label: "Network",
  icon: "network",
  flush: true,

  signature() {
    const list = items();
    let hash = `${list.length}:${captureActive() ? 1 : 0}`;
    for (const item of list) hash += `|${item.id}${item.statusCode ?? ""}${item.finished ? 1 : 0}${item.error ? 1 : 0}${item.encodedDataLength ?? ""}`;
    return hash;
  },

  toolsSignature() {
    const rows = items().length;
    return `${ui().searchOpen ? "s" : "c"}:${captureActive() ? 1 : 0}:${ui().type}:${ui().errorsOnly ? 1 : 0}:${rows ? 1 : 0}:${ui().selectedId && !isWide() ? "d" : "l"}`;
  },

  toolsHidden() {
    return Boolean(ui().selectedId) && !isWide();
  },

  badge() {
    const bad = items().filter(isBad).length;
    return bad ? { count: bad, error: true } : null;
  },

  tools(root) {
    const state = ui();
    const record = iconButton({
      name: captureActive() ? "stop" : "record",
      label: captureActive() ? "Stop recording" : "Start full capture",
      cls: captureActive() ? "is-rec" : "",
      onClick: () => toggleCapture().catch((error) => toast(error.message, true))
    });
    if (state.searchOpen) {
      const input = h("input", { type: "search", placeholder: "Filter URL, method, status, type", value: state.filter, "aria-label": "Filter network requests", autocomplete: "off", spellcheck: "false" });
      let timer = 0;
      input.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(() => { state.filter = input.value; ctx.renderView({ keepScroll: true }); }, 110); });
      root.append(h("div", { class: "search" }, icon("search"), input),
        iconButton({ name: "close", label: "Close search", onClick: () => { state.searchOpen = false; state.filter = ""; ctx.renderTools(); ctx.renderView(); } }));
      requestAnimationFrame(() => input.focus());
      return;
    }
    const counts = { all: items().length };
    for (const item of items()) counts[groupOf(item)] = (counts[groupOf(item)] || 0) + 1;
    const coreTypes = new Set(["all", "fetch", "js", "css", "img", "doc", "ws"]);
    const chips = h("div", { class: "chips grow" },
      ...TYPES.filter(([key]) => coreTypes.has(key) || counts[key]).map(([key, label]) => chip({ label, count: counts[key] ?? 0, active: state.type === key, onClick: () => { state.type = key; ctx.renderTools(); ctx.renderView(); } })),
      chip({ label: "Errors", tone: "red", active: state.errorsOnly, onClick: () => { state.errorsOnly = !state.errorsOnly; ctx.renderTools(); ctx.renderView(); } }));
    root.append(record,
      iconButton({ name: "search", label: "Search requests", cls: state.filter ? "is-on" : "", onClick: () => { state.searchOpen = true; ctx.renderTools(); } }),
      chips,
      iconButton({ name: "trash", label: "Clear network log", cls: "danger", onClick: () => clearNetwork().catch((error) => toast(error.message, true)) }),
      iconButton({ name: "more", label: "Network options", onClick: (event, button) => listMenu(button) }));
  },

  view(root) {
    const state = ui();
    const rows = visibleRows();
    const item = selectedItem();
    if (state.selectedId && !item) state.selectedId = null;
    const mode = state.selectedId ? "detail" : "list";
    const net = h("div", { class: "net", dataset: { mode } });
    const listPane = h("div", { class: "net-list" });
    const detailPane = h("div", { class: "net-detail" });
    renderList(listPane, rows);
    if (item) {
      const key = detailKey(item);
      if (state.detailCache?.key === key) detailPane.append(state.detailCache.node);
      else {
        const node = renderDetail(item);
        state.detailCache = { key, node };
        detailPane.append(node);
      }
    } else {
      detailPane.append(emptyState({ iconName: "network", title: "Select a request", text: "Headers, payload, response, cookies and timing appear here." }));
    }
    listPane.addEventListener("scroll", () => { state.listScroll = listPane.scrollTop; }, { passive: true });
    detailPane.addEventListener("scroll", () => { state.detailScroll = detailPane.scrollTop; }, { passive: true });
    net.append(listPane, detailPane);
    root.append(net);
    listPane.scrollTop = state.listScroll || 0;
    detailPane.scrollTop = state.detailScroll || 0;
  },

  onData() {
    const state = ui();
    const item = selectedItem();
    if (!item || state.bodyLoadingId) return;
    const incomplete = item.finished && item.responseBodyCaptured && state.body?.responseBody === undefined;
    if (incomplete) loadBody(item.id);
  }
};

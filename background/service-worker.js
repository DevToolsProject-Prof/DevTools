import {
  LIMITS,
  capEntries,
  safeJson,
  sanitizeUrl,
  truncate
} from "../lib/core.mjs";
import {
  deleteTabNetworkBodies,
  getNetworkBody,
  mergeNetworkBody
} from "./network-store.mjs";

const SESSION_PREFIX = "tabdata:";
const DEFAULT_SETTINGS = Object.freeze({
  preserveLog: true,
  maxConsoleEntries: 1000,
  maxNetworkEntries: 1500
});

const writeQueues = new Map();
const NETWORK_BUFFER = Object.freeze({
  maxTotalBufferSize: 512 * 1024 * 1024,
  maxResourceBufferSize: 100 * 1024 * 1024,
  maxPostDataSize: 100 * 1024 * 1024
});

function scriptIds(originPattern) {
  const parsed = new URL(originPattern.replace(/\/\*$/, "/"));
  const site = `${parsed.protocol.slice(0, -1)}-${parsed.hostname}`.replace(/[^a-z0-9_-]/gi, "_");
  return { bridge: `neyy-bridge-${site}`, content: `neyy-content-${site}` };
}

async function registerSiteScripts(originPattern) {
  const ids = scriptIds(originPattern);
  await chrome.scripting.unregisterContentScripts({ ids: [ids.bridge, ids.content] }).catch(() => undefined);
  await chrome.scripting.registerContentScripts([
    {
      id: ids.bridge,
      matches: [originPattern],
      js: ["content/bridge.js"],
      runAt: "document_start",
      world: "MAIN",
      allFrames: false,
      persistAcrossSessions: true
    },
    {
      id: ids.content,
      matches: [originPattern],
      js: ["content/content.js"],
      runAt: "document_start",
      world: "ISOLATED",
      allFrames: false,
      persistAcrossSessions: true
    }
  ]);
}

async function unregisterSiteScripts(originPattern) {
  const ids = scriptIds(originPattern);
  await chrome.scripting.unregisterContentScripts({ ids: [ids.bridge, ids.content] }).catch(() => undefined);
}

async function restoreRegisteredSites() {
  for (const originPattern of await getEnabledOrigins()) {
    if (!/^https?:\/\//i.test(originPattern)) continue;
    const granted = await chrome.permissions.contains({ origins: [originPattern] });
    if (!granted) {
      await unregisterSiteScripts(originPattern);
      continue;
    }
    try {
      await registerSiteScripts(originPattern);
    } catch (error) {
      console.warn("NEYY Inspector could not register page scripts:", error);
    }
  }
}

function sessionKey(tabId) {
  return `${SESSION_PREFIX}${Number(tabId)}`;
}

function emptyTabData() {
  return {
    logs: [],
    network: [],
    activeRequests: {},
    requestSequences: {},
    debuggerCapture: { active: false },
    browserCookies: [],
    selectedElement: null,
    pageInfo: null,
    updatedAt: Date.now()
  };
}

async function getSettings() {
  const result = await chrome.storage.local.get("settings");
  return { ...DEFAULT_SETTINGS, ...(result.settings ?? {}) };
}

async function getTabData(tabId) {
  const key = sessionKey(tabId);
  const result = await chrome.storage.session.get(key);
  return result[key] ?? emptyTabData();
}

function sanitizePageSnapshot(snapshot) {
  const source = snapshot && typeof snapshot === "object" ? snapshot : {};
  return {
    ...source,
    url: sanitizeUrl(source.url ?? ""),
    text: truncate(source.text ?? "", 24000),
    headings: (source.headings ?? []).slice(0, 80).map((item) => ({
      level: truncate(item.level ?? "", 8),
      text: truncate(item.text ?? "", 300)
    })),
    meta: (source.meta ?? []).slice(0, 100).map((item) => ({
      name: truncate(item.name ?? "", 120),
      content: /(?:token|secret|password|authorization|cookie|session|jwt|api.?key)/i.test(item.name ?? "")
        ? "[redacted]"
        : truncate(item.content ?? "", 1000)
    })),
    canonical: sanitizeUrl(source.canonical ?? ""),
    links: (source.links ?? []).slice(0, 250).map((item) => ({
      text: truncate(item.text ?? "", 300),
      href: sanitizeUrl(item.href ?? ""),
      target: truncate(item.target ?? "", 40)
    })),
    forms: (source.forms ?? []).slice(0, 100).map((item) => ({
      action: sanitizeUrl(item.action ?? ""),
      method: truncate(item.method ?? "GET", 12),
      fields: (item.fields ?? []).slice(0, 80).map((field) => ({
        name: /(?:token|secret|password|authorization|cookie|session|jwt|api.?key)/i.test(field.name ?? "")
          ? "[redacted]"
          : truncate(field.name ?? "", 120),
        type: truncate(field.type ?? "", 40)
      }))
    })),
    scripts: (source.scripts ?? []).slice(0, 180).map((item) => ({
      ...item,
      url: sanitizeUrl(item.url ?? ""),
      type: truncate(item.type ?? "", 100)
    })),
    stylesheets: (source.stylesheets ?? []).slice(0, 150).map((url) => sanitizeUrl(url)),
    resources: (source.resources ?? []).slice(-220).map((item) => ({
      ...item,
      name: sanitizeUrl(item.name ?? ""),
      initiatorType: truncate(item.initiatorType ?? "", 60)
    })),
    longTasks: (source.longTasks ?? []).slice(-100),
    security: {
      ...(source.security ?? {}),
      mixedContent: (source.security?.mixedContent ?? []).map((url) => sanitizeUrl(url)),
      insecureForms: (source.security?.insecureForms ?? []).map((item) => ({
        ...item,
        action: sanitizeUrl(item.action ?? ""),
        method: truncate(item.method ?? "GET", 12)
      }))
    }
  };
}

function mutateTabData(tabId, mutate) {
  const key = sessionKey(tabId);
  const previous = writeQueues.get(key) ?? Promise.resolve();
  const next = previous
    .catch(() => undefined)
    .then(async () => {
      const data = await getTabData(tabId);
      const result = await mutate(data);
      data.updatedAt = Date.now();
      await chrome.storage.session.set({ [key]: data });
      return result ?? data;
    });
  writeQueues.set(key, next);
  return next.finally(() => {
    if (writeQueues.get(key) === next) writeQueues.delete(key);
  });
}

async function appendLog(tabId, entry) {
  const settings = await getSettings();
  return mutateTabData(tabId, (data) => {
    data.logs.push({
      id: crypto.randomUUID(),
      timestamp: Date.now(),
      level: "log",
      source: "page",
      ...entry
    });
    data.logs = capEntries(data.logs, settings.maxConsoleEntries);
  });
}

async function upsertNetworkRecord(tabId, id, patch, create = true) {
  const settings = await getSettings();
  return mutateTabData(tabId, (data) => {
    let request = data.network.find((item) => item.id === id);
    if (!request && create) {
      request = {
        id,
        timestamp: Date.now(),
        method: "GET",
        statusCode: null,
        duration: null,
        requestHeaders: {},
        responseHeaders: {},
        source: "Chrome DevTools Protocol"
      };
      data.network.push(request);
    }
    if (!request) return null;
    Object.assign(request, patch);
    data.network = capEntries(data.network, settings.maxNetworkEntries);
    return request;
  });
}

function protocolRequestKey(source, requestId) {
  return `${source.sessionId || "root"}:${String(requestId)}`;
}

async function ensureActiveRequest(tabId, source, requestId, request = {}) {
  const protocolKey = protocolRequestKey(source, requestId);
  let createdId;
  await mutateTabData(tabId, (data) => {
    data.activeRequests ||= {};
    data.requestSequences ||= {};
    let id = data.activeRequests[protocolKey];
    let current = id && data.network.find((item) => item.id === id);

    if (!current) {
      const sequence = Number(data.requestSequences[protocolKey] || 0) + 1;
      data.requestSequences[protocolKey] = sequence;
      id = `${protocolKey}#${sequence}`;
      data.activeRequests[protocolKey] = id;
      current = {
        id,
        protocolRequestId: String(requestId),
        protocolSessionId: source.sessionId || null,
        timestamp: Date.now(),
        method: "GET",
        requestHeaders: {},
        responseHeaders: {},
        source: "Chrome DevTools Protocol"
      };
      data.network.push(current);
    }

    Object.assign(current, request);
    createdId = current.id;
  });
  return createdId;
}

async function getActiveRequestId(tabId, source, requestId) {
  const data = await getTabData(tabId);
  return data.activeRequests?.[protocolRequestKey(source, requestId)] || null;
}

async function patchActiveRequest(tabId, source, requestId, patch) {
  const id = await ensureActiveRequest(tabId, source, requestId);
  return upsertNetworkRecord(tabId, id, patch);
}

async function command(debuggee, method, params = {}) {
  return chrome.debugger.sendCommand(debuggee, method, params);
}

function headerObjectToArray(headers) {
  if (!headers || typeof headers !== "object") return {};
  return Object.fromEntries(Object.entries(headers).map(([name, value]) => [String(name), value]));
}

async function enableNetworkForTarget(debuggee) {
  await command(debuggee, "Network.enable", NETWORK_BUFFER);
  await command(debuggee, "Network.configureDurableMessages", {
    maxTotalBufferSize: NETWORK_BUFFER.maxTotalBufferSize,
    maxResourceBufferSize: NETWORK_BUFFER.maxResourceBufferSize
  }).catch(() => undefined);
  await command(debuggee, "Page.enable").catch(() => undefined);
  await command(debuggee, "Target.setAutoAttach", {
    autoAttach: true,
    waitForDebuggerOnStart: false,
    flatten: true
  }).catch(() => undefined);
}

async function startDebuggerCapture(tabId) {
  const tab = await chrome.tabs.get(tabId);
  if (!tab?.url || !/^https?:\/\//i.test(tab.url)) {
    return { ok: false, error: "Full capture requires a regular HTTP or HTTPS page." };
  }
  if (!chrome.debugger) return { ok: false, error: "This browser does not expose the Chrome debugging protocol." };

  const target = { tabId };
  let alreadyAttached = false;
  try {
    await chrome.debugger.attach(target, "1.3");
  } catch (error) {
    const message = String(error?.message || error);
    if (/already attached|another debugger|another.*debugger/i.test(message)) {
      alreadyAttached = true;
      return { ok: false, error: "Another DevTools session is attached to this tab. Close the other debugger, then start Full Capture again." };
    }
    return { ok: false, error: message };
  }

  try {
    await enableNetworkForTarget(target);
    await mutateTabData(tabId, (data) => {
      data.debuggerCapture = { active: true, startedAt: Date.now(), protocol: "1.3" };
    });
    await appendLog(tabId, {
      level: "info",
      source: "network",
      message: "Full Network Capture started. Raw headers, cookies, request payloads and response bodies are being stored locally for this tab.",
      eventType: "debugger-attached"
    });
    await refreshBrowserCookies(tabId).catch(() => undefined);
    return { ok: true, attached: true, alreadyAttached };
  } catch (error) {
    await chrome.debugger.detach(target).catch(() => undefined);
    await mutateTabData(tabId, (data) => { data.debuggerCapture = { active: false, error: String(error?.message || error) }; });
    return { ok: false, error: String(error?.message || error) };
  }
}

async function stopDebuggerCapture(tabId) {
  await chrome.debugger.detach({ tabId }).catch(() => undefined);
  await mutateTabData(tabId, (data) => { data.debuggerCapture = { active: false, stoppedAt: Date.now() }; });
  await appendLog(tabId, {
    level: "info",
    source: "network",
    message: "Full Network Capture stopped.",
    eventType: "debugger-detached"
  });
  return { ok: true };
}

async function refreshBrowserCookies(tabId) {
  const result = await command({ tabId }, "Storage.getCookies");
  const cookies = Array.isArray(result?.cookies) ? result.cookies : [];
  await mutateTabData(tabId, (data) => {
    data.browserCookies = cookies;
    data.browserCookiesCapturedAt = Date.now();
  });
  return cookies;
}

async function captureRequestBody(tabId, id, body, postDataEntries = []) {
  if ((body === undefined || body === null) && !postDataEntries.length) return;
  const text = body === undefined || body === null ? undefined : (typeof body === "string" ? body : String(body));
  const patch = { requestBodyCapturedAt: Date.now() };
  if (text !== undefined) patch.requestBody = text;
  if (postDataEntries.length) patch.requestPostDataEntries = postDataEntries;
  await mergeNetworkBody(tabId, id, patch);
  await upsertNetworkRecord(tabId, id, {
    requestBodyCaptured: true,
    requestBodyLength: text?.length ?? postDataEntries.reduce((sum, entry) => sum + String(entry?.bytes || entry?.blob || "").length, 0),
    requestPostDataEntriesCaptured: Boolean(postDataEntries.length)
  }, false);
}

async function captureResponseBody(tabId, source, requestId, id, mimeType) {
  try {
    const result = await command(source, "Network.getResponseBody", { requestId: String(requestId) });
    await mergeNetworkBody(tabId, id, {
      responseBody: String(result?.body ?? ""),
      responseBase64Encoded: Boolean(result?.base64Encoded),
      responseBodyCapturedAt: Date.now(),
      mimeType: mimeType || ""
    });
    await upsertNetworkRecord(tabId, id, {
      responseBodyCaptured: true,
      responseBodyLength: String(result?.body ?? "").length,
      responseBase64Encoded: Boolean(result?.base64Encoded)
    }, false);
  } catch (error) {
    await upsertNetworkRecord(tabId, id, {
      responseBodyCaptured: false,
      responseBodyError: truncate(error?.message || "The browser did not retain this response body.", 500)
    }, false);
  }
}

async function handleDebuggerEvent(source, method, params) {
  const tabId = Number(source?.tabId);
  if (!Number.isInteger(tabId) || tabId < 0) return;

  if (method === "Target.attachedToTarget" && params?.sessionId) {
    const child = { tabId, sessionId: params.sessionId };
    await enableNetworkForTarget(child).catch((error) => appendLog(tabId, {
      level: "warn", source: "network", message: `Could not enable capture for a child frame: ${error.message}`
    }));
    return;
  }

  if (method === "Target.detachedFromTarget") return;

  const requestId = params?.requestId;
  if (!requestId) return;
  const eventSource = source.sessionId ? { tabId, sessionId: source.sessionId } : { tabId };

  switch (method) {
    case "Network.requestWillBeSent": {
      if (params.redirectResponse) {
        const previousId = await getActiveRequestId(tabId, eventSource, requestId);
        if (previousId) {
          await upsertNetworkRecord(tabId, previousId, {
            statusCode: Number(params.redirectResponse.status) || 0,
            statusText: params.redirectResponse.statusText || "",
            responseHeaders: headerObjectToArray(params.redirectResponse.headers),
            mimeType: params.redirectResponse.mimeType || "",
            redirect: true,
            redirectTo: params.request?.url || "",
            completedAt: Date.now()
          }, false);
        }
        await mutateTabData(tabId, (data) => {
          const key = protocolRequestKey(eventSource, requestId);
          data.requestSequences[key] = Number(data.requestSequences?.[key] || 1);
          delete data.activeRequests[key];
        });
      }
      const id = await ensureActiveRequest(tabId, eventSource, requestId, {
        url: params.request?.url || "",
        method: params.request?.method || "GET",
        requestHeaders: headerObjectToArray(params.request?.headers),
        hasPostData: Boolean(params.request?.hasPostData),
        type: params.type || "pending",
        initiator: params.initiator || null,
        timestamp: params.wallTime ? params.wallTime * 1000 : Date.now(),
        startedMonotonic: Number(params.timestamp) || null,
        resourcePriority: params.request?.initialPriority || "",
        referrerPolicy: params.request?.referrerPolicy || ""
      });
      const postDataEntries = Array.isArray(params.request?.postDataEntries) ? params.request.postDataEntries : [];
      if (params.request?.postData !== undefined || postDataEntries.length) {
        await captureRequestBody(tabId, id, params.request?.postData, postDataEntries);
      } else if (params.request?.hasPostData) {
        command(eventSource, "Network.getRequestPostData", { requestId: String(requestId) })
          .then((result) => captureRequestBody(tabId, id, result?.postData))
          .catch(() => undefined);
      }
      break;
    }
    case "Network.requestWillBeSentExtraInfo":
      await patchActiveRequest(tabId, eventSource, requestId, {
        requestHeaders: headerObjectToArray(params.headers),
        requestHeadersText: params.headersText || "",
        associatedCookies: params.associatedCookies || [],
        connectTiming: params.connectTiming || null,
        clientSecurityState: params.clientSecurityState || null,
        siteHasCookieInOtherPartition: params.siteHasCookieInOtherPartition ?? null
      });
      break;
    case "Network.responseReceived":
      await patchActiveRequest(tabId, eventSource, requestId, {
        type: params.type || "other",
        statusCode: Number(params.response?.status) || 0,
        statusText: params.response?.statusText || "",
        responseHeaders: headerObjectToArray(params.response?.headers),
        mimeType: params.response?.mimeType || "",
        protocol: params.response?.protocol || "",
        remoteIPAddress: params.response?.remoteIPAddress || "",
        remotePort: params.response?.remotePort || null,
        fromDiskCache: Boolean(params.response?.fromDiskCache),
        fromServiceWorker: Boolean(params.response?.fromServiceWorker),
        fromPrefetchCache: Boolean(params.response?.fromPrefetchCache),
        encodedDataLength: Number(params.response?.encodedDataLength) || 0,
        timing: params.response?.timing || null,
        securityDetails: params.response?.securityDetails || null,
        responseReceivedAt: Date.now()
      });
      break;
    case "Network.responseReceivedExtraInfo":
      await patchActiveRequest(tabId, eventSource, requestId, {
        responseHeaders: headerObjectToArray(params.headers),
        responseHeadersText: params.headersText || "",
        statusCode: Number(params.statusCode) || undefined,
        blockedCookies: params.blockedCookies || [],
        exemptedCookies: params.exemptedCookies || []
      });
      break;
    case "Network.requestServedFromCache":
      await patchActiveRequest(tabId, eventSource, requestId, { fromCache: true });
      break;
    case "Network.loadingFinished": {
      const id = await getActiveRequestId(tabId, eventSource, requestId) || await ensureActiveRequest(tabId, eventSource, requestId);
      const current = await getTabData(tabId);
      const entry = current.network.find((item) => item.id === id);
      const duration = entry?.startedMonotonic != null
        ? Math.max(0, (Number(params.timestamp) - Number(entry.startedMonotonic)) * 1000)
        : null;
      await upsertNetworkRecord(tabId, id, {
        completedAt: Date.now(),
        duration,
        encodedDataLength: Number(params.encodedDataLength) || entry?.encodedDataLength || 0,
        finished: true
      }, false);
      void captureResponseBody(tabId, eventSource, requestId, id, entry?.mimeType || "");
      if (entry?.hasPostData && !entry?.requestBodyCaptured) {
        command(eventSource, "Network.getRequestPostData", { requestId: String(requestId) })
          .then((result) => captureRequestBody(tabId, id, result?.postData))
          .catch(() => undefined);
      }
      break;
    }
    case "Network.loadingFailed":
      await patchActiveRequest(tabId, eventSource, requestId, {
        completedAt: Date.now(),
        error: params.errorText || "Request failed",
        canceled: Boolean(params.canceled),
        blockedReason: params.blockedReason || "",
        corsErrorStatus: params.corsErrorStatus || null
      });
      break;
    case "Network.webSocketCreated":
      await patchActiveRequest(tabId, eventSource, requestId, {
        type: "WebSocket",
        url: params.url || "",
        webSocketInitiator: params.initiator || null
      });
      break;
    case "Network.webSocketWillSendHandshakeRequest":
      await patchActiveRequest(tabId, eventSource, requestId, {
        requestHeaders: headerObjectToArray(params.request?.headers),
        webSocketRequestTime: params.timestamp || null
      });
      break;
    case "Network.webSocketHandshakeResponseReceived":
      await patchActiveRequest(tabId, eventSource, requestId, {
        statusCode: Number(params.response?.status) || 0,
        responseHeaders: headerObjectToArray(params.response?.headers),
        responseHeadersText: params.response?.headersText || "",
        webSocketHandshakeTime: params.timestamp || null
      });
      break;
    case "Network.webSocketFrameReceived":
    case "Network.webSocketFrameSent": {
      const id = await getActiveRequestId(tabId, eventSource, requestId);
      if (id) {
        const stored = await getNetworkBody(tabId, id);
        const frames = stored?.webSocketFrames || [];
        frames.push({ direction: method.endsWith("Received") ? "received" : "sent", ...params.response });
        await mergeNetworkBody(tabId, id, { webSocketFrames: frames.slice(-1000) });
      }
      break;
    }
  }
}

chrome.debugger?.onEvent.addListener((source, method, params) => {
  void handleDebuggerEvent(source, method, params).catch((error) => {
    if (Number.isInteger(source?.tabId) && source.tabId >= 0) {
      void appendLog(source.tabId, { level: "error", source: "network", message: `Capture event failed: ${error.message}` });
    }
  });
});

chrome.debugger?.onDetach.addListener((source, reason) => {
  const tabId = Number(source?.tabId);
  if (!Number.isInteger(tabId) || tabId < 0) return;
  void mutateTabData(tabId, (data) => {
    data.debuggerCapture = { active: false, detachedAt: Date.now(), reason: String(reason || "unknown") };
  });
  if (reason !== "canceled_by_user" && reason !== "target_closed") {
    void appendLog(tabId, {
      level: "warn",
      source: "network",
      message: `Full Network Capture detached: ${String(reason || "unknown")}`,
      eventType: "debugger-detached"
    });
  }
});

async function clearTabData(tabId) {
  const current = await getTabData(tabId);
  await mutateTabData(tabId, (data) => {
    Object.assign(data, emptyTabData(), {
      debuggerCapture: current.debuggerCapture || { active: false },
      pageInfo: current.pageInfo || null
    });
  });
  await deleteTabNetworkBodies(tabId);
}

async function clearConsole(tabId) {
  await mutateTabData(tabId, (data) => {
    data.logs = [];
  });
}

async function clearNetwork(tabId) {
  await mutateTabData(tabId, (data) => {
    const inFlight = (data.network || []).filter((item) => !item.finished && !item.completedAt && !item.error);
    const keep = new Set(inFlight.map((item) => item.id));
    data.network = inFlight;
    for (const [key, id] of Object.entries(data.activeRequests || {})) {
      if (!keep.has(id)) delete data.activeRequests[key];
    }
  });
  await deleteTabNetworkBodies(tabId);
}

async function clearSelectedElement(tabId) {
  await mutateTabData(tabId, (data) => {
    data.selectedElement = null;
    data.selectedElementAt = Date.now();
  });
}

async function clearCookieSnapshot(tabId) {
  await mutateTabData(tabId, (data) => {
    data.browserCookies = [];
    data.browserCookiesCapturedAt = null;
  });
}

function isExtensionPage(sender) {
  try {
    const base = chrome.runtime.getURL("");
    return typeof sender?.url === "string" && sender.url.startsWith(base);
  } catch {
    return false;
  }
}

function pageEvaluate(code) {
  const LIMIT = 20000;
  const describe = (value, depth = 0, seen = new WeakSet()) => {
    if (value === null) return "null";
    if (value === undefined) return "undefined";
    const kind = typeof value;
    if (kind === "string") return JSON.stringify(value.length > LIMIT ? `${value.slice(0, LIMIT)}…` : value);
    if (kind === "number" || kind === "boolean") return String(value);
    if (kind === "bigint") return `${value}n`;
    if (kind === "symbol") return value.toString();
    if (kind === "function") {
      const source = Function.prototype.toString.call(value);
      return source.length > 240 ? `${source.slice(0, 240)}…` : source;
    }
    if (value instanceof Error) return `${value.name}: ${value.message}${value.stack ? `\n${String(value.stack).split("\n").slice(1, 6).join("\n")}` : ""}`;
    if (typeof Node !== "undefined" && value instanceof Node) {
      if (value instanceof Element) {
        const id = value.id ? `#${value.id}` : "";
        const classes = value.classList?.length ? `.${[...value.classList].slice(0, 4).join(".")}` : "";
        return `<${value.localName}${id}${classes}>`;
      }
      return `#${value.nodeName.toLowerCase().replace("#", "")}`;
    }
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? "Invalid Date" : value.toISOString();
    if (value instanceof RegExp) return String(value);
    if (depth > 3) return `[${Object.prototype.toString.call(value).slice(8, -1)}]`;
    if (seen.has(value)) return "[Circular]";
    seen.add(value);
    let text;
    try {
      if (Array.isArray(value)) {
        const items = value.slice(0, 50).map((item) => describe(item, depth + 1, seen));
        text = `${value.length > 50 ? `Array(${value.length}) ` : ""}[${items.join(", ")}${value.length > 50 ? ", …" : ""}]`;
      } else if (value instanceof Map) {
        const items = [...value.entries()].slice(0, 30).map(([key, item]) => `${describe(key, depth + 1, seen)} => ${describe(item, depth + 1, seen)}`);
        text = `Map(${value.size}) {${items.join(", ")}}`;
      } else if (value instanceof Set) {
        text = `Set(${value.size}) {${[...value].slice(0, 30).map((item) => describe(item, depth + 1, seen)).join(", ")}}`;
      } else {
        const names = Object.keys(value);
        const entries = names.slice(0, 40).map((key) => {
          let child;
          try { child = value[key]; } catch (error) { child = `[Getter threw: ${error.message}]`; }
          return `${key}: ${describe(child, depth + 1, seen)}`;
        });
        const ctor = value.constructor && value.constructor.name && value.constructor.name !== "Object" ? `${value.constructor.name} ` : "";
        text = `${ctor}{${entries.join(", ")}${names.length > 40 ? ", …" : ""}}`;
      }
    } catch (error) {
      text = `[${Object.prototype.toString.call(value).slice(8, -1)}]`;
    }
    seen.delete(value);
    return text.length > LIMIT ? `${text.slice(0, LIMIT)}…` : text;
  };
  const finish = (value) => ({ ok: true, type: value === null ? "null" : typeof value, text: describe(value) });
  const fail = (error) => {
    const message = String(error?.message ?? error);
    return { ok: false, text: `${error?.name || "Error"}: ${message}`, csp: /unsafe-eval|content security policy/i.test(message) };
  };
  try {
    let value;
    try {
      value = (0, eval)(code);
    } catch (error) {
      if (error instanceof SyntaxError && /\bawait\b/.test(code)) value = (0, eval)(`(async () => { return (${code}\n); })()`);
      else throw error;
    }
    if (value && typeof value.then === "function") return Promise.resolve(value).then(finish, fail);
    return finish(value);
  } catch (error) {
    return fail(error);
  }
}

async function evaluateWithDebugger(tabId, expression) {
  if (!chrome.debugger) return { ok: false, text: "This browser does not expose the Chrome debugging protocol." };
  const target = { tabId };
  const capture = (await getTabData(tabId)).debuggerCapture;
  let attachedHere = false;
  if (!capture?.active) {
    try {
      await chrome.debugger.attach(target, "1.3");
      attachedHere = true;
    } catch (error) {
      return { ok: false, text: `The page blocks eval and the debugger could not attach: ${error?.message || error}` };
    }
  }
  const run = (returnByValue) => command(target, "Runtime.evaluate", {
    expression, awaitPromise: true, replMode: true, returnByValue, generatePreview: !returnByValue,
    userGesture: true, includeCommandLineAPI: true, timeout: 15000
  });
  try {
    let result = await run(true);
    if (result?.exceptionDetails && /couldn't be returned by value|Object reference chain/i.test(String(result.exceptionDetails.exception?.description || result.exceptionDetails.text || ""))) {
      result = await run(false);
    }
    if (result?.exceptionDetails) {
      const details = result.exceptionDetails;
      return { ok: false, text: String(details.exception?.description || details.exception?.value || details.text || "Evaluation failed") };
    }
    const value = result?.result || {};
    let text;
    if (value.type === "undefined") text = "undefined";
    else if (value.unserializableValue) text = value.unserializableValue;
    else if (value.value !== undefined) text = typeof value.value === "string" ? JSON.stringify(value.value) : (JSON.stringify(value.value) ?? String(value.value));
    else text = value.description || value.type || "";
    return { ok: true, type: value.type || "", text };
  } catch (error) {
    return { ok: false, text: String(error?.message || error) };
  } finally {
    if (attachedHere) await chrome.debugger.detach(target).catch(() => undefined);
  }
}

async function evaluateInPage(tabId, expression) {
  const source = String(expression ?? "").trim();
  if (!source) return { ok: false, error: "Type an expression to run." };
  if (source.length > 20000) return { ok: false, error: "Expression is too long." };
  await appendLog(tabId, { level: "input", source: "repl", message: source, eventType: "repl-input" });
  let outcome;
  try {
    const injected = await chrome.scripting.executeScript({ target: { tabId }, world: "MAIN", func: pageEvaluate, args: [source] });
    outcome = injected?.[0]?.result || { ok: false, text: "The page returned no result." };
  } catch (error) {
    outcome = { ok: false, text: String(error?.message || error) };
  }
  if (!outcome.ok && outcome.csp) outcome = await evaluateWithDebugger(tabId, source);
  await appendLog(tabId, {
    level: outcome.ok ? "result" : "error",
    source: "repl",
    message: truncate(outcome.text ?? "", LIMITS.textLength),
    detail: outcome.type || "",
    eventType: outcome.ok ? "repl-result" : "repl-error"
  });
  return { ok: true, outcome: { ok: Boolean(outcome.ok), text: outcome.text ?? "", type: outcome.type || "" } };
}

async function fetchResourceText(url) {
  if (!/^https?:\/\//i.test(url)) return { ok: false, error: "Only HTTP and HTTPS resources can be loaded." };
  const limit = 400000;
  const response = await fetch(url, { credentials: "include" });
  const text = await response.text();
  return {
    ok: true,
    status: response.status,
    contentType: response.headers.get("content-type") || "",
    size: text.length,
    truncated: text.length > limit,
    text: text.slice(0, limit)
  };
}

async function sendPageCommand(tabId, command, args = {}) {
  try {
    const response = await chrome.tabs.sendMessage(Number(tabId), { type: "PAGE_COMMAND", command, args });
    if (command === "GET_PAGE_INFO" && response?.result) {
      return { ...response, result: sanitizePageSnapshot(response.result) };
    }
    return response;
  } catch (error) {
    return { ok: false, error: error?.message ?? "Page script is not connected. Enable the site first." };
  }
}

function safeEventPayload(event) {
  const payload = event?.payload ?? {};
  return {
    type: truncate(event?.type ?? "log", 80),
    level: truncate(payload.level ?? "log", 24),
    message: truncate(payload.message ?? "", LIMITS.textLength),
    stack: truncate(payload.stack ?? "", 5000),
    sourceUrl: sanitizeUrl(payload.sourceUrl ?? ""),
    line: Number.isFinite(Number(payload.line)) ? Number(payload.line) : null,
    column: Number.isFinite(Number(payload.column)) ? Number(payload.column) : null,
    frameUrl: sanitizeUrl(event?.frameUrl ?? ""),
    detail: truncate(payload.detail ?? "", LIMITS.textLength)
  };
}

async function handlePageEvent(tabId, event) {
  if (!Number.isInteger(Number(tabId)) || Number(tabId) < 0) return;
  const payload = safeEventPayload(event);

  if (event.type === "element_selected") {
    await mutateTabData(tabId, (data) => {
      data.selectedElement = event.payload ?? null;
      data.selectedElementAt = Date.now();
    });
    return;
  }

  if (event.type === "page_snapshot") {
    await mutateTabData(tabId, (data) => {
      data.pageInfo = sanitizePageSnapshot(event.payload ?? {});
    });
    return;
  }

  if (event.type === "longtask") {
    await appendLog(tabId, {
      level: "info",
      source: "performance",
      message: `Long task: ${Number(event.payload?.duration ?? 0).toFixed(1)} ms`,
      detail: safeJson(event.payload)
    });
    return;
  }

  await appendLog(tabId, {
    level: payload.level || (event.type === "error" ? "error" : "log"),
    source: payload.sourceUrl || payload.frameUrl || "page",
    message: payload.message || payload.detail || event.type,
    stack: payload.stack,
    line: payload.line,
    column: payload.column,
    frameUrl: payload.frameUrl,
    eventType: payload.type
  });
}

async function getEnabledOrigins() {
  const stored = await chrome.storage.local.get("enabledOrigins");
  return Array.isArray(stored.enabledOrigins) ? stored.enabledOrigins : [];
}

async function injectPage(tabId) {
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ["content/bridge.js"],
    world: "MAIN"
  });
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ["content/content.js"],
    world: "ISOLATED"
  });
  return { ok: true };
}

async function enableSite(tabId, originPattern) {
  const tab = await chrome.tabs.get(tabId);
  const currentUrl = new URL(tab.url);
  const expectedPattern = `${currentUrl.protocol}//${currentUrl.hostname}/*`;
  if (originPattern !== expectedPattern) {
    return { ok: false, error: "The site permission does not match the active tab." };
  }
  const granted = await chrome.permissions.contains({ origins: [originPattern] });
  if (!granted) return { ok: false, error: "This site permission has not been granted." };
  await registerSiteScripts(originPattern);
  const enabledOrigins = await getEnabledOrigins();
  if (!enabledOrigins.includes(originPattern)) {
    enabledOrigins.push(originPattern);
    await chrome.storage.local.set({ enabledOrigins });
  }
  await injectPage(tabId);
  await chrome.tabs.sendMessage(tabId, { type: "INSPECTOR_CAPTURE", enabled: true }).catch(() => undefined);
  return { ok: true, enabledOrigins };
}

async function onCommitted(details) {
  if (details.frameId !== 0 || details.tabId < 0) return;
  const settings = await getSettings();
  if (!settings.preserveLog) await clearTabData(details.tabId);
  await appendLog(details.tabId, {
    level: "info",
    source: "navigation",
    message: `Navigated to ${sanitizeUrl(details.url)}`,
    eventType: "navigation"
  });

  if (!/^https?:\/\//i.test(details.url)) return;
  const parsedUrl = new URL(details.url);
  const originPattern = `${parsedUrl.protocol}//${parsedUrl.hostname}/*`;
  const enabledOrigins = await getEnabledOrigins();
  if (!enabledOrigins.includes(originPattern)) return;
  const granted = await chrome.permissions.contains({ origins: [originPattern] });
  if (!granted) return;
  try {
    await injectPage(details.tabId);
  } catch {
    await appendLog(details.tabId, {
      level: "warn",
      source: "extension",
      message: "NEYY Inspector could not reattach to this page after navigation. Open the extension popup and enable it again."
    });
  }
}

chrome.runtime.onInstalled.addListener(async () => {
  const { settings } = await chrome.storage.local.get("settings");
  if (!settings) await chrome.storage.local.set({ settings: DEFAULT_SETTINGS });
  await chrome.storage.session.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
});

chrome.runtime.onStartup.addListener(async () => {
  await chrome.storage.session.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
});

chrome.webNavigation.onCommitted.addListener((details) => void onCommitted(details));
chrome.webNavigation.onHistoryStateUpdated.addListener(async (details) => {
  if (details.frameId !== 0 || details.tabId < 0) return;
  const settings = await getSettings();
  if (!settings.preserveLog) await clearTabData(details.tabId);
  await appendLog(details.tabId, {
    level: "info",
    source: "navigation",
    message: `Route changed to ${sanitizeUrl(details.url)}`,
    eventType: "history-state"
  });
});
chrome.tabs.onRemoved.addListener((tabId) => {
  void chrome.debugger?.detach({ tabId }).catch(() => undefined);
  void chrome.storage.session.remove(sessionKey(tabId));
  void deleteTabNetworkBodies(tabId).catch(() => undefined);
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const senderTabId = sender.tab?.id;

  (async () => {
    switch (message?.type) {
      case "PAGE_EVENT":
        if (senderTabId !== undefined) {
          await handlePageEvent(senderTabId, {
            ...message.event,
            frameUrl: sender.url ?? message.event?.frameUrl
          });
        }
        return { ok: true };

      case "GET_SELF_TAB_ID":
        if (senderTabId === undefined) return { ok: false, error: "This request must come from an inspected page." };
        return { ok: true, tabId: senderTabId };

      case "GET_TAB_DATA": {
        const tabId = Number(message.tabId);
        if (!Number.isInteger(tabId) || tabId < 0) return { ok: false, error: "Invalid tab id." };
        return { ok: true, data: await getTabData(tabId) };
      }

      case "GET_SETTINGS":
        return { ok: true, settings: await getSettings(), enabledOrigins: await getEnabledOrigins() };

      case "SET_SETTINGS": {
        const current = await getSettings();
        const next = { ...current };
        if (typeof message.settings?.preserveLog === "boolean") next.preserveLog = message.settings.preserveLog;
        await chrome.storage.local.set({ settings: next });
        return { ok: true, settings: next };
      }

      case "ENABLE_SITE":
        return await enableSite(Number(message.tabId), String(message.originPattern ?? ""));

      case "DISABLE_SITE": {
        const pattern = String(message.originPattern ?? "");
        if (Number.isInteger(Number(message.tabId)) && Number(message.tabId) >= 0) {
          await stopDebuggerCapture(Number(message.tabId)).catch(() => undefined);
        }
        const enabledOrigins = (await getEnabledOrigins()).filter((value) => value !== pattern);
        if (Number.isInteger(Number(message.tabId)) && Number(message.tabId) >= 0) {
          await chrome.tabs.sendMessage(Number(message.tabId), { type: "INSPECTOR_CAPTURE", enabled: false }).catch(() => undefined);
        }
        await chrome.storage.local.set({ enabledOrigins });
        await unregisterSiteScripts(pattern);
        return { ok: true, enabledOrigins };
      }

      case "GET_SITE_STATUS": {
        const tabId = Number(message.tabId);
        const tab = await chrome.tabs.get(tabId);
        const parsedUrl = new URL(tab.url);
        if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
          return { ok: false, error: "This browser page cannot be instrumented." };
        }
        const originPattern = `${parsedUrl.protocol}//${parsedUrl.hostname}/*`;
        return {
          ok: true,
          originPattern,
          enabled: (await getEnabledOrigins()).includes(originPattern),
          hostPermission: await chrome.permissions.contains({ origins: [originPattern] }),
          debuggerAvailable: Boolean(chrome.debugger),
          debuggerCapture: (await getTabData(tabId)).debuggerCapture || { active: false }
        };
      }

      case "START_DEBUGGER_CAPTURE":
        return await startDebuggerCapture(Number(message.tabId));

      case "STOP_DEBUGGER_CAPTURE":
        return await stopDebuggerCapture(Number(message.tabId));

      case "GET_NETWORK_BODY": {
        const tabId = Number(message.tabId);
        const id = String(message.id || "");
        if (!Number.isInteger(tabId) || tabId < 0 || !id) return { ok: false, error: "Invalid network body request." };
        return { ok: true, body: await getNetworkBody(tabId, id) };
      }

      case "GET_BROWSER_COOKIES": {
        const tabId = Number(message.tabId);
        if (!Number.isInteger(tabId) || tabId < 0) return { ok: false, error: "Invalid tab id." };
        const data = await getTabData(tabId);
        if (!data.debuggerCapture?.active) return { ok: false, error: "Start Full Network Capture first to inspect the browser cookie jar." };
        return { ok: true, cookies: await refreshBrowserCookies(tabId) };
      }

      case "CLEAR_TAB_DATA":
        await clearTabData(Number(message.tabId));
        return { ok: true };

      case "CLEAR_CONSOLE":
      case "CLEAR_NETWORK":
      case "CLEAR_ELEMENT":
      case "CLEAR_COOKIE_SNAPSHOT": {
        const tabId = Number(message.tabId);
        if (!Number.isInteger(tabId) || tabId < 0) return { ok: false, error: "Invalid tab id." };
        if (message.type === "CLEAR_CONSOLE") await clearConsole(tabId);
        else if (message.type === "CLEAR_NETWORK") await clearNetwork(tabId);
        else if (message.type === "CLEAR_ELEMENT") await clearSelectedElement(tabId);
        else await clearCookieSnapshot(tabId);
        return { ok: true };
      }

      case "EVAL_IN_PAGE": {
        if (!isExtensionPage(sender)) return { ok: false, error: "Expressions can only be run from the inspector." };
        const tabId = Number(message.tabId);
        if (!Number.isInteger(tabId) || tabId < 0) return { ok: false, error: "Invalid tab id." };
        return await evaluateInPage(tabId, message.expression);
      }

      case "FETCH_RESOURCE_TEXT":
        if (!isExtensionPage(sender)) return { ok: false, error: "Resources can only be loaded from the inspector." };
        return await fetchResourceText(String(message.url ?? ""));

      case "PAGE_COMMAND":
        return await sendPageCommand(message.tabId, message.command, message.args);

      case "SAVE_NOTE": {
        const url = sanitizeUrl(message.url ?? "");
        const notes = await chrome.storage.local.get("notes");
        const next = { ...(notes.notes ?? {}) };
        next[url] = { text: truncate(message.text ?? "", LIMITS.noteLength), updatedAt: Date.now() };
        const entries = Object.entries(next).sort((a, b) => Number(b[1]?.updatedAt) - Number(a[1]?.updatedAt)).slice(0, 200);
        await chrome.storage.local.set({ notes: Object.fromEntries(entries) });
        return { ok: true };
      }

      case "GET_NOTE": {
        const notes = await chrome.storage.local.get("notes");
        return { ok: true, note: notes.notes?.[sanitizeUrl(message.url ?? "")] ?? null };
      }

      case "DELETE_NOTE": {
        const url = sanitizeUrl(message.url ?? "");
        const notes = await chrome.storage.local.get("notes");
        const next = { ...(notes.notes ?? {}) };
        delete next[url];
        await chrome.storage.local.set({ notes: next });
        return { ok: true };
      }

      case "SAVE_WORKSPACE": {
        const tabs = await chrome.tabs.query({ currentWindow: true });
        const workspace = {
          id: crypto.randomUUID(),
          name: truncate(message.name || `Workspace ${new Date().toLocaleString()}`, 80),
          createdAt: Date.now(),
          tabs: tabs
            .filter((tab) => tab.url && /^https?:\/\//i.test(tab.url))
            .slice(0, LIMITS.workspaceTabs)
          .map((tab) => ({ url: sanitizeUrl(tab.url), title: truncate(tab.title ?? tab.url, 200), active: Boolean(tab.active) }))
        };
        const stored = await chrome.storage.local.get("workspaces");
        const workspaces = [workspace, ...(stored.workspaces ?? [])].slice(0, 30);
        await chrome.storage.local.set({ workspaces });
        return { ok: true, workspace };
      }

      case "GET_WORKSPACES": {
        const stored = await chrome.storage.local.get("workspaces");
        return { ok: true, workspaces: stored.workspaces ?? [] };
      }

      case "DELETE_WORKSPACE": {
        const stored = await chrome.storage.local.get("workspaces");
        const workspaces = (stored.workspaces ?? []).filter((item) => item.id !== message.id);
        await chrome.storage.local.set({ workspaces });
        return { ok: true, workspaces };
      }

      case "RESTORE_WORKSPACE": {
        const stored = await chrome.storage.local.get("workspaces");
        const workspace = (stored.workspaces ?? []).find((item) => item.id === message.id);
        if (!workspace) return { ok: false, error: "Workspace not found." };
        const activeIndex = Math.max(0, workspace.tabs.findIndex((entry) => entry.active));
        for (const [index, tab] of workspace.tabs.entries()) {
          if (!/^https?:\/\//i.test(tab.url)) continue;
          await chrome.tabs.create({ url: tab.url, active: index === activeIndex });
        }
        return { ok: true };
      }

      case "SAVE_BOOKMARK": {
        const stored = await chrome.storage.local.get("bookmarks");
        const bookmarks = stored.bookmarks ?? [];
        const url = sanitizeUrl(message.url ?? "");
        if (!bookmarks.some((item) => item.url === url)) {
          bookmarks.unshift({
            id: crypto.randomUUID(),
            url,
            title: truncate(message.title || url, 200),
            savedAt: Date.now()
          });
        }
        await chrome.storage.local.set({ bookmarks: bookmarks.slice(0, 300) });
        return { ok: true };
      }

      case "GET_BOOKMARKS": {
        const stored = await chrome.storage.local.get("bookmarks");
        return { ok: true, bookmarks: stored.bookmarks ?? [] };
      }

      case "GET_GLOSSARY": {
        const stored = await chrome.storage.local.get("glossary");
        return { ok: true, glossary: stored.glossary ?? [] };
      }

      case "SAVE_GLOSSARY_ENTRY": {
        const stored = await chrome.storage.local.get("glossary");
        const glossary = stored.glossary ?? [];
        const entry = {
          id: crypto.randomUUID(),
          term: truncate(message.term ?? "", 160),
          meaning: truncate(message.meaning ?? "", 500),
          note: truncate(message.note ?? "", 1200),
          updatedAt: Date.now()
        };
        if (!entry.term || !entry.meaning) return { ok: false, error: "A term and its preferred meaning are required." };
        glossary.unshift(entry);
        await chrome.storage.local.set({ glossary: glossary.slice(0, 500) });
        return { ok: true, entry };
      }

      case "DELETE_GLOSSARY_ENTRY": {
        const stored = await chrome.storage.local.get("glossary");
        const glossary = (stored.glossary ?? []).filter((item) => item.id !== message.id);
        await chrome.storage.local.set({ glossary });
        return { ok: true, glossary };
      }

      case "GET_READING_PROGRESS": {
        const url = sanitizeUrl(message.url ?? "");
        const stored = await chrome.storage.local.get("readingProgress");
        return { ok: true, progress: stored.readingProgress?.[url] ?? null };
      }

      case "SAVE_READING_PROGRESS": {
        const url = sanitizeUrl(message.url ?? "");
        const progress = Math.min(1, Math.max(0, Number(message.progress) || 0));
        const stored = await chrome.storage.local.get("readingProgress");
        const readingProgress = { ...(stored.readingProgress ?? {}) };
        readingProgress[url] = { progress, title: truncate(message.title ?? "", 200), updatedAt: Date.now() };
        const entries = Object.entries(readingProgress).sort((a, b) => b[1].updatedAt - a[1].updatedAt).slice(0, 300);
        await chrome.storage.local.set({ readingProgress: Object.fromEntries(entries) });
        return { ok: true, progress: readingProgress[url] };
      }

      case "DELETE_BOOKMARK": {
        const stored = await chrome.storage.local.get("bookmarks");
        const bookmarks = (stored.bookmarks ?? []).filter((item) => item.id !== message.id);
        await chrome.storage.local.set({ bookmarks });
        return { ok: true };
      }

      case "OPEN_URL": {
        const url = String(message.url ?? "");
        if (!/^https?:\/\//i.test(url)) return { ok: false, error: "Only HTTP and HTTPS URLs can be opened." };
        await chrome.tabs.create({ url });
        return { ok: true };
      }

      default:
        return { ok: false, error: "Unknown message type." };
    }
  })()
    .then(sendResponse)
    .catch((error) => sendResponse({ ok: false, error: error?.message ?? "Unexpected extension error." }));

  return true;
});

void restoreRegisteredSites();

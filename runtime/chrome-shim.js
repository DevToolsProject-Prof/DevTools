(() => {
  if (globalThis.chrome?.runtime?.sendMessage) return;

  const LOCAL_PREFIX = "__neyy_local__:";
  const SESSION_PREFIX = "__neyy_session__:";
  const SESSION_TAB_PREFIX = "tabdata:";
  const LIMITS = {
    consoleEntries: 300,
    networkEntries: 180,
    textLength: 5000,
    sourceUrlLength: 1800,
    noteLength: 12000,
    workspaceTabs: 40
  };
  const DEFAULT_SETTINGS = {
    preserveLog: true,
    maxConsoleEntries: 1000,
    maxNetworkEntries: 1500
  };
  const SECRET_QUERY_KEYS = /(?:token|secret|password|passwd|authorization|api.?key|cookie|session|jwt|csrf|signature|credential|assertion|(^|[_-])sig($|[_-]))/i;

  function resolveHostWindow() {
    try {
      if (window.top && window.top.location.origin === window.location.origin) {
        return window.top;
      }
    } catch { /* Cross-origin top frame */ }
    return window;
  }

  const hostWin = resolveHostWindow();

  function truncate(value, maximum = LIMITS.textLength) {
    const text = String(value ?? "");
    return text.length > maximum ? `${text.slice(0, maximum)}… [truncated]` : text;
  }

  function sanitizeUrl(input) {
    try {
      const url = new URL(String(input), hostWin.location.href);
      url.username = "";
      url.password = "";
      for (const key of [...url.searchParams.keys()]) {
        if (SECRET_QUERY_KEYS.test(key)) url.searchParams.set(key, "[redacted]");
      }
      return truncate(url.href, LIMITS.sourceUrlLength);
    } catch {
      return truncate(input, LIMITS.sourceUrlLength);
    }
  }

  function safeJson(value, maximum = LIMITS.textLength) {
    let encoded;
    try {
      encoded = JSON.stringify(value, (_key, child) => {
        if (typeof child === "bigint") return `${child}n`;
        if (child instanceof Error) return { name: child.name, message: child.message, stack: child.stack };
        if (typeof child === "function") return `[Function ${child.name || "anonymous"}]`;
        return child;
      });
    } catch (error) {
      encoded = `[Unserializable: ${error?.message ?? "unknown error"}]`;
    }
    return truncate(encoded ?? String(value), maximum);
  }

  function capEntries(entries, maximum) {
    return Array.isArray(entries) ? entries.slice(-maximum) : [];
  }

  function makeStorageArea(webStorage, prefix, areaName, notifyChange) {
    const readKey = (key) => {
      try {
        const raw = webStorage.getItem(prefix + key);
        return raw === null ? undefined : JSON.parse(raw);
      } catch {
        return undefined;
      }
    };
    const allKeys = () => {
      const keys = [];
      for (let i = 0; i < webStorage.length; i += 1) {
        const k = webStorage.key(i);
        if (k && k.startsWith(prefix)) keys.push(k.slice(prefix.length));
      }
      return keys;
    };
    return {
      async get(keys) {
        if (keys === null || keys === undefined) {
          const out = {};
          for (const k of allKeys()) out[k] = readKey(k);
          return out;
        }
        if (typeof keys === "string") {
          const v = readKey(keys);
          return v === undefined ? {} : { [keys]: v };
        }
        if (Array.isArray(keys)) {
          const out = {};
          for (const k of keys) {
            const v = readKey(k);
            if (v !== undefined) out[k] = v;
          }
          return out;
        }
        const out = {};
        for (const [k, fallback] of Object.entries(keys)) {
          const v = readKey(k);
          out[k] = v === undefined ? fallback : v;
        }
        return out;
      },
      async set(items) {
        const changes = {};
        for (const [k, val] of Object.entries(items || {})) {
          const oldValue = readKey(k);
          const nextValue = val === undefined ? null : JSON.parse(JSON.stringify(val));
          webStorage.setItem(prefix + k, JSON.stringify(nextValue));
          changes[k] = { oldValue, newValue: nextValue };
        }
        if (Object.keys(changes).length) notifyChange(changes, areaName);
      },
      async remove(keys) {
        const list = Array.isArray(keys) ? keys : [keys];
        const changes = {};
        for (const k of list) {
          const oldValue = readKey(k);
          webStorage.removeItem(prefix + k);
          if (oldValue !== undefined) changes[k] = { oldValue };
        }
        if (Object.keys(changes).length) notifyChange(changes, areaName);
      },
      async setAccessLevel() {
        return undefined;
      }
    };
  }

  function createRuntimeHost() {
    const storageListeners = new Set();
    const pageListeners = new Set();
    const writeQueues = new Map();
    const virtualTabs = new Map();
    let activeTabId = 1;
    let nextTabId = 2;
    let bodyStorePromise = null;
    let networkEpoch = 0;
    let consoleEpoch = 0;

    const getBodyStore = () => {
      if (!bodyStorePromise) bodyStorePromise = import("/background/network-store.mjs");
      return bodyStorePromise;
    };

    let channel = null;
    try {
      channel = new BroadcastChannel("neyy-web-runtime");
      channel.addEventListener("message", (event) => {
        if (event.data?.kind === "storage-change") {
          for (const listener of storageListeners) {
            try { listener(event.data.changes, event.data.areaName); } catch { /* ignore */ }
          }
        }
      });
    } catch { channel = null; }

    const notifyStorageChange = (changes, areaName) => {
      for (const listener of storageListeners) {
        try { listener(changes, areaName); } catch { /* ignore */ }
      }
      try { channel?.postMessage({ kind: "storage-change", changes, areaName }); } catch { /* ignore */ }
    };

    const localArea = makeStorageArea(hostWin.localStorage, LOCAL_PREFIX, "local", notifyStorageChange);
    const sessionArea = makeStorageArea(hostWin.sessionStorage, SESSION_PREFIX, "session", notifyStorageChange);

    // Seed defaults so Aether orb and site instrumentation work out of the box
    const originPattern = `${hostWin.location.protocol}//${hostWin.location.hostname}/*`;
    if (hostWin.localStorage.getItem(LOCAL_PREFIX + "settings") === null) {
      hostWin.localStorage.setItem(LOCAL_PREFIX + "settings", JSON.stringify(DEFAULT_SETTINGS));
    }
    if (hostWin.localStorage.getItem(LOCAL_PREFIX + "enabledOrigins") === null) {
      hostWin.localStorage.setItem(LOCAL_PREFIX + "enabledOrigins", JSON.stringify([originPattern]));
    }

    function sessionKey(tabId) {
      return `${SESSION_TAB_PREFIX}${Number(tabId)}`;
    }

    function emptyTabData() {
      return {
        logs: [],
        network: [],
        activeRequests: {},
        requestSequences: {},
        debuggerCapture: { active: true, startedAt: Date.now(), protocol: "Web Fetch/XHR" },
        browserCookies: [],
        selectedElement: null,
        pageInfo: null,
        updatedAt: Date.now()
      };
    }

    async function getSettings() {
      const result = await localArea.get("settings");
      return { ...DEFAULT_SETTINGS, ...(result.settings ?? {}) };
    }

    async function getEnabledOrigins() {
      const stored = await localArea.get("enabledOrigins");
      return Array.isArray(stored.enabledOrigins) ? stored.enabledOrigins : [];
    }

    async function getTabData(tabId) {
      const key = sessionKey(tabId);
      const result = await sessionArea.get(key);
      return result[key] ?? emptyTabData();
    }

    function mutateTabData(tabId, mutate) {
      const key = sessionKey(tabId);
      const prev = writeQueues.get(key) ?? Promise.resolve();
      const next = prev
        .catch(() => undefined)
        .then(async () => {
          const data = await getTabData(tabId);
          const result = await mutate(data);
          data.updatedAt = Date.now();
          await sessionArea.set({ [key]: data });
          return result ?? data;
        });
      writeQueues.set(key, next);
      return next.finally(() => {
        if (writeQueues.get(key) === next) writeQueues.delete(key);
      });
    }

    async function appendLog(tabId, entry, expectedEpoch = null) {
      if (expectedEpoch !== null && expectedEpoch !== consoleEpoch) return;
      const settings = await getSettings();
      return mutateTabData(tabId, (data) => {
        if (expectedEpoch !== null && expectedEpoch !== consoleEpoch) return data;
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

    function readHostCookies() {
      const secure = hostWin.location.protocol === "https:";
      return hostWin.document.cookie
        .split(";")
        .map((part) => part.trim())
        .filter(Boolean)
        .map((part) => {
          const idx = part.indexOf("=");
          return {
            name: idx < 0 ? part : part.slice(0, idx).trim(),
            value: idx < 0 ? "" : part.slice(idx + 1).trim(),
            domain: hostWin.location.hostname,
            path: "/",
            httpOnly: false,
            secure,
            sameSite: "Lax"
          };
        });
    }

    async function sendToPageListeners(message) {
      for (const listener of pageListeners) {
        let responded = false;
        const result = await new Promise((resolve) => {
          const sendResponse = (res) => {
            if (!responded) {
              responded = true;
              resolve(res);
            }
          };
          try {
            const ret = listener(message, { tab: { id: 1 }, url: hostWin.location.href }, sendResponse);
            if (ret !== true && !responded) resolve(undefined);
          } catch (error) {
            resolve({ ok: false, error: error?.message || "Page listener failed." });
          }
        });
        if (result !== undefined) return result;
      }
      return { ok: false, error: "Page script is not connected. Open the target page to inspect." };
    }

    function evaluateInHostWorld(code) {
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
        if (typeof hostWin.Node !== "undefined" && value instanceof hostWin.Node) {
          if (value instanceof hostWin.Element) {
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
            const items = [...value.entries()].slice(0, 30).map(([k, item]) => `${describe(k, depth + 1, seen)} => ${describe(item, depth + 1, seen)}`);
            text = `Map(${value.size}) {${items.join(", ")}}`;
          } else if (value instanceof Set) {
            text = `Set(${value.size}) {${[...value].slice(0, 30).map((item) => describe(item, depth + 1, seen)).join(", ")}}`;
          } else {
            const names = Object.keys(value);
            const entries = names.slice(0, 40).map((k) => {
              let child;
              try { child = value[k]; } catch (error) { child = `[Getter threw: ${error.message}]`; }
              return `${k}: ${describe(child, depth + 1, seen)}`;
            });
            const ctor = value.constructor && value.constructor.name && value.constructor.name !== "Object" ? `${value.constructor.name} ` : "";
            text = `${ctor}{${entries.join(", ")}${names.length > 40 ? ", …" : ""}}`;
          }
        } catch {
          text = `[${Object.prototype.toString.call(value).slice(8, -1)}]`;
        }
        seen.delete(value);
        return text.length > LIMIT ? `${text.slice(0, LIMIT)}…` : text;
      };
      const finish = (value) => ({ ok: true, type: value === null ? "null" : typeof value, text: describe(value) });
      const fail = (error) => ({ ok: false, text: `${error?.name || "Error"}: ${String(error?.message ?? error)}` });
      try {
        let value;
        try {
          value = (0, hostWin.eval)(code);
        } catch (error) {
          if (error instanceof SyntaxError && /\bawait\b/.test(code)) {
            try {
              value = (0, hostWin.eval)(`(async () => { return (${code}\n); })()`);
            } catch {
              value = (0, hostWin.eval)(`(async () => {\n${code}\n})()`);
            }
          } else {
            throw error;
          }
        }
        if (value && typeof value.then === "function") return Promise.resolve(value).then(finish, fail);
        return finish(value);
      } catch (error) {
        return fail(error);
      }
    }

    function normalizeHeaders(headersInit) {
      const out = {};
      if (!headersInit) return out;
      if (headersInit instanceof Headers) {
        for (const [k, v] of headersInit.entries()) out[k] = v;
        return out;
      }
      if (Array.isArray(headersInit)) {
        for (const [k, v] of headersInit) out[String(k)] = String(v);
        return out;
      }
      if (typeof headersInit === "object") {
        for (const [k, v] of Object.entries(headersInit)) out[String(k)] = String(v);
      }
      return out;
    }

    function serializeBodyText(body) {
      if (body === undefined || body === null) return undefined;
      if (typeof body === "string") return body;
      if (body instanceof URLSearchParams) return body.toString();
      if (typeof FormData !== "undefined" && body instanceof FormData) {
        return [...body.entries()].map(([k, v]) => `${k}=${typeof v === "string" ? v : `[File ${v.name}]`}`).join("&");
      }
      try { return String(body); } catch { return "[Binary body]"; }
    }

    async function recordNetworkRequest({ id, url, method, type, requestHeaders, requestBody, startPerf, startedAt, epoch }) {
      if (epoch !== networkEpoch) return startPerf;
      const settings = await getSettings();
      await mutateTabData(1, (data) => {
        if (epoch !== networkEpoch) return data;
        data.network.push({
          id,
          timestamp: startedAt,
          url,
          method,
          type,
          statusCode: null,
          statusText: "",
          duration: null,
          requestHeaders,
          responseHeaders: {},
          hasPostData: Boolean(requestBody),
          requestBodyCaptured: Boolean(requestBody),
          requestBodyLength: requestBody ? requestBody.length : 0,
          source: "Web Fetch/XHR Capture",
          finished: false
        });
        data.network = capEntries(data.network, settings.maxNetworkEntries);
      });
      if (requestBody && epoch === networkEpoch) {
        const store = await getBodyStore();
        await store.mergeNetworkBody(1, id, { requestBody, requestBodyCapturedAt: Date.now() }).catch(() => undefined);
      }
      return startPerf;
    }

    async function finishNetworkRequest({ id, statusCode, statusText, responseHeaders, mimeType, duration, encodedDataLength, responseBody, responseBase64Encoded, error, epoch }) {
      if (epoch !== networkEpoch) return;
      await mutateTabData(1, (data) => {
        if (epoch !== networkEpoch) return data;
        const item = data.network.find((entry) => entry.id === id);
        if (!item) return;
        Object.assign(item, {
          statusCode,
          statusText: statusText || "",
          responseHeaders: responseHeaders || {},
          mimeType: mimeType || "",
          duration,
          completedAt: Date.now(),
          encodedDataLength: Number(encodedDataLength) || 0,
          finished: !error,
          error: error || undefined,
          responseBodyCaptured: responseBody !== undefined
        });
      });
      if (responseBody !== undefined && epoch === networkEpoch) {
        const store = await getBodyStore();
        await store.mergeNetworkBody(1, id, {
          responseBody,
          responseBase64Encoded: Boolean(responseBase64Encoded),
          responseBodyCapturedAt: Date.now(),
          mimeType: mimeType || ""
        }).catch(() => undefined);
      }
    }

    function installNetworkHooks() {
      if (hostWin.__neyyNetworkHooked__) return;
      hostWin.__neyyNetworkHooked__ = true;

      const origFetch = hostWin.fetch.bind(hostWin);
      hostWin.fetch = async function (input, init = {}) {
        const rawUrl = input instanceof Request ? input.url : String(input instanceof URL ? input.href : input);
        const absUrl = new URL(rawUrl, hostWin.location.href).href;
        const tabData = await getTabData(1);
        const shouldCapture = Boolean(tabData.debuggerCapture?.active) && !absUrl.includes("/api/fetch-resource");
        if (!shouldCapture) return origFetch(input, init);

        const id = `web:${crypto.randomUUID()}`;
        const epoch = networkEpoch;
        const method = String(init?.method || (input instanceof Request ? input.method : "GET")).toUpperCase();
        const requestHeaders = {
          ...(input instanceof Request ? normalizeHeaders(input.headers) : {}),
          ...normalizeHeaders(init?.headers)
        };
        const requestBody = serializeBodyText(init?.body);
        const startedAt = Date.now();
        const startPerf = performance.now();
        void recordNetworkRequest({ id, url: absUrl, method, type: "Fetch", requestHeaders, requestBody, startPerf, startedAt, epoch });

        try {
          const response = await origFetch(input, init);
          const duration = Math.max(0, performance.now() - startPerf);
          const responseHeaders = normalizeHeaders(response.headers);
          const mimeType = response.headers.get("content-type") || "";
          let responseBody;
          let responseBase64Encoded = false;
          let byteSize = Number(response.headers.get("content-length")) || 0;
          try {
            const clone = response.clone();
            if (/^image\/|octet-stream|pdf|font\//i.test(mimeType)) {
              const buf = await clone.arrayBuffer();
              byteSize = byteSize || buf.byteLength;
              const bytes = new Uint8Array(buf);
              let binary = "";
              for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
              responseBody = btoa(binary);
              responseBase64Encoded = true;
            } else {
              responseBody = await clone.text();
              byteSize = byteSize || new TextEncoder().encode(responseBody).length;
            }
          } catch {
            responseBody = undefined;
          }
          void finishNetworkRequest({
            id,
            statusCode: response.status,
            statusText: response.statusText,
            responseHeaders,
            mimeType,
            duration,
            encodedDataLength: byteSize,
            responseBody,
            responseBase64Encoded,
            epoch
          });
          return response;
        } catch (err) {
          void finishNetworkRequest({
            id,
            statusCode: 0,
            duration: Math.max(0, performance.now() - startPerf),
            error: err?.message || "Network error",
            epoch
          });
          throw err;
        }
      };

      const OrigXHR = hostWin.XMLHttpRequest;
      if (OrigXHR) {
        const open = OrigXHR.prototype.open;
        const setHeader = OrigXHR.prototype.setRequestHeader;
        const send = OrigXHR.prototype.send;
        OrigXHR.prototype.open = function (method, url, ...rest) {
          this.__neyyMeta = {
            method: String(method || "GET").toUpperCase(),
            url: new URL(String(url), hostWin.location.href).href,
            headers: {}
          };
          return open.call(this, method, url, ...rest);
        };
        OrigXHR.prototype.setRequestHeader = function (name, value) {
          if (this.__neyyMeta) this.__neyyMeta.headers[String(name)] = String(value);
          return setHeader.call(this, name, value);
        };
        OrigXHR.prototype.send = function (body) {
          const meta = this.__neyyMeta;
          if (meta) {
            const id = `xhr:${crypto.randomUUID()}`;
            const epoch = networkEpoch;
            const startPerf = performance.now();
            const startedAt = Date.now();
            const requestBody = serializeBodyText(body);
            getTabData(1).then((tabData) => {
              if (!tabData.debuggerCapture?.active || epoch !== networkEpoch) return;
              void recordNetworkRequest({
                id,
                url: meta.url,
                method: meta.method,
                type: "XHR",
                requestHeaders: meta.headers,
                requestBody,
                startPerf,
                startedAt,
                epoch
              });
              const finalize = () => {
                const rawHeaders = this.getAllResponseHeaders?.() || "";
                const responseHeaders = {};
                for (const line of rawHeaders.trim().split(/[\r\n]+/)) {
                  const idx = line.indexOf(":");
                  if (idx > 0) responseHeaders[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
                }
                const mimeType = responseHeaders["content-type"] || "";
                const text = typeof this.responseText === "string" ? this.responseText : "";
                void finishNetworkRequest({
                  id,
                  statusCode: this.status,
                  statusText: this.statusText,
                  responseHeaders,
                  mimeType,
                  duration: Math.max(0, performance.now() - startPerf),
                  encodedDataLength: new TextEncoder().encode(text).length,
                  responseBody: text,
                  error: this.status === 0 ? "XHR request failed" : undefined,
                  epoch
                });
              };
              this.addEventListener("loadend", finalize, { once: true });
            }).catch(() => undefined);
          }
          return send.call(this, body);
        };
      }
    }

    if (window === hostWin) installNetworkHooks();

    function currentTabs() {
      const mainTab = {
        id: 1,
        index: 0,
        windowId: 1,
        active: activeTabId === 1,
        title: hostWin.document.title || "Aether | NEYY Inspector",
        url: hostWin.location.href,
        status: "complete"
      };
      return [mainTab, ...virtualTabs.values()].map((t) => ({ ...t, active: t.id === activeTabId }));
    }

    async function handleMessage(message) {
      switch (message?.type) {
        case "PAGE_EVENT": {
          const event = message.event || {};
          if (event.type === "element_selected") {
            await mutateTabData(1, (data) => {
              data.selectedElement = event.payload ?? null;
              data.selectedElementAt = Date.now();
            });
            return { ok: true };
          }
          if (event.type === "page_snapshot") {
            await mutateTabData(1, (data) => {
              data.pageInfo = sanitizePageSnapshot(event.payload ?? {});
            });
            return { ok: true };
          }
          if (event.type === "longtask") {
            await appendLog(1, {
              level: "info",
              source: "performance",
              message: `Long task: ${Number(event.payload?.duration ?? 0).toFixed(1)} ms`,
              detail: safeJson(event.payload)
            });
            return { ok: true };
          }
          const payload = event.payload || {};
          await appendLog(1, {
            level: truncate(payload.level ?? (event.type === "error" ? "error" : "log"), 24),
            source: sanitizeUrl(payload.sourceUrl ?? "") || sanitizeUrl(event.frameUrl ?? "") || "page",
            message: truncate(payload.message ?? payload.detail ?? event.type ?? "", LIMITS.textLength),
            stack: truncate(payload.stack ?? "", 5000),
            line: Number.isFinite(Number(payload.line)) ? Number(payload.line) : null,
            column: Number.isFinite(Number(payload.column)) ? Number(payload.column) : null,
            frameUrl: sanitizeUrl(event.frameUrl ?? ""),
            eventType: truncate(event.type ?? "log", 80)
          });
          return { ok: true };
        }

        case "GET_SELF_TAB_ID":
          return { ok: true, tabId: 1 };

        case "GET_TAB_DATA":
          return { ok: true, data: await getTabData(Number(message.tabId) || 1) };

        case "GET_SETTINGS":
          return { ok: true, settings: await getSettings(), enabledOrigins: await getEnabledOrigins() };

        case "SET_SETTINGS": {
          const current = await getSettings();
          const next = { ...current };
          if (typeof message.settings?.preserveLog === "boolean") next.preserveLog = message.settings.preserveLog;
          await localArea.set({ settings: next });
          return { ok: true, settings: next };
        }

        case "ENABLE_SITE": {
          const pattern = String(message.originPattern ?? originPattern);
          const enabledOrigins = await getEnabledOrigins();
          if (!enabledOrigins.includes(pattern)) {
            enabledOrigins.push(pattern);
            await localArea.set({ enabledOrigins });
          }
          await sendToPageListeners({ type: "INSPECTOR_CAPTURE", enabled: true }).catch(() => undefined);
          return { ok: true, enabledOrigins };
        }

        case "DISABLE_SITE": {
          const pattern = String(message.originPattern ?? "");
          const enabledOrigins = (await getEnabledOrigins()).filter((item) => item !== pattern);
          await localArea.set({ enabledOrigins });
          await sendToPageListeners({ type: "INSPECTOR_CAPTURE", enabled: false }).catch(() => undefined);
          return { ok: true, enabledOrigins };
        }

        case "GET_SITE_STATUS": {
          const tabId = Number(message.tabId) || 1;
          const pattern = `${hostWin.location.protocol}//${hostWin.location.hostname}/*`;
          const enabledOrigins = await getEnabledOrigins();
          return {
            ok: true,
            originPattern: pattern,
            enabled: enabledOrigins.includes(pattern),
            hostPermission: true,
            debuggerAvailable: true,
            debuggerCapture: (await getTabData(tabId)).debuggerCapture || { active: false }
          };
        }

        case "START_DEBUGGER_CAPTURE": {
          const tabId = Number(message.tabId) || 1;
          await mutateTabData(tabId, (data) => {
            data.debuggerCapture = { active: true, startedAt: Date.now(), protocol: "Web Fetch/XHR" };
          });
          await appendLog(tabId, {
            level: "info",
            source: "network",
            message: "Network Capture started. Fetch and XHR requests, headers, payloads and response bodies are recorded locally.",
            eventType: "debugger-attached"
          });
          return { ok: true, attached: true };
        }

        case "STOP_DEBUGGER_CAPTURE": {
          const tabId = Number(message.tabId) || 1;
          await mutateTabData(tabId, (data) => {
            data.debuggerCapture = { active: false, stoppedAt: Date.now() };
          });
          await appendLog(tabId, {
            level: "info",
            source: "network",
            message: "Network Capture stopped.",
            eventType: "debugger-detached"
          });
          return { ok: true };
        }

        case "GET_NETWORK_BODY": {
          const tabId = Number(message.tabId) || 1;
          const id = String(message.id || "");
          const store = await getBodyStore();
          return { ok: true, body: await store.getNetworkBody(tabId, id) };
        }

        case "GET_BROWSER_COOKIES": {
          const tabId = Number(message.tabId) || 1;
          const cookies = readHostCookies();
          await mutateTabData(tabId, (data) => {
            data.browserCookies = cookies;
            data.browserCookiesCapturedAt = Date.now();
          });
          return { ok: true, cookies };
        }

        case "CLEAR_TAB_DATA": {
          const tabId = Number(message.tabId) || 1;
          networkEpoch += 1;
          consoleEpoch += 1;
          const current = await getTabData(tabId);
          await mutateTabData(tabId, (data) => {
            Object.assign(data, emptyTabData(), {
              debuggerCapture: current.debuggerCapture || { active: true },
              pageInfo: current.pageInfo || null
            });
          });
          void getBodyStore().then((store) => store.deleteTabNetworkBodies(tabId)).catch(() => undefined);
          return { ok: true };
        }

        case "CLEAR_CONSOLE":
          consoleEpoch += 1;
          await mutateTabData(Number(message.tabId) || 1, (data) => { data.logs = []; });
          return { ok: true };

        case "CLEAR_NETWORK": {
          const tabId = Number(message.tabId) || 1;
          networkEpoch += 1;
          await mutateTabData(tabId, (data) => {
            data.network = [];
            data.activeRequests = {};
          });
          void getBodyStore().then((store) => store.deleteTabNetworkBodies(tabId)).catch(() => undefined);
          return { ok: true };
        }

        case "CLEAR_ELEMENT":
          await mutateTabData(Number(message.tabId) || 1, (data) => {
            data.selectedElement = null;
            data.selectedElementAt = Date.now();
          });
          return { ok: true };

        case "CLEAR_COOKIE_SNAPSHOT":
          await mutateTabData(Number(message.tabId) || 1, (data) => {
            data.browserCookies = [];
            data.browserCookiesCapturedAt = null;
          });
          return { ok: true };

        case "EVAL_IN_PAGE": {
          const tabId = Number(message.tabId) || 1;
          const source = String(message.expression ?? "").trim();
          if (!source) return { ok: false, error: "Type an expression to run." };
          if (source.length > 20000) return { ok: false, error: "Expression is too long." };
          await appendLog(tabId, { level: "input", source: "repl", message: source, eventType: "repl-input" });
          const outcome = await evaluateInHostWorld(source);
          await appendLog(tabId, {
            level: outcome.ok ? "result" : "error",
            source: "repl",
            message: truncate(outcome.text ?? "", LIMITS.textLength),
            detail: outcome.type || "",
            eventType: outcome.ok ? "repl-result" : "repl-error"
          });
          return { ok: true, outcome };
        }

        case "FETCH_RESOURCE_TEXT": {
          const target = String(message.url ?? "");
          if (!/^https?:\/\//i.test(target)) return { ok: false, error: "Only HTTP and HTTPS resources can be loaded." };
          const limit = 400000;
          try {
            const response = await fetch(target);
            const text = await response.text();
            return {
              ok: true,
              status: response.status,
              contentType: response.headers.get("content-type") || "",
              size: text.length,
              truncated: text.length > limit,
              text: text.slice(0, limit)
            };
          } catch {
            const proxy = await fetch(`/api/fetch-resource?url=${encodeURIComponent(target)}`);
            return await proxy.json();
          }
        }

        case "PAGE_COMMAND": {
          const response = await sendToPageListeners({ type: "PAGE_COMMAND", command: message.command, args: message.args });
          if (message.command === "GET_PAGE_INFO" && response?.result) {
            return { ...response, result: sanitizePageSnapshot(response.result) };
          }
          return response;
        }

        case "SAVE_NOTE": {
          const url = sanitizeUrl(message.url ?? "");
          const stored = await localArea.get("notes");
          const next = { ...(stored.notes ?? {}) };
          next[url] = { text: truncate(message.text ?? "", LIMITS.noteLength), updatedAt: Date.now() };
          await localArea.set({ notes: next });
          return { ok: true };
        }
        case "GET_NOTE": {
          const stored = await localArea.get("notes");
          return { ok: true, note: stored.notes?.[sanitizeUrl(message.url ?? "")] ?? null };
        }
        case "DELETE_NOTE": {
          const stored = await localArea.get("notes");
          const next = { ...(stored.notes ?? {}) };
          delete next[sanitizeUrl(message.url ?? "")];
          await localArea.set({ notes: next });
          return { ok: true };
        }

        case "SAVE_WORKSPACE": {
          const tabs = currentTabs();
          const workspace = {
            id: crypto.randomUUID(),
            name: truncate(message.name || `Workspace ${new Date().toLocaleString()}`, 80),
            createdAt: Date.now(),
            tabs: tabs.slice(0, LIMITS.workspaceTabs).map((tab) => ({
              url: sanitizeUrl(tab.url),
              title: truncate(tab.title ?? tab.url, 200),
              active: Boolean(tab.active)
            }))
          };
          const stored = await localArea.get("workspaces");
          const workspaces = [workspace, ...(stored.workspaces ?? [])].slice(0, 30);
          await localArea.set({ workspaces });
          return { ok: true, workspace };
        }
        case "GET_WORKSPACES": {
          const stored = await localArea.get("workspaces");
          return { ok: true, workspaces: stored.workspaces ?? [] };
        }
        case "DELETE_WORKSPACE": {
          const stored = await localArea.get("workspaces");
          const workspaces = (stored.workspaces ?? []).filter((item) => item.id !== message.id);
          await localArea.set({ workspaces });
          return { ok: true, workspaces };
        }
        case "RESTORE_WORKSPACE": {
          const stored = await localArea.get("workspaces");
          const workspace = (stored.workspaces ?? []).find((item) => item.id === message.id);
          if (!workspace) return { ok: false, error: "Workspace not found." };
          for (const entry of workspace.tabs || []) {
            const id = nextTabId++;
            virtualTabs.set(id, { id, index: id - 1, windowId: 1, active: false, title: entry.title || entry.url, url: entry.url, status: "complete" });
          }
          return { ok: true };
        }

        case "SAVE_BOOKMARK": {
          const stored = await localArea.get("bookmarks");
          const bookmarks = stored.bookmarks ?? [];
          const url = sanitizeUrl(message.url ?? "");
          if (!bookmarks.some((item) => item.url === url)) {
            bookmarks.unshift({ id: crypto.randomUUID(), url, title: truncate(message.title || url, 200), savedAt: Date.now() });
          }
          await localArea.set({ bookmarks: bookmarks.slice(0, 300) });
          return { ok: true };
        }
        case "GET_BOOKMARKS": {
          const stored = await localArea.get("bookmarks");
          return { ok: true, bookmarks: stored.bookmarks ?? [] };
        }
        case "DELETE_BOOKMARK": {
          const stored = await localArea.get("bookmarks");
          const bookmarks = (stored.bookmarks ?? []).filter((item) => item.id !== message.id);
          await localArea.set({ bookmarks });
          return { ok: true };
        }

        case "GET_GLOSSARY": {
          const stored = await localArea.get("glossary");
          return { ok: true, glossary: stored.glossary ?? [] };
        }
        case "SAVE_GLOSSARY_ENTRY": {
          const stored = await localArea.get("glossary");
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
          await localArea.set({ glossary: glossary.slice(0, 500) });
          return { ok: true, entry };
        }
        case "DELETE_GLOSSARY_ENTRY": {
          const stored = await localArea.get("glossary");
          const glossary = (stored.glossary ?? []).filter((item) => item.id !== message.id);
          await localArea.set({ glossary });
          return { ok: true, glossary };
        }

        case "GET_READING_PROGRESS": {
          const url = sanitizeUrl(message.url ?? "");
          const stored = await localArea.get("readingProgress");
          return { ok: true, progress: stored.readingProgress?.[url] ?? null };
        }
        case "SAVE_READING_PROGRESS": {
          const url = sanitizeUrl(message.url ?? "");
          const progress = Math.min(1, Math.max(0, Number(message.progress) || 0));
          const stored = await localArea.get("readingProgress");
          const readingProgress = { ...(stored.readingProgress ?? {}) };
          readingProgress[url] = { progress, title: truncate(message.title ?? "", 200), updatedAt: Date.now() };
          await localArea.set({ readingProgress });
          return { ok: true, progress: readingProgress[url] };
        }

        case "OPEN_URL": {
          const url = String(message.url ?? "");
          if (!/^https?:\/\//i.test(url)) return { ok: false, error: "Only HTTP and HTTPS URLs can be opened." };
          const id = nextTabId++;
          virtualTabs.set(id, { id, index: id - 1, windowId: 1, active: false, title: url, url, status: "complete" });
          return { ok: true };
        }

        default:
          return { ok: false, error: "Unknown message type." };
      }
    }

    return {
      localArea,
      sessionArea,
      storageListeners,
      pageListeners,
      handleMessage,
      sendToPageListeners,
      currentTabs,
      setActiveTab(tabId) {
        activeTabId = Number(tabId) || 1;
      },
      createTab({ url, active }) {
        const id = nextTabId++;
        const tab = { id, index: id - 1, windowId: 1, active: Boolean(active), title: url, url, status: "complete" };
        virtualTabs.set(id, tab);
        if (active) activeTabId = id;
        return tab;
      }
    };
  }

  if (!hostWin.__NEYY_WEB_RUNTIME__) {
    hostWin.__NEYY_WEB_RUNTIME__ = createRuntimeHost();
  }
  const rt = hostWin.__NEYY_WEB_RUNTIME__;

  const myStorageListeners = new Set();
  const myPageListeners = new Set();

  window.addEventListener("unload", () => {
    for (const fn of myStorageListeners) rt.storageListeners.delete(fn);
    for (const fn of myPageListeners) rt.pageListeners.delete(fn);
  });

  const existingChrome = globalThis.chrome || {};
  globalThis.chrome = {
    ...existingChrome,
    runtime: {
      id: "neyy-inspector-web",
      getURL(path) {
        return new URL(String(path || "").replace(/^\/+/, ""), window.location.origin).href;
      },
      async sendMessage(payload) {
        return rt.handleMessage(payload);
      },
      onMessage: {
        addListener(fn) {
          myPageListeners.add(fn);
          rt.pageListeners.add(fn);
        },
        removeListener(fn) {
          myPageListeners.delete(fn);
          rt.pageListeners.delete(fn);
        }
      },
      onInstalled: { addListener() {} },
      onStartup: { addListener() {} }
    },
    tabs: {
      async query(info = {}) {
        const tabs = rt.currentTabs();
        if (info.active) return tabs.filter((t) => t.active);
        return tabs;
      },
      async get(tabId) {
        const tabs = rt.currentTabs();
        return tabs.find((t) => t.id === Number(tabId)) || tabs[0];
      },
      async update(tabId, props = {}) {
        if (props.active) rt.setActiveTab(tabId);
        return rt.currentTabs().find((t) => t.id === Number(tabId)) || rt.currentTabs()[0];
      },
      async create(props = {}) {
        return rt.createTab(props);
      },
      async sendMessage(_tabId, message) {
        const res = await rt.sendToPageListeners(message);
        if (message?.type === "OPEN_FLOATING_INSPECTOR" && res?.ok && window.parent !== window) {
          window.parent.postMessage({ channel: "NEYY_POPUP", action: "close" }, window.location.origin);
        }
        return res;
      },
      onRemoved: { addListener() {} }
    },
    storage: {
      local: rt.localArea,
      session: rt.sessionArea,
      onChanged: {
        addListener(fn) {
          myStorageListeners.add(fn);
          rt.storageListeners.add(fn);
        },
        removeListener(fn) {
          myStorageListeners.delete(fn);
          rt.storageListeners.delete(fn);
        }
      }
    },
    permissions: {
      async contains() { return true; },
      async request() { return true; },
      async remove() { return true; }
    }
  };
})();

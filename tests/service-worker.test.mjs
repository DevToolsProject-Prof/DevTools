import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { randomUUID } from "node:crypto";

const root = new URL("../", import.meta.url);
const coreSource = (await readFile(new URL("lib/core.mjs", root), "utf8"))
  .replace(/\bexport\s+/g, "");
const workerSource = (await readFile(new URL("background/service-worker.js", root), "utf8"))
  .replace(/^import\s*\{[\s\S]*?\}\s*from\s*"[^\"]+";\s*/gm, "");

function createEvent() {
  const listeners = new Set();
  return {
    listeners,
    addListener(listener) { listeners.add(listener); },
    removeListener(listener) { listeners.delete(listener); },
    hasListener(listener) { return listeners.has(listener); }
  };
}

function createHarness({ grantedOrigins = ["https://example.test/*"] } = {}) {
  const local = {};
  const session = {};
  const registeredScripts = new Map();
  const executedScripts = [];
  const messages = [];
  const events = {
    installed: createEvent(),
    startup: createEvent(),
    message: createEvent(),
    permissionAdded: createEvent(),
    permissionRemoved: createEvent(),
    committed: createEvent(),
    history: createEvent(),
    tabRemoved: createEvent(),
    debuggerEvent: createEvent(),
    debuggerDetach: createEvent()
  };

  const storageArea = (target) => ({
    async get(keys) {
      if (typeof keys === "string") return { [keys]: target[keys] };
      if (Array.isArray(keys)) return Object.fromEntries(keys.map((key) => [key, target[key]]));
      if (keys && typeof keys === "object") {
        return Object.fromEntries(Object.entries(keys).map(([key, fallback]) => [key, target[key] ?? fallback]));
      }
      return { ...target };
    },
    async set(values) { Object.assign(target, structuredClone(values)); },
    async remove(keys) {
      for (const key of Array.isArray(keys) ? keys : [keys]) delete target[key];
    },
    async setAccessLevel() { return undefined; }
  });

  const chrome = {
    runtime: {
      onInstalled: events.installed,
      onStartup: events.startup,
      onMessage: events.message,
      getURL: (path = "") => `chrome-extension://test-id/${path}`
    },
    storage: {
      local: storageArea(local),
      session: storageArea(session)
    },
    tabs: {
      onRemoved: events.tabRemoved,
      async get(id) { return { id, url: "https://example.test/chapter", title: "Fixture" }; },
      async query() { return [{ id: 4, url: "https://example.test/chapter", title: "Fixture", active: true }]; },
      async sendMessage(tabId, message) {
        messages.push({ tabId, message });
        if (message.command === "GET_PAGE_INFO") {
          return {
            ok: true,
            result: {
              url: "https://example.test/chapter?access_token=secret-value&chapter=4",
              canonical: "https://example.test/chapter?client_secret=another-secret",
              text: "Chapter fixture",
              links: [{ text: "Next", href: "https://example.test/next?jwt=hidden" }],
              forms: [{ action: "https://example.test/login?csrf_token=hidden", method: "post", fields: [{ name: "password_token", type: "password" }] }],
              scripts: [], stylesheets: [], resources: [], headings: [], meta: [], longTasks: [], security: {}
            }
          };
        }
        return { ok: true, result: { enabled: message.enabled } };
      },
      async create() { return { id: 5 }; }
    },
    scripting: {
      async executeScript(args) { executedScripts.push(args); return []; },
      async unregisterContentScripts({ ids }) {
        for (const id of ids) registeredScripts.delete(id);
      },
      async registerContentScripts(scripts) {
        for (const script of scripts) {
          if (registeredScripts.has(script.id)) throw new Error(`Duplicate script: ${script.id}`);
          registeredScripts.set(script.id, structuredClone(script));
        }
      }
    },
    permissions: {
      onAdded: events.permissionAdded,
      onRemoved: events.permissionRemoved,
      async contains(query) {
        if (query.origins) return query.origins.every((origin) => grantedOrigins.includes(origin));
        return false;
      }
    },
    debugger: {
      onEvent: events.debuggerEvent,
      onDetach: events.debuggerDetach,
      attached: new Set(),
      commands: [],
      async attach(target, version) { this.attached.add(target.tabId); this.attachVersion = version; },
      async detach(target) { this.attached.delete(target.tabId); },
      async sendCommand(target, method, params = {}) {
        this.commands.push({ target, method, params });
        if (method === "Storage.getCookies") return { cookies: [{ name: "session", value: "http-only-secret", domain: ".example.test", path: "/", httpOnly: true, secure: true, session: true }] };
        if (method === "Network.getResponseBody") return { body: '{"ok":true,"token":"body-secret"}', base64Encoded: false };
        if (method === "Network.getRequestPostData") return { postData: "payload-secret" };
        return {};
      }
    },
    webNavigation: {
      onCommitted: events.committed,
      onHistoryStateUpdated: events.history
    },
  };

  const networkBodies = new Map();
  const context = vm.createContext({
    chrome,
    mergeNetworkBody: async (tabId, requestKey, patch) => {
      const key = `${Number(tabId)}:${String(requestKey)}`;
      networkBodies.set(key, { ...(networkBodies.get(key) || {}), ...structuredClone(patch) });
    },
    getNetworkBody: async (tabId, requestKey) => networkBodies.get(`${Number(tabId)}:${String(requestKey)}`) || null,
    deleteTabNetworkBodies: async (tabId) => {
      for (const key of networkBodies.keys()) if (key.startsWith(`${Number(tabId)}:`)) networkBodies.delete(key);
    },
    crypto: { randomUUID },
    URL,
    Date,
    Math,
    Number,
    String,
    Object,
    Array,
    Map,
    Set,
    RegExp,
    JSON,
    Promise,
    TextEncoder,
    structuredClone,
    fetch: async (url) => ({ status: 200, headers: { get: () => "text/javascript" }, text: async () => `// source of ${url}` }),
    console,
    setTimeout,
    clearTimeout
  });
  vm.runInContext(`${coreSource}\n${workerSource}`, context, { filename: "service-worker.test.vm.js" });

  return { context, local, session, registeredScripts, executedScripts, messages, events, chrome, networkBodies };
}

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

test("Preserve Log retains page logs across full document commits in the same tab", async () => {
  const harness = createHarness();
  const { context, session } = harness;

  await context.handlePageEvent(4, {
    type: "console",
    payload: { level: "error", message: "Log before reload" },
    frameUrl: "https://example.test/chapter"
  });
  await context.onCommitted({
    tabId: 4,
    frameId: 0,
    url: "https://example.test/chapter?chapter=5"
  });

  const data = plain(session["tabdata:4"]);
  assert.ok(data.logs.some((entry) => entry.message === "Log before reload"));
  assert.ok(data.logs.some((entry) => entry.message.includes("Navigated to")));
});

test("Preserve Log disabled clears old entries on the next document commit", async () => {
  const harness = createHarness();
  const { context, local, session } = harness;
  local.settings = { preserveLog: false };

  await context.handlePageEvent(4, {
    type: "console",
    payload: { level: "log", message: "This should be cleared" }
  });
  await context.onCommitted({ tabId: 4, frameId: 0, url: "https://example.test/after-reload" });

  const data = plain(session["tabdata:4"]);
  assert.equal(data.logs.length, 1);
  assert.match(data.logs[0].message, /Navigated to/);
});

test("Enabling a site registers persistent document-start bridge and content scripts", async () => {
  const harness = createHarness();
  const { context, registeredScripts, executedScripts, messages } = harness;
  const result = await context.enableSite(4, "https://example.test/*");

  assert.equal(result.ok, true);
  assert.equal(registeredScripts.size, 2);
  const scripts = [...registeredScripts.values()];
  assert.ok(scripts.every((script) => script.runAt === "document_start"));
  assert.ok(scripts.every((script) => script.persistAcrossSessions === true));
  assert.equal(scripts.find((script) => script.world === "MAIN")?.js[0], "content/bridge.js");
  assert.equal(scripts.find((script) => script.world === "ISOLATED")?.js[0], "content/content.js");
  assert.equal(executedScripts.length, 2);
  assert.ok(messages.some((item) => item.message.type === "INSPECTOR_CAPTURE" && item.message.enabled));
});

test("Direct page snapshots redact secret query values before returning to the workbench", async () => {
  const harness = createHarness();
  const result = await harness.context.sendPageCommand(4, "GET_PAGE_INFO");
  const snapshot = plain(result.result);
  const serialized = JSON.stringify(snapshot);

  assert.doesNotMatch(serialized, /secret-value|another-secret|hidden/);
  assert.match(snapshot.url, /chapter=4/);
  assert.match(snapshot.url, /access_token=%5Bredacted%5D/);
  assert.equal(snapshot.forms[0].fields[0].name, "[redacted]");
});


test("Full Network Capture stores raw credentials, cookies, request payloads and response bodies", async () => {
  const harness = createHarness();
  const { context, session, networkBodies, chrome } = harness;

  const started = await context.startDebuggerCapture(4);
  assert.equal(started.ok, true);
  assert.ok(chrome.debugger.commands.some((entry) => entry.method === "Network.enable"));
  assert.ok(chrome.debugger.commands.some((entry) => entry.method === "Network.configureDurableMessages"));

  const source = { tabId: 4 };
  await context.handleDebuggerEvent(source, "Network.requestWillBeSent", {
    requestId: "request-1",
    wallTime: 1000,
    timestamp: 1,
    type: "XHR",
    request: {
      url: "https://example.test/api?access_token=query-secret",
      method: "POST",
      headers: { Authorization: "Bearer request-secret", Cookie: "sid=cookie-secret" },
      postData: "{\"input\":\"request-body-secret\"}",
      postDataEntries: [{ bytes: "YmluYXJ5LXVwbG9hZC1ieXRlcw==" }]
    }
  });
  await context.handleDebuggerEvent(source, "Network.requestWillBeSentExtraInfo", {
    requestId: "request-1",
    headers: { Authorization: "Bearer extra-secret", Cookie: "sid=extra-cookie-secret" },
    associatedCookies: [{ cookie: { name: "sid", value: "associated-cookie-secret" } }]
  });
  await context.handleDebuggerEvent(source, "Network.responseReceived", {
    requestId: "request-1",
    type: "XHR",
    response: {
      status: 200,
      statusText: "OK",
      mimeType: "application/json",
      protocol: "h2",
      headers: { "content-type": "application/json" }
    }
  });
  await context.handleDebuggerEvent(source, "Network.responseReceivedExtraInfo", {
    requestId: "request-1",
    statusCode: 200,
    headers: { "set-cookie": "sid=response-cookie-secret; HttpOnly" },
    headersText: "HTTP/2 200\r\nset-cookie: sid=response-cookie-secret; HttpOnly\r\n"
  });
  await context.handleDebuggerEvent(source, "Network.loadingFinished", {
    requestId: "request-1",
    timestamp: 1.25,
    encodedDataLength: 90
  });
  await new Promise((resolve) => setTimeout(resolve, 0));

  const data = plain(session["tabdata:4"]);
  const request = data.network.find((entry) => entry.protocolRequestId === "request-1");
  assert.ok(request);
  assert.match(request.url, /query-secret/);
  assert.match(request.requestHeaders.Authorization, /request-secret|extra-secret/);
  assert.match(request.requestHeaders.Cookie, /cookie-secret/);
  assert.match(request.responseHeaders["set-cookie"], /response-cookie-secret/);
  assert.equal(request.responseBodyCaptured, true);
  assert.ok(data.browserCookies.some((cookie) => cookie.httpOnly && cookie.value === "http-only-secret"));

  const storedBody = networkBodies.get(`4:${request.id}`);
  assert.match(storedBody.requestBody, /request-body-secret/);
  assert.equal(storedBody.requestPostDataEntries[0].bytes, "YmluYXJ5LXVwbG9hZC1ieXRlcw==");
  assert.match(storedBody.responseBody, /body-secret/);
});

test("Stopping Full Network Capture detaches CDP but leaves captured tab records intact", async () => {
  const harness = createHarness();
  const { context, session, chrome } = harness;
  await context.startDebuggerCapture(4);
  await context.handleDebuggerEvent({ tabId: 4 }, "Network.requestWillBeSent", {
    requestId: "kept-request",
    request: { url: "https://example.test/kept", method: "GET", headers: {} }
  });
  const before = plain(session["tabdata:4"]).network.length;
  const stopped = await context.stopDebuggerCapture(4);
  assert.equal(stopped.ok, true);
  assert.equal(chrome.debugger.attached.has(4), false);
  assert.equal(plain(session["tabdata:4"]).network.length, before);
});


test("Preserve Log keeps captured response bodies in IndexedDB across full reloads", async () => {
  const harness = createHarness();
  const { context, session, networkBodies } = harness;
  const started = await context.startDebuggerCapture(4);
  assert.equal(started.ok, true);

  await context.handleDebuggerEvent({ tabId: 4 }, "Network.requestWillBeSent", {
    requestId: "persist-body",
    wallTime: 1000,
    timestamp: 1,
    request: { url: "https://example.test/api", method: "GET", headers: {} }
  });
  await context.handleDebuggerEvent({ tabId: 4 }, "Network.loadingFinished", {
    requestId: "persist-body",
    timestamp: 1.1,
    encodedDataLength: 22
  });
  await new Promise((resolve) => setTimeout(resolve, 0));

  const beforeReload = plain(session["tabdata:4"]);
  const request = beforeReload.network.find((entry) => entry.protocolRequestId === "persist-body");
  assert.ok(request);
  assert.match(networkBodies.get(`4:${request.id}`).responseBody, /body-secret/);

  await context.onCommitted({ tabId: 4, frameId: 0, url: "https://example.test/after-reload" });
  assert.match(networkBodies.get(`4:${request.id}`).responseBody, /body-secret/);
  assert.ok(plain(session["tabdata:4"]).network.some((entry) => entry.id === request.id));
});

test("Full Network Capture retains WebSocket handshake and message frames", async () => {
  const harness = createHarness();
  const { context, session, networkBodies } = harness;
  await context.startDebuggerCapture(4);

  await context.handleDebuggerEvent({ tabId: 4 }, "Network.webSocketCreated", {
    requestId: "socket-1",
    url: "wss://example.test/live"
  });
  await context.handleDebuggerEvent({ tabId: 4 }, "Network.webSocketWillSendHandshakeRequest", {
    requestId: "socket-1",
    request: { headers: { Cookie: "sid=websocket-cookie" } },
    timestamp: 1
  });
  await context.handleDebuggerEvent({ tabId: 4 }, "Network.webSocketHandshakeResponseReceived", {
    requestId: "socket-1",
    response: { status: 101, headers: { Upgrade: "websocket" } },
    timestamp: 1.1
  });
  await context.handleDebuggerEvent({ tabId: 4 }, "Network.webSocketFrameReceived", {
    requestId: "socket-1",
    response: { opcode: 1, payloadData: "server message" }
  });
  await context.handleDebuggerEvent({ tabId: 4 }, "Network.webSocketFrameSent", {
    requestId: "socket-1",
    response: { opcode: 1, payloadData: "client message" }
  });

  const request = plain(session["tabdata:4"]).network.find((entry) => entry.protocolRequestId === "socket-1");
  assert.equal(request.type, "WebSocket");
  assert.equal(request.statusCode, 101);
  assert.equal(request.requestHeaders.Cookie, "sid=websocket-cookie");
  const stored = networkBodies.get(`4:${request.id}`);
  assert.deepEqual(stored.webSocketFrames.map((frame) => [frame.direction, frame.payloadData]), [
    ["received", "server message"],
    ["sent", "client message"]
  ]);
});


function dispatch(harness, message, sender = {}) {
  return new Promise((resolve) => {
    const [listener] = [...harness.events.message.listeners];
    listener(message, sender, resolve);
  });
}

const EXTENSION_SENDER = { url: "chrome-extension://test-id/app.html?embedded=1", tab: { id: 4 } };

async function seedConsoleAndNetwork(harness) {
  const { context, chrome } = harness;
  await context.handlePageEvent(4, { type: "console", payload: { level: "error", message: "Console entry" } });
  await context.startDebuggerCapture(4);
  const source = { tabId: 4 };
  for (const id of ["done-1", "pending-2"]) {
    await context.handleDebuggerEvent(source, "Network.requestWillBeSent", {
      requestId: id, wallTime: 1000, timestamp: 1, type: "XHR", request: { url: `https://example.test/${id}`, method: "GET", headers: {} }
    });
  }
  await context.handleDebuggerEvent(source, "Network.responseReceived", { requestId: "done-1", type: "XHR", response: { status: 200, statusText: "OK", mimeType: "text/plain", headers: {} } });
  await context.handleDebuggerEvent(source, "Network.loadingFinished", { requestId: "done-1", timestamp: 1.2, encodedDataLength: 10 });
  await new Promise((resolve) => setTimeout(resolve, 0));
  return chrome;
}

test("CLEAR_CONSOLE removes only console entries and leaves network records alone", async () => {
  const harness = createHarness();
  await seedConsoleAndNetwork(harness);
  const before = plain(harness.session["tabdata:4"]);
  assert.ok(before.logs.length > 0 && before.network.length === 2);

  const response = await dispatch(harness, { type: "CLEAR_CONSOLE", tabId: 4 }, EXTENSION_SENDER);
  assert.equal(response.ok, true);
  const after = plain(harness.session["tabdata:4"]);
  assert.equal(after.logs.length, 0);
  assert.equal(after.network.length, before.network.length);
});

test("CLEAR_NETWORK drops finished requests and bodies but keeps console logs and in-flight requests", async () => {
  const harness = createHarness();
  await seedConsoleAndNetwork(harness);
  const logsBefore = plain(harness.session["tabdata:4"]).logs.length;
  assert.ok(harness.networkBodies.size > 0);

  const response = await dispatch(harness, { type: "CLEAR_NETWORK", tabId: 4 }, EXTENSION_SENDER);
  assert.equal(response.ok, true);
  const after = plain(harness.session["tabdata:4"]);
  assert.equal(after.logs.length, logsBefore);
  assert.deepEqual(after.network.map((entry) => entry.protocolRequestId), ["pending-2"]);
  assert.equal(harness.networkBodies.size, 0);
});

test("CLEAR_ELEMENT forgets the selection without touching logs or network", async () => {
  const harness = createHarness();
  await seedConsoleAndNetwork(harness);
  await harness.context.handlePageEvent(4, { type: "element_selected", payload: { tagName: "div", selector: "#a" } });
  assert.equal(plain(harness.session["tabdata:4"]).selectedElement.tagName, "div");

  await dispatch(harness, { type: "CLEAR_ELEMENT", tabId: 4 }, EXTENSION_SENDER);
  const after = plain(harness.session["tabdata:4"]);
  assert.equal(after.selectedElement, null);
  assert.ok(after.logs.length > 0 && after.network.length === 2);
});

test("CLEAR_TAB_DATA remains the explicit wipe-everything command", async () => {
  const harness = createHarness();
  await seedConsoleAndNetwork(harness);
  await dispatch(harness, { type: "CLEAR_TAB_DATA", tabId: 4 }, EXTENSION_SENDER);
  const after = plain(harness.session["tabdata:4"]);
  assert.equal(after.logs.length, 0);
  assert.equal(after.network.length, 0);
});

test("EVAL_IN_PAGE runs in the page's main world and records the input and result in the console", async () => {
  const harness = createHarness();
  let injected = null;
  harness.chrome.scripting.executeScript = async (args) => { injected = args; return [{ result: { ok: true, type: "number", text: "42" } }]; };

  const response = await dispatch(harness, { type: "EVAL_IN_PAGE", tabId: 4, expression: "6 * 7" }, EXTENSION_SENDER);
  assert.equal(response.ok, true);
  assert.equal(response.outcome.text, "42");
  assert.equal(injected.world, "MAIN");
  assert.deepEqual(plain(injected.args), ["6 * 7"]);
  const logs = plain(harness.session["tabdata:4"]).logs;
  assert.ok(logs.some((entry) => entry.level === "input" && entry.message === "6 * 7"));
  assert.ok(logs.some((entry) => entry.level === "result" && entry.message === "42"));
});

test("EVAL_IN_PAGE falls back to the debugger when the page CSP blocks eval", async () => {
  const harness = createHarness();
  harness.chrome.scripting.executeScript = async () => [{ result: { ok: false, csp: true, text: "EvalError: unsafe-eval" } }];
  const original = harness.chrome.debugger.sendCommand.bind(harness.chrome.debugger);
  harness.chrome.debugger.sendCommand = async (target, method, params) => (method === "Runtime.evaluate"
    ? { result: { type: "number", value: 7 } }
    : original(target, method, params));

  const response = await dispatch(harness, { type: "EVAL_IN_PAGE", tabId: 4, expression: "3 + 4" }, EXTENSION_SENDER);
  assert.equal(response.outcome.ok, true);
  assert.equal(response.outcome.text, "7");
  assert.equal(harness.chrome.debugger.attached.has(4), false, "a temporary attach must be released");
});

test("EVAL_IN_PAGE and FETCH_RESOURCE_TEXT refuse callers that are not the inspector UI", async () => {
  const harness = createHarness();
  const pageSender = { url: "https://example.test/chapter", tab: { id: 4 } };

  const evalResponse = await dispatch(harness, { type: "EVAL_IN_PAGE", tabId: 4, expression: "1" }, pageSender);
  const fetchResponse = await dispatch(harness, { type: "FETCH_RESOURCE_TEXT", url: "https://example.test/a.js" }, pageSender);
  assert.equal(evalResponse.ok, false);
  assert.equal(fetchResponse.ok, false);
  assert.equal(harness.executedScripts.length, 0);

  const ok = await dispatch(harness, { type: "FETCH_RESOURCE_TEXT", url: "https://example.test/a.js" }, EXTENSION_SENDER);
  assert.equal(ok.ok, true);
  assert.match(ok.text, /source of https:\/\/example\.test\/a\.js/);
  const blocked = await dispatch(harness, { type: "FETCH_RESOURCE_TEXT", url: "file:///etc/passwd" }, EXTENSION_SENDER);
  assert.equal(blocked.ok, false);
});

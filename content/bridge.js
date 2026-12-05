(() => {
  const installedKey = "__neyyInspectorBridgeInstalled__";
  const existing = window[installedKey];
  if (existing) {
    if (typeof existing === "object") existing.active = true;
    return;
  }

  const bridgeState = { active: true };

  try {
    Object.defineProperty(window, installedKey, { value: bridgeState, configurable: false });
  } catch {
    return;
  }

  const eventName = "__NEYY_INSPECTOR_PAGE_EVENT__";
  window.addEventListener("__NEYY_INSPECTOR_CAPTURE_STOP__", () => { bridgeState.active = false; });
  window.addEventListener("__NEYY_INSPECTOR_CAPTURE_RESUME__", () => { bridgeState.active = true; });
  const limit = 12000;

  function safeString(value, depth = 0, seen = new WeakSet()) {
    if (value === null) return "null";
    if (value === undefined) return "undefined";
    if (typeof value === "string") return value.length > limit ? `${value.slice(0, limit)}…` : value;
    if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") return String(value);
    if (typeof value === "symbol") return value.toString();
    if (typeof value === "function") return `[Function ${value.name || "anonymous"}]`;
    if (value instanceof Error) {
      return JSON.stringify({ name: value.name, message: value.message, stack: value.stack });
    }
    if (depth > 3) return `[${Object.prototype.toString.call(value)}]`;
    if (typeof value === "object") {
      if (seen.has(value)) return "[Circular]";
      seen.add(value);
      let result;
      try {
        if (Array.isArray(value)) {
          result = `[${value.slice(0, 80).map((item) => safeString(item, depth + 1, seen)).join(", ")}]`;
        } else {
          const entries = Object.entries(value).slice(0, 80).map(([key, item]) => `${key}: ${safeString(item, depth + 1, seen)}`);
          result = `{${entries.join(", ")}}`;
        }
      } catch {
        result = `[${Object.prototype.toString.call(value)}]`;
      }
      seen.delete(value);
      return result.length > limit ? `${result.slice(0, limit)}…` : result;
    }
    return String(value);
  }

  function emit(level, args, extra = {}) {
    if (!bridgeState.active) return;
    const message = args.map((value) => safeString(value)).join(" ");
    try {
      window.dispatchEvent(new CustomEvent(eventName, {
        detail: {
          type: "console",
          payload: {
            level,
            message: message.length > limit ? `${message.slice(0, limit)}…` : message,
            ...extra
          }
        }
      }));
    } catch {
      // Logging must never interfere with the page's own console calls.
    }
  }

  for (const level of ["log", "info", "warn", "error", "debug", "trace"]) {
    try {
      const original = console[level];
      if (typeof original !== "function") continue;
      console[level] = function (...args) {
        emit(level, args);
        return Reflect.apply(original, this, args);
      };
    } catch {
      // Some pages lock console methods. Those methods remain untouched.
    }
  }

  window.addEventListener("error", (event) => {
    emit("error", [event.message || "Script error"], {
      sourceUrl: event.filename || location.href,
      line: event.lineno || null,
      column: event.colno || null,
      stack: event.error?.stack || ""
    });
  }, true);

  window.addEventListener("unhandledrejection", (event) => {
    emit("error", ["Unhandled promise rejection", event.reason], {
      sourceUrl: location.href,
      stack: event.reason?.stack || ""
    });
  });
})();

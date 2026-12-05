export const LIMITS = Object.freeze({
  consoleEntries: 300,
  networkEntries: 180,
  headerCount: 20,
  headerValueLength: 300,
  textLength: 5000,
  sourceUrlLength: 1800,
  storageItems: 150,
  storageValueLength: 4000,
  noteLength: 12000,
  workspaceTabs: 40
});

const SECRET_QUERY_KEYS = /(?:token|secret|password|passwd|authorization|api.?key|cookie|session|jwt|csrf|signature|credential|assertion|(^|[_-])sig($|[_-]))/i;

export function truncate(value, maximum = LIMITS.textLength) {
  const text = String(value ?? "");
  return text.length > maximum ? `${text.slice(0, maximum)}… [truncated]` : text;
}

export function sanitizeUrl(input) {
  try {
    const url = new URL(String(input));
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


export function capEntries(entries, maximum) {
  return Array.isArray(entries) ? entries.slice(-maximum) : [];
}

export function formatDuration(milliseconds) {
  const value = Number(milliseconds);
  if (!Number.isFinite(value) || value < 0) return "-";
  if (value < 1000) return `${Math.round(value)} ms`;
  return `${(value / 1000).toFixed(2)} s`;
}

export function formatBytes(bytes) {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value < 0) return "-";
  if (value < 1024) return `${Math.round(value)} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / (1024 * 1024)).toFixed(2)} MB`;
}

export function hostMatchPattern(urlString) {
  const url = new URL(urlString);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new TypeError("Only HTTP and HTTPS pages can be connected.");
  }
  return `${url.protocol}//${url.hostname}/*`;
}

export function safeJson(value, maximum = LIMITS.textLength) {
  let encoded;
  try {
    encoded = JSON.stringify(value, (_key, child) => {
      if (typeof child === "bigint") return `${child}n`;
      if (child instanceof Error) {
        return { name: child.name, message: child.message, stack: child.stack };
      }
      if (typeof child === "function") return `[Function ${child.name || "anonymous"}]`;
      return child;
    });
  } catch (error) {
    encoded = `[Unserializable: ${error?.message ?? "unknown error"}]`;
  }
  return truncate(encoded ?? String(value), maximum);
}

export function makeRequestId(tabId, requestId) {
  return `${Number(tabId)}:${String(requestId)}`;
}

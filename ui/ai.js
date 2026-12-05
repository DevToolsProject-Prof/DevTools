import { sanitizeUrl } from "../lib/core.mjs";
import { ctx } from "./ctx.js";
import { h, icon, iconButton, emptyState, copyText, toast } from "./kit.js";

const messages = [];
let busy = false;
let includeContext = true;

function buildInspectorContext() {
  const data = ctx.state.data || {};
  const page = data.pageInfo || null;
  const selected = ctx.state.selected || null;
  const logs = (data.logs || []).slice(-30).map((entry) => ({
    level: entry.level,
    source: entry.source,
    message: String(entry.message || "").slice(0, 400)
  }));
  const network = (data.network || []).slice(-35).map((item) => ({
    method: item.method,
    url: sanitizeUrl(item.url || ""),
    status: item.statusCode,
    type: item.type,
    mimeType: item.mimeType,
    durationMs: item.duration != null ? Math.round(item.duration) : null,
    error: item.error || undefined
  }));
  const storage = ctx.state.pageStorage
    ? {
        localKeys: (ctx.state.pageStorage.localStorage?.items || []).slice(0, 40).map((x) => x.key),
        sessionKeys: (ctx.state.pageStorage.sessionStorage?.items || []).slice(0, 40).map((x) => x.key),
        cookies: (ctx.state.pageStorage.cookies || []).slice(0, 40).map((x) => x.key)
      }
    : null;

  return {
    tab: ctx.state.tab ? { title: ctx.state.tab.title, url: sanitizeUrl(ctx.state.tab.url || "") } : null,
    counts: {
      logs: (data.logs || []).length,
      network: (data.network || []).length
    },
    logs,
    network,
    selectedElement: selected
      ? {
          tagName: selected.tagName,
          selector: selected.selector,
          text: String(selected.text || "").slice(0, 400),
          attributes: (selected.attributes || []).slice(0, 20)
        }
      : null,
    page: page
      ? {
          title: page.title,
          url: sanitizeUrl(page.url || ""),
          headings: (page.headings || []).slice(0, 20),
          forms: (page.forms || []).slice(0, 10),
          security: page.security || null,
          vitals: page.vitals || null
        }
      : null,
    storage
  };
}

async function askAi(promptText) {
  const text = String(promptText || "").trim();
  if (!text || busy) return;

  messages.push({ id: crypto.randomUUID(), role: "user", text });
  busy = true;
  ctx.renderTools();
  ctx.renderView({ stick: true });

  try {
    const history = messages
      .slice(0, -1)
      .slice(-10)
      .map((item) => ({ role: item.role === "user" ? "user" : "model", text: item.text }));

    const response = await fetch("/api/ai/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        prompt: text,
        history,
        context: includeContext ? buildInspectorContext() : {}
      })
    });
    const payload = await response.json();
    if (!response.ok || !payload.ok) {
      throw new Error(payload.error || `Request failed (${response.status})`);
    }
    messages.push({
      id: crypto.randomUUID(),
      role: "assistant",
      text: payload.text || "(Empty response)"
    });
  } catch (error) {
    messages.push({
      id: crypto.randomUUID(),
      role: "error",
      text: error.message
    });
    toast(error.message, true);
  } finally {
    busy = false;
    ctx.renderTools();
    ctx.renderView({ stick: true });
  }
}

export default {
  id: "ai",
  label: "AI",
  icon: "scan",
  tail: true,

  signature() {
    return `${messages.length}:${busy ? 1 : 0}:${includeContext ? 1 : 0}`;
  },

  toolsSignature() {
    return `${messages.length}:${busy ? 1 : 0}:${includeContext ? 1 : 0}`;
  },

  tools(root) {
    root.append(
      h("div", { class: "grow title" }, "Aether AI"),
      h("button", {
        type: "button",
        class: `chip${includeContext ? " is-active" : ""}`,
        "aria-pressed": String(includeContext),
        onClick: () => {
          includeContext = !includeContext;
          ctx.renderTools();
          toast(includeContext ? "Live page context attached" : "Live page context off");
        }
      }, "Context"),
      h("button", {
        type: "button",
        class: "btn primary sm",
        disabled: busy,
        onClick: () => askAi("Analisa data halaman, Console, dan Network saat ini. Mana Jackpot / temuan paling penting yang perlu kuperhatikan?")
      }, icon("scan", "sm"), "Scan Jackpot"),
      iconButton({
        name: "trash",
        label: "Clear AI chat",
        cls: "danger",
        onClick: () => {
          messages.length = 0;
          ctx.renderTools();
          ctx.renderView();
          toast("AI chat cleared");
        }
      })
    );
  },

  view(root) {
    if (!messages.length) {
      root.append(
        emptyState({
          iconName: "scan",
          title: "Aether AI",
          text: "Siap bantu analisa Console, Network, Elements, dan menemukan Jackpot dari data halaman yang sedang aktif."
        })
      );
      return;
    }

    const fragment = document.createDocumentFragment();
    for (const entry of messages) {
      const cls = entry.role === "user"
        ? "log log-input"
        : entry.role === "error"
          ? "log log-error"
          : "log log-info";
      const glyph = entry.role === "user" ? "chevron" : entry.role === "error" ? "x-circle" : "scan";
      const row = h("article", { class: cls });
      row.append(h("div", { class: "g" }, icon(glyph)));
      row.append(h("div", { class: "log-msg" }, entry.text));
      const meta = h("div", { class: "log-meta" },
        h("span", {}, entry.role === "user" ? "You" : entry.role === "error" ? "Error" : "Aether AI"),
        h("span", { class: "acts" },
          iconButton({
            name: "copy",
            label: "Copy message",
            cls: "ibtn ghost sm",
            onClick: () => copyText(entry.text, "Message copied")
          })
        )
      );
      row.append(meta);
      fragment.append(row);
    }

    if (busy) {
      const pending = h("article", { class: "log log-result" },
        h("div", { class: "g" }, icon("scan")),
        h("div", { class: "log-msg" }, "Thinking…")
      );
      fragment.append(pending);
    }
    root.append(fragment);
  },

  dock(root) {
    const area = h("textarea", {
      rows: "1",
      placeholder: "Tanya Aether AI atau cari Jackpot di halaman ini…",
      "aria-label": "Ask Aether AI",
      enterkeyhint: "send",
      disabled: busy
    });
    const autosize = () => {
      area.style.height = "auto";
      area.style.height = `${Math.min(118, area.scrollHeight)}px`;
    };
    const submit = () => {
      const value = area.value.trim();
      if (!value || busy) return;
      area.value = "";
      autosize();
      void askAi(value);
    };
    area.addEventListener("input", autosize);
    area.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        submit();
      }
    });
    root.append(
      h("form", { class: "repl", onSubmit: (event) => { event.preventDefault(); submit(); } },
        h("span", { class: "prompt", "aria-hidden": "true" }, "✦"),
        area,
        iconButton({ name: "arrow-right", label: "Send", cls: "run", onClick: submit })
      )
    );
    return true;
  }
};

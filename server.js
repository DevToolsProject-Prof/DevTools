import express from "express";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { GoogleGenAI, ThinkingLevel } from "@google/genai";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const port = Number(process.env.PORT) || 3000;

app.use(express.json({ limit: "2mb" }));
app.use(express.text({ type: ["text/*", "application/x-www-form-urlencoded"], limit: "2mb" }));

let geminiClient = null;
function getGeminiClient() {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;
  if (!geminiClient) {
    geminiClient = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { "User-Agent": "aistudio-build" } }
    });
  }
  return geminiClient;
}

function isBlockedHostname(hostname) {
  const host = String(hostname || "").toLowerCase();
  if (!host) return true;
  if (host === "localhost" || host === "::1" || host.endsWith(".local")) return true;
  if (/^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host)) return true;
  if (/^169\.254\./.test(host) || /^0\./.test(host)) return true;
  const match172 = host.match(/^172\.(\d+)\./);
  if (match172 && Number(match172[1]) >= 16 && Number(match172[1]) <= 31) return true;
  return false;
}

const AI_SYSTEM_INSTRUCTION = [
  "You are Aether AI inside NEYY Inspector 1.5.0, a sharp DevTools and web inspection analyst.",
  "You receive live snapshot context from the inspected page: Console logs/errors, Network requests (method, URL, status, type, headers, payloads), selected DOM element, Storage keys, and Page/Security metadata.",
  "Primary goal: help the user debug, inspect, and immediately identify any 'Jackpot' — the highest-value finding in the current page or captured traffic (such as key API endpoints, auth/session signals, high-value JSON data, critical errors/root causes, security gaps, or the exact element/resource the user is looking for).",
  "When analyzing, call out the Jackpot clearly if one is present, cite exact URLs/statuses/keys/selectors from the provided context, and never invent data not present in the context.",
  "Respond concisely in the same language as the user (Indonesian or English)."
].join(" ");

app.post("/api/ai/chat", async (req, res) => {
  const prompt = String(req.body?.prompt || "").trim();
  if (!prompt) {
    return res.status(400).json({ ok: false, error: "Enter a prompt first." });
  }
  if (prompt.length > 12000) {
    return res.status(400).json({ ok: false, error: "Prompt is too long." });
  }

  const ai = getGeminiClient();
  if (!ai) {
    return res.status(503).json({
      ok: false,
      error: "GEMINI_API_KEY is not configured. Add your key in Settings > Secrets."
    });
  }

  const context = req.body?.context && typeof req.body.context === "object" ? req.body.context : {};
  const history = Array.isArray(req.body?.history) ? req.body.history.slice(-10) : [];

  const contents = [];
  for (const turn of history) {
    if (!turn || (turn.role !== "user" && turn.role !== "model")) continue;
    const text = String(turn.text || "").trim();
    if (text) contents.push({ role: turn.role, parts: [{ text: text.slice(0, 6000) }] });
  }

  const contextBlock = JSON.stringify(context).slice(0, 24000);
  const userText = `Inspected Page Context:\n${contextBlock}\n\nUser Request:\n${prompt}`;
  contents.push({ role: "user", parts: [{ text: userText }] });

  try {
    const response = await ai.models.generateContent({
      model: "gemini-4-hydrogen",
      contents,
      config: {
        systemInstruction: AI_SYSTEM_INSTRUCTION,
        thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM }
      }
    });
    return res.json({ ok: true, text: response.text || "" });
  } catch (error) {
    const status = Number(error?.status) || 502;
    return res.status(status >= 400 && status < 600 ? status : 502).json({
      ok: false,
      error: error?.message || "Gemini request failed."
    });
  }
});

// Demo API endpoints for testing Network capture, Console REPL fetches, and cookies in the sandbox
app.get("/api/demo", (_req, res) => {
  res.setHeader("Set-Cookie", "neyy_demo_cookie=active; Path=/; SameSite=Lax");
  res.json({
    ok: true,
    service: "neyy-inspector-sandbox",
    timestamp: new Date().toISOString(),
    items: [
      { id: 1, title: "Inspect Network Headers & Payloads", status: "ready" },
      { id: 2, title: "Evaluate JS Expressions in Console", status: "ready" },
      { id: 3, title: "Pick & Edit Live DOM Elements", status: "ready" }
    ]
  });
});

app.post("/api/echo", (req, res) => {
  res.json({
    ok: true,
    method: req.method,
    received: req.body ?? null,
    contentType: req.headers["content-type"] || "",
    at: new Date().toISOString()
  });
});

app.get("/api/error-demo", (_req, res) => {
  res.status(500).json({
    ok: false,
    error: "Simulated 500 Internal Server Error for DevTools inspection"
  });
});

app.get("/api/fetch-resource", async (req, res) => {
  const target = String(req.query.url || "");
  if (!/^https?:\/\//i.test(target)) {
    return res.status(400).json({ ok: false, error: "Only HTTP and HTTPS resources can be loaded." });
  }
  try {
    const parsed = new URL(target);
    if (isBlockedHostname(parsed.hostname)) {
      return res.status(403).json({ ok: false, error: "Blocked private or local host access." });
    }
    const response = await fetch(target, { signal: AbortSignal.timeout(8000) });
    const text = await response.text();
    const limit = 400000;
    return res.json({
      ok: true,
      status: response.status,
      contentType: response.headers.get("content-type") || "",
      size: text.length,
      truncated: text.length > limit,
      text: text.slice(0, limit)
    });
  } catch (error) {
    return res.status(502).json({ ok: false, error: error?.message || "Failed to load remote resource." });
  }
});

app.get("/api/download-zip", (_req, res) => {
  const zipPath = path.join(__dirname, "NEYY-Aether-Inspector-v1_5_0.zip");
  if (!fs.existsSync(zipPath)) {
    return res.status(404).json({ ok: false, error: "ZIP archive not found." });
  }
  return res.download(zipPath, "NEYY-Aether-Inspector-v1_5_0.zip");
});

app.use(
  express.static(__dirname, {
    index: "index.html",
    extensions: ["html"],
    dotfiles: "ignore"
  })
);

app.listen(port, "0.0.0.0", () => {
  console.log(`Aether | NEYY Inspector running at http://0.0.0.0:${port}`);
});

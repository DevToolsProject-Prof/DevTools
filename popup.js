const $ = (selector) => document.querySelector(selector);

let activeTab = null;
let currentPattern = null;

function patternFor(url) {
  const parsed = new URL(url);
  if (!new Set(["http:", "https:"]).has(parsed.protocol)) {
    throw new Error("This page does not allow browser instrumentation. Open a regular HTTP or HTTPS website.");
  }
  return `${parsed.protocol}//${parsed.hostname}/*`;
}

async function message(payload) {
  const response = await chrome.runtime.sendMessage(payload);
  if (!response?.ok) throw new Error(response?.error || "The extension could not complete that action.");
  return response;
}

function setStatus(text, isError = false) {
  const node = $("#status-message");
  node.textContent = text;
  node.dataset.state = isError ? "error" : "normal";
}

async function load() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  activeTab = tab;
  $("#page-title").textContent = tab?.title || "Untitled page";
  $("#page-url").textContent = tab?.url || "No page URL available";

  try {
    currentPattern = patternFor(tab.url);
  } catch (error) {
    currentPattern = null;
    $("#enable-site").disabled = true;
    $("#open-inspector").disabled = true;
    setStatus(error.message, true);
  }

  const settingsResponse = await message({ type: "GET_SETTINGS" });
  $("#preserve-log").checked = settingsResponse.settings.preserveLog;

  if (currentPattern) {
    const status = await message({ type: "GET_SITE_STATUS", tabId: tab.id });
    const hasPermission = status.hostPermission;
    const isEnabled = status.enabled && hasPermission;
    $("#enable-site").textContent = isEnabled ? "Reconnect page tools" : "Enable on this site";
    $("#disable-site").hidden = !isEnabled;
    $("#open-inspector").disabled = !isEnabled;
    const captureActive = Boolean(status.debuggerCapture?.active);
    $("#network-capture").checked = captureActive;
    $("#network-capture").disabled = !isEnabled;
    $("#permission-state").textContent = hasPermission ? "Site access granted for this domain." : "Access is requested only when you enable this site.";
    setStatus(isEnabled ? "The floating inspector is attached to this page. Tap its bubble to open the workbench." : hasPermission ? "Site access is granted. Enable instrumentation to add the floating inspector." : "Enable this site to add the floating inspector and connect page capture.");
  }
}

$("#enable-site").addEventListener("click", async () => {
  if (!activeTab || !currentPattern) return;
  const button = $("#enable-site");
  button.disabled = true;
  try {
    const granted = await chrome.permissions.request({ origins: [currentPattern] });
    if (!granted) throw new Error("Permission was not granted. No page scripts were injected.");
    await message({ type: "ENABLE_SITE", tabId: activeTab.id, originPattern: currentPattern });
    setStatus("Enabled. The NEYY Inspector bubble is now attached to this page.");
    button.textContent = "Reconnect page tools";
    $("#open-inspector").disabled = false;
    $("#network-capture").disabled = false;
    $("#disable-site").hidden = false;
    $("#permission-state").textContent = "Site access granted for this domain.";
  } catch (error) {
    setStatus(error.message, true);
  } finally {
    button.disabled = false;
  }
});

$("#disable-site").addEventListener("click", async () => {
  if (!currentPattern) return;
  try {
    await message({ type: "DISABLE_SITE", originPattern: currentPattern, tabId: activeTab.id });
    await chrome.permissions.remove({ origins: [currentPattern] });
    $("#disable-site").hidden = true;
    $("#enable-site").textContent = "Enable on this site";
    setStatus("Site access removed. The extension will no longer reconnect on this domain.");
    $("#permission-state").textContent = "Site access is not granted.";
  } catch (error) {
    setStatus(error.message, true);
  }
});

$("#open-inspector").addEventListener("click", async () => {
  if (!activeTab || !activeTab.id) return;
  try {
    const response = await chrome.tabs.sendMessage(activeTab.id, { type: "OPEN_FLOATING_INSPECTOR" });
    if (!response?.ok) throw new Error(response?.error || "The floating inspector is not connected to this page.");
    setStatus("Floating inspector opened on the current page.");
    window.close();
  } catch (error) {
    setStatus(error.message, true);
  }
});

$("#preserve-log").addEventListener("change", async (event) => {
  try {
    await message({ type: "SET_SETTINGS", settings: { preserveLog: event.target.checked } });
  } catch (error) {
    setStatus(error.message, true);
  }
});

$("#network-capture").addEventListener("change", async (event) => {
  if (!activeTab?.id) return;
  const checkbox = event.target;
  try {
    if (checkbox.checked) {
      await message({ type: "START_DEBUGGER_CAPTURE", tabId: activeTab.id });
      setStatus("Full capture is active. Raw headers, cookies, request payloads and response bodies are stored locally for this tab.");
    } else {
      await message({ type: "STOP_DEBUGGER_CAPTURE", tabId: activeTab.id });
      setStatus("Full capture stopped. Existing tab records remain until you clear them or close the tab.");
    }
  } catch (error) {
    checkbox.checked = !checkbox.checked;
    setStatus(error.message, true);
  }
});

$("#clear-data").addEventListener("click", async () => {
  if (!activeTab) return;
  try {
    await message({ type: "CLEAR_TAB_DATA", tabId: activeTab.id });
    setStatus("Console, network log, captured bodies and the element selection were cleared for this tab.");
  } catch (error) {
    setStatus(error.message, true);
  }
});

load().catch((error) => setStatus(error.message, true));

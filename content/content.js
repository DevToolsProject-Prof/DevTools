(() => {
  if (window.__NEYY_INSPECTOR_CONTENT_INSTALLED__) return;
  Object.defineProperty(window, "__NEYY_INSPECTOR_CONTENT_INSTALLED__", { value: true });

  const eventName = "__NEYY_INSPECTOR_PAGE_EVENT__";
  const readerStyleId = "neyy-inspector-reader-style";
  const inspectorHostId = "neyy-inspector-overlay-host";
  const elementStyles = new Map();
  let inspector = null;
  let readerTarget = null;
  let selectedElementSelector = "";
  let captureEnabled = true;
  let floatingUi = null;
  let selfTabIdPromise = null;

  const vitals = { fcp: null, lcp: null, cls: 0 };

  function observeVitals() {
    const watch = (type, handle) => {
      try {
        new PerformanceObserver((list) => handle(list.getEntries())).observe({ type, buffered: true });
      } catch { /* This metric is not available in the current browser. */ }
    };
    watch("paint", (entries) => entries.forEach((entry) => { if (entry.name === "first-contentful-paint") vitals.fcp = entry.startTime; }));
    watch("largest-contentful-paint", (entries) => { const last = entries[entries.length - 1]; if (last) vitals.lcp = last.startTime; });
    watch("layout-shift", (entries) => entries.forEach((entry) => { if (!entry.hadRecentInput) vitals.cls += entry.value; }));
  }
  observeVitals();

  const sensitiveName = /(?:token|secret|password|passwd|authorization|auth|session|cookie|jwt|api.?key|csrf|signature|credential|assertion)/i;

  function sanitizeAttribute(name, value) {
    if (!["href", "src", "action", "formaction", "poster"].includes(name.toLowerCase())) return value;
    try {
      const url = new URL(value, location.href);
      url.username = "";
      url.password = "";
      for (const key of [...url.searchParams.keys()]) {
        if (sensitiveName.test(key)) url.searchParams.set(key, "[redacted]");
      }
      return url.href;
    } catch {
      return "";
    }
  }

  function sendPageEvent(type, payload = {}) {
    if (!captureEnabled) return;
    chrome.runtime.sendMessage({
      type: "PAGE_EVENT",
      event: { type, payload, frameUrl: location.href }
    }).catch(() => undefined);
  }

  function getSelfTabId() {
    if (!selfTabIdPromise) {
      selfTabIdPromise = chrome.runtime.sendMessage({ type: "GET_SELF_TAB_ID" })
        .then((response) => {
          if (!response?.ok || !Number.isInteger(response.tabId)) {
            throw new Error(response?.error || "Could not identify this browser tab.");
          }
          return response.tabId;
        })
        .catch((error) => {
          selfTabIdPromise = null;
          throw error;
        });
    }
    return selfTabIdPromise;
  }

  const RADIAL_ACTIONS = [
    { id: "inspector", label: "Inspector", module: "elements", icon: "inspect" },
    { id: "console", label: "Console", module: "console", icon: "console" },
    { id: "network", label: "Network", module: "network", icon: "network" },
    { id: "storage", label: "Storage", module: "storage", icon: "storage" },
    { id: "xray", label: "X-Ray", module: "elements", icon: "xray", quickAction: "inspect" }
  ];

  const SHEET_STEPS = [0.56, 0.78, 0.94];

  const ICONS = {
    minimize: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>',
    expand: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m7 11 5-5 5 5"/><path d="m7 18 5-5 5 5" opacity=".5"/></svg>',
    collapse: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m7 13 5 5 5-5"/><path d="m7 6 5 5 5-5" opacity=".5"/></svg>',
    inspect: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9V5a1 1 0 0 1 1-1h4M15 4h4a1 1 0 0 1 1 1v4M20 15v4a1 1 0 0 1-1 1h-4M9 20H5a1 1 0 0 1-1-1v-4"/><path d="m9 9 7 7m-6-7 1 5 2-2 2-2-5-1Z"/></svg>',
    console: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 7 5 5-5 5M13 17h6"/><path d="M3 3h18v18H3z" opacity=".34"/></svg>',
    network: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8h14m-4-4 4 4-4 4M20 16H6m4-4-4 4 4 4"/><path d="M3 3h18v18H3z" opacity=".24"/></svg>',
    storage: '<svg viewBox="0 0 24 24" aria-hidden="true"><ellipse cx="12" cy="5" rx="7.5" ry="3"/><path d="M4.5 5v6c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3V5M4.5 11v6c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3v-6"/><path d="M4.5 17c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3" opacity=".55"/></svg>',
    xray: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3 8 4.5v9L12 21l-8-4.5v-9L12 3Z"/><path d="m4 7.5 8 4.7 8-4.7M12 12.2V21M8 5.3l8 4.5M8 18.7l8-4.5"/><circle cx="12" cy="12" r="1.2"/></svg>'
  };

  const MODULE_TITLES = {
    elements: "Elements",
    console: "Console",
    network: "Network",
    storage: "Storage",
    sources: "Sources",
    performance: "Performance",
    security: "Security",
    intelligence: "Intelligence",
    reader: "Reader",
    workbench: "Workbench",
    ai: "Aether AI"
  };

  function extensionOrigin() {
    return new URL(chrome.runtime.getURL("/")).origin;
  }

  function sendFrameMessage(action, payload = {}) {
    if (!floatingUi?.frameReady || !floatingUi.frame.contentWindow) return;
    floatingUi.frame.contentWindow.postMessage({
      channel: "NEYY_INSPECTOR_PARENT",
      action,
      ...payload
    }, extensionOrigin());
  }

  function setHeaderModule(module) {
    if (!floatingUi || !MODULE_TITLES[module]) return;
    floatingUi.moduleTitle.textContent = MODULE_TITLES[module];
  }

  function viewportMetrics() {
    const visual = window.visualViewport;
    const height = Math.max(280, visual?.height || window.innerHeight);
    const keyboard = visual ? Math.max(0, Math.round(window.innerHeight - visual.height - visual.offsetTop)) : 0;
    return { height, keyboard };
  }

  function sheetBounds() {
    const { height } = viewportMetrics();
    const minimum = Math.min(220, height * 0.7);
    const maximum = Math.max(minimum, height * 0.94);
    return { minimum, maximum, height };
  }

  function updateSizeToggle() {
    if (!floatingUi) return;
    const { maximum } = sheetBounds();
    const atMax = floatingUi.sheetHeight >= maximum - 12;
    floatingUi.sizeToggle.innerHTML = atMax ? ICONS.collapse : ICONS.expand;
    floatingUi.sizeToggle.setAttribute("aria-label", atMax ? "Make the panel shorter" : "Make the panel taller");
    floatingUi.sizeToggle.title = atMax ? "Shorter" : "Taller";
  }

  function setSheetHeight(value) {
    if (!floatingUi) return 0;
    const { minimum, maximum, height } = sheetBounds();
    const next = Math.max(minimum, Math.min(maximum, Number(value) || height * SHEET_STEPS[0]));
    floatingUi.panel.style.setProperty("--sheet-height", `${Math.round(next)}px`);
    floatingUi.sheetHeight = next;
    floatingUi.grabZone.setAttribute("aria-valuemin", String(Math.round(minimum)));
    floatingUi.grabZone.setAttribute("aria-valuemax", String(Math.round(maximum)));
    floatingUi.grabZone.setAttribute("aria-valuenow", String(Math.round(next)));
    updateSizeToggle();
    return next;
  }

  function cycleSheetHeight() {
    if (!floatingUi) return;
    const { height } = sheetBounds();
    const current = floatingUi.sheetHeight;
    const next = SHEET_STEPS.find((step) => height * step > current + 24) ?? SHEET_STEPS[0];
    setSheetHeight(height * next);
  }

  function updateBadge() {
    if (!floatingUi) return;
    const count = floatingUi.errorCount;
    floatingUi.badge.hidden = count < 1;
    floatingUi.badge.textContent = count > 99 ? "99+" : String(count);
    floatingUi.bubble.setAttribute("aria-label", count
      ? `Aether DevTools, ${count} new console errors. Tap to open, hold for quick tools, drag to move.`
      : "Aether DevTools. Tap to open, hold for quick tools, drag to move.");
  }

  function bumpErrorBadge() {
    if (!floatingUi || floatingUi.isOpen) return;
    floatingUi.errorCount += 1;
    updateBadge();
  }

  function hideFloatingPanel() {
    if (!floatingUi || !floatingUi.isOpen) return;
    const ui = floatingUi;
    ui.isOpen = false;
    ui.panel.classList.remove("is-open");
    ui.panel.setAttribute("aria-hidden", "true");
    ui.bubble.setAttribute("aria-expanded", "false");
    const finish = () => {
      if (!ui.isOpen) {
        ui.panel.hidden = true;
        ui.bubble.hidden = false;
        ui.bubble.focus({ preventScroll: true });
      }
    };
    ui.panel.addEventListener("transitionend", (event) => {
      if (event.target === ui.panel && event.propertyName === "transform") finish();
    }, { once: true });
    window.setTimeout(finish, 410);
  }

  async function showFloatingPanel(module = "", quickAction = "") {
    if (!captureEnabled) throw new Error("Enable NEYY Inspector on this site first.");
    if (!floatingUi) mountFloatingInspector();
    if (!floatingUi) throw new Error("The floating inspector could not attach to this page.");

    const ui = floatingUi;
    const tabId = await getSelfTabId();
    const validModule = MODULE_TITLES[module]
      ? module
      : (MODULE_TITLES[ui.lastModule] ? ui.lastModule : "console");
    ui.lastModule = validModule;
    if (ui.radialOpen) closeRadialMenu();

    if (!ui.frameLoaded) {
      const params = new URLSearchParams({ embedded: "1", tabId: String(tabId), module: validModule });
      if (quickAction) params.set("action", quickAction);
      ui.pendingModule = null;
      ui.pendingQuickAction = "";
      ui.frameReady = false;
      ui.frame.src = chrome.runtime.getURL(`app.html?${params.toString()}`);
      ui.frameLoaded = true;
    } else if (ui.frameReady) {
      sendFrameMessage("select-module", { module: validModule });
      if (quickAction === "inspect") sendFrameMessage("quick-inspect");
    } else {
      ui.pendingModule = validModule;
      ui.pendingQuickAction = quickAction;
    }
    setHeaderModule(validModule);

    ui.errorCount = 0;
    updateBadge();
    setSheetHeight(ui.sheetHeight || viewportMetrics().height * SHEET_STEPS[0]);
    ui.panel.style.setProperty("--kb", `${viewportMetrics().keyboard}px`);
    ui.panel.hidden = false;
    ui.panel.setAttribute("aria-hidden", "false");
    ui.bubble.hidden = true;
    ui.bubble.setAttribute("aria-expanded", "true");
    ui.isOpen = true;
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (floatingUi === ui && ui.isOpen) ui.panel.classList.add("is-open");
    }));
  }

  function stopRadialMotion(ui = floatingUi) {
    if (!ui) return;
    if (ui.radialTailRaf) {
      cancelAnimationFrame(ui.radialTailRaf);
      ui.radialTailRaf = 0;
    }
    if (ui.radialSettleTimer) {
      clearTimeout(ui.radialSettleTimer);
      ui.radialSettleTimer = 0;
    }
    ui.radialTailMode = false;
  }

  function closeRadialMenu() {
    if (!floatingUi?.radialOpen) return Promise.resolve();
    const ui = floatingUi;
    stopRadialMotion(ui);
    ui.radialOpen = false;
    ui.bubble.classList.remove("is-radial-open");
    ui.scrim.classList.remove("is-open");
    for (const item of ui.radialItems) {
      item.style.setProperty("--radial-delay", "0ms");
      item.classList.remove("is-open", "is-selected", "is-following", "is-returning");
    }
    window.setTimeout(() => {
      if (floatingUi !== ui || ui.radialOpen) return;
      ui.scrim.hidden = true;
    }, 230);
    return new Promise((resolve) => window.setTimeout(() => {
      if (floatingUi === ui && !ui.radialOpen) {
        ui.radialItems.forEach((item) => { item.hidden = true; });
      }
      resolve();
    }, 390));
  }

  function radialPositions() {
    const ui = floatingUi;
    const rect = ui.bubble.getBoundingClientRect();
    const width = window.innerWidth;
    const height = window.innerHeight;
    const centerX = rect.left + rect.width / 2;
    const centerY = rect.top + rect.height / 2;
    const targetAngle = Math.atan2(height / 2 - centerY, width / 2 - centerX);
    const offsets = [-1.42, -0.71, 0, 0.71, 1.42];
    const radius = Math.min(136, Math.max(118, Math.min(width, height) * 0.34));
    const nodeHalfWidth = 38;
    const nodeHalfHeight = 40;
    let best = null;
    for (let shift = -0.85; shift <= 0.8501; shift += 0.04) {
      const base = targetAngle + shift;
      const positions = offsets.map((offset) => {
        const angle = base + offset;
        return {
          x: centerX + Math.cos(angle) * radius,
          y: centerY + Math.sin(angle) * radius
        };
      });
      const clearance = Math.min(...positions.flatMap(({ x, y }) => [
        x - nodeHalfWidth,
        width - nodeHalfWidth - x,
        y - nodeHalfHeight,
        height - nodeHalfHeight - y
      ]));
      const score = clearance - Math.abs(shift) * 18;
      if (!best || score > best.score) best = { score, positions };
    }
    return best.positions.map(({ x, y }) => ({
      x: Math.max(nodeHalfWidth + 4, Math.min(width - nodeHalfWidth - 4, x)),
      y: Math.max(nodeHalfHeight + 4, Math.min(height - nodeHalfHeight - 4, y))
    }));
  }

  function applyRadialCoordinates(ui, positions) {
    const bubbleRect = ui.bubble.getBoundingClientRect();
    const originX = bubbleRect.left + bubbleRect.width / 2;
    const originY = bubbleRect.top + bubbleRect.height / 2;
    positions.forEach((position, index) => {
      const item = ui.radialItems[index];
      item.style.left = `${position.x}px`;
      item.style.top = `${position.y}px`;
      item.style.setProperty("--origin-x", `${originX - position.x}px`);
      item.style.setProperty("--origin-y", `${originY - position.y}px`);
    });
    ui.radialCurrent = positions.map((p) => ({ x: p.x, y: p.y }));
  }

  function syncRadialRigid(ui = floatingUi) {
    if (!ui?.radialOpen) return;
    const positions = radialPositions();
    for (const item of ui.radialItems) {
      item.classList.remove("is-returning");
      item.classList.add("is-following");
    }
    applyRadialCoordinates(ui, positions);
  }

  function settleRadialToCanonical(ui = floatingUi) {
    if (!ui?.radialOpen) return;
    if (ui.radialTailRaf) {
      cancelAnimationFrame(ui.radialTailRaf);
      ui.radialTailRaf = 0;
    }
    ui.radialTailMode = false;
    const positions = radialPositions();
    for (const item of ui.radialItems) {
      item.classList.remove("is-following");
      item.classList.add("is-returning");
    }
    applyRadialCoordinates(ui, positions);
    window.setTimeout(() => {
      if (floatingUi !== ui || !ui.radialOpen || ui.radialTailMode) return;
      for (const item of ui.radialItems) item.classList.remove("is-returning");
    }, 300);
  }

  function startRadialTailLoop(ui = floatingUi) {
    if (!ui || ui.radialTailRaf) return;
    ui.radialTailMode = true;
    for (const item of ui.radialItems) {
      item.classList.remove("is-returning");
      item.classList.add("is-following");
    }
    const tick = () => {
      if (floatingUi !== ui || !ui.radialOpen || !ui.radialTailMode) {
        ui.radialTailRaf = 0;
        return;
      }
      const rect = ui.bubble.getBoundingClientRect();
      const orbX = rect.left + rect.width / 2;
      const orbY = rect.top + rect.height / 2;
      const vx = ui.radialVel.x;
      const vy = ui.radialVel.y;
      const vMag = Math.hypot(vx, vy) || 1;
      const ux = vx / vMag;
      const uy = vy / vMag;
      const hasDir = Math.hypot(vx, vy) > 0.05;

      const leadTargetX = hasDir ? orbX - ux * 58 : orbX;
      const leadTargetY = hasDir ? orbY - uy * 58 : orbY;

      if (!ui.radialCurrent.length) {
        ui.radialCurrent = ui.radialItems.map((item) => ({
          x: Number.parseFloat(item.style.left) || orbX,
          y: Number.parseFloat(item.style.top) || orbY
        }));
      }

      const next = ui.radialCurrent;
      next[0].x += (leadTargetX - next[0].x) * 0.34;
      next[0].y += (leadTargetY - next[0].y) * 0.34;

      for (let i = 1; i < next.length; i += 1) {
        const prev = next[i - 1];
        const cur = next[i];
        const dx = cur.x - prev.x;
        const dy = cur.y - prev.y;
        const dist = Math.hypot(dx, dy);
        let tx = prev.x;
        let ty = prev.y;
        if (hasDir) {
          tx = prev.x - ux * 42;
          ty = prev.y - uy * 42;
        } else if (dist > 1) {
          tx = prev.x + (dx / dist) * 42;
          ty = prev.y + (dy / dist) * 42;
        }
        cur.x += (tx - cur.x) * 0.32;
        cur.y += (ty - cur.y) * 0.32;
      }

      const width = window.innerWidth;
      const height = window.innerHeight;
      for (let i = 0; i < ui.radialItems.length; i += 1) {
        const clampedX = Math.max(38, Math.min(width - 38, next[i].x));
        const clampedY = Math.max(40, Math.min(height - 40, next[i].y));
        next[i].x = clampedX;
        next[i].y = clampedY;
        ui.radialItems[i].style.left = `${clampedX}px`;
        ui.radialItems[i].style.top = `${clampedY}px`;
        ui.radialItems[i].style.setProperty("--origin-x", `${orbX - clampedX}px`);
        ui.radialItems[i].style.setProperty("--origin-y", `${orbY - clampedY}px`);
      }

      ui.radialTailRaf = requestAnimationFrame(tick);
    };
    ui.radialTailRaf = requestAnimationFrame(tick);
  }

  function openRadialMenu() {
    if (!floatingUi || floatingUi.isOpen || floatingUi.radialOpen) return;
    const ui = floatingUi;
    stopRadialMotion(ui);
    ui.radialOpen = true;
    ui.radialItems.forEach((item) => {
      item.hidden = false;
      item.classList.remove("is-following", "is-returning");
    });
    ui.scrim.hidden = false;
    const bubbleRect = ui.bubble.getBoundingClientRect();
    const originX = bubbleRect.left + bubbleRect.width / 2;
    const originY = bubbleRect.top + bubbleRect.height / 2;
    const positions = radialPositions();
    ui.radialCurrent = positions.map((p) => ({ x: p.x, y: p.y }));
    positions.forEach((position, index) => {
      const item = ui.radialItems[index];
      item.style.left = `${position.x}px`;
      item.style.top = `${position.y}px`;
      item.style.setProperty("--origin-x", `${originX - position.x}px`);
      item.style.setProperty("--origin-y", `${originY - position.y}px`);
      item.style.setProperty("--radial-delay", `${index * 28}ms`);
    });
    requestAnimationFrame(() => {
      if (floatingUi !== ui || !ui.radialOpen) return;
      ui.scrim.classList.add("is-open");
      ui.bubble.classList.add("is-radial-open");
      ui.radialItems.forEach((item) => item.classList.add("is-open"));
    });
    try { navigator.vibrate?.(15); } catch { /* Haptics are optional. */ }
  }

  function hitTestRadialItem(clientX, clientY) {
    if (!floatingUi?.radialOpen) return null;
    return floatingUi.radialItems.find((item) => {
      if (item.hidden) return false;
      const rect = item.getBoundingClientRect();
      return clientX >= rect.left && clientX <= rect.right
        && clientY >= rect.top && clientY <= rect.bottom;
    }) ?? null;
  }

  function selectRadialAction(actionId) {
    const action = RADIAL_ACTIONS.find((item) => item.id === actionId);
    if (!action) return;
    closeRadialMenu();
    showFloatingPanel(action.module, action.quickAction || "")
      .catch((error) => sendPageEvent("extension_error", { message: error.message }));
  }

  function snapBubbleToEdge() {
    if (!floatingUi) return;
    const bubble = floatingUi.bubble;
    const rect = bubble.getBoundingClientRect();
    const left = rect.left + rect.width / 2 < window.innerWidth / 2
      ? 12
      : Math.max(12, window.innerWidth - rect.width - 12);
    const top = Math.max(12, Math.min(window.innerHeight - rect.height - 12, rect.top));
    bubble.style.left = `${left}px`;
    bubble.style.top = `${top}px`;
    bubble.style.right = "auto";
    bubble.style.bottom = "auto";
  }

  function mountFloatingInspector() {
    if (floatingUi || !document.documentElement || !captureEnabled) return;

    const host = document.createElement("div");
    host.id = "neyy-inspector-floating-host";
    host.setAttribute("popover", "manual");
    host.style.cssText = [
      "all:initial!important", "display:block!important", "position:fixed!important",
      "inset:0!important", "width:100vw!important", "height:100dvh!important",
      "max-width:none!important", "max-height:none!important", "margin:0!important",
      "padding:0!important", "border:0!important", "background:transparent!important",
      "overflow:visible!important", "z-index:2147483647!important", "pointer-events:none!important"
    ].join(";");

    const shadow = host.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = `
      :host{all:initial!important;color-scheme:dark!important}
      *,*::before,*::after{box-sizing:border-box}
      button{font:inherit;color:inherit;cursor:pointer;touch-action:manipulation;-webkit-tap-highlight-color:transparent}
      button:disabled{cursor:not-allowed;opacity:.5}
      button:focus-visible{outline:2px solid #7DD3FC;outline-offset:2px}
      .layer{position:fixed;inset:0;overflow:visible;pointer-events:none;color:#ECEEF4;font-family:ui-sans-serif,system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}
      .bubble{position:fixed;right:20px;bottom:calc(24px + env(safe-area-inset-bottom,0px));width:56px;height:56px;display:grid;place-items:center;padding:0;border:1.5px solid rgba(255,255,255,.42);border-radius:50%;background:#09090B;box-shadow:inset 0 1px 0 rgba(255,255,255,.28),0 10px 28px rgba(0,0,0,.36),0 2px 8px rgba(0,0,0,.22);pointer-events:auto;overflow:visible;user-select:none;-webkit-user-select:none;touch-action:none;transition:transform 180ms ease,border-color 180ms ease;z-index:4}
      .bubble:hover{border-color:rgba(255,255,255,.8);transform:translateY(-2px)}
      .bubble:active{transform:scale(.96)}
      .bubble img{display:block;width:100%;height:100%;object-fit:cover;border-radius:50%;pointer-events:none}
      .bubble-status{position:absolute;right:3px;bottom:3px;width:9px;height:9px;border:1px solid #09090B;border-radius:50%;background:#38BDF8}
      .bubble-badge{position:absolute;top:-5px;right:-5px;min-width:20px;height:20px;padding:0 6px;border:2px solid #09090B;border-radius:10px;background:#FF5D5D;color:#fff;font:700 10px/16px ui-monospace,SFMono-Regular,Menlo,monospace;text-align:center;pointer-events:none}
      .bubble.is-radial-open{transform:scale(.93);border-color:#E4E4E7}
      .sheet{position:fixed;left:50%;bottom:var(--kb,0px);width:min(100vw,980px);height:var(--sheet-height,56dvh);min-height:min(220px,70dvh);max-height:94dvh;display:flex;flex-direction:column;overflow:hidden;border:1px solid rgba(255,255,255,.12);border-bottom:0;border-radius:20px 20px 0 0;background:#0A0B0E;color:#ECEEF4;box-shadow:0 -18px 54px rgba(0,0,0,.45),inset 0 1px 0 rgba(255,255,255,.1);pointer-events:auto;isolation:isolate;transform:translate3d(-50%,calc(100% + 24px + var(--kb,0px)),0);transition:transform 340ms cubic-bezier(.22,1,.36,1);will-change:transform;z-index:2}
      .sheet.is-resizing{transition:none}
      .sheet[hidden],.bubble[hidden],.bubble-badge[hidden],.radial-scrim[hidden],.radial-node[hidden]{display:none!important}
      .sheet.is-open{transform:translate3d(-50%,0,0)}
      .sheet-head{height:48px;min-height:48px;display:grid;grid-template-columns:auto minmax(0,1fr) auto;align-items:center;gap:4px;padding:0 6px 0 12px;border-bottom:1px solid #1E212B;background:#0A0B0E;touch-action:none;user-select:none;-webkit-user-select:none}
      .sheet-brand{min-width:0;display:flex;align-items:center;gap:9px;pointer-events:none}
      .sheet-mark{width:26px;height:26px;flex:0 0 26px;border:1px solid rgba(255,255,255,.2);border-radius:8px;object-fit:cover;background:#09090B}
      .sheet-brand-copy{min-width:0;display:grid;gap:1px}
      .sheet-brand-copy strong{overflow:hidden;color:#ECEEF4;font-size:12px;font-weight:650;letter-spacing:.01em;text-overflow:ellipsis;white-space:nowrap}
      .sheet-brand-copy small{overflow:hidden;color:#8D94A8;font:10px/1.2 ui-monospace,SFMono-Regular,Menlo,monospace;text-overflow:ellipsis;white-space:nowrap}
      .grab-zone{width:100%;height:48px;min-width:44px;display:grid;place-items:center;border:0;border-radius:10px;background:transparent;color:#E4E4E7;cursor:ns-resize;touch-action:none;user-select:none}
      .grab-zone:hover,.grab-zone:focus-visible{background:#14161D}
      .grip{width:40px;height:4px;border-radius:3px;background:rgba(228,228,231,.5)}
      .sheet-controls{display:flex;align-items:center;justify-content:flex-end;gap:2px}
      .sheet-control{width:44px;height:44px;min-width:44px;display:grid;place-items:center;border:0;border-radius:12px;background:transparent;color:#B7BDCE}
      .sheet-control:hover,.sheet-control:active{background:#1A1D26;color:#fff}
      .sheet-control svg{width:22px;height:22px;fill:none;stroke:currentColor;stroke-width:1.9;stroke-linecap:round;stroke-linejoin:round}
      .frame-wrap{position:relative;flex:1;min-height:0;overflow:hidden;background:#0A0B0E}
      .frame{display:block;width:100%;height:100%;min-height:0;border:0;background:#0A0B0E;color-scheme:dark}
      .radial-scrim{position:fixed;inset:0;z-index:3;background:rgba(0,0,0,.12);backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);opacity:0;pointer-events:auto;transition:opacity 160ms ease}
      .radial-scrim.is-open{opacity:1}
      .radial-node{position:fixed;z-index:5;width:66px;height:auto;display:flex;flex-direction:column;align-items:center;justify-content:flex-start;gap:4px;padding:0;border:0;background:transparent;color:#F4F4F6;pointer-events:none;opacity:0;transform:translate(-50%,-50%) translate(var(--origin-x,0),var(--origin-y,0)) rotate(-110deg) scale(.26);transition:opacity 180ms ease,transform 360ms cubic-bezier(.18,.89,.32,1.15);transition-delay:var(--radial-delay,0ms);touch-action:manipulation}
      .radial-node.is-open{opacity:1;pointer-events:auto;transform:translate(-50%,-50%) translate(0,0) rotate(0deg) scale(1)}
      .radial-node.is-returning{transition:opacity 180ms ease,transform 360ms cubic-bezier(.18,.89,.32,1.15),left 280ms cubic-bezier(.22,1,.36,1),top 280ms cubic-bezier(.22,1,.36,1)}
      .radial-node.is-following{transition:none!important;transition-delay:0ms!important}
      .radial-node.is-selected .radial-icon,.radial-node:hover .radial-icon{border-color:#E4E4E7;background:#25272D;transform:scale(1.06)}
      .radial-icon{width:46px;height:46px;display:grid;place-items:center;border:1px solid rgba(228,228,231,.55);border-radius:50%;background:rgba(18,19,23,.97);box-shadow:0 8px 22px rgba(0,0,0,.36),inset 0 1px 0 rgba(255,255,255,.1);transition:transform 160ms ease,background 160ms ease,border-color 160ms ease}
      .radial-icon svg{width:20px;height:20px;fill:none;stroke:currentColor;stroke-width:1.85;stroke-linecap:round;stroke-linejoin:round;color:#E4E4E7}
      .radial-label{max-width:66px;overflow:hidden;padding:2px 5px;border:1px solid rgba(228,228,231,.55);border-radius:5px;background:#09090B;color:#F4F4F6;font-size:9px;font-weight:600;line-height:1.2;text-align:center;text-overflow:ellipsis;white-space:nowrap;pointer-events:none}
      @media(max-width:600px){
        .bubble{width:54px;height:54px;right:16px;bottom:calc(20px + env(safe-area-inset-bottom,0px))}
        .sheet{width:100vw}
      }
      @media(max-width:360px){
        .sheet-brand{gap:6px}
        .sheet-mark{width:22px;height:22px;flex-basis:22px}
        .sheet-brand-copy strong{display:none}
      }
      @media(prefers-reduced-motion:reduce){
        .bubble,.sheet,.radial-scrim,.radial-node,.radial-icon{transition-duration:1ms!important;transition-delay:0ms!important}
      }
    `;

    const layer = document.createElement("div");
    layer.className = "layer";

    const bubble = document.createElement("button");
    bubble.className = "bubble";
    bubble.type = "button";
    bubble.setAttribute("aria-label", "Aether DevTools. Tap to open, hold for quick tools, drag to move.");
    bubble.setAttribute("aria-expanded", "false");
    const logo = document.createElement("img");
    logo.src = chrome.runtime.getURL("assets/aether-orb.webp");
    logo.alt = "";
    logo.draggable = false;
    const bubbleStatus = document.createElement("span");
    bubbleStatus.className = "bubble-status";
    bubbleStatus.setAttribute("aria-hidden", "true");
    const badge = document.createElement("span");
    badge.className = "bubble-badge";
    badge.hidden = true;
    badge.setAttribute("aria-hidden", "true");
    bubble.append(logo, bubbleStatus, badge);

    const panel = document.createElement("section");
    panel.className = "sheet";
    panel.hidden = true;
    panel.setAttribute("aria-label", "Aether DevTools bottom sheet");
    panel.setAttribute("aria-hidden", "true");

    const head = document.createElement("header");
    head.className = "sheet-head";
    const brand = document.createElement("div");
    brand.className = "sheet-brand";
    const miniLogo = document.createElement("img");
    miniLogo.className = "sheet-mark";
    miniLogo.src = chrome.runtime.getURL("assets/aether-orb.webp");
    miniLogo.alt = "";
    const brandCopy = document.createElement("div");
    brandCopy.className = "sheet-brand-copy";
    const brandTitle = document.createElement("strong");
    brandTitle.textContent = "Aether";
    const moduleTitle = document.createElement("small");
    moduleTitle.textContent = "Console";
    brandCopy.append(brandTitle, moduleTitle);
    brand.append(miniLogo, brandCopy);

    const grabZone = document.createElement("div");
    grabZone.className = "grab-zone";
    grabZone.setAttribute("role", "separator");
    grabZone.setAttribute("aria-orientation", "horizontal");
    grabZone.setAttribute("aria-label", "Drag to resize the DevTools panel");
    grabZone.tabIndex = 0;
    const grip = document.createElement("span");
    grip.className = "grip";
    grabZone.append(grip);

    const controls = document.createElement("div");
    controls.className = "sheet-controls";
    const sizeToggle = document.createElement("button");
    sizeToggle.className = "sheet-control";
    sizeToggle.type = "button";
    sizeToggle.dataset.action = "size";
    sizeToggle.innerHTML = ICONS.expand;
    sizeToggle.title = "Taller";
    sizeToggle.setAttribute("aria-label", "Make the panel taller");
    const minimize = document.createElement("button");
    minimize.className = "sheet-control minimize";
    minimize.type = "button";
    minimize.innerHTML = ICONS.minimize;
    minimize.title = "Minimize DevTools";
    minimize.setAttribute("aria-label", "Minimize DevTools to the floating orb");
    controls.append(sizeToggle, minimize);
    head.append(brand, grabZone, controls);

    const frameWrap = document.createElement("div");
    frameWrap.className = "frame-wrap";
    const frame = document.createElement("iframe");
    frame.className = "frame";
    frame.title = "Aether DevTools workbench";
    frame.loading = "eager";
    frame.referrerPolicy = "no-referrer";
    frame.setAttribute("allow", "clipboard-write; clipboard-read");
    frameWrap.append(frame);
    panel.append(head, frameWrap);

    const scrim = document.createElement("div");
    scrim.className = "radial-scrim";
    scrim.hidden = true;
    scrim.setAttribute("aria-hidden", "true");
    const radialItems = RADIAL_ACTIONS.map((action) => {
      const item = document.createElement("button");
      item.className = "radial-node";
      item.type = "button";
      item.hidden = true;
      item.dataset.action = action.id;
      item.setAttribute("aria-label", action.label);
      item.title = action.label;
      const icon = document.createElement("span");
      icon.className = "radial-icon";
      icon.innerHTML = ICONS[action.icon];
      const label = document.createElement("span");
      label.className = "radial-label";
      label.textContent = action.label;
      item.append(icon, label);
      item.addEventListener("click", () => selectRadialAction(action.id));
      layer.append(item);
      return item;
    });

    layer.append(scrim, panel, bubble);
    layer.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      if (floatingUi?.radialOpen) closeRadialMenu();
      else if (floatingUi?.isOpen) hideFloatingPanel();
    });
    shadow.append(style, layer);
    (document.documentElement || document.body).append(host);

    let topLayer = false;
    if (typeof host.showPopover === "function") {
      try {
        host.showPopover();
        topLayer = true;
      } catch {
        topLayer = false;
      }
    }
    if (!topLayer) host.classList.add("aether-z-fallback");

    floatingUi = {
      host, shadow, bubble, panel, frame, frameLoaded: false, frameReady: false,
      pendingModule: null, pendingQuickAction: "", lastModule: "console", isOpen: false,
      radialOpen: false, radialItems, scrim, moduleTitle, badge, errorCount: 0,
      radialTailRaf: 0, radialSettleTimer: 0, radialTailMode: false, radialCurrent: [], radialVel: { x: 0, y: 0 },
      sheetHeight: Math.round(viewportMetrics().height * SHEET_STEPS[0]),
      grabZone, minimize, sizeToggle
    };

    frame.addEventListener("load", () => {
      if (!floatingUi || floatingUi.frame !== frame) return;
      if (!frame.src.startsWith(chrome.runtime.getURL("app.html"))) return;
      floatingUi.frameReady = true;
      if (floatingUi.pendingModule) {
        const nextModule = floatingUi.pendingModule;
        const quickAction = floatingUi.pendingQuickAction;
        floatingUi.pendingModule = null;
        floatingUi.pendingQuickAction = "";
        sendFrameMessage("select-module", { module: nextModule });
        if (quickAction === "inspect") sendFrameMessage("quick-inspect");
      }
    });

    let bubbleGesture = null;
    let holdTimer = 0;
    bubble.addEventListener("pointerdown", (event) => {
      if (event.pointerType === "mouse" && event.button !== 0) return;
      clearTimeout(holdTimer);
      const rect = bubble.getBoundingClientRect();
      bubbleGesture = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        lastX: event.clientX,
        lastY: event.clientY,
        lastTime: performance.now(),
        smoothSpeed: 0,
        left: rect.left,
        top: rect.top,
        moved: false,
        held: false,
        radialDragged: false
      };
      try { bubble.setPointerCapture(event.pointerId); } catch { /* Capture is unavailable in some embedded browsers. */ }
      holdTimer = window.setTimeout(() => {
        if (!bubbleGesture || bubbleGesture.pointerId !== event.pointerId || bubbleGesture.moved) return;
        bubbleGesture.held = true;
        openRadialMenu();
      }, 320);
    });

    bubble.addEventListener("pointermove", (event) => {
      if (!bubbleGesture || bubbleGesture.pointerId !== event.pointerId) return;
      const dx = event.clientX - bubbleGesture.startX;
      const dy = event.clientY - bubbleGesture.startY;
      if (floatingUi.radialOpen && bubbleGesture.held) {
        if (!bubbleGesture.radialDragged && Math.hypot(dx, dy) < 6) {
          const selected = hitTestRadialItem(event.clientX, event.clientY);
          radialItems.forEach((item) => item.classList.toggle("is-selected", item === selected));
          return;
        }
        bubbleGesture.radialDragged = true;
        const left = Math.max(8, Math.min(window.innerWidth - bubble.offsetWidth - 8, bubbleGesture.left + dx));
        const top = Math.max(8, Math.min(window.innerHeight - bubble.offsetHeight - 8, bubbleGesture.top + dy));
        bubble.style.left = `${left}px`;
        bubble.style.top = `${top}px`;
        bubble.style.right = "auto";
        bubble.style.bottom = "auto";

        const now = performance.now();
        const stepDx = event.clientX - bubbleGesture.lastX;
        const stepDy = event.clientY - bubbleGesture.lastY;
        const dt = Math.max(4, now - bubbleGesture.lastTime);
        const instSpeed = Math.hypot(stepDx, stepDy) / dt;
        bubbleGesture.smoothSpeed = bubbleGesture.smoothSpeed * 0.6 + instSpeed * 0.4;
        bubbleGesture.lastX = event.clientX;
        bubbleGesture.lastY = event.clientY;
        bubbleGesture.lastTime = now;

        floatingUi.radialVel = { x: stepDx / dt, y: stepDy / dt };

        if (bubbleGesture.smoothSpeed >= 0.45) {
          if (!floatingUi.radialTailMode) startRadialTailLoop(floatingUi);
        } else if (!floatingUi.radialTailMode) {
          syncRadialRigid(floatingUi);
        }

        clearTimeout(floatingUi.radialSettleTimer);
        floatingUi.radialSettleTimer = window.setTimeout(() => {
          if (floatingUi?.radialOpen) settleRadialToCanonical(floatingUi);
        }, 115);
        return;
      }
      if (!bubbleGesture.moved && Math.hypot(dx, dy) < 7) return;
      bubbleGesture.moved = true;
      clearTimeout(holdTimer);
      const left = Math.max(8, Math.min(window.innerWidth - bubble.offsetWidth - 8, bubbleGesture.left + dx));
      const top = Math.max(8, Math.min(window.innerHeight - bubble.offsetHeight - 8, bubbleGesture.top + dy));
      bubble.style.left = `${left}px`;
      bubble.style.top = `${top}px`;
      bubble.style.right = "auto";
      bubble.style.bottom = "auto";
    });

    bubble.addEventListener("pointerup", (event) => {
      if (!bubbleGesture || bubbleGesture.pointerId !== event.pointerId) return;
      clearTimeout(holdTimer);
      const gesture = bubbleGesture;
      bubbleGesture = null;
      if (gesture.held && floatingUi.radialOpen) {
        if (gesture.radialDragged) {
          stopRadialMotion(floatingUi);
          snapBubbleToEdge();
          settleRadialToCanonical(floatingUi);
          return;
        }
        const selected = hitTestRadialItem(event.clientX, event.clientY);
        const onOrb = (() => {
          const rect = bubble.getBoundingClientRect();
          return event.clientX >= rect.left && event.clientX <= rect.right
            && event.clientY >= rect.top && event.clientY <= rect.bottom;
        })();
        if (selected) selectRadialAction(selected.dataset.action);
        else if (!onOrb) closeRadialMenu();
        return;
      }
      if (gesture.moved) {
        snapBubbleToEdge();
        return;
      }
      showFloatingPanel(floatingUi?.lastModule || "console")
        .catch((error) => sendPageEvent("extension_error", { message: error.message }));
    });

    bubble.addEventListener("pointercancel", (event) => {
      if (bubbleGesture?.pointerId !== event.pointerId) return;
      clearTimeout(holdTimer);
      bubbleGesture = null;
      if (floatingUi.radialOpen) {
        stopRadialMotion(floatingUi);
        snapBubbleToEdge();
        settleRadialToCanonical(floatingUi);
      } else {
        snapBubbleToEdge();
      }
    });

    bubble.addEventListener("click", (event) => {
      if (event.detail !== 0 || floatingUi.radialOpen) return;
      showFloatingPanel(floatingUi?.lastModule || "console")
        .catch((error) => sendPageEvent("extension_error", { message: error.message }));
    });

    // The whole header strip is a drag handle, so the resize target is as wide as the sheet.
    let resizeGesture = null;
    head.addEventListener("pointerdown", (event) => {
      if (event.target.closest(".sheet-controls")) return;
      if (event.pointerType === "mouse" && event.button !== 0) return;
      const height = panel.getBoundingClientRect().height || floatingUi.sheetHeight;
      panel.classList.add("is-resizing");
      try { head.setPointerCapture(event.pointerId); } catch { /* Capture is optional. */ }
      resizeGesture = { pointerId: event.pointerId, startY: event.clientY, startHeight: height, dismiss: false };
      event.preventDefault();
    });
    head.addEventListener("pointermove", (event) => {
      if (!resizeGesture || resizeGesture.pointerId !== event.pointerId) return;
      const raw = resizeGesture.startHeight + resizeGesture.startY - event.clientY;
      resizeGesture.dismiss = raw < sheetBounds().minimum - 70;
      setSheetHeight(raw);
    });
    const finishResize = (event) => {
      if (resizeGesture?.pointerId !== event.pointerId) return;
      const dismiss = resizeGesture.dismiss && event.type === "pointerup";
      resizeGesture = null;
      panel.classList.remove("is-resizing");
      if (dismiss) hideFloatingPanel();
    };
    head.addEventListener("pointerup", finishResize);
    head.addEventListener("pointercancel", finishResize);
    grabZone.addEventListener("keydown", (event) => {
      const current = floatingUi?.sheetHeight || panel.getBoundingClientRect().height;
      const step = event.shiftKey ? 80 : 24;
      if (event.key === "ArrowUp") {
        setSheetHeight(current + step);
      } else if (event.key === "ArrowDown") {
        setSheetHeight(current - step);
      } else if (event.key === "Home") {
        setSheetHeight(0);
      } else if (event.key === "End") {
        setSheetHeight(sheetBounds().maximum);
      } else {
        return;
      }
      event.preventDefault();
    });

    controls.addEventListener("click", (event) => {
      const target = event.target.closest("button");
      if (!target) return;
      if (target === minimize) hideFloatingPanel();
      else if (target === sizeToggle) cycleSheetHeight();
    });

    scrim.addEventListener("click", closeRadialMenu);
    const mountedUi = floatingUi;
    mountedUi.onResize = () => {
      if (floatingUi !== mountedUi) return;
      const { keyboard } = viewportMetrics();
      panel.style.setProperty("--kb", `${keyboard}px`);
      if (!panel.hidden) setSheetHeight(mountedUi.sheetHeight);
      if (mountedUi.radialOpen) {
        const bubbleRect = mountedUi.bubble.getBoundingClientRect();
        const originX = bubbleRect.left + bubbleRect.width / 2;
        const originY = bubbleRect.top + bubbleRect.height / 2;
        const positions = radialPositions();
        positions.forEach((position, index) => {
          radialItems[index].style.left = `${position.x}px`;
          radialItems[index].style.top = `${position.y}px`;
          radialItems[index].style.setProperty("--origin-x", `${originX - position.x}px`);
          radialItems[index].style.setProperty("--origin-y", `${originY - position.y}px`);
        });
      }
      if (!bubble.hidden) snapBubbleToEdge();
    };
    window.addEventListener("resize", mountedUi.onResize, { passive: true });
    window.visualViewport?.addEventListener("resize", mountedUi.onResize, { passive: true });
    window.visualViewport?.addEventListener("scroll", mountedUi.onResize, { passive: true });
  }

  function destroyFloatingInspector() {
    if (!floatingUi) return;
    stopRadialMotion(floatingUi);
    closeRadialMenu();
    try {
      if (floatingUi.host.matches(":popover-open")) floatingUi.host.hidePopover();
    } catch { /* The fallback host is removed directly. */ }
    if (floatingUi.onResize) window.removeEventListener("resize", floatingUi.onResize);
    if (floatingUi.onResize) window.visualViewport?.removeEventListener("resize", floatingUi.onResize);
    if (floatingUi.onResize) window.visualViewport?.removeEventListener("scroll", floatingUi.onResize);
    floatingUi.host.remove();
    floatingUi = null;
  }

  function serializeStorage(storage, reveal) {
    const result = [];
    try {
      for (let index = 0; index < storage.length && result.length < 300; index += 1) {
        const key = storage.key(index);
        const value = storage.getItem(key) ?? "";
        result.push({
          key,
          value: !reveal && sensitiveName.test(key) ? "[redacted]" : value.slice(0, 4000),
          length: value.length,
          redacted: !reveal && sensitiveName.test(key)
        });
      }
    } catch (error) {
      return { error: error?.message ?? "Storage access denied.", items: [] };
    }
    return { items: result };
  }

  function readCookies(reveal) {
    try {
      return document.cookie.split(";").filter(Boolean).slice(0, 150).map((part) => {
        const separator = part.indexOf("=");
        const key = (separator < 0 ? part : part.slice(0, separator)).trim();
        const value = separator < 0 ? "" : part.slice(separator + 1).trim();
        const redacted = !reveal && sensitiveName.test(key);
        return { key, value: redacted ? "[redacted]" : value.slice(0, 4000), redacted };
      });
    } catch (error) {
      return { error: error?.message ?? "Cookie access denied.", items: [] };
    }
  }

  async function readIndexedDbNames() {
    if (typeof indexedDB.databases !== "function") {
      return { supported: false, names: [] };
    }
    try {
      const databases = await indexedDB.databases();
      return {
        supported: true,
        names: databases.slice(0, 100).map((database) => ({ name: database.name ?? "(unnamed)", version: database.version ?? null }))
      };
    } catch (error) {
      return { supported: true, error: error?.message ?? "IndexedDB inspection failed.", names: [] };
    }
  }

  function getResourceEntries() {
    return performance.getEntriesByType("resource").slice(-220).map((entry) => ({
      name: entry.name,
      initiatorType: entry.initiatorType,
      duration: Number(entry.duration.toFixed(2)),
      transferSize: Number(entry.transferSize) || 0,
      encodedBodySize: Number(entry.encodedBodySize) || 0,
      decodedBodySize: Number(entry.decodedBodySize) || 0,
      startTime: Number(entry.startTime.toFixed(2))
    }));
  }

  function findReadingRoot() {
    const selectors = [
      "main",
      "article",
      "[role='main']",
      ".viewer-contents",
      ".chapter-content",
      ".chapter-body",
      ".novel-content",
      ".reading-content",
      "[class*='reader-content']"
    ];
    const candidates = selectors.flatMap((selector) => [...document.querySelectorAll(selector)]);
    const unique = [...new Set(candidates)].filter((element) => {
      const style = getComputedStyle(element);
      return style.display !== "none" && style.visibility !== "hidden" && (element.innerText || "").trim().length > 160;
    });
    unique.sort((a, b) => (b.innerText || "").length - (a.innerText || "").length);
    return unique[0] || document.body;
  }

  function buildPageSnapshot() {
    const navigation = performance.getEntriesByType("navigation")[0];
    const resources = getResourceEntries();
    const scripts = [...document.scripts].map((script, index) => ({
      index,
      url: script.src || "(inline script)",
      type: script.type || "text/javascript",
      async: Boolean(script.async),
      defer: Boolean(script.defer)
    }));
    const stylesheets = [...document.querySelectorAll('link[rel="stylesheet"]')].map((link) => link.href);
    const main = findReadingRoot();
    const text = (main?.innerText || "").replace(/\n{3,}/g, "\n\n").trim();
    const mixedContent = location.protocol === "https:"
      ? resources.filter((resource) => resource.name.startsWith("http://")).map((resource) => resource.name)
      : [];
    const insecureForms = [...document.forms]
      .filter((form) => form.action.startsWith("http://"))
      .map((form) => ({ action: form.action, method: form.method || "get" }));
    const passwordForms = location.protocol !== "https:"
      ? [...document.querySelectorAll('input[type="password"]')].length
      : 0;
    const meta = [...document.querySelectorAll("meta[name],meta[property]")].slice(0, 100).map((item) => ({
      name: item.getAttribute("name") || item.getAttribute("property") || "",
      content: (item.content || "").slice(0, 1200)
    }));
    const canonical = document.querySelector('link[rel="canonical"]')?.href || "";
    const links = [...document.querySelectorAll("a[href]")]
      .filter((link) => (link.innerText || link.getAttribute("aria-label") || "").trim())
      .slice(0, 250)
      .map((link) => ({
        text: (link.innerText || link.getAttribute("aria-label") || "").trim().slice(0, 300),
        href: link.href,
        target: link.target || ""
      }));
    const forms = [...document.forms].slice(0, 100).map((form) => ({
      action: form.action,
      method: (form.method || "get").toUpperCase(),
      fields: [...form.elements].slice(0, 80).map((field) => ({
        name: field.name || field.id || field.localName,
        type: field.type || field.localName
      }))
    }));
    const longTasks = performance.getEntriesByType("longtask").map((entry) => ({
      startTime: Number(entry.startTime.toFixed(2)),
      duration: Number(entry.duration.toFixed(2))
    }));

    return {
      url: location.href,
      title: document.title,
      protocol: location.protocol,
      hostname: location.hostname,
      readyState: document.readyState,
      viewport: { width: window.innerWidth, height: window.innerHeight, dpr: window.devicePixelRatio || 1 },
      headings: [...document.querySelectorAll("h1,h2,h3")].slice(0, 120).map((node) => ({ level: node.tagName, text: node.innerText.trim().slice(0, 300) })),
      meta,
      canonical,
      language: document.documentElement.lang || "",
      charset: document.characterSet || "",
      links,
      forms,
      text: text.slice(0, 24000),
      wordCount: text ? text.split(/\s+/).length : 0,
      scripts,
      stylesheets,
      resources,
      timings: navigation ? {
        dns: navigation.domainLookupEnd - navigation.domainLookupStart,
        connection: navigation.connectEnd - navigation.connectStart,
        response: navigation.responseEnd - navigation.responseStart,
        domInteractive: navigation.domInteractive,
        domContentLoaded: navigation.domContentLoadedEventEnd,
        load: navigation.loadEventEnd,
        transferSize: navigation.transferSize || 0
      } : null,
      longTasks,
      vitals: {
        fcp: vitals.fcp == null ? null : Number(vitals.fcp.toFixed(1)),
        lcp: vitals.lcp == null ? null : Number(vitals.lcp.toFixed(1)),
        cls: Number(vitals.cls.toFixed(4)),
        ttfb: navigation ? Number(navigation.responseStart.toFixed(1)) : null
      },
      domNodes: document.getElementsByTagName("*").length,
      memory: performance.memory ? {
        used: performance.memory.usedJSHeapSize,
        total: performance.memory.totalJSHeapSize,
        limit: performance.memory.jsHeapSizeLimit
      } : null,
      security: { mixedContent, insecureForms, passwordForms, isSecure: location.protocol === "https:" }
    };
  }

  function getElementSelector(element) {
    if (!(element instanceof Element)) return "";
    const parts = [];
    let node = element;
    while (node && node.nodeType === Node.ELEMENT_NODE && parts.length < 40) {
      if (node.id && document.querySelectorAll(`#${CSS.escape(node.id)}`).length === 1) {
        parts.unshift(`#${CSS.escape(node.id)}`);
        break;
      }
      const tag = node.localName;
      if (tag === "html") {
        parts.unshift("html");
        break;
      }
      const siblings = node.parentElement
        ? [...node.parentElement.children].filter((child) => child.localName === tag)
        : [node];
      const index = siblings.indexOf(node) + 1;
      parts.unshift(siblings.length > 1 ? `${tag}:nth-of-type(${index})` : tag);
      node = node.parentElement;
    }
    return parts.join(" > ");
  }

  function getXPath(element) {
    const parts = [];
    let node = element;
    while (node && node.nodeType === Node.ELEMENT_NODE && parts.length < 40) {
      let index = 1;
      for (let sibling = node.previousElementSibling; sibling; sibling = sibling.previousElementSibling) {
        if (sibling.localName === node.localName) index += 1;
      }
      parts.unshift(`${node.localName}[${index}]`);
      node = node.parentElement;
    }
    return `/${parts.join("/")}`;
  }

  function elementLabel(element) {
    const id = element.id ? `#${element.id}` : "";
    const classes = element.classList.length ? `.${[...element.classList].slice(0, 2).join(".")}` : "";
    return `${element.localName}${id}${classes}`.slice(0, 60);
  }

  const COMPUTED_PROPERTIES = [
    "display", "position", "top", "right", "bottom", "left", "zIndex", "float",
    "width", "height", "minWidth", "maxWidth", "minHeight", "maxHeight",
    "margin", "padding", "border", "borderRadius", "boxSizing", "overflow", "overflowX", "overflowY",
    "flex", "flexDirection", "flexWrap", "justifyContent", "alignItems", "gap", "gridTemplateColumns",
    "color", "backgroundColor", "backgroundImage", "opacity",
    "fontFamily", "fontSize", "fontWeight", "lineHeight", "letterSpacing", "textAlign", "textDecoration", "textTransform", "whiteSpace",
    "boxShadow", "transform", "transition", "cursor", "pointerEvents", "visibility"
  ];

  function snapshotElement(element) {
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    const css = {};
    for (const property of COMPUTED_PROPERTIES) {
      css[property] = style[property];
    }
    const px = (value) => Number.parseFloat(value) || 0;
    const sides = (prefix, suffix = "") => ["Top", "Right", "Bottom", "Left"].map((side) => px(style[`${prefix}${side}${suffix}`]));
    const clone = element.cloneNode(true);
    const cloneNodes = [clone, ...clone.querySelectorAll("*")];
    for (const node of cloneNodes) {
      if (node.matches?.("input,textarea,select,option")) {
        node.removeAttribute("value");
        if (node instanceof HTMLTextAreaElement) node.textContent = "";
        if (node instanceof HTMLInputElement) {
          node.removeAttribute("checked");
          node.removeAttribute("src");
        }
        if (node instanceof HTMLOptionElement) node.removeAttribute("selected");
      }
      for (const attribute of [...node.attributes ?? []]) {
        if (sensitiveName.test(attribute.name)) {
          node.removeAttribute(attribute.name);
          continue;
        }
        if (["href", "src", "action", "formaction", "poster"].includes(attribute.name.toLowerCase())) {
          const value = sanitizeAttribute(attribute.name, attribute.value);
          if (value) node.setAttribute(attribute.name, value);
          else node.removeAttribute(attribute.name);
        }
      }
    }
    const ancestors = [];
    for (let node = element.parentElement; node && ancestors.length < 8; node = node.parentElement) {
      ancestors.unshift({ label: elementLabel(node), selector: getElementSelector(node) });
    }
    const overrides = [...(elementStyles.get(element)?.keys() ?? [])]
      .map((property) => ({ property, value: element.style.getPropertyValue(property) }));
    return {
      tagName: element.tagName.toLowerCase(),
      id: element.id,
      classes: [...element.classList].slice(0, 30),
      selector: getElementSelector(element),
      xpath: getXPath(element),
      path: ancestors,
      childCount: element.children.length,
      hasPrev: Boolean(element.previousElementSibling),
      hasNext: Boolean(element.nextElementSibling),
      hasParent: Boolean(element.parentElement),
      text: (element.innerText || element.textContent || "").trim().slice(0, 2000),
      outerHTML: clone.outerHTML.slice(0, 12000),
      attributes: [...element.attributes].slice(0, 60)
        .filter((attribute) => !sensitiveName.test(attribute.name)
          && !(attribute.name === "name" && sensitiveName.test(attribute.value))
          && !(attribute.name === "value" && element.matches("input,textarea,select")))
        .map((attribute) => ({
          name: attribute.name,
          value: sanitizeAttribute(attribute.name, attribute.value).slice(0, 1200)
        })),
      computed: css,
      overrides,
      box: {
        margin: sides("margin"),
        border: sides("border", "Width"),
        padding: sides("padding"),
        width: Number(rect.width.toFixed(1)),
        height: Number(rect.height.toFixed(1))
      },
      rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
    };
  }

  function resolveElement(selector) {
    if (!selector) throw new Error("No element is selected.");
    let element;
    try { element = document.querySelector(selector); } catch { throw new Error("The stored selector is no longer valid."); }
    if (!element) throw new Error("The selected element no longer exists. Pick it again.");
    return element;
  }

  function flashElement(element, scroll = true) {
    if (scroll) element.scrollIntoView({ block: "center", inline: "nearest", behavior: "smooth" });
    const host = document.createElement("div");
    host.style.cssText = "all:initial;position:fixed;inset:0;z-index:2147483646;pointer-events:none;";
    const shadow = host.attachShadow({ mode: "closed" });
    const box = document.createElement("div");
    const draw = () => {
      const rect = element.getBoundingClientRect();
      box.style.cssText = `position:fixed;left:${rect.left}px;top:${rect.top}px;width:${rect.width}px;height:${rect.height}px;border:2px solid #38BDF8;background:rgba(56,189,248,.16);border-radius:3px;box-shadow:0 0 0 99999px rgba(0,0,0,.18);pointer-events:none;transition:opacity .3s`;
    };
    draw();
    shadow.append(box);
    (document.documentElement || document.body).append(host);
    const timer = window.setInterval(draw, 120);
    window.setTimeout(() => { box.style.opacity = "0"; }, 1300);
    window.setTimeout(() => { window.clearInterval(timer); host.remove(); }, 1650);
  }

  function selectRelative(selector, relation) {
    const element = resolveElement(selector || selectedElementSelector);
    let target = element;
    if (relation === "parent") target = element.parentElement;
    else if (relation === "child") target = element.firstElementChild;
    else if (relation === "next") target = element.nextElementSibling;
    else if (relation === "prev") target = element.previousElementSibling;
    if (!target) throw new Error(`This element has no ${relation === "child" ? "child element" : relation}.`);
    const snapshot = snapshotElement(target);
    selectedElementSelector = snapshot.selector;
    sendPageEvent("element_selected", snapshot);
    flashElement(target, false);
    return snapshot;
  }

  function stopInspector() {
    if (!inspector) return;
    document.removeEventListener("pointermove", inspector.onMove, true);
    document.removeEventListener("click", inspector.onClick, true);
    document.removeEventListener("keydown", inspector.onKey, true);
    inspector.host.remove();
    inspector = null;
  }

  function startInspector(options = {}) {
    stopInspector();
    const host = document.createElement("div");
    host.id = inspectorHostId;
    host.style.cssText = "all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none;";
    const shadow = host.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = `
      :host{all:initial}
      .highlight{position:fixed;display:none;border:2px solid #75e5b7;background:rgba(117,229,183,.13);box-shadow:0 0 0 99999px rgba(5,10,8,.22);pointer-events:none}
      .label{position:fixed;max-width:min(90vw,560px);padding:5px 8px;background:#101815;color:#dff8ec;border:1px solid #75e5b7;font:12px/1.35 ui-monospace,monospace;overflow-wrap:anywhere;pointer-events:none}
      .hint{position:fixed;left:12px;top:12px;padding:10px 12px;border:1px solid #456b59;background:#101815;color:#e9fff4;font:13px/1.4 system-ui,sans-serif;pointer-events:none}
    `;
    const highlight = document.createElement("div");
    highlight.className = "highlight";
    const label = document.createElement("div");
    label.className = "label";
    const hint = document.createElement("div");
    hint.className = "hint";
    hint.textContent = "Aether: tap an element to inspect. Tap the orb or press Esc to cancel.";
    shadow.append(style, highlight, label, hint);
    (document.documentElement || document.body).append(host);

    const floatingHostId = "neyy-inspector-floating-host";
    const isFloatingUi = (event) => (event.composedPath?.() ?? []).some((node) => node instanceof Element && node.id === floatingHostId);
    const getTarget = (event) => {
      if (isFloatingUi(event)) return null;
      const path = event.composedPath?.() ?? [];
      const target = path.find((node) => node instanceof Element && node.id !== inspectorHostId);
      return target instanceof Element ? target : event.target instanceof Element ? event.target : null;
    };

    const onMove = (event) => {
      const target = getTarget(event);
      if (!target) {
        highlight.style.display = "none";
        label.textContent = "";
        return;
      }
      if (target === document.documentElement || target === document.body) return;
      const rect = target.getBoundingClientRect();
      highlight.style.display = "block";
      highlight.style.left = `${Math.max(0, rect.left)}px`;
      highlight.style.top = `${Math.max(0, rect.top)}px`;
      highlight.style.width = `${Math.max(0, rect.width)}px`;
      highlight.style.height = `${Math.max(0, rect.height)}px`;
      label.textContent = getElementSelector(target);
      label.style.left = `${Math.min(window.innerWidth - 240, Math.max(8, rect.left))}px`;
      label.style.top = `${Math.max(8, rect.top - 30)}px`;
    };

    const reopen = Boolean(options.reopen);
    const reopenSheet = () => {
      if (reopen && floatingUi && !floatingUi.isOpen) showFloatingPanel("elements").catch(() => undefined);
    };

    const onClick = (event) => {
      if (isFloatingUi(event)) {
        stopInspector();
        return;
      }
      const target = getTarget(event);
      if (!target || target === host || host.contains(target)) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      const selected = snapshotElement(target);
      selectedElementSelector = selected.selector;
      stopInspector();
      sendPageEvent("element_selected", selected);
      reopenSheet();
    };

    const onKey = (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        stopInspector();
        reopenSheet();
      }
    };

    inspector = { host, onMove, onClick, onKey };
    document.addEventListener("pointermove", onMove, true);
    document.addEventListener("click", onClick, true);
    document.addEventListener("keydown", onKey, true);
  }

  function applyElementStyle(selector, property, value) {
    if (!selector || !/^(?:--[\w-]+|[a-z][a-z-]*)$/i.test(property)) {
      throw new Error("Invalid CSS selector or property.");
    }
    if (String(value).length > 500) throw new Error("CSS value is too long.");
    if (/expression\s*\(|javascript:/i.test(value)) throw new Error("Unsafe CSS value rejected.");
    const element = resolveElement(selector);

    let original = elementStyles.get(element);
    if (!original) {
      original = new Map();
      elementStyles.set(element, original);
    }
    if (!original.has(property)) {
      original.set(property, {
        value: element.style.getPropertyValue(property),
        priority: element.style.getPropertyPriority(property)
      });
    }
    element.style.setProperty(property, value, "important");
    return snapshotElement(element);
  }

  function removeStyleOverride(selector, property) {
    const element = resolveElement(selector);
    const original = elementStyles.get(element);
    const prior = original?.get(property);
    if (!prior) throw new Error("That property has no temporary override.");
    if (prior.value) element.style.setProperty(property, prior.value, prior.priority);
    else element.style.removeProperty(property);
    original.delete(property);
    if (!original.size) elementStyles.delete(element);
    return snapshotElement(element);
  }

  function setElementAttribute(selector, name, value) {
    if (!/^[a-z_:][\w:.-]*$/i.test(name)) throw new Error("Invalid attribute name.");
    if (/^on/i.test(name) || /^srcdoc$/i.test(name)) throw new Error("Event-handler and srcdoc attributes cannot be edited here.");
    if (/^\s*javascript:/i.test(value)) throw new Error("Unsafe attribute value rejected.");
    const element = resolveElement(selector);
    element.setAttribute(name, value);
    return snapshotElement(element);
  }

  function removeElementAttribute(selector, name) {
    const element = resolveElement(selector);
    element.removeAttribute(name);
    return snapshotElement(element);
  }

  function allComputedStyles(selector) {
    const style = getComputedStyle(resolveElement(selector));
    const result = {};
    for (let index = 0; index < style.length; index += 1) {
      const name = style[index];
      result[name] = style.getPropertyValue(name);
    }
    return result;
  }

  function storageFor(area) {
    if (area === "local") return localStorage;
    if (area === "session") return sessionStorage;
    throw new Error("Unknown storage area.");
  }

  function expireCookie(name) {
    const hostParts = location.hostname.split(".");
    const domains = [""];
    for (let index = 0; index < hostParts.length - 1; index += 1) domains.push(`; domain=${hostParts.slice(index).join(".")}`, `; domain=.${hostParts.slice(index).join(".")}`);
    const segments = location.pathname.split("/").filter(Boolean);
    const paths = ["/"];
    segments.reduce((current, segment) => {
      const next = `${current}/${segment}`;
      paths.push(next);
      return next;
    }, "");
    for (const domain of domains) {
      for (const path of paths) {
        document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=${path}${domain}`;
      }
    }
  }

  function clearStorageArea(area) {
    if (area === "cookies") {
      const names = document.cookie.split(";").map((part) => part.split("=")[0].trim()).filter(Boolean);
      names.forEach(expireCookie);
      return { cleared: names.length };
    }
    const store = storageFor(area);
    const count = store.length;
    store.clear();
    return { cleared: count };
  }

  function deleteIndexedDb(name) {
    return new Promise((resolve, reject) => {
      const request = indexedDB.deleteDatabase(name);
      request.onsuccess = () => resolve({ deleted: true });
      request.onerror = () => reject(request.error || new Error("Could not delete the database."));
      request.onblocked = () => resolve({ deleted: false, blocked: true });
    });
  }

  function resetElementStyles(selector) {
    if (selector) {
      let element = null;
      try { element = document.querySelector(selector); } catch { element = null; }
      const original = element && elementStyles.get(element);
      if (!element || !original) return false;
      for (const [property, prior] of original) {
        if (prior.value) element.style.setProperty(property, prior.value, prior.priority);
        else element.style.removeProperty(property);
      }
      elementStyles.delete(element);
      return true;
    }
    for (const [element, original] of elementStyles) {
      if (!element.isConnected) continue;
      for (const [property, prior] of original) {
        if (prior.value) element.style.setProperty(property, prior.value, prior.priority);
        else element.style.removeProperty(property);
      }
    }
    elementStyles.clear();
    return true;
  }

  function toggleReaderMode(enabled) {
    const existing = document.getElementById(readerStyleId);
    if (!enabled) {
      existing?.remove();
      document.documentElement.classList.remove("neyy-reader-active");
      readerTarget?.classList.remove("neyy-reader-content");
      readerTarget = null;
      return false;
    }
    if (existing) return true;
    readerTarget = findReadingRoot();
    readerTarget?.classList.add("neyy-reader-content");
    const style = document.createElement("style");
    style.id = readerStyleId;
    style.textContent = `
      html.neyy-reader-active body{background:#f3f0e8!important}
      html.neyy-reader-active .neyy-reader-content{display:block!important;float:none!important;width:min(calc(100% - 32px),760px)!important;max-width:760px!important;margin:32px auto!important;padding:clamp(20px,4vw,48px)!important;background:#fff!important;color:#222!important;font:18px/1.85 Georgia,serif!important}
      html.neyy-reader-active .neyy-reader-content *{color:inherit!important;background-color:transparent!important;line-height:1.85!important}
      html.neyy-reader-active .neyy-reader-content img{max-width:100%!important;height:auto!important}
    `;
    document.documentElement.classList.add("neyy-reader-active");
    document.documentElement.append(style);
    return true;
  }

  async function getPageData(command, args = {}) {
    switch (command) {
      case "GET_PAGE_INFO":
        return buildPageSnapshot();
      case "GET_SELECTED_ELEMENT": {
        if (!selectedElementSelector) throw new Error("No element has been selected yet.");
        return snapshotElement(resolveElement(selectedElementSelector));
      }
      case "SELECT_RELATIVE":
        return selectRelative(String(args.selector ?? ""), String(args.relation ?? "self"));
      case "SELECT_BY_SELECTOR": {
        const element = resolveElement(String(args.selector ?? ""));
        const snapshot = snapshotElement(element);
        selectedElementSelector = snapshot.selector;
        sendPageEvent("element_selected", snapshot);
        flashElement(element, false);
        return snapshot;
      }
      case "HIGHLIGHT_ELEMENT":
        flashElement(resolveElement(String(args.selector ?? "")), args.scroll !== false);
        return { highlighted: true };
      case "REMOVE_ELEMENT": {
        const element = resolveElement(String(args.selector ?? ""));
        element.remove();
        selectedElementSelector = "";
        return { removed: true };
      }
      case "GET_COMPUTED_ALL":
        return allComputedStyles(String(args.selector ?? ""));
      case "REMOVE_STYLE_OVERRIDE":
        return removeStyleOverride(String(args.selector ?? ""), String(args.property ?? ""));
      case "SET_ELEMENT_ATTRIBUTE":
        return setElementAttribute(String(args.selector ?? ""), String(args.name ?? ""), String(args.value ?? ""));
      case "REMOVE_ELEMENT_ATTRIBUTE":
        return removeElementAttribute(String(args.selector ?? ""), String(args.name ?? ""));
      case "GET_STORAGE_ITEM": {
        const value = storageFor(String(args.area ?? "")).getItem(String(args.key ?? ""));
        return { value: value === null ? null : value.slice(0, 2000000) };
      }
      case "SET_STORAGE_ITEM": {
        const key = String(args.key ?? "");
        if (!key || key.length > 512) throw new Error("Storage keys must be 1 to 512 characters.");
        const value = String(args.value ?? "");
        if (value.length > 2000000) throw new Error("Value is too large to store from here.");
        storageFor(String(args.area ?? "")).setItem(key, value);
        return { saved: true };
      }
      case "REMOVE_STORAGE_ITEM":
        storageFor(String(args.area ?? "")).removeItem(String(args.key ?? ""));
        return { removed: true };
      case "CLEAR_STORAGE":
        return clearStorageArea(String(args.area ?? ""));
      case "SET_COOKIE": {
        const name = String(args.name ?? "").trim();
        if (!/^[^\s;=,]+$/.test(name)) throw new Error("Invalid cookie name.");
        document.cookie = `${name}=${String(args.value ?? "")}; path=/`;
        return { saved: true };
      }
      case "REMOVE_COOKIE":
        expireCookie(String(args.name ?? ""));
        return { removed: true };
      case "DELETE_INDEXEDDB":
        return await deleteIndexedDb(String(args.name ?? ""));
      case "CLEAR_RESOURCE_TIMINGS":
        performance.clearResourceTimings();
        return { cleared: true };
      case "GET_INLINE_SCRIPT": {
        const script = document.scripts[Number(args.index)];
        if (!script) throw new Error("That script is no longer in the document.");
        return { text: (script.textContent || "").slice(0, 400000) };
      }
      case "GET_STORAGE": {
        const reveal = Boolean(args.reveal);
        return {
          localStorage: serializeStorage(localStorage, reveal),
          sessionStorage: serializeStorage(sessionStorage, reveal),
          cookies: readCookies(reveal),
          indexedDB: await readIndexedDbNames()
        };
      }
      case "START_INSPECTOR":
        startInspector({ reopen: Boolean(args.reopen) });
        return { started: true };
      case "APPLY_ELEMENT_STYLE":
        return applyElementStyle(String(args.selector ?? ""), String(args.property ?? ""), String(args.value ?? ""));
      case "RESET_ELEMENT_STYLE":
        return { reset: resetElementStyles(args.selector ? String(args.selector) : null) };
      case "TOGGLE_READER_MODE":
        return { enabled: toggleReaderMode(Boolean(args.enabled)) };
      case "GET_SCROLL_PROGRESS": {
        const maximum = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
        return { progress: maximum ? Math.min(1, Math.max(0, window.scrollY / maximum)) : 0 };
      }
      case "SET_SCROLL_PROGRESS": {
        const maximum = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
        const progress = Math.min(1, Math.max(0, Number(args.progress) || 0));
        window.scrollTo(0, maximum * progress);
        return { progress };
      }
      default:
        throw new Error(`Unknown page command: ${command}`);
    }
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === "INSPECTOR_CAPTURE") {
      captureEnabled = Boolean(message.enabled);
      window.dispatchEvent(new Event(captureEnabled
        ? "__NEYY_INSPECTOR_CAPTURE_RESUME__"
        : "__NEYY_INSPECTOR_CAPTURE_STOP__"));
      if (!captureEnabled) {
        stopInspector();
        toggleReaderMode(false);
        destroyFloatingInspector();
      } else mountFloatingInspector();
      sendResponse({ ok: true, enabled: captureEnabled });
      return false;
    }
    if (message?.type === "OPEN_FLOATING_INSPECTOR") {
      showFloatingPanel()
        .then(() => sendResponse({ ok: true }))
        .catch((error) => sendResponse({ ok: false, error: error.message }));
      return true;
    }
    if (message?.type !== "PAGE_COMMAND") return undefined;
    getPageData(message.command, message.args ?? {})
      .then((result) => sendResponse({ ok: true, result }))
      .catch((error) => sendResponse({ ok: false, error: error?.message ?? "Page command failed." }));
    return true;
  });

  window.addEventListener("message", (event) => {
    if (!floatingUi || event.source !== floatingUi.frame.contentWindow) return;
    const extensionOrigin = new URL(chrome.runtime.getURL("/")).origin;
    if (event.origin !== extensionOrigin || event.data?.channel !== "NEYY_INSPECTOR_FLOATING") return;
    if (event.data.action === "module-change" && MODULE_TITLES[event.data.module]) {
      floatingUi.lastModule = event.data.module;
      setHeaderModule(event.data.module);
    } else if (event.data.action === "minimize") {
      hideFloatingPanel();
    }
  });

  if (document.documentElement) mountFloatingInspector();
  else document.addEventListener("readystatechange", () => mountFloatingInspector(), { once: true });

  window.addEventListener(eventName, (event) => {
    if (!event.detail || typeof event.detail !== "object") return;
    const payload = event.detail.payload || {};
    sendPageEvent(event.detail.type || "console", payload);
    if (payload.level === "error") bumpErrorBadge();
  });

  const emitSnapshot = () => sendPageEvent("page_snapshot", buildPageSnapshot());
  if (document.readyState === "complete") {
    setTimeout(emitSnapshot, 250);
  } else {
    window.addEventListener("load", () => setTimeout(emitSnapshot, 250), { once: true });
  }
})();

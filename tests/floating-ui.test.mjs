import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const root = new URL("../", import.meta.url);
const read = (path) => readFile(new URL(path, root), "utf8");

test("extension exposes the workbench and supplied Aether orb image to enabled pages", async () => {
  const manifest = JSON.parse(await read("manifest.json"));
  const resources = manifest.web_accessible_resources.flatMap((entry) => entry.resources);

  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.version, "1.5.0");
  assert.equal(manifest.devtools_page, undefined);
  for (const size of ["16", "32", "48", "128"]) {
    assert.equal(manifest.icons[size], `assets/icon${size}.png`);
  }
  for (const path of ["app.html", "app.css", "app.js", "ui/*.js", "lib/core.mjs", "assets/aether-orb.webp"]) {
    assert.ok(resources.includes(path), `${path} must be web accessible to the enabled page`);
  }
});

test("popup opens the current page overlay instead of creating a browser tab", async () => {
  const popup = await read("popup.js");

  assert.match(popup, /chrome\.tabs\.sendMessage\(activeTab\.id,\s*\{\s*type:\s*"OPEN_FLOATING_INSPECTOR"\s*\}\)/);
  assert.doesNotMatch(popup, /chrome\.tabs\.create\(/);
});

test("Aether overlay uses Top Layer isolation and the supplied chrome orb", async () => {
  const source = await read("content/content.js");

  assert.match(source, /host\.attachShadow\(\{ mode: "closed" \}\)/);
  assert.match(source, /host\.setAttribute\("popover", "manual"\)/);
  assert.match(source, /host\.showPopover\(\)/);
  assert.match(source, /host\.classList\.add\("aether-z-fallback"\)/);
  assert.match(source, /assets\/aether-orb\.webp/);
  assert.match(source, /bubble\.className = "bubble"/);
});

test("bottom sheet opens from below, minimizes down, and supports drag and preset resizing", async () => {
  const source = await read("content/content.js");

  assert.match(source, /panel\.className = "sheet"/);
  assert.match(source, /translate3d\(-50%,calc\(100% \+ 24px \+ var\(--kb,0px\)\),0\)/);
  assert.match(source, /\.sheet\.is-open\{transform:translate3d\(-50%,0,0\)\}/);
  assert.match(source, /ui\.panel\.classList\.remove\("is-open"\)/);
  assert.match(source, /const SHEET_STEPS = \[0\.56, 0\.78, 0\.94\]/);
  assert.match(source, /function cycleSheetHeight\(\)/);
  assert.match(source, /head\.addEventListener\("pointerdown"/);
  assert.match(source, /resizeGesture\.dismiss/);
});

test("sheet rides above the on-screen keyboard using the visual viewport", async () => {
  const source = await read("content/content.js");

  assert.match(source, /window\.visualViewport/);
  assert.match(source, /bottom:var\(--kb,0px\)/);
  assert.match(source, /setProperty\("--kb"/);
  assert.match(source, /visualViewport\?\.addEventListener\("resize"/);
});

test("orb supports tap, drag, 320ms hold and five radial quick actions", async () => {
  const source = await read("content/content.js");
  const actions = source.match(/\{ id: "(?:inspector|console|network|storage|xray)"/g) ?? [];

  assert.equal(actions.length, 5);
  assert.match(source, /window\.setTimeout\(\(\) => \{/);
  assert.match(source, /\}, 320\)/);
  assert.match(source, /bubble\.addEventListener\("pointerdown"/);
  assert.match(source, /bubble\.addEventListener\("pointermove"/);
  assert.match(source, /bubble\.addEventListener\("pointerup"/);
  assert.match(source, /snapBubbleToEdge\(\)/);
  assert.match(source, /navigator\.vibrate\?\.\(15\)/);
  assert.match(source, /radialPositions\(\)/);
  assert.match(source, /--origin-x/);
  assert.match(source, /--origin-y/);
  assert.match(source, /translate\(var\(--origin-x,0\),var\(--origin-y,0\)\) rotate\(-110deg\) scale\(\.26\)/);
  assert.match(source, /\.radial-icon svg\{width:20px;height:20px/);
  assert.match(source, /\.radial-node\.is-open\{opacity:1;pointer-events:auto/);
  assert.match(source, /item\.style\.setProperty\("--radial-delay", "0ms"\)/);
  assert.match(source, /window\.setTimeout\(\(\) => \{[\s\S]*?\}, 390\)/);
  assert.match(source, /transition:opacity 180ms ease,transform 360ms cubic-bezier/);
});

test("sheet grip is a keyboard-operable resize control with a wide touch target", async () => {
  const source = await read("content/content.js");

  assert.match(source, /grabZone\.tabIndex = 0/);
  assert.match(source, /grabZone\.addEventListener\("keydown"/);
  assert.match(source, /event\.key === "ArrowUp"/);
  assert.match(source, /event\.key === "ArrowDown"/);
  assert.match(source, /event\.key === "Home"/);
  assert.match(source, /event\.key === "End"/);
  assert.match(source, /\.grab-zone\{width:100%;height:48px/);
  assert.match(source, /\.sheet-control\{width:44px;height:44px;min-width:44px/);
});

test("the embedded app is allowed to copy to the clipboard from inside the iframe", async () => {
  const content = await read("content/content.js");
  const kit = await read("ui/kit.js");

  assert.match(content, /frame\.setAttribute\("allow", "clipboard-write; clipboard-read"\)/);
  assert.match(kit, /document\.execCommand\("copy"\)/);
});

test("radial actions hand off to the embedded app and header follows module changes", async () => {
  const content = await read("content/content.js");
  const app = await read("app.js");

  assert.match(content, /app\.html\?\$\{params\.toString\(\)\}/);
  assert.match(content, /sendFrameMessage\("select-module"/);
  assert.match(content, /sendFrameMessage\("quick-inspect"\)/);
  assert.match(content, /event\.source !== floatingUi\.frame\.contentWindow/);
  assert.doesNotMatch(content, /headerTabs|sheet-tabs/, "navigation lives inside the app, not in a second tab row");
  assert.match(app, /params\.get\("module"\)/);
  assert.match(app, /action === "select-module"/);
  assert.match(app, /action === "quick-inspect"/);
  assert.match(app, /notifyParent\("module-change"/);
});

test("layout contract: one fixed-height column where only the view scrolls", async () => {
  const html = await read("app.html");
  const css = await read("app.css");

  assert.match(html, /interactive-widget=resizes-content/);
  assert.match(html, /<main class="view" id="view"/);
  assert.match(css, /\.shell \{[^}]*display: flex;[^}]*flex-direction: column;[^}]*height: 100dvh/);
  assert.match(css, /\.view \{[^}]*flex: 1 1 0;[^}]*min-height: 0;[^}]*overflow-y: auto;[^}]*overscroll-behavior: contain/);
  assert.match(css, /\.net-list, \.net-detail \{[^}]*overflow-y: auto/);
  assert.doesNotMatch(css, /\.shell \{[^}]*overflow: hidden/);
  assert.doesNotMatch(css, /\.embedded \.topbar|\.mobile-module-bar/, "no stacked legacy chrome rows");
});

test("every feature owns its own trash and no shared button wipes unrelated data", async () => {
  const consoleSource = await read("ui/console.js");
  const network = await read("ui/network.js");
  const elements = await read("ui/elements.js");
  const storage = await read("ui/storage.js");
  const sources = await read("ui/sources.js");
  const insights = await read("ui/insights.js");
  const app = await read("app.js");

  assert.match(consoleSource, /type: "CLEAR_CONSOLE"/);
  assert.doesNotMatch(consoleSource, /CLEAR_TAB_DATA|CLEAR_NETWORK/);
  assert.match(network, /type: "CLEAR_NETWORK"/);
  assert.doesNotMatch(network, /CLEAR_TAB_DATA|CLEAR_CONSOLE/);
  assert.match(elements, /type: "CLEAR_ELEMENT"/);
  assert.match(storage, /trashButton\(/);
  assert.match(sources, /CLEAR_RESOURCE_TIMINGS/);
  assert.match(insights, /CLEAR_RESOURCE_TIMINGS/);
  assert.match(app, /CLEAR_TAB_DATA/, "the full wipe stays available, but only as an explicit palette command");
  assert.match(app, /Clear everything for this tab/);
});

test("Escape closes the radial menu or sheet and returns focus to the orb", async () => {
  const content = await read("content/content.js");
  const app = await read("app.js");

  assert.match(content, /layer\.addEventListener\("keydown"/);
  assert.match(content, /if \(floatingUi\?\.radialOpen\) closeRadialMenu\(\)/);
  assert.match(content, /else if \(floatingUi\?\.isOpen\) hideFloatingPanel\(\)/);
  assert.match(content, /ui\.bubble\.focus\(\{ preventScroll: true \}\)/);
  assert.match(app, /notifyParent\("minimize"\)/);
  assert.match(content, /event\.data\.action === "minimize"/);
});

test("picking an element slides the sheet away and brings it back with the result", async () => {
  const content = await read("content/content.js");
  const elements = await read("ui/elements.js");

  assert.match(content, /startInspector\(options = \{\}\)/);
  assert.match(content, /reopenSheet\(\)/);
  assert.match(content, /isFloatingUi\(event\)/);
  assert.match(elements, /reopen: !ctx\.isStandalone/);
  assert.match(elements, /action: "minimize"/);
});

test("minimizing waits for the sheet transition before restoring the orb", async () => {
  const source = await read("content/content.js");
  const start = source.indexOf("function hideFloatingPanel() {");
  const end = source.indexOf("async function showFloatingPanel", start);
  const body = source.slice(start, end);

  assert.ok(start >= 0 && end > start);
  assert.match(body, /ui\.panel\.classList\.remove\("is-open"\)/);
  assert.match(body, /ui\.panel\.hidden = true;\s*ui\.bubble\.hidden = false;/);
  assert.doesNotMatch(body, /ui\.bubble\.hidden = false;[\s\S]*?const finish/);
  assert.match(body, /ui\.bubble\.focus\(\{ preventScroll: true \}\)/);
});

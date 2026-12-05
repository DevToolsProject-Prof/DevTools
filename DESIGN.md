# DESIGN.md

## 1. Product Understanding

- **Product:** Aether / NEYY DevTools Overlay & Radial Assist Orb
- **One-sentence promise:** DevTools in-page yang selalu berada di lapisan paling atas halaman web, muncul mulus dari bawah layar dengan tinggi yang bisa ditarik bebas, serta bola bantu mengambang dengan menu radial melingkar.
- **Primary audience:** Web developers, reverse engineers, and scripters who need inspection and control over the active web page.
- **Primary user outcome:** Open, resize, minimize, and trigger DevTools without switching tabs or allowing host-page CSS to cover the overlay.
- **Platform:** Chromium Manifest V3 extension, with mobile-first overlay geometry and desktop Chromium capture APIs.
- **Scope:** Shadow DOM isolation, browser Top Layer, resizable bottom sheet, draggable assist orb, hold-to-open radial menu, custom ribbon iconography, and preserved existing DevTools modules.

### Evidence and confidence

| Item | Detail | Classification |
|---|---|---|
| Stacking bug | Host page styles and stacking contexts covered the old interface. | Stated |
| Bottom sheet | Opens from below, remains shorter than the viewport, and minimizes downward. | Stated |
| Resize handle | The top grip adjusts the sheet height. | Stated |
| Assist orb | Tap opens the sheet, hold opens radial actions, drag moves the orb. | Stated |
| Orb asset | Supplied monochrome chrome ribbon logo on a black field. | Observed |
| Top Layer | A manual popover is used to escape ordinary host-page stacking contexts. | Inferred implementation |
| Browser limits | A later modal dialog or later top-layer popover can still be ordered above an existing popover. | Platform constraint |

## 2. Requirements and Traceability

| User requirement | Priority | Design response | Acceptance evidence |
|---|---|---|---|
| Overlay stays above host CSS and stacking contexts | Must | Closed Shadow DOM, root appended to `document.documentElement`, manual Popover Top Layer, maximum z-index fallback | Browser smoke check against a fixture with high z-index and transformed ancestors |
| Sheet rises from the bottom and does not initially cover the page | Must | Centered sheet, `min(100vw, 980px)`, 56dvh initial height, 94dvh maximum | Page remains visible above the sheet at default height |
| Minus closes the sheet downward | Must | `translate3d(-50%, calc(100% + 24px), 0)` close state and 340ms transition | Panel exits below the viewport and orb returns |
| Orb tap opens the workbench | Must | Tap handler opens the bottom sheet | Sheet reaches its default working height |
| Orb hold exposes five radial actions | Must | 320ms press-and-hold gesture, orbit positions, radial spin from the orb center | Five nodes emerge from the orb and can be selected by release or tap |
| Orb can be moved | Must | Pointer Events, pointer capture, edge snapping | Orb remains inside the viewport and snaps to the nearest side |
| Header grip resizes the sheet | Must | Pointer capture, real-time height update, 220px minimum and 94dvh maximum | Dragging up and down changes sheet height |
| Supplied picture is the orb image | Must | `assets/aether-orb.webp` derived from the supplied image | The same ribbon mark appears on the orb and extension popup |
| Tool icons match the ribbon visual | Must | Custom inline SVG, 20px base size, 1.85px stroke, rounded caps and joins | No generic icon font or unrelated icon family |
| Controls work with keyboard and touch | Must | Native buttons, visible focus, keyboard resize, Escape-compatible app behavior, 44px targets | Keyboard and touch interaction checks |

## 3. Design Strategy and Liveliness Dials

- **ENERGY 2 / RHYTHM 2 / MOTION 3**
- **Direction:** Monochrome Ribbon & Obsidian Tactical Sheet.
- **Identity source:** supplied chrome ribbon logo. The logo supplies the material and geometry. It is not replaced by a generic technology mark.
- **Energy 2:** calm technical surfaces, readable code and restrained status color.
- **Rhythm 2:** distinct header, module navigation and workspace body without decorative sections.
- **Motion 3:** bottom-sheet travel, live resize and radial orbital expansion are the main interaction language.

### Design principles

1. **Host-proof isolation:** the website must not leak typography, selectors, colors or stacking contexts into the overlay.
2. **Thumb-first ergonomics:** the orb, resize grip, tabs and close action remain reachable on mobile.
3. **Purposeful motion:** movement communicates opening, minimizing, resizing or radial selection. No decorative loop runs continuously.
4. **Data density:** DevTools data stays readable. The sheet remains mostly solid rather than putting blur behind code and logs.
5. **Feature honesty:** browser APIs expose only what the active Chromium target supports. Missing CDP data is reported, never invented.

## 4. Layout, Geometry and Component Contracts

### Layering architecture

1. Create `#neyy-inspector-floating-host` and append it directly to `document.documentElement`.
2. Attach a **closed Shadow DOM**. Host-page CSS cannot style internal controls or the embedded workbench.
3. Set `popover="manual"` and call `showPopover()` to enter the browser Top Layer.
4. If Popover API is unavailable, fall back to `position: fixed` and `z-index: 2147483647`.
5. The top layer outranks ordinary page z-index values. A newer modal dialog or newer top-layer popover can still be above it because top-layer entries have an order. This remains a browser platform constraint.

### Bottom-sheet DevTools panel

- Position: fixed, bottom aligned, centered horizontally.
- Width: `min(100vw, 760px)`.
- Initial height: `48dvh`.
- Minimum height: 180px, adjusted when the viewport is shorter.
- Maximum height: `90dvh`.
- Top radius: 18px.
- Surface: `#09090B` at 96% opacity with a thin white border.
- Open curve: `cubic-bezier(0.22, 1, 0.36, 1)`, 340ms.
- Closed transform: `translate3d(-50%, calc(100% + 24px), 0)`.

#### Header contract

- 44px high.
- Left: supplied ribbon mark, Aether label and current module name.
- Center: 44px touch grip with a 36px visual line.
- Right: 50%, 85% height presets and minimize control.
- The grip supports pointer drag plus ArrowUp, ArrowDown, Home and End keyboard controls.
- Minimize animates the sheet down and restores the orb.

#### Quick module navigation

- Inspector
- Console
- Network
- Storage
- Preserve Log toggle

The workbench retains Sources, Performance, Security, Intelligence, Reader and Workbench modules. The quick navigation is intentionally limited to the four frequently used modules plus Preserve Log.

### Floating assist orb

- Size: 54px on narrow screens and 56px on wider screens.
- Shape: circle with a black field, silver border and supplied chrome ribbon image.
- Default position: lower-right with safe-area spacing.
- Drag: Pointer Events with pointer capture and viewport clamping.
- Snap: nearest left or right edge after drag.
- Tap: opens the sheet from below.
- Hold: at least 320ms opens the radial menu.

### Radial menu

- Five quick actions: Inspector, Console, Network, Storage and X-Ray.
- Nodes expand from the orb center along a screen-aware arc.
- Target radius scales with the shorter viewport dimension and is bounded to avoid clipping.
- Nodes rotate from -110 degrees to their resting angle and scale from 0.26 to 1.
- Stagger: 28ms between nodes.
- Press and drag over a node, then release to invoke it. A node can also be tapped after opening the radial menu.
- Tap the scrim to close the menu.
- Haptic feedback uses `navigator.vibrate(15)` only when supported.

### Custom iconography

Custom inline SVG icons use a 20px base box and `stroke-width="1.85"`, with round caps and joins.

1. Minimize: two precise horizontal strokes.
2. Inspector: corner reticle and pointer mark.
3. Console: geometric prompt and cursor.
4. Network: opposing data-flow arrows.
5. Storage: stacked data cylinders.
6. X-Ray: layered wireframe and central focus point.

## 5. Visual Tokens and Anti-Slop Rules

| Token | Value | Purpose |
|---|---|---|
| Obsidian | `#09090B` | Main orb and sheet surface |
| Surface | `#121317` | Radial icon surface and internal grouping |
| Elevated | `#1A1C22` | Hover and active control surface |
| Hairline | `rgba(255, 255, 255, 0.13)` | Sheet separation |
| Primary text | `#F4F4F6` | Main copy and data |
| Muted text | `#9CA3AF` | Metadata and secondary labels |
| Silver | `#E4E4E7` | Primary visual accent and icon strokes |
| Signal | `#38BDF8` | Real active capture or focus state only |

- Glass cap: blur is limited to the radial scrim, at 12px. The DevTools sheet stays solid for code readability.
- No full-screen gradient, ambient glow field, generic grid pattern or decorative status pulse.
- Borders and text must meet the Anti-Slop WCAG AA checks. Interactive boundaries must remain distinguishable from adjacent surfaces.
- Every interactive control has a real action, an accessible name and a visible focus state.
- Reduced-motion preference replaces travel and spin with near-instant transitions.
- No horizontal overflow. Mobile is a designed state, not a scaled-down desktop layout.
- Touch targets stay at least 44px in both dimensions.

## 6. Existing DevTools Feature Contract

Aether is a presentation and interaction layer over NEYY Inspector. It must not remove existing modules or reduce the information available from the DevTools Protocol.

- Network capture continues to use `chrome.debugger` and CDP.
- Raw request and response headers, cookie data, request payloads, response bodies and WebSocket frames remain available where Chromium exposes them.
- Preserve Log remains independent of sheet visibility and survives supported navigation events for the active tab session.
- The overlay UI does not sanitize or rewrite Network records.
- The app reports unavailable browser data as unavailable instead of fabricating values.

## 7. Verification Contract

Before delivery:

- Run JavaScript syntax checks for all extension scripts.
- Parse `manifest.json` and verify every referenced local resource exists.
- Run the full Node test suite, including Preserve Log and CDP regressions.
- Verify the ZIP archive with `unzip -t`.
- Exercise viewport layouts at narrow phone, wider phone, tablet and desktop widths.
- Inspect keyboard focus, resize keys, reduced-motion behavior, the orb hold gesture and bottom-sheet transitions.
- Report simulated checks separately from live browser tests. Do not claim live interaction unless it was actually run in Chromium.


## 9. Version 1.5 Mobile Workbench Contract

Why: on a 390px-wide phone the 1.4 layout left roughly 100px of working area under four stacked bars, and the content region had no bounded height, so panels were clipped instead of scrolling.

### Layout contract

1. `.shell` is a fixed-height flex column (`100dvh`). It never scrolls.
2. Fixed rows: module chips (about 50px) and one per-module toolbar (about 54px). An optional dock (Console prompt) sits at the bottom.
3. `.view` is the only scroller: `flex: 1 1 0; min-height: 0; overflow-y: auto; overscroll-behavior: contain`. Network is the one exception: its list and detail panes each scroll, so reading a request never loses the list position.
4. Nothing else sets `overflow: hidden` on an ancestor of scrolling content. A source-level test guards this.
5. Re-renders preserve scroll position. Console follows the newest message only while the reader is already at the bottom, otherwise a jump pill appears.

### Per-feature trash

| Feature | Trash clears | Never touches |
|---|---|---|
| Console | console messages and prompt history entries in the log | network, selection |
| Network | finished requests and captured bodies (in-flight stay) | console, selection |
| Elements | selected element and temporary page overrides | console, network |
| Storage | one section (two-tap confirm), or all page storage from the toolbar (two-tap confirm) | console, network |
| Sources / Performance | the page's Resource Timing buffer | console, network |

Only the command palette ("Clear everything for this tab") and the popup wipe everything.

### Visual language

Obsidian graphite surfaces, one sky-blue accent for active state and primary actions, semantic red / amber / green only for status. UI text 13px, data text 12px monospace, touch targets 36 to 44px, chips and toolbars swipe horizontally rather than wrapping.

# Aether | NEYY Inspector 1.5.0

Aether is the in-page overlay for NEYY Inspector. It uses the supplied chrome-ribbon mark as a floating assist orb, then opens the existing developer workbench in a resizable bottom sheet. The overlay is isolated in a closed Shadow DOM and promoted into the browser Top Layer through a manual Popover.

The workbench keeps Console, full Network capture, Elements, Sources, Storage, Performance, Security, Intelligence, Reader and Workbench tools. The overlay changes how the tools open and move. It does not remove their capture capabilities.

## What changed in 1.5.0

A full mobile-first redesign of the workbench. The old layout stacked a sheet header, a second tab row, a module bar and a module heading above the content, and the content area had no bounded height, so most panels were clipped and could not scroll on a phone.

- **Everything scrolls.** The app is one fixed-height column: module chips, a per-module toolbar and a single scrolling view (the Network list and detail scroll independently). Scroll position is kept across live updates.
- **One trash per feature.** Console, Network, Elements, Storage, Sources and Performance each have their own trash icon and each clears only its own data. Console clears only console messages. Network clears finished requests and captured bodies and keeps in-flight ones. Destructive actions on live site data (Storage) ask for a second tap. The old global "clear everything" lives only in the command palette and the popup.
- **Slim overlay.** The sheet header is one 48px row. Navigation moved into the app as swipeable module chips. The whole header is the drag handle, drag far enough down to dismiss, and the sheet rides above the on-screen keyboard.
- **Pick elements without the sheet in the way.** Starting the picker slides the sheet down; the result slides it back up. Tap the orb to cancel.
- **Copy works inside the iframe** (clipboard permission plus a fallback), which was a silent failure before.
- **Error badge** on the orb counts new console errors while the sheet is closed.

### New and stronger tools

- **Console:** level chips with counts, text and regex filter, grouping of repeated messages, per-message copy, collapsible long messages and stack traces, newest-at-bottom live tail with a jump pill, and a **JavaScript prompt** with history. Expressions run in the page's own world (supports top-level `await`); if the page's CSP blocks `eval`, the extension falls back to a temporary DevTools Protocol evaluation.
- **Network:** card list with a mini waterfall, type and error filters, search, Headers / Payload / Response / Cookies / Timing / Messages tabs, query-parameter and form-payload tables, in-response search, image preview, phase timing bars, **Copy as cURL / fetch()**, and a side-by-side layout on wide screens.
- **Elements:** tappable ancestor breadcrumb, parent / child / sibling navigation, highlight on page, box model diagram, attribute add / edit / remove, multi-declaration live CSS with a removable override list, filterable computed styles (including all properties), XPath, and hide / remove element. Selectors are now full unique paths, so re-selection no longer lands on the wrong element.
- **Storage:** add, edit, format and delete Local Storage, Session Storage and cookie entries, delete IndexedDB databases, search across everything, and per-section clear.
- **Sources:** open any script, stylesheet or inline script in a viewer with line numbers, search, copy and download.
- **Performance:** Web Vitals (FCP, LCP, CLS, TTFB), DOM node count, JS heap, resources by initiator, slowest resources and long tasks.

## Aether overlay

- Tap the floating ribbon orb to open the DevTools sheet from the bottom of the page.
- Press and hold the orb for 320ms to open the radial menu. Inspector, Console, Network, Storage and X-Ray actions expand from the orb center.
- Drag the orb to move it. On release, it snaps to the nearest screen edge.
- Drag anywhere on the sheet header to resize it. The chevron button cycles 56%, 78% and 94% of the viewport. The minus control animates the sheet downward, then restores focus to the orb. Press Escape to close the radial menu or minimize the sheet.
- The sheet starts at 56dvh and stops at 94dvh. It is never forced to cover the full viewport when opened.
- The overlay uses the manual Popover Top Layer when supported, with a maximum-z-index fallback. The closed Shadow DOM protects internal styles from host-page selectors.
- Keyboard users can focus the resize grip and use ArrowUp, ArrowDown, Home and End. Focus returns to the orb after the sheet has finished closing. Reduced-motion preference shortens the sheet and radial transitions.

The Top Layer is above normal page stacking contexts. A newer modal dialog or newer top-layer popover opened by the website can still be ordered above an existing popover. That behavior belongs to the browser's top-layer ordering model.

## Install

1. Download and extract the ZIP.
2. Open the Chromium extension manager and enable Developer Mode.
3. Choose **Load unpacked** and select the extracted `neyy-inspector` directory.
4. Accept Chrome's **debugger** permission warning. NEYY Inspector needs the Chrome DevTools Protocol to inspect raw network traffic and browser cookie data.
5. Open a regular HTTP or HTTPS website, open the extension popup, and choose **Enable on this site**.
6. Tap the floating ribbon orb. Open Network and choose **Start Full Capture**.

The extension requests page host access per site. The `debugger` permission is required in the manifest and cannot be requested as an optional permission in Chrome. Chrome therefore displays a stronger permission warning when the extension is installed or updated. Full Capture attaches a DevTools Protocol session to the selected tab. Only one debugger session can control a tab at a time; an already-open native DevTools session can prevent attachment or detach the extension session.

## Full Network capture

Full Capture uses `chrome.debugger` and the Chrome DevTools Protocol Network and Storage domains, not the limited `webRequest` event stream. It starts when you activate it. It does not reconstruct traffic that happened before capture began.

For each captured request, the Network panel can expose:

- The full URL, including query strings, method, status, resource type, initiator, timing, protocol, remote address, cache and service-worker metadata.
- Raw request headers, including `Authorization`, `Cookie`, proxy authorization and custom authentication headers.
- Raw response headers, including `Set-Cookie`, plus the original response header block where Chromium provides it.
- Request payloads returned by the DevTools Protocol, including URL-encoded, JSON, GraphQL and ordinary form bodies when Chromium exposes them.
- Full response bodies returned by `Network.getResponseBody`, including base64-encoded binary content. Text and JSON responses are shown in the panel; large text responses have a compact preview plus a full-body download, and binary responses are downloadable without text corruption.
- Cookie association and blocked-cookie metadata, and WebSocket handshake/frame data where Chromium emits it.

The Storage module's **Read full browser cookie jar** action uses `Storage.getCookies`. It shows the cookie fields exposed by Chromium, including values and `HttpOnly` cookies, along with domain, path, expiry, Secure, SameSite and partition metadata.

The browser's DevTools Protocol has finite in-memory buffers. NEYY Inspector requests a 512 MiB total network buffer, up to 100 MiB per resource, and up to 100 MiB of request post data in the request event. Extremely large resources can exceed the browser buffer. Chromium's `Network.getRequestPostData` omits uploaded file bytes from multipart requests. The extension also retains any `postDataEntries` byte/blob references supplied by Chromium, but a blob handle is not itself a guarantee that the original file bytes can be read back. Some browser-internal traffic, downloads, cache paths, streaming responses and restricted targets may not expose a retrievable body. When a response body is unavailable, the request detail reports the browser error rather than fabricating content. Durable message buffering is enabled where supported so bodies can survive cross-process navigation.

The extension does not redact Network URLs, headers, cookies, request payloads or response bodies once Full Capture is active. Page snapshots still sanitize token-like URL parameters and password-field names; that separate page-summary behavior does not affect the Network records. It cannot promise byte-for-byte visibility into every browser subsystem and exposes what the active Chromium target and DevTools Protocol return.

## Preserve Log

Preserve Log is enabled by default. Console and Network metadata are stored in `chrome.storage.session` per tab. Request and response bodies are stored in extension IndexedDB, keyed by tab and request. Records survive full page reloads, same-document History API route changes and service-worker restarts during the current browser session. Closing a tab removes its session records and captured bodies. Turning Preserve Log off clears that tab's prior entries on the next full navigation or History API route change.

When a site is enabled, NEYY Inspector registers persistent `document_start` page scripts for that site's permission pattern. The bridge and floating bubble are reattached after full navigations. A navigation to a different host is not instrumented unless that host is separately enabled.

## Tools

- **Console:** page console methods, uncaught errors, unhandled rejections, long-task notices, navigation entries and your own JavaScript prompt results. Events emitted before the bridge is installed cannot be recovered.
- **Network:** raw request and response headers, cookies, request payloads, response bodies, timing, cache details, protocol metadata, redirects and WebSocket frames where available. Response bodies can be downloaded in full.
- **Elements:** page-level element picker, selector, XPath and HTML snapshot, box model, editable attributes, computed styles and temporary inline CSS overrides.
- **Sources:** script and stylesheet references, Resource Timing entries and a text viewer for scripts and stylesheets. The viewer fetches with the extension's own page access, so a resource the extension cannot reach (for example a cross-origin host without CORS) reports the error instead of showing content. This is not a replacement for Chromium's source debugger.
- **Storage:** Local Storage, Session Storage and document-visible cookies show raw values and can be edited, added and deleted. The CDP browser cookie jar exposes full cookie values, including HttpOnly cookies where returned. IndexedDB shows database names and can delete a database. There is no IndexedDB record editor.
- **Performance:** Web Vitals, Navigation Timing, Resource Timing, transfer sizes and Long Tasks.
- **Security:** limited checks for HTTP documents, visible mixed content, insecure form actions and password fields on HTTP pages. This is not a full security audit.
- **Reader:** extracts the page's main text and can apply a temporary reading layout.
- **Notes:** local page notes, tab workspaces, bookmarks and a manual terminology glossary.

## Data and privacy

NEYY Inspector has no remote backend and does not upload captured records. However, Full Capture intentionally stores secrets without redaction: authorization tokens, cookies, signed query parameters, request payloads and response bodies can contain credentials, personal information or session material. Treat a capture as sensitive. Enable it only on pages you control or are authorized to debug. Do not share exported captures without reviewing them.

Network metadata, including raw URLs and headers, is stored in `chrome.storage.session`; full request and response bodies are stored in extension IndexedDB. Both remain in the local browser profile. The Storage module's raw browser cookie list is loaded into the current inspector session for display and export. Clearing the current tab removes its console records, Network metadata, cookie snapshot and stored bodies. Closing the tab removes its per-tab session data and bodies. Persistent notes, bookmarks, workspaces and glossary entries have separate controls.

## Browser support and limits

This build targets desktop Chromium with Manifest V3, `chrome.debugger`, content-script injection, extension iframes and per-site host permissions. Flat target sessions for out-of-process frames depend on the Chromium version and target support. The UI is designed for phone-sized screens in Chromium-based mobile browsers that support extensions (for example Kiwi Browser) as well as desktop Chromium. Chrome for Android does not run extensions. Full CDP capture and the JavaScript prompt's CSP fallback need `chrome.debugger`, which not every mobile browser exposes; the rest of the workbench does not depend on it.

The extension cannot inspect browser-internal pages such as `chrome://` pages or the browser store. Closed shadow roots, isolated contexts and restricted frames limit page inspection. The element picker currently inspects the main frame.

## Tests

Run the utility and service-worker regression tests with Node.js:

```sh
node --test tests/*.test.mjs
```

The suite covers Preserve Log, per-site script registration, snapshot redaction, CDP attachment, raw Authorization/Cookie/Set-Cookie capture, request payloads, response bodies, cookie retrieval and detach behavior, the per-panel clear commands (each must leave unrelated data alone), the JavaScript prompt including its CSP fallback, sender checks for privileged messages, and the layout contract that keeps every panel scrollable. The fixture at `tests/fixture.html` emits console output, performs a same-origin fetch and writes test values to local storage. Load the unpacked extension and use the fixture for a manual browser smoke test.

## Permissions

- `storage`: session records, preferences, notes and workspaces.
- `tabs`: active page identity and tab workspaces.
- `scripting`: page bridge and floating inspector injection on enabled sites, and running JavaScript prompt expressions in the page.
- `webNavigation`: Preserve Log and page reinjection across navigation.
- `debugger`: attach Chrome DevTools Protocol to a selected tab for full Network, response bodies and browser cookies. Chrome requires this as a manifest permission.
- Optional HTTP/HTTPS host access: granted per site from the extension popup.

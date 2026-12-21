# CopyDom Overlay — Chrome Extension (Manifest V3)

A **zero-server, zero-intrusion** visual feedback overlay for *any* web page. It is
the browser-side companion to the `frontend-builder` skill and needs **no changes
to the target project** (no npm package, no layout edits, no build step) and **no
background server, MCP bridge, or network connection**. Feedback lives in the
browser and is copied as clean structured Markdown ready to paste into Claude
Code, Codex, Cursor, or Antigravity.

Click the extension icon on any `http(s)://` tab (or press `Cmd+Shift+.` on
macOS / `Ctrl+Shift+.` on Windows & Linux) to toggle the overlay:

- **Edit** — hover-highlight elements and click to select one
- **Pause animations** — freeze CSS animations / transitions while inspecting
- **Area** — drag a rectangle to annotate multiple elements at once
- **Hide markers** — show/hide the numbered annotation badges (1, 2, …)
- **Capture screenshot** (camera icon) — hides the overlay for one frame, captures the visible tab via `activeTab`, crops to the selected/last-annotated element (or the full viewport), and copies the PNG to the clipboard; falls back to downloading `copydom-capture.png`. Images are never embedded in the exported Markdown.
- **Copy Markdown** — copy all annotations as structured Markdown for your agent; appends a `## Recent Console / Runtime Errors` section when the page logged errors while the overlay was active
- **Clear all** — remove all annotations for the current page (also clears the captured runtime error buffer)
- **Close** — deactivate the overlay until the icon is clicked again
- A floating **A pill** (bottom-right) collapses/expands the toolbar while active

Selecting an element (or dragging an area) opens a comment popover anchored next
to the target. Adding a comment stores it locally, drops a numbered marker on the
element, and copies that annotation's Markdown to your clipboard right away.
**Copy Markdown** copies every annotation on the page. Nothing is sent over the
network.

---

## Install (load unpacked)

1. Get the extension folder: run `npx github:nathanprogsun/frontend-builder setup`
   to print the local `extends/` path, download it from
   [GitHub Releases](https://github.com/nathanprogsun/frontend-builder/releases),
   or use the `extends/` folder from a repository checkout.
2. Open `chrome://extensions`.
3. Enable **Developer mode** (top-right toggle).
4. Click **Load unpacked**.
5. Select that `extends/` folder (the one containing `manifest.json`).
6. Pin the **CopyDom Overlay — frontend-builder** icon from the extensions menu.

Chrome loads it with no warnings: all icons (`icons/icon16.png`, `icon32.png`,
`icon48.png`, `icon128.png`) and the MV3 manifest are included.

> Requires Chrome 111+ (for `chrome.scripting.executeScript({ world: "MAIN" })`).

---

## Use it

1. Open any page (a local Next.js/Vite dev server, a preview deployment, or any
   `https://` site).
2. Click the extension icon — the toolbar appears (bottom-center) and shows
   `Local` mode with the current annotation count.
3. Hover an element and click it, or enable **Area** and drag a box.
4. Type what should change in **What should change?** and click **Add** (or press
   `⌘/Ctrl + Enter`). A numbered marker appears over the element and the
   annotation's Markdown is copied to your clipboard.
5. Paste the Markdown into Claude Code, Codex, Cursor, or Antigravity. The skill
   uses the React/Vue component stack, CSS selector, and computed styles to
   pinpoint the source component directly.
6. Add more annotations if needed, then click **Copy Markdown** to copy all of
   them at once. When the agent is done, use **Clear all** to remove the markers.

### Markdown output

**Copy Markdown** produces clean, agent-friendly Markdown:

```markdown
## Page Feedback: My App

**URL:** http://localhost:3000/
**Viewport:** 1440×900

### 1. Make this CTA larger

- **Element:** `button.primary "Get started"`
- **CSS Selector:** `html > body > main > section.hero > button.primary`
- **Element Path:** `main > section > button.primary`
- **React Components:** `<HomePage> <Hero> <CTA>`
- **Source:** `components/cta.tsx:18`
- **Computed Styles:**
  - `display`: `inline-flex`
  - `fontSize`: `14px`
  - `padding`: `10px 18px`
- **Nearby Text:** Get started
- **Bounding Box:** `{"x":120,"y":420,"width":160,"height":44}`

---
```

Area annotations include `- **Type:** Area selection` and a `Matching Elements`
list instead of a single selector.

When the page logs uncaught errors, unhandled promise rejections, or
`console.error` calls after the overlay is activated, **Copy Markdown** appends:

```markdown
## Recent Console / Runtime Errors

- **error** (2026-01-01T00:00:00.000Z): `TypeError: Cannot read properties of undefined`
```

The buffer keeps the last 5 unique messages (each truncated to 300 chars), lives
only in memory in the page, and is never sent anywhere. It is cleared by **Clear
all** or on page reload.

### Host-native alternative

You can collect the same visual feedback with a host-native picker such as
**Antigravity's `@Quote`** (locator + styles). The extension exists for any URL
and for cases where you must not touch the project source.

---

## How it works

```text
extends/
├── manifest.json      # MV3 (0.1.0-alpha.2): activeTab, scripting, storage only (no host permissions)
├── background.js      # Action click / shortcut -> inject or toggle; COPYDOM_CAPTURE_TAB via activeTab; no network
├── probe-main.js      # MAIN world: React Fiber + Vue stack probe, runtime error ring buffer
├── content-ui.js      # ISOLATED world: Shadow DOM UI, screenshot crop, Markdown export
├── icons/             # PNG icons (16 / 32 / 48 / 128)
└── README.md
```

**Injection flow (on extension icon click):**

1. `background.js` first sends `{ type: "COPYDOM_TOGGLE" }` to the active tab.
2. If no content script is listening yet, it injects:
   - `probe-main.js` with `world: "MAIN"` (so it can read React/Vue internals), then
   - `content-ui.js` with `world: "ISOLATED"`,
   and sends the toggle again to activate the overlay.
3. Later clicks only send the toggle message — the overlay deactivates/reactivates
   without re-injecting.

**Component probing:** `content-ui.js` temporarily sets
`data-copydom-probe="<token>"` on the selected element and dispatches a
`CustomEvent("copydom-extension:probe-request")` on `document`. `probe-main.js`
(MAIN world) finds the element, walks React Fiber (`__reactFiber$…`,
`__reactContainer$…`) and Vue instances (`__vueParentComponent` / `__vue__`), then
replies with `CustomEvent("copydom-extension:probe-response")` containing:

- `reactComponents` — e.g. `<ChatApp> <Sidebar> <SidebarContent>`
- `vueComponent` / `vueComponents` — e.g. `App > Sidebar`
- `sourceFile` — e.g. `src/components/Sidebar.tsx:42` when dev source info is available (React 19 `_debugStack` is used as a fallback when `_debugSource` is absent)

The temporary attribute is removed immediately after the probe.

**Keyboard shortcut:** `_execute_action` uses `Ctrl+Shift+Period`
(`Command+Shift+Period` on macOS), which triggers the same toggle as clicking
the toolbar icon. Change it anytime at `chrome://extensions/shortcuts`.

**Screenshot capture:** clicking the camera button dispatches
`{ type: "COPYDOM_CAPTURE_TAB" }` to `background.js`, which calls
`chrome.tabs.captureVisibleTab` (covered by the `activeTab` grant — no new
permissions). The overlay is hidden for the capture frame, the PNG is cropped to
the selected/last-annotated element's `boundingBox` using
`window.devicePixelRatio`, and copied via the Clipboard API; if image clipboard
write fails it downloads `copydom-capture.png` instead.

**Shadow DOM isolation:** the entire toolbar, highlight box, markers, popover,
toast and pill live inside `#copydom-extension-root`'s shadow root with
`:host { all: initial; }`, so page CSS cannot leak in and overlay CSS cannot leak
out. Nothing is added to the page until the icon is clicked. The only optional page
mutation is a single `<style id="copydom-extension-pause-style">` while
**Pause animations** is on — it is removed when toggled off or when the overlay
closes.

**Pure local mode:** `content-ui.js` never calls `fetch` or contacts a server.
Annotations are persisted per URL in `chrome.storage.local` under
`copydom-ext:v1:<origin><pathname><search>`, so markers survive reloads on the
same page. Copying uses the Clipboard API (with a legacy `execCommand` fallback),
so strict page CSP / CORS rules never block feedback export.

---

## Permissions

| Permission | Why |
| --- | --- |
| `activeTab` | Inject the overlay only when you click the extension icon |
| `scripting` | `executeScript` for `probe-main.js` (MAIN) and `content-ui.js` (ISOLATED) |
| `storage` | Persist annotations per page in the browser |

The extension declares **no** `host_permissions`, no `content_scripts`, no
`web_accessible_resources`, and no popup — nothing runs on a page until you click
the icon, and no host or network access is requested. Restricted pages
(`chrome://`, `chrome-extension://`, `about:`, Chrome Web Store) cannot be
scripted by Chrome.

---

## Troubleshooting

- **Clicking the icon does nothing** — the active tab must be a regular `http://`
  or `https://` page (not `chrome://extensions`, the New Tab page, or the Chrome
  Web Store).
- **No React/Vue component stack** — production builds strip dev source info;
  `reactComponents` still resolves when fiber names exist, and `sourceFile` is
  often `null` in Next.js production builds. Use `elementPath`, `nearbyText`, and
  `cssClasses` as hints.
- **Reloaded the extension while a tab was open** — reload the tab, then click the
  icon again so the new content script is injected.
- **Copy fails** — click anywhere on the page first (clipboard writes need user
  activation) and use **Copy Markdown**.
- **Overlay not visible on an SPA route change** — annotations are stored per URL;
  markers re-attach on reload.
- **Extension path missing** — reinstall from
  `github:nathanprogsun/frontend-builder`, download the extension from
  [GitHub Releases](https://github.com/nathanprogsun/frontend-builder/releases),
  or use the local `extends/` folder.
  `npx github:nathanprogsun/frontend-builder doctor` prints the expected path.

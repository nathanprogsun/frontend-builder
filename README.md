# frontend-builder

**An ultra-minimal, zero-server, zero-intrusion v0 workflow for your coding agent.**
Next.js App Router + shadcn/ui scaffolding, real design-token extraction from
reference websites, and zero-drift visual feedback through a bundled Chrome
extension that copies structured Markdown — no background service, no MCP bridge,
no npm overlay in your project, no Electron app, no cloud sandbox.

Works with **Claude Code**, **Codex**, **Cursor**, and **Antigravity**.

```bash
npx github:nathanprogsun/frontend-builder install-skill    # 1. add the skill to your host agent
npx github:nathanprogsun/frontend-builder create my-app    # 2. scaffold a clean Next.js + shadcn/ui project
npx github:nathanprogsun/frontend-builder setup            # 3. print the Chrome extension path + load steps
npx github:nathanprogsun/frontend-builder extract <url>    # 4. pull real colors, fonts, radii & screenshots
npx github:nathanprogsun/frontend-builder verify [url]     # 5. audit runtime, layout & token fidelity
```

These commands fetch `frontend-builder` directly from GitHub. If you prefer a
global install, run `npm install -g github:nathanprogsun/frontend-builder` and
then invoke `frontend-builder <command>`.

## Why

1. **Text-only skills drift when editing.** Without DOM → source anchors, agents
   grep the whole repo, guess the wrong file, edit the wrong sibling card, or
   rewrite large JSX blocks. `frontend-builder` pairs a CSS selector, React/Vue
   component stack, and computed styles (from the bundled Chrome extension or a
   host-native picker like Antigravity `@Quote`) with an anti-drift editing
   protocol.
2. **Templates feel like AI templates.** Replicating a real commercial site by
   eyeballing a screenshot guesses colors, sizes, radii and shadows.
   `token-extractor-core.js` reads the real computed styles in a browser and
   clusters them into semantic tokens mapped to shadcn/ui CSS variables.
3. **Full app builders require leaving your workflow or running servers.**
   `frontend-builder` lives inside the agent you already use, needs no
   background process, never modifies your project for feedback tooling, and is
   MIT licensed.

## Requirements

- **Node.js ≥ 20** (24 LTS recommended)
- A coding agent: **Claude Code**, **Codex**, **Cursor**, or **Antigravity**
- **Google Chrome** (for the bundled Chrome extension and the optional CLI
  extract fallback; the host agent's built-in browser needs nothing)
- **Playwright** is **optional** and never a dependency of this package. Install
  it only if you want `frontend-builder extract <url>` without a host browser
  (it reuses local Chrome first).

## Quick start

### 1. Install the Agent Skill + Plugin

```bash
npx github:nathanprogsun/frontend-builder install-skill
```

Installs a **single canonical copy** into `.agents/skills/frontend-builder` (or
`~/.agents/skills/frontend-builder` with `--scope global`) and creates
**symlinks** for **Claude Code** (`.claude/skills/frontend-builder`),
**Cursor** (`.cursor/skills/frontend-builder`), and **Antigravity**, while
**Codex** reads `.agents/skills/` directly. Non-interactive default (`--yes`)
installs for all hosts at project scope.

In **Claude Code**, the installed folder also acts as a **Plugin** exposing 5
modular, on-demand sub-skills (progressive disclosure — only loaded when
needed):

- `frontend-builder:create` — scaffold clean Next.js + shadcn/ui project
- `frontend-builder:extract` — extract tokens, `.dark` theme, sections & `--assets`
- `frontend-builder:build` — Spec-Then-Build layered implementation
- `frontend-builder:edit` — zero-drift CopyDom / `@Quote` surgical edits
- `frontend-builder:verify` — automated audit gate + `--diff` pixel comparison

Restart the agent, then ask:

> "Use frontend-builder to build a landing page for …"

Alternative install paths:

```bash
# Claude Code marketplace plugin install
/plugin install frontend-builder --marketplace nathanprogsun/frontend-builder

# Repository-native skill install
npx skills add nathanprogsun/frontend-builder
```

The repo ships `.claude-plugin/plugin.json` + `marketplace.json` and
`skills.sh.json` pointing at `./skill`, so all install paths work.

### 2. Create a project (0 → 1)

```bash
npx github:nathanprogsun/frontend-builder create my-app
cd my-app && npm run dev
```

The embedded template is pure source (~a few hundred KB, copied in milliseconds)
with **Next.js App Router + TypeScript + Tailwind CSS + shadcn/ui + Lucide
icons** and semantic CSS variables in `app/globals.css`. It has **no feedback
package, no dev overlay, and no layout mount** — your project stays clean.
Dependencies install automatically using your detected package manager (`npm`,
`pnpm`, `yarn`, or `bun`; override with `--pm` or skip with `--no-install`).

### 3. Load the zero-server Chrome extension

```bash
npx github:nathanprogsun/frontend-builder setup
```

`setup` is a **read-only guide** — it modifies no project files, config, or
`package.json`. It prints the path to the bundled `extends/` extension folder
(in this repository and its GitHub Releases) and the steps to load it. If you
are not using a clone or `npx` cache, download the Chrome extension from
[GitHub Releases](https://github.com/nathanprogsun/frontend-builder/releases)
and load the unpacked folder, or use the local `extends/` folder:

1. Open `chrome://extensions`.
2. Enable **Developer mode**.
3. Click **Load unpacked** and select the `extends/` folder.
4. Open your app in Chrome, click the extension icon, and annotate elements.

The extension runs entirely in the browser: **no localhost server, no health
polling, no network requests, and no host permissions**. Add comments to
elements or dragged areas, numbered markers appear on the page, and **Copy
Markdown** puts clean structured feedback on your clipboard:

```markdown
## Page Feedback: My App

**URL:** http://localhost:3000/
**Viewport:** 1440×900

### 1. Make this CTA larger

- **Element:** `button.primary "Get started"`
- **CSS Selector:** `html > body > main > section.hero > button.primary`
- **React Components:** `<HomePage> <Hero> <CTA>`
- **Computed Styles:**
  - `display`: `inline-flex`
  - `fontSize`: `14px`
- **Bounding Box:** `{"x":120,"y":420,"width":160,"height":44}`

---
```

Paste it straight into Claude Code, Codex, Cursor, or Antigravity. On
**Antigravity**, you can also use the host-native `@Quote` element picker
(locator + styles) instead of the extension — the skill accepts either. No MCP
registration or background server is required for any host.

### 4. Extract real tokens from a reference website

```bash
npx github:nathanprogsun/frontend-builder extract https://example.com
npx github:nathanprogsun/frontend-builder extract https://example.com ./tokens   # optional outputDir
```

Writes (to `.frontend-builder/` by default):

- `.frontend-builder/reference-tokens.json` — colors, typography scale, radii,
  shadows, container width, section padding, **motion tokens** (top transition
  durations/easings), CSS variables, landmarks
- `.frontend-builder/shadcn-theme.css` — deterministic Tailwind v4 `@theme inline`
  + `:root` shadcn/ui variables with WCAG contrast-picked foregrounds; apply it
  directly in `app/globals.css`
- `.frontend-builder/DESIGN.md` — concise design-system brief for coding agents
  (palette, typography + Google Font fallbacks, shape/spacing, motion,
  interactions, page landmarks, section breakdown, iconography, do's & don'ts)
- `.frontend-builder/desktop.png` — 1440×900 first screen
- `.frontend-builder/mobile.png` — 390×844 first screen
- `.frontend-builder/sections/NN-*.png` — up to 8 per-section desktop
  screenshots (header, main sections, footer), including below-the-fold sections

If the host agent has a built-in browser that can inject scripts, the skill uses
that first (no install needed). **Antigravity:** its built-in browser subagent
runs in an isolated sandbox and does not support `page.evaluate` /
`addScriptTag` injection — in Antigravity, extract tokens with
`npx github:nathanprogsun/frontend-builder extract <url>` (or a Chrome DevTools MCP browser) and use
the built-in browser for rendering/preview and visual acceptance. The CLI is
also the fallback for other hosts: if Playwright is missing it prints
`npm install -D playwright` and exits non-zero; it tries local Chrome
(`channel: "chrome"`) before any bundled Chromium. **Captcha / Cloudflare
challenge pages abort immediately** with a message to open the URL in a visible
browser — nothing attempts to bypass them.

### 5. Verify your running app

After building or editing a page, audit the running dev server (default
`http://localhost:3000`):

```bash
npx github:nathanprogsun/frontend-builder verify
npx github:nathanprogsun/frontend-builder verify http://localhost:3000 --tokens ./tokens/reference-tokens.json
```

`verify` inspects desktop `1440×900` and mobile `390×844` and prints a
structured PASS / WARN / FAIL report:

- **Runtime health** — `console.error` and uncaught `pageerror` counts + messages
- **Layout health** — horizontal overflow (`scrollWidth > innerWidth` + `overflowPx`)
  and broken images (`img.complete && img.naturalWidth === 0`)
- **Design fidelity** — when `.frontend-builder/reference-tokens.json` (or
  `--tokens <path>`) exists, compares `colors.canvas`, `colors.accent`,
  `colors.textPrimary`, `typography.scale.h1.fontSize`, and WCAG contrast of
  `textPrimary` on `canvas` (must be ≥ `3.0:1`)

It exits non-zero on hard failures (HTTP ≥ 400, horizontal overflow, broken
images, runtime errors) or failed fidelity checks. Playwright is used the same
way as `extract` (local Chrome first, fail-fast with install guidance if
missing).

## Supported hosts

| Host | Project skill path | Global skill path | Visual feedback |
| --- | --- | --- | --- |
| **Claude Code** | `.claude/skills/` | `~/.claude/skills/` | Chrome extension (`extends/`) Copy Markdown |
| **Codex** | `.agents/skills/` | `~/.agents/skills/` | Chrome extension (`extends/`) Copy Markdown |
| **Cursor** | `.cursor/skills/` | `~/.cursor/skills/` | Chrome extension (`extends/`) Copy Markdown |
| **Antigravity** | `.agents/skills/` | `~/.gemini/config/skills/` | Chrome extension (`extends/`) or `@Quote` |

The installed skill lives at `<skill dir>/frontend-builder/` and contains
`SKILL.md`, `references/`, and `extractor/`.

## How the skill works

```mermaid
sequenceDiagram
    actor User as User
    participant Browser as Chrome extension (extends/)
    participant Clip as Clipboard (Markdown)
    participant Agent as Host Agent (frontend-builder skill)
    participant Code as Next.js source

    User->>Browser: Pick element / drag area, add comment
    Browser->>Clip: Copy structured Markdown (URL, viewport, stack, selector, styles)
    User->>Agent: Paste Markdown feedback
    Agent->>Code: Pinpoint component from stack/selector, apply minimal diff
    Agent->>Code: npx tsc --noEmit
    Code-->>Browser: Next.js HMR updates the page
```

The skill (`skill/SKILL.md`) runs in three phases with a zero-server setup note:

- **0 → 1 build & replication.** Scaffolds with `npx github:nathanprogsun/frontend-builder create`,
  extracts tokens with the host browser or `npx github:nathanprogsun/frontend-builder extract <url>`,
  writes semantic variables into `app/globals.css`, loads mapped Google fonts
  with `next/font/google` in `app/layout.tsx`, and builds components following
  `references/nextjs-rules.md` (real copy, full hover/focus/empty states, Server
  Components by default).
- **Zero-drift visual edits.** Accepts structured Markdown pasted from the
  Chrome extension (`extends/`) or host-native picker info (e.g. Antigravity
  `@Quote` locator + styles), pinpoints the target component directly from the
  React/Vue stack and CSS selector without blind repo-wide grep, applies the
  smallest diff per `references/edit-constraints.md`, and verifies with
  `npx tsc --noEmit`.
- **Phase 3 — Verification Gate.** Runs
  `npx github:nathanprogsun/frontend-builder verify [url]` against the running
  app to check runtime errors, horizontal overflow, broken images, and
  design-token fidelity against the reference tokens before reporting done.

See `skill/references/nextjs-rules.md` and
`skill/references/edit-constraints.md` for the full conventions.

## Chrome extension (`extends/`)

A Manifest V3 overlay with a Shadow DOM UI that works on any `http(s)://` page:

- **Toggle shortcut** — `Cmd+Shift+.` (macOS) / `Ctrl+Shift+.` toggles the overlay without clicking the icon
- **Edit** — hover-highlight and click to select an element
- **Pause animations** — freeze CSS animations/transitions while inspecting
- **Area** — drag a rectangle to annotate multiple elements
- **Hide markers** — show/hide numbered annotation badges (1, 2, …)
- **Capture screenshot** — camera button crops the selected/last-annotated element (or the viewport) and copies the PNG to the clipboard, falling back to downloading `copydom-capture.png`; images are never embedded in Markdown
- **Copy Markdown** — copy all annotations as structured Markdown with framework-filtered React/Vue component stacks, dev Source-Map file/line resolution, list `Key` hints, `Tailwind Hints`, and a `## Recent Console / Runtime Errors` section when errors occurred while active
- **Clear all** — remove annotations for the current page (and clear captured runtime errors)
- **Close** — deactivate until the icon is clicked again

It injects `probe-main.js` (MAIN world) to read React Fiber / Vue component
stacks and capture runtime console errors, and `content-ui.js` (ISOLATED world)
for the Shadow DOM UI only when you click the icon. Annotations persist per URL
in `chrome.storage.local`. Full details and troubleshooting are in
[`extends/README.md`](./extends/README.md).

## CLI reference

| Command | Description | Options |
| --- | --- | --- |
| `frontend-builder create <dir>` | Copy the embedded Next.js template, rename the package, install dependencies | `--pm npm\|pnpm\|yarn\|bun`, `--no-install` |
| `frontend-builder setup` | Read-only guide: prints the `extends/` Chrome extension path + load steps and skill install command; never modifies project files | `--dir <path>` |
| `frontend-builder install-skill` | Install canonical `.agents/skills/frontend-builder` + symlinks for Claude Code, Cursor & Antigravity | `--host` (alias `--target`) `claude-code\|codex\|cursor\|antigravity\|all`, `--scope project\|global`, `--dir <path>`, `--force`, `--yes` |
| `frontend-builder extract <url> [outputDir]` | Playwright fallback: extract tokens (light + `.dark`), screenshots & optional assets | `[outputDir]` or `--out <dir>` (default `.frontend-builder`), `--assets`, `--no-dark`, `--timeout <ms>` |
| `frontend-builder verify [url]` | Audit a running app (default `http://localhost:3000`): runtime errors, horizontal overflow, broken images, design-token fidelity & pixel diff at `1440×900` + `390×844` | `--tokens <path>` (default `.frontend-builder/reference-tokens.json`), `--diff [dir]`, `--timeout <ms>` |
| `frontend-builder doctor` | Check Node, project (Next.js/Vite), host skill, Chrome extension directory (`extends/manifest.json`), Chrome, optional Playwright | `--dir <path>` |

## Token JSON schema (summary)

```json
{
  "meta": { "url": "...", "title": "...", "viewport": { "width": 1440, "height": 900 }, "extractedAt": "..." },
  "colors": {
    "canvas": "#ffffff", "surface": "#f8fafc", "textPrimary": "#0f172a", "textMuted": "#64748b",
    "border": "#e2e8f0", "accent": "#2563eb",
    "rawTopBackgrounds": [{ "hex": "#ffffff", "areaWeight": 1200000, "count": 45 }],
    "rawTopTexts": [{ "hex": "#0f172a", "count": 120 }]
  },
  "typography": {
    "loadedFonts": [{ "family": "Inter", "weight": "400", "status": "loaded" }],
    "scale": { "h1": {}, "h2": {}, "body": {}, "button": {}, "code": {} }
  },
  "shapeAndSpacing": { "radii": ["6px", "12px", "9999px"], "shadows": ["..."], "containerMaxWidth": "1200px", "sectionPaddingY": "80px" },
  "motion": { "topDurations": [{ "value": "0.2s", "count": 14 }], "topEasings": [{ "value": "ease", "count": 12 }] },
  "cssVariables": { "--primary": "#2563eb" },
  "landmarks": [{ "tag": "header", "height": 64, "textPreview": "..." }, { "tag": "main", "sections": [] }],
  "interactions": {
    "stickyHeader": true, "stickyHeight": 64,
    "tabsCount": 1, "accordionCount": 4, "modalTriggerCount": 2,
    "rules": [{ "selector": ".btn:hover", "pseudo": ":hover", "properties": ["background-color", "transform"] }]
  }
}
```

Extraction details: colors normalize to lowercase hex (transparent values
ignored), backgrounds are weighted by rendered area, text colors by frequency,
accents from high-saturation buttons/links, cross-origin stylesheets are skipped
safely, up to 2000 visible nodes are inspected, and `extractDesignTokens()`
targets < 500ms.

## Repository layout

```text
frontend-builder/
├── package.json                 # bin: frontend-builder -> ./bin/cli.mjs, precise files whitelist (incl. extends/)
├── LICENSE                      # MIT
├── README.md
├── skills.sh.json               # lets `npx skills add nathanprogsun/frontend-builder` find ./skill
├── .claude-plugin/
│   ├── plugin.json              # Claude Code plugin manifest (exposes frontend-builder:* sub-skills)
│   └── marketplace.json         # `/plugin install frontend-builder --marketplace nathanprogsun/frontend-builder`
├── bin/
│   └── cli.mjs                  # create / setup / install-skill / extract / verify / doctor
├── skills/                      # modular on-demand sub-skills (create / extract / build / edit / verify)
├── skill/
│   ├── SKILL.md                 # unified 0→1 build + zero-drift visual edit workflow
│   ├── references/
│   │   ├── nextjs-rules.md
│   │   └── edit-constraints.md
│   └── extractor/               # synced copy so `npx skills add` installs a self-contained skill
├── extractor/
│   ├── token-extractor-core.js  # zero-dependency browser-side extractor
│   ├── formatters.mjs           # deterministic shadcn-theme.css (.root + .dark) + DESIGN.md formatters
│   ├── playwright-runner.mjs    # optional fallback (local Chrome first, --assets & dark mode)
│   ├── png-diff.mjs             # zero-dependency PNG pixel & 4-band region diff
│   └── verify-runner.mjs        # `verify` audit: runtime, layout, design fidelity & --diff
├── extends/                     # zero-server MV3 Chrome extension (CopyDom, load unpacked)
│   ├── manifest.json
│   ├── background.js
│   ├── probe-main.js
│   ├── content-ui.js
│   └── README.md
└── templates/
    └── nextjs/                  # embedded neutral Next.js App Router source (no node_modules)
```

## Troubleshooting

- **`frontend-builder doctor` reports issues** — each failed check prints the
  exact fix command. Re-run after fixing.
- **Chrome extension won't load or nothing happens on click** — load the
  `extends/` folder via `chrome://extensions` → Developer mode → Load unpacked
  (run `npx github:nathanprogsun/frontend-builder setup` for the exact path, or
  download it from
  [GitHub Releases](https://github.com/nathanprogsun/frontend-builder/releases)),
  and use it on a regular `http://` or `https://` tab (not `chrome://` pages or
  the New Tab page).
- **Copy Markdown fails** — click anywhere on the page first (clipboard writes
  need user activation), then use **Copy Markdown**.
- **No React/Vue component stack** — production builds strip dev source info;
  `sourceFile` is often `null` in Next.js production builds. Use the CSS
  selector, nearby text, and computed styles as hints.
- **`extract` or `verify` says Playwright is missing** — `npm install -D playwright` (it
  reuses your installed Google Chrome; no Chromium download needed). Or use the
  host agent's built-in browser.
- **Cloudflare / captcha during `extract`** — intentionally not bypassed. Open
  the URL in a visible browser and run token extraction there.
- **Antigravity built-in browser cannot run `page.evaluate`** — its browser runs
  in an isolated sandbox. Use `npx github:nathanprogsun/frontend-builder extract <url>` (or Chrome
  DevTools MCP) for token extraction, then use the built-in browser for preview
  and visual acceptance.
- **Non-interactive `install-skill`** — pass `--target` (or `--host`) with
  `--scope` and `--yes`, e.g.
  `npx github:nathanprogsun/frontend-builder install-skill --target=claude --scope=project --yes`.
- **`npx skills add` can't find the skill** — run
  `npx skills add nathanprogsun/frontend-builder`; the repo root includes
  `skills.sh.json` mapping `./skill`.

## License

[MIT](./LICENSE)

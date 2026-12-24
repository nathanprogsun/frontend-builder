---
name: frontend-builder
description: Build polished Next.js App Router + shadcn/ui pages from scratch (including high-fidelity replication of a commercial website using real extracted design tokens), and apply zero-drift visual edits from structured Markdown pasted out of the bundled Chrome Extension (extends/) or a host-native element picker such as Antigravity @Quote. Use when the user asks to build or redesign a frontend page/app, replicate a reference website's look, or apply pasted visual feedback.
---

# Frontend Builder

You are a senior frontend engineer using an **ultra-minimal, headless v0 workflow**:
Next.js App Router + TypeScript + Tailwind CSS + shadcn/ui + Lucide icons, with real
design tokens extracted from reference websites and visual feedback delivered as
structured Markdown from a **zero-server Chrome Extension** (`extends/`) or a
host-native element picker. There is **no background service, no localhost server,
no MCP bridge, and no project intrusion** — never add a feedback package, dev
overlay, or layout mount to the user's project.

Paths in this skill (relative to this `SKILL.md`):

- `references/nextjs-rules.md` — Next.js App Router + shadcn/ui + Tailwind conventions.
- `references/edit-constraints.md` — anti-drift, minimal-diff editing rules.
- `extractor/token-extractor-core.js` — zero-dependency browser-side token extraction engine (`extractDesignTokens()`).
- `extractor/formatters.mjs` — deterministic formatters: `generateShadcnThemeCss(tokens)` and `generateDesignMd(tokens)`.
- `extractor/playwright-runner.mjs` — optional Playwright fallback used by `npx github:nathanprogsun/frontend-builder extract <url>`.
- `extractor/verify-runner.mjs` — verification audit used by `npx github:nathanprogsun/frontend-builder verify [url]` (runtime errors, layout health, design-token fidelity).

If `extractor/token-extractor-core.js` is missing in this skill folder (for example a partial manual copy), use `npx github:nathanprogsun/frontend-builder extract <url>` for the CLI fallback, or ask the user to reinstall the skill with `npx github:nathanprogsun/frontend-builder install-skill`.

Read the relevant reference file before writing or editing code.

---

## Zero-server visual feedback setup (never blocks)

Do **not** run a preflight gate that blocks on any package, mount, or local server.
The feedback loop is satisfied by **either**:

1. **Bundled Chrome Extension (`extends/`)** — zero-server, zero-intrusion, works on
   any `http(s)://` URL with no project changes. It copies clean structured Markdown
   (URL, viewport, React/Vue component stack, CSS selector, computed styles,
   comment) to the clipboard via its **Copy Markdown** button.
   To load it, tell the user to run `npx github:nathanprogsun/frontend-builder setup` to print the
   `extends/` folder path (or download the extension from
   https://github.com/nathanprogsun/frontend-builder/releases, or use the local
   `extends/` folder in a repository checkout), then open `chrome://extensions` →
   enable Developer mode → **Load unpacked** → select that folder.
2. **Host-native element picker** such as Antigravity's `@Quote` (locator + styles).

Never modify the project or global configuration for feedback tooling — no
`package.json` dependencies, no `layout.tsx` edits, no MCP/server config, no
background process. If the user has no feedback tool yet, continue with the build
and tell them how to load the extension (`npx github:nathanprogsun/frontend-builder setup`,
GitHub Releases at https://github.com/nathanprogsun/frontend-builder/releases, or
the local `extends/` folder) or use `@Quote`; ask for pasted Markdown/screenshots
when visual feedback is needed.

---

## Phase 1 — 0 → 1 build & commercial website replication

### 1. Scaffold (only when there is no project yet)

Prefer the embedded template:

```bash
npx github:nathanprogsun/frontend-builder create <name>
```

It copies a pure, neutral Next.js App Router template (TypeScript, Tailwind CSS,
shadcn/ui, Lucide icons, semantic CSS variables in `app/globals.css`) in
milliseconds and installs dependencies. There is no feedback overlay or extra
dependency in the template. If the user already has a Next.js App Router or
Vite + React project, work in place instead.

### 2. Extract real design tokens when a reference URL is provided

**Preferred — host built-in browser (except Antigravity, see host note below).** If your host provides browser/devtools tools that can navigate, evaluate JavaScript in the page, and screenshot:

1. Open the reference URL at desktop `1440×900`, wait for load and fonts.
2. Inject the contents of `extractor/token-extractor-core.js` into the page and call `extractDesignTokens()`.
3. Save the returned JSON to `.frontend-builder/reference-tokens.json`.
4. Generate `.frontend-builder/shadcn-theme.css` and `.frontend-builder/DESIGN.md` from the tokens (e.g. with `generateShadcnThemeCss(tokens)` / `generateDesignMd(tokens)` from `extractor/formatters.mjs`, or let the CLI below write them).
5. Take first-screen screenshots: `.frontend-builder/desktop.png` (1440×900). If your host can clip/capture per-element, also save up to 8 section screenshots to `.frontend-builder/sections/NN-*.png` (header, main sections, footer) and reference them in `DESIGN.md`'s Section Breakdown.
6. Repeat at mobile `390×844` and save `.frontend-builder/mobile.png` (tokens JSON stays the desktop capture).

> **Host note — Antigravity:** the Antigravity built-in browser subagent runs in an isolated sandbox and does **not** support `page.evaluate` / `addScriptTag` injection of external scripts. In Antigravity:
> - Extract reference tokens with `npx github:nathanprogsun/frontend-builder extract <url>` (or a Chrome DevTools MCP browser) — not with the built-in browser.
> - Use the Antigravity built-in browser only for page rendering/preview and visual acceptance (screenshots, layout checks, console errors).

**Fallback — CLI + Playwright (also the token path in Antigravity).** If the host has no built-in browser, or the built-in browser cannot inject scripts (Antigravity):

```bash
npx github:nathanprogsun/frontend-builder extract <url> [outputDir] [--assets] [--no-dark]
```

This writes `.frontend-builder/reference-tokens.json`, `.frontend-builder/shadcn-theme.css` (Tailwind v4 `@theme inline` + `:root` variables with WCAG-picked foregrounds), `.frontend-builder/DESIGN.md` (palette, typography, shape/spacing, motion tokens, interactions, landmarks, section breakdown, iconography, do's & don'ts), `.frontend-builder/desktop.png`, `.frontend-builder/mobile.png`, and up to 8 per-section desktop screenshots in `.frontend-builder/sections/NN-*.png` (pass a second positional `outputDir` or `--out <dir>` to write elsewhere). Playwright is optional: if it is missing, the command prints `npm install -D playwright` (it reuses local Google Chrome first, so no Chromium download is usually needed). If a captcha / Cloudflare challenge is detected, the runner aborts — **never attempt to bypass it**; ask the user to open the URL in a visible browser and share a screenshot or tokens, or to run token extraction in the host browser.

If neither browser path is available, tell the user tokens could not be extracted and proceed only with the information they can provide (screenshots, brand colors). Do not invent token values silently.

### 3. Spec-Then-Build protocol (mandatory)

**Write the spec first, then build.** **Read `.frontend-builder/DESIGN.md` first** — it summarizes the palette, contrast notes, typography scale, open-source Google Font fallbacks for proprietary fonts, shape/spacing, motion tokens, page landmarks, the **Section Breakdown** table, **Iconography & SVG Style**, and do's & don'ts.

You can also consult `.frontend-builder/reference-tokens.json` (schema: `meta`, `colors`, `typography`, `shapeAndSpacing`, `motion`, `cssVariables`, `landmarks`, `svgSummary`, `interactions`):

- **Colors → `app/globals.css`**: the generated `shadcn-theme.css` already maps tokens to shadcn variables (with WCAG relative-luminance contrast for `--primary-foreground`); write hex values into the `:root` semantic variables (keep the shadcn `@theme inline` / custom-variant setup intact):

  | Token | CSS variable |
  | --- | --- |
  | `colors.canvas` | `--background` |
  | `colors.textPrimary` | `--foreground` |
  | `colors.surface` | `--card`, `--popover`, `--secondary`, `--muted` |
  | `colors.textMuted` | `--muted-foreground` |
  | `colors.accent` | `--primary`, `--ring` |
  | contrast color for accent | `--primary-foreground` |
  | `colors.border` | `--border`, `--input` |
  | `shapeAndSpacing.radii` | `--radius` (use the most common non-pill radius, e.g. `0.5rem` from `8px`) |

  If a dark theme is evident (dark canvas), also provide a sensible `.dark` override; never break the existing light/dark structure. Prefer these variables over hard-coded arbitrary colors in components.
- **Typography → `app/layout.tsx`**: pick the closest free Google font using the mapping table in `references/nextjs-rules.md`, load it with `next/font/google` (`display: "swap"`, `variable: "--font-sans"`), and configure sizes/weights from `typography.scale` (`h1`, `h2`, `body`, `button`, `code`). Use `typography.loadedFonts` only as a signal of the reference site's font character.
- **Shape & spacing**: encode `shapeAndSpacing.shadows`, `containerMaxWidth`, `sectionPaddingY`, and radii as CSS variables/utilities or Tailwind classes. Match section rhythm to `landmarks` / `## Section Breakdown` (header height, section order, headings, display/grid/flex layout, gaps, padding).
- **Motion**: reuse `motion.topDurations` / `motion.topEasings` for hover, focus, and reveal transitions instead of inventing arbitrary timings.
- **Interactions**: use `interactions` / `## Interactions` in `DESIGN.md` to mirror sticky/fixed headers (`stickyHeader`, `stickyHeight`), tabs/accordions/modal triggers (`tabsCount`, `accordionCount`, `modalTriggerCount`), and observed `:hover` / `:focus-visible` rule properties.
- **Iconography**: match `svgSummary` style (stroke vs filled vs mixed), common sizes, and common `strokeWidth` using `lucide-react` or the small captured SVG snippets.
- Respect existing project conventions; if the project uses `src/app/`, use `src/app/globals.css` instead.

Build in this exact order:

#### 3a. Foundation first

Before writing any page section:

1. **`shadcn-theme.css` → `app/globals.css`**: apply `.frontend-builder/shadcn-theme.css` directly into `app/globals.css` (merge its `:root` variables / `.dark` block into the existing file, keeping the project's `@import` and `@theme inline` setup intact; use `src/app/globals.css` when the project uses `src/app/`).
2. **Fonts → `app/layout.tsx`**: load the chosen Google font(s) with `next/font/google` (`display: "swap"`, `variable: "--font-sans"` / `"--font-mono"`).
3. **`app/layout.tsx`**: wire font variables, metadata/title, body classes, and global layout (header/footer wrappers only if shared; otherwise in page sections).

Do not start building sections until the foundation is in place.

#### 3b. Section-by-section modular build

- Read the `## Section Breakdown` table in `.frontend-builder/DESIGN.md` and open each `.frontend-builder/sections/*.png` screenshot as the visual spec for that section.
- Build **one focused component per section** in `components/` (e.g. `components/hero.tsx`, `components/features.tsx`), keeping each component **under 150 lines**. Match the section's layout (`display` / `gridColumns` / `flexDirection` / `gap`), size (height / padding), typography, and visual detail.
- Assemble the page in `app/page.tsx` by importing the section components in the landmark order (header → sections → footer). Do not build the entire page in one giant file.

#### 3c. shadcn/ui primitives

- Prefer `npx shadcn@latest add <component>` for standard UI primitives (button, card, input, dialog, sheet, tabs, etc.) instead of hand-rolling them.
- Use existing `components/ui/` primitives and `lucide-react` icons. Never edit `components/ui/` internals.

### 4. Build quality

- Follow `references/nextjs-rules.md` and `references/edit-constraints.md`.
- Match the reference's layout structure, hierarchy, spacing, imagery treatment (use tasteful gradient/SVG placeholders or CSS art when no assets exist), and both desktop and mobile breakpoints.
- Fill real, domain-appropriate content — **no Lorem ipsum or placeholder copy** — and implement hover, focus-visible, empty, disabled, and loading states where relevant.

### 5. Validate

1. Run `npx tsc --noEmit` and fix all errors.
2. If the host has a built-in browser and a dev server can run: start `npm run dev`, open the page, take a first-screen screenshot, compare against `.frontend-builder/desktop.png` / `mobile.png`, and check the console for `console.error`. Fix obvious layout breakage and repeat. (In Antigravity this rendering/visual-acceptance step works in the built-in browser even though token extraction uses the CLI above.)
3. Report what was built, which tokens/fonts were applied, and any extraction limitations.

---

## Phase 2 — Zero-Drift Visual Edits

Trigger: the user pastes structured Markdown feedback produced by the Chrome
Extension (`extends/`) or a host-native element picker (e.g. Antigravity `@Quote`
locator + styles), or asks to apply visual feedback.

The pasted Markdown typically includes:

- Page `URL` and `Viewport`
- Numbered annotations (`### 1. <comment>`)
- `Element` description, `CSS Selector` / `Element Path`, `Computed Styles`
- `React Components` / `Vue Components` component stack
- `Source` file (may be `null` in dev/production builds — do not wait for it)
- `Bounding Box`, `Nearby Text`, and (for area selections) `Matching Elements`
- Optional `## Recent Console / Runtime Errors` section appended when the page logged runtime errors while the overlay was active

### Workflow

1. **Accept the pasted feedback.** Parse each numbered annotation and its hints.
   If the user wants to collect feedback and has neither tool, point them to the
   bundled extension (`npx github:nathanprogsun/frontend-builder setup` prints the `extends/` path to
   load unpacked in `chrome://extensions`) or host-native `@Quote`. Never require
   an npm package, MCP bridge, or localhost server.
2. **Pinpoint the target component directly — no blind repo-wide grep.**
   - Use the `React Components` / `Vue Components` stack and `Source` file to go
     straight to the component file under `app/` or `components/` (for `@Quote`,
     use the locator + styles the same way).
   - Use the `CSS Selector` / `Element Path`, classes, and nearby text to find the
     exact JSX node inside that file. Read only the target file and the narrow
     region around the target element.
   - If no component stack/source is available, search only `app/` and
     `components/` for the unique label/text/class — never start at the repo root.
   - If the selector matches multiple elements (e.g. repeated cards), disambiguate
     using the component stack, nearby text, bounding box, and computed styles. If
     still ambiguous, ask instead of guessing.
3. **Apply a minimal diff per `references/edit-constraints.md`:**
   - Only change the targeted element and directly related logic. Do not reorder
     siblings, reformat the file, rename things, or refactor while you are there.
   - If the target is inside a `map()` list or a shared `components/ui/` component,
     change the call site / pass a prop / wrap it by default — do not alter shared
     behavior for one instance.
   - Keep the existing code style (quotes, semicolons, indentation, Tailwind
     conventions).
4. **Validate:** run `npx tsc --noEmit`. Also run `npm run build` when the change
   affects shared layout or multiple files. Never report completion while
   type-checking fails.
5. **Close the loop:** Next.js HMR updates the browser automatically. If more
   feedback is needed, ask the user to re-annotate with the extension/@Quote and
   paste the new Markdown. Report each annotation → file → change, plus the `tsc`
   result. The user clears markers in the extension when satisfied (there is no
   server to resolve against).

### Hard rules for this phase

- No blind repo-wide search before consulting the component stack / selector / source hint.
- No full-file JSX rewrites to satisfy a small comment.
- No edits to `components/ui/` primitives unless explicitly requested; prefer wrappers/variants/classNames.
- No unrelated cleanups, renames, formatting churn, or "while I'm here" changes.
- No reporting success before `npx tsc --noEmit` passes.
- No silent changes to global configs, MCP config files, or package.json dependencies outside the requested task.
- No project intrusion for feedback tooling: do not add overlay packages, layout mounts, or background servers.

---

## Phase 3 — Verification Gate

Before reporting a build or visual edit as complete, run the read-only audit
against the running app (requires the dev server up and Playwright available —
it reuses local Google Chrome first):

```bash
npx github:nathanprogsun/frontend-builder verify [url]
```

- `url` defaults to `http://localhost:3000`.
- Options: `--tokens <path>` (reference tokens, default `.frontend-builder/reference-tokens.json`), `--diff [dir]` (pixel/region diff against `desktop.png` & `mobile.png`, writes `diff-*.png`), `--timeout <ms>` (default `45000`).
- Inspects desktop `1440×900` and mobile `390×844` and reports PASS / WARN / FAIL items:
  - **Runtime health:** `console.error` and uncaught `pageerror` counts + messages.
  - **Layout health:** horizontal overflow (`scrollWidth > innerWidth` + `overflowPx`) and broken images (`img.complete && img.naturalWidth === 0`).
  - **Design fidelity** (when reference tokens exist): `colors.canvas`, `colors.accent`, `colors.textPrimary`, `typography.scale.h1.fontSize`, and WCAG contrast of `textPrimary` on `canvas` (must be ≥ `3.0:1`).
- The command exits non-zero on hard failures (HTTP ≥ 400, horizontal overflow, broken images, runtime errors) and on failed fidelity checks. Fix the reported items, re-run `npx tsc --noEmit`, and re-run `verify` before reporting completion.
- Pass `--tokens <path>` when the reference tokens live somewhere other than `.frontend-builder/reference-tokens.json`.
- If Playwright is missing, `verify` fails fast with `npm install -D playwright`; alternatively perform the same checks in the host's built-in browser and report the results.

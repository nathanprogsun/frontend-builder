# frontend-builder

**Zero-server, zero-intrusion v0 workflow for AI coding agents.**
Install once in **Claude Code**, **Codex**, **Cursor**, or **Antigravity**, then just prompt your agent to scaffold, replicate any website from real design tokens, apply zero-drift visual edits, and self-verify before replying.

- **No background server, no MCP bridge, no overlay package in your project.**
- **Canonical `.agents/skills` install** with automatic symlinks for Claude Code, Cursor, and Antigravity.
- **On-demand sub-skills** (`frontend-builder:create`, `extract`, `build`, `edit`, `verify`) loaded only when needed.

![frontend-builder demo](./assets/demo.gif)

---

## 1. Install for your AI Agent

Pick any one of these install methods:

```bash
# Cross-agent install (writes .agents/skills/frontend-builder + symlinks for Claude Code, Cursor & Antigravity)
npx github:nathanprogsun/frontend-builder install-skill --yes

# Or install globally for all projects
npx github:nathanprogsun/frontend-builder install-skill --scope global --yes
```

Other supported install paths:

```bash
# Claude Code Plugin Marketplace
/plugin install frontend-builder --marketplace nathanprogsun/frontend-builder

# skills.sh (repository-native)
npx skills add nathanprogsun/frontend-builder
```

Restart your agent after installing.

---

## 2. Just talk to your Agent

You don't need to run CLI scaffolding or extraction commands manually — your agent automatically loads the matching sub-skill and runs the toolchain under the hood:

| What you ask your agent | Sub-skill loaded on demand | What happens automatically |
| --- | --- | --- |
| *"Start a new Next.js app for a SaaS landing page"* | `frontend-builder:create` | Scaffolds a clean Next.js App Router + Tailwind v4 + shadcn/ui + Lucide project (zero overlay intrusion) |
| *"Replicate `https://vercel.com` with dark mode and real assets"* | `frontend-builder:extract` | Extracts real colors, `:root` + `.dark` `shadcn-theme.css`, typography, motion tokens, `DESIGN.md`, 8 section screenshots, and `--assets` |
| *"Build the page from the extracted spec"* | `frontend-builder:build` | Follows **Spec-Then-Build** (Foundation → modular section components ≤ 150 lines → page assembly) |
| *(Paste Markdown from CopyDom or `@Quote`)* | `frontend-builder:edit` | Pinpoints the exact component/JSX node and applies a minimal, zero-drift diff |
| *"Verify the running app before finishing"* | `frontend-builder:verify` | Audits `1440×900` & `390×844` for runtime errors, overflow, broken images, token fidelity, WCAG contrast, and `--diff` pixel comparison |

---

## 3. Optional: Visual point-and-click feedback (CopyDom)

For pixel-accurate tweaks without describing CSS in prose, load the bundled zero-server Chrome extension (`extends/`):

1. Print the local extension path with `npx github:nathanprogsun/frontend-builder setup` (read-only; never edits your project), or download `extends/` from [GitHub Releases](https://github.com/nathanprogsun/frontend-builder/releases).
2. Open `chrome://extensions` → enable **Developer mode** → **Load unpacked** → select `extends/`.
3. Open your app, press `Cmd+Shift+.` (or `Ctrl+Shift+.`), click or drag-select any element, add a note, and click **Copy Markdown** — then paste directly into your agent.

**CopyDom features:**
- **Framework-filtered React/Vue stack** + dev **Source-Map** `file:line` resolution + list `Key` hints
- **Tailwind Hints** mapped from computed styles
- **Capture screenshot** button (copies PNG to clipboard or downloads; never embeds base64 in Markdown)
- **Pause animations** & automatic **Recent Console / Runtime Errors** capture (ring buffer, last 5)
- On **Antigravity**, host-native `@Quote` works out of the box with no extension required.

---

## Requirements & Notes

- **Node.js ≥ 20** (24 LTS recommended) and **Google Chrome**.
- **Playwright is optional**: only needed when an agent without a built-in JS-eval browser (e.g. Claude Code CLI or Antigravity) runs `extract` / `verify`. Install with `npm install -D playwright` (reuses local Chrome).
- **Cloudflare / CAPTCHA**: never bypassed; open the URL in a visible browser instead.

<details>
<summary>Under the hood: CLI commands invoked by the agent (advanced / manual use)</summary>

If you prefer a global binary, run `npm install -g github:nathanprogsun/frontend-builder`.

| Command | Purpose |
| --- | --- |
| `frontend-builder install-skill` | Install canonical `.agents/skills/frontend-builder` + host symlinks (`--host`, `--scope`, `--dir`, `--yes`) |
| `frontend-builder setup` | Read-only guide printing the `extends/` Chrome extension path |
| `frontend-builder create <dir>` | Scaffold clean Next.js + Tailwind v4 + shadcn/ui template (`--pm`, `--no-install`) |
| `frontend-builder extract <url> [outDir]` | Extract tokens, `shadcn-theme.css`, `DESIGN.md`, screenshots (`--assets`, `--no-dark`) |
| `frontend-builder verify [url]` | Audit runtime, layout, token fidelity & pixel diff (`--tokens <path>`, `--diff [dir]`) |
| `frontend-builder doctor` | Check Node, project, installed skills, Chrome extension, Chrome & optional Playwright |

</details>

## License

[MIT](./LICENSE)

---
name: extract
description: Extract real design tokens (light + paired .dark colors, typography, radii, shadows, motion, interactions, landmarks, section screenshots, and optional --assets) from a reference website URL into .frontend-builder/. Use when the user provides a reference URL or wants to clone/match a site's design system.
---

# frontend-builder:extract

Extract real design tokens and visual specs from a public reference URL.

## Preferred Route

1. If your host has a built-in browser that supports JS evaluation (NOT Antigravity's sandboxed browser), navigate at `1440×900`, inject `extractor/token-extractor-core.js`, call `extractDesignTokens()`, and save `.frontend-builder/reference-tokens.json`, `shadcn-theme.css`, `DESIGN.md`, `desktop.png`, `mobile.png`, and `sections/NN-*.png`.
2. **CLI Fallback (Claude Code / Codex / Antigravity):**
   ```bash
   npx -y github:nathanprogsun/frontend-builder extract <url> [outputDir] [--assets] [--no-dark]
   ```
   - Pass `--assets` when replicating a commercial landing page with key showcase images/illustrations (downloads up to 20 images ≤ 512KB into `<out>/assets/`).
   - Outputs `.frontend-builder/reference-tokens.json`, `shadcn-theme.css` (with `:root` + paired `.dark`), `DESIGN.md`, `desktop.png`, `mobile.png`, and `sections/NN-*.png`.
3. If a CAPTCHA or Cloudflare challenge is detected, stop and ask the user — never attempt to bypass it.

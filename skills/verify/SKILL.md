---
name: verify
description: Run the automated verification gate on a running app (HTTP status, runtime/console errors, desktop 1440x900 & mobile 390x844 horizontal overflow, broken images, design token fidelity, WCAG contrast, and optional --diff pixel comparison). Use before reporting any frontend build or major visual edit as complete.
---

# frontend-builder:verify

Run the read-only verification gate against the running dev or production server.

## Steps

1. Ensure the app server is running (e.g. `http://localhost:3000`).
2. Execute:
   ```bash
   npx -y github:nathanprogsun/frontend-builder verify [url] [--tokens .frontend-builder/reference-tokens.json] [--diff]
   ```
   - `--diff` (or `--diff <dir>`) compares desktop & mobile screenshots against `.frontend-builder/desktop.png` and `mobile.png`, reporting similarity %, worst horizontal band, and writing `diff-desktop.png` / `diff-mobile.png`.
3. If any check reports `FAIL` (runtime error, overflow, broken image, token mismatch, WCAG < 3.0:1, or high visual diff), fix the issue, re-run `npx tsc --noEmit`, and re-run `verify` until exit code is `0`.

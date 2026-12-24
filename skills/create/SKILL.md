---
name: create
description: Scaffold a clean Next.js App Router + TypeScript + Tailwind CSS v4 + shadcn/ui + Lucide project with zero overlay or server intrusion. Use when the user wants to create a new frontend app or starting directory before building.
---

# frontend-builder:create

Scaffold a neutral, zero-intrusion Next.js App Router project.

## Steps

1. Only run `create` when the user does not already have a Next.js / Vite project in the target directory.
2. Execute:
   ```bash
   npx -y github:nathanprogsun/frontend-builder create <dir>
   ```
   Optional flags: `--pm npm|pnpm|yarn|bun`, `--no-install`.
3. Never add feedback overlays, MCP bridges, or extra dependencies to `package.json` or `app/layout.tsx`.
4. After scaffolding, proceed to `frontend-builder:extract` (if a reference URL was given) or `frontend-builder:build`.

---
name: build
description: Implement a polished Next.js App Router + shadcn/ui page or commercial website replica following the Spec-Then-Build layered architecture (Foundation -> Section components <= 150 lines -> Page assembly). Use after extracting tokens or when building UI from a spec.
---

# frontend-builder:build

Follow **Spec-Then-Build** strictly. Read `../../skill/references/nextjs-rules.md` (or `references/nextjs-rules.md` in the installed skill root) before writing code.

## Mandatory Order

1. **Read the Spec first**: Inspect `.frontend-builder/DESIGN.md`, `.frontend-builder/shadcn-theme.css`, `.frontend-builder/desktop.png`, and `.frontend-builder/sections/*.png`. If `.frontend-builder/assets/` exists, copy needed assets to `public/reference-assets/`.
2. **Layer 1 — Foundation**:
   - Merge `.frontend-builder/shadcn-theme.css` (`:root` + `.dark` + `@theme inline`) into `app/globals.css` (or `src/app/globals.css`).
   - Configure open-source Google Font fallbacks in `app/layout.tsx` using `next/font/google` (`display: "swap"`).
   - Do not build sections until the foundation compiles cleanly.
3. **Layer 2 — Modular Section Components**:
   - Build one focused component per section under `components/` (keep each file ≤ 150 lines).
   - Prefer `npx shadcn@latest add <component>` and `lucide-react` icons. Never edit `components/ui/` internals.
   - No Lorem ipsum or arbitrary off-palette hex colors.
4. **Layer 3 — Page Assembly**:
   - Compose `app/page.tsx` cleanly in landmark order (`header → sections → footer`).
5. **Validate**: Run `npx tsc --noEmit` and `npm run build`, then invoke `frontend-builder:verify`.

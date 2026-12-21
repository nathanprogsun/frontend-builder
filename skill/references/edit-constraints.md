# Edit Constraints — Anti-Drift & Minimal Diff Rules

These rules exist because visual feedback edits are the place where coding agents lose accuracy: they grep the whole repo, guess the wrong file, or rewrite large JSX blocks. Follow them strictly in Phase 2 (pasted visual feedback) and whenever editing an existing component.

## 1. Code quality baseline

- Keep a single component focused: target **< 100 lines** per component file; extract subcomponents when it grows.
- No `TODO`, `FIXME`, "placeholder", "coming soon", or dummy handlers in delivered code.
- No dangling imports or unused variables/imports; TypeScript must stay strict-clean (`npx tsc --noEmit` passes).
- Keep imports grouped and consistent with the file's existing style.
- Do not delete existing comments, docs, or behavior unrelated to the request.
- Match existing conventions: quotes, semicolons, indentation, Tailwind utility order, component naming, file layout.

## 2. Anti-Drift iron rules

1. **Only touch the target element and directly related logic.** The annotation points at one element/region; the diff should be explainable by that annotation.
2. **Never refactor "while you're there".** No renames, no extracting components, no reformatting whole files, no reordering JSX siblings, no upgrading patterns, no dependency changes.
3. **Smallest possible diff.** Prefer editing a class string, prop, text node, or a single conditional. If the whole file's diff is larger than the change needs, stop and reduce it.
4. **Read narrowly.** Read the target file and the region around the target line/selector; do not dump unrelated components into the edit path.
5. **No blind repo-wide search.** Use the pasted feedback's React/Vue component stack, source file, CSS selector, and computed styles first. Only if those are unavailable, search targeted folders (`app/`, `components/`) using unique selector/text attributes.
6. **Preserve sibling behavior.** If a style/behavior change would affect other instances of the same component, scope it (prop, wrapper, parent class, modifier) rather than changing the shared default.
7. **One annotation at a time.** Apply, type-check, then report. Do not batch unrelated annotations into one diff.
8. **Verify the diff.** Before reporting completion, inspect the changed file/diff (`git diff -- <file>`) and confirm only the intended lines changed.

## 3. High-risk hits — protective defaults

### `map()` / repeated list rendering

When the annotation's element lives inside `.map(...)`, or matches multiple similar nodes:

- Default to changing the **call site** (the JSX passed to `map`) or passing a per-item prop/condition.
- If only one item should differ, add a targeted condition/prop, not a global style change.
- Never change the shared item template in a way that alters every item unless the comment clearly asks for all items.
- Confirm the item key/identity still maps to the intended record.

### Shared shadcn/ui components (`components/ui/*`)

- **Never edit `components/ui/*` directly** unless the user explicitly asks to change the design system globally.
- Customize one instance by passing `className`, `variant`, `size`, or wrapping it in a small local component under `components/<feature>/`.
- If a new variant is genuinely needed, add it in a local wrapper or propose the change first; keep the primitive untouched.

### Shared layout / global CSS

- Changes to `app/layout.tsx`, `app/globals.css`, `tailwind.config.*`, shared `Navbar`/`Footer`, or theme tokens affect every page.
- If an annotation points at something rendered by shared layout, first check whether a page-scoped wrapper/class can satisfy it. If global impact is truly required, state that clearly in the summary.

### Ambiguous matches

- If the selector matches multiple elements and the component stack/text does not disambiguate, **ask the user** or pick the strongest source-location hint — do not guess and mass-edit.
- Never "fix" all matches to make one annotation disappear.

## 4. Phase 2 execution checklist

1. Parse the pasted structured Markdown (Chrome Extension `extends/` Copy Markdown output) or host-native picker info (`@Quote` locator + styles).
2. For each annotation: identify the source file/component from the React/Vue component stack, `Source`, `CSS Selector`, `Nearby Text`, and `Computed Styles`. Remember `Source` may be `null` in Next.js dev builds.
3. Read the target region only.
4. Write a one-sentence plan: what exact element/property changes.
5. Apply the minimal edit.
6. Run `npx tsc --noEmit` (and `npm run build` if shared files changed).
7. Inspect `git diff` for the touched file — only target lines should change.
8. Report the annotation number → file → change summary. (No server call is needed; the user clears markers in the extension when satisfied.)
9. Repeat for the next annotation; summarize all changes and the `tsc` result at the end.

## 5. Explicitly forbidden

- Rewriting an entire component's JSX just to change one style, text, or layout detail.
- Running `grep -r` / searching the whole repository before consulting the component stack / selector / source hint.
- Editing `components/ui/*` primitives or global CSS to fix a single instance.
- Reporting completion while `npx tsc --noEmit` fails.
- Touching files outside the task's scope, or modifying `package.json` / MCP config / global settings as a side effect.
- Installing overlays, adding layout mounts, or starting background servers/MCP bridges for feedback.
- Silently swapping fonts, icons, or design tokens not mentioned in the feedback.

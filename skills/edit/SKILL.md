---
name: edit
description: Apply zero-drift surgical visual edits from structured Markdown pasted out of the CopyDom Chrome extension (extends/) or a host-native element picker (@Quote). Use when the user pastes element feedback, CSS selectors, React/Vue stacks, Tailwind Hints, or asks to tweak a specific UI element.
---

# frontend-builder:edit

Apply minimal, zero-drift edits from structured visual feedback. Read `../../skill/references/edit-constraints.md` (or `references/edit-constraints.md` in the installed skill root) before editing.

## Workflow

1. **Parse feedback**: Use `React Components` / `Vue Components`, `Source` file/line, `Key`, `CSS Selector`, `Tailwind Hints`, and `Bounding Box` from the pasted Markdown.
   - If the user has no feedback tool yet, tell them to run `npx github:nathanprogsun/frontend-builder setup` and load `extends/` unpacked in `chrome://extensions` (zero-server). Never install overlay packages or start a background server.
2. **Pinpoint directly (no blind repo-wide grep)**:
   - Open only the target component file and the narrow lines around the target JSX node.
   - Disambiguate `.map()` items using `Key`, `Nearby Text`, and `Bounding Box`.
3. **Minimal diff**:
   - Edit only the targeted element and directly related classes/props.
   - Never rewrite unrelated siblings, reformat the file, or edit `components/ui/` primitives directly.
4. **Validate**: Run `npx tsc --noEmit` (and `frontend-builder:verify` if layout/theme changed) before reporting completion.

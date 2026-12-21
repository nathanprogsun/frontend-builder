import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const EXT = path.join(ROOT, "extends");
// Built at runtime so the test suite itself contains no legacy brand references.
const LEGACY_BRAND = "agent" + "ation";
const LEGACY_RE = new RegExp(LEGACY_BRAND, "i");

function readExt(file) {
  return readFileSync(path.join(EXT, file), "utf8");
}

test("extends/ ships a valid MV3 manifest with minimal zero-server permissions and icons", () => {
  const manifestPath = path.join(EXT, "manifest.json");
  assert.ok(existsSync(manifestPath), "extends/manifest.json exists");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));

  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.name, "CopyDom — frontend-builder");
  assert.equal(manifest.short_name, "CopyDom");
  assert.equal(
    manifest.description,
    "Zero-intrusion visual feedback overlay for any web page. Click an element, copy its DOM & React/Vue component stack as Markdown, and paste into your coding agent."
  );
  assert.ok(manifest.version);
  assert.doesNotMatch(manifest.description, /4747|localhost/i);
  assert.doesNotMatch(manifest.description, new RegExp(`${LEGACY_BRAND}-mcp`, "i"));

  for (const permission of ["activeTab", "scripting", "storage"]) {
    assert.ok(manifest.permissions.includes(permission), `permissions includes ${permission}`);
  }
  assert.ok(!manifest.permissions.includes("tabs"), "no broad tabs permission");
  assert.deepEqual(
    [...manifest.permissions].sort(),
    ["activeTab", "scripting", "storage"],
    "only activeTab + scripting + storage are requested"
  );

  // Zero-server: no host permissions at all.
  assert.ok(
    !manifest.host_permissions || manifest.host_permissions.length === 0,
    "no host_permissions (no localhost or broad https access)"
  );
  assert.equal(manifest.content_scripts, undefined, "no always-on content scripts");
  assert.equal(manifest.externally_connectable, undefined);

  assert.equal(manifest.background.service_worker, "background.js");
  assert.ok(existsSync(path.join(EXT, manifest.background.service_worker)));

  assert.ok(manifest.action, "action is defined");
  assert.equal(manifest.action.default_popup, undefined, "popup-less action toggle");
  assert.equal(manifest.action.default_title, "Toggle CopyDom overlay");

  const iconSizes = ["16", "32", "48", "128"];
  for (const size of iconSizes) {
    const rel = manifest.icons?.[size];
    const actionRel = manifest.action.default_icon?.[size];
    assert.ok(rel, `icons.${size} referenced`);
    assert.ok(actionRel, `action.default_icon.${size} referenced`);
    assert.ok(existsSync(path.join(EXT, rel)), `${rel} exists`);
    assert.ok(existsSync(path.join(EXT, actionRel)), `${actionRel} exists`);

    const png = readFileSync(path.join(EXT, rel));
    assert.deepEqual(
      [...png.subarray(0, 8)],
      [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
      `${rel} has a valid PNG signature`
    );
    assert.equal(png.subarray(12, 16).toString("ascii"), "IHDR", `${rel} starts with IHDR`);
    assert.equal(png.readUInt32BE(16), Number(size), `${rel} width matches ${size}`);
    assert.equal(png.readUInt32BE(20), Number(size), `${rel} height matches ${size}`);
  }
});

test("extends/ required files exist and all JS passes node --check", () => {
  for (const file of ["manifest.json", "background.js", "probe-main.js", "content-ui.js", "README.md"]) {
    assert.ok(existsSync(path.join(EXT, file)), `extends/${file} exists`);
  }

  const jsFiles = [];
  function collect(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) collect(full);
      else if (entry.name.endsWith(".js")) jsFiles.push(full);
    }
  }
  collect(EXT);
  assert.ok(jsFiles.length >= 3, "found the extension JS files");
  for (const file of jsFiles) {
    execFileSync(process.execPath, ["--check", file], { stdio: "pipe" });
  }
});

test("extends/ has zero localhost/4747/legacy MCP references anywhere", () => {
  const textFiles = [];
  function collect(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) collect(full);
      else if (/\.(js|json|md)$/.test(entry.name)) textFiles.push(full);
    }
  }
  collect(EXT);
  assert.ok(textFiles.length >= 4);
  for (const file of textFiles) {
    const content = readFileSync(file, "utf8");
    const rel = path.relative(ROOT, file);
    assert.doesNotMatch(content, /localhost:4747|4747/, `${rel} has no localhost:4747 / 4747 reference`);
    assert.doesNotMatch(content, new RegExp(`${LEGACY_BRAND}-mcp`, "i"), `${rel} has no legacy MCP reference`);
    assert.doesNotMatch(content, LEGACY_RE, `${rel} has no legacy brand reference`);
  }
});

test("background.js only injects/toggles the overlay — no proxy, fetch, or server", () => {
  const bg = readExt("background.js");

  assert.match(bg, /chrome\.action\.onClicked\.addListener/);
  assert.match(bg, /chrome\.tabs\.sendMessage/);
  assert.match(bg, /COPYDOM_TOGGLE/);
  assert.match(bg, /chrome\.scripting\.executeScript/);
  assert.match(bg, /files:\s*\["probe-main\.js"\][\s\S]*?world:\s*"MAIN"/);
  assert.match(bg, /files:\s*\["content-ui\.js"\][\s\S]*?world:\s*"ISOLATED"/);

  // Pure zero-server local mode.
  assert.doesNotMatch(bg, /COPYDOM_API/);
  assert.doesNotMatch(bg, new RegExp(`COPYDOM_${LEGACY_BRAND.toUpperCase()}_API`));
  assert.doesNotMatch(bg, /\bfetch\s*\(/);
  assert.doesNotMatch(bg, /XMLHttpRequest|sendBeacon/);
  assert.doesNotMatch(bg, /https?:\/\/(?:localhost|127\.0\.0\.1)|localhost:4747|4747/);
  assert.doesNotMatch(bg, /\/health|\/sessions/);
});

test("probe-main.js extracts React Fiber and Vue info via CustomEvents", () => {
  const probe = readExt("probe-main.js");

  assert.match(probe, /__reactFiber\$/);
  assert.match(probe, /__reactInternalInstance\$/);
  assert.match(probe, /__reactContainer\$/);
  assert.match(probe, /__vueParentComponent/);
  assert.match(probe, /__vue__/);
  assert.match(probe, /_debugSource/);
  assert.match(probe, /reactComponents/);
  assert.match(probe, /sourceFile/);
  assert.match(probe, /vueComponent/);
  assert.match(probe, /new CustomEvent\(RESPONSE_EVENT/);
  assert.match(probe, /document\.addEventListener\(REQUEST_EVENT/);
  assert.match(probe, /copydom-extension:probe-request/);
  assert.match(probe, /copydom-extension:probe-response/);
  assert.match(probe, /`<\$\{name\}>`/);
});

test("content-ui.js provides Shadow DOM local UI, markers, popover, and structured Markdown export", () => {
  const ui = readExt("content-ui.js");

  // Shadow DOM isolation.
  assert.match(ui, /attachShadow\(\{\s*mode:\s*"open"\s*\}\)/);
  assert.match(ui, /:host\s*\{\s*all:\s*initial;/);

  // Probe protocol matches probe-main.js.
  assert.match(ui, /copydom-extension:probe-request/);
  assert.match(ui, /copydom-extension:probe-response/);
  assert.match(ui, /data-copydom-probe/);

  // Toolbar actions required by the spec.
  for (const action of ["edit", "pause", "area", "markers", "copy", "clear", "close"]) {
    assert.ok(ui.includes(`data-action="${action}"`), `toolbar has ${action} action`);
  }
  assert.match(ui, />Edit</);
  assert.match(ui, />Pause animations</);
  assert.match(ui, />Area</);
  assert.match(ui, />Hide markers</);
  assert.match(ui, />Copy Markdown</);
  assert.match(ui, />Clear all</);
  assert.match(ui, /aria-label="Close CopyDom"/);
  assert.match(ui, /window\.__copyDomExtension\s*=/);
  assert.match(ui, /const HOST_ID = "copydom-extension-root"/);

  // Copy Markdown is prominent (primary button) and copies all feedback.
  assert.match(ui, /class="ag-btn ag-primary"[^>]*data-action="copy"|data-action="copy"[^>]*ag-primary/);
  assert.match(ui, /copyAllFeedback/);
  assert.match(ui, /copied Markdown to clipboard/);

  // Floating toggle pill.
  assert.match(ui, /id="ag-pill"/);
  assert.match(ui, /state\.minimized\s*=\s*!state\.minimized/);

  // Element-adjacent comment popover.
  assert.match(ui, /What should change\?/);
  assert.match(ui, /positionPopover/);
  assert.match(ui, /data-action="add"/);
  assert.match(ui, /data-action="cancel"/);

  // Area drag-select + hover highlight + click select.
  assert.match(ui, /collectMatchingElements/);
  assert.match(ui, /boundingBox/);
  assert.match(ui, /matchingElements/);
  assert.match(ui, /ag-highlight/);
  assert.match(ui, /state\.dragging/);

  // Numbered markers (1, 2, ...).
  assert.match(ui, /ag-marker/);
  assert.match(ui, /ag-status-/);
  assert.match(ui, /marker\.textContent\s*=\s*String\(annotation\.number\)/);

  // Clean structured Markdown: URL, viewport, component stack, selector, computed styles, comment.
  assert.match(ui, /buildMarkdown/);
  assert.match(ui, /\*\*URL:\*\*/);
  assert.match(ui, /\*\*Viewport:\*\*/);
  assert.match(ui, /React Components/);
  assert.match(ui, /Vue Components/);
  assert.match(ui, /CSS Selector/);
  assert.match(ui, /Computed Styles/);
  assert.match(ui, /\$\{a\.comment/);
  assert.match(ui, /copyText/);

  // Pure local mode: no proxy, no health polling, no sessions, no timers.
  assert.doesNotMatch(ui, /COPYDOM_API/);
  assert.doesNotMatch(ui, /type:\s*"COPYDOM_API"/);
  assert.doesNotMatch(ui, /https?:\/\/(?:localhost|127\.0\.0\.1)|localhost:4747|4747/);
  assert.doesNotMatch(ui, /\/health|\/sessions/);
  assert.doesNotMatch(ui, /\bfetch\s*\(/);
  assert.doesNotMatch(ui, /setInterval|syncStatus|sessionId/);
  assert.match(ui, /chrome\.storage\.local\.set/);

  // Pause animations style is temporary and cleaned up.
  assert.match(ui, /PAUSE_STYLE_ID/);
  assert.match(ui, /style\.remove\(\)/);

  // Local toggle/listener protocol.
  assert.match(ui, /COPYDOM_TOGGLE/);
});

test("extends/README.md and skill/SKILL.md document zero-server loading + zero-intrusion alternatives", () => {
  const readme = readExt("README.md");
  assert.match(readme, /chrome:\/\/extensions/);
  assert.match(readme, /Load unpacked/);
  assert.match(readme, /Copy Markdown/);
  assert.match(readme, /Shadow DOM/i);
  assert.match(readme, /CSP/);
  assert.match(readme, /zero-server/i);
  assert.match(readme, /no network|no host permissions|No network/i);
  assert.doesNotMatch(readme, /4747|localhost:4747/i);
  assert.doesNotMatch(readme, LEGACY_RE);
  assert.match(readme, /CopyDom/);

  const skill = readFileSync(path.join(ROOT, "skill", "SKILL.md"), "utf8");
  assert.match(skill, /extends\//);
  assert.match(skill, /@Quote/);
  assert.match(skill, /Copy Markdown/);
  assert.match(skill, /zero-server|zero server/i);
  assert.match(skill, /Zero-Drift Visual Edits/);
  assert.match(skill, /npx tsc --noEmit/);
  assert.doesNotMatch(skill, /Phase 0/);
  assert.doesNotMatch(skill, /localhost:4747/i);
  assert.doesNotMatch(skill, LEGACY_RE);
});

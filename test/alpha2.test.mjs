import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { generateDesignMd, generateShadcnThemeCss } from "../extractor/formatters.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const EXT = path.join(ROOT, "extends");

function read(rel) {
  return readFileSync(path.join(ROOT, rel), "utf8");
}

const LIGHT_TOKENS = {
  meta: {
    url: "https://example.com/",
    title: "Example",
    viewport: { width: 1440, height: 900 },
    extractedAt: "2026-01-01T00:00:00.000Z",
  },
  colors: {
    canvas: "#ffffff",
    surface: "#f8fafc",
    textPrimary: "#0f172a",
    textMuted: "#64748b",
    border: "#e2e8f0",
    accent: "#2563eb",
  },
  typography: {
    loadedFonts: [{ family: "Suisse Intl", weight: "400", status: "loaded" }],
    scale: {
      h1: { fontFamily: '"Suisse Intl", sans-serif', fontSize: "56px", fontWeight: "700", lineHeight: "1.05", letterSpacing: "-0.02em" },
      h2: { fontFamily: '"Suisse Intl", sans-serif', fontSize: "32px", fontWeight: "600", lineHeight: "1.2", letterSpacing: "normal" },
      body: { fontFamily: '"Suisse Intl", sans-serif', fontSize: "16px", fontWeight: "400", lineHeight: "1.5", letterSpacing: "normal" },
      button: { fontFamily: '"Suisse Intl", sans-serif', fontSize: "14px", fontWeight: "500", lineHeight: "1.2", letterSpacing: "normal" },
      code: { fontFamily: 'ui-monospace, monospace', fontSize: "14px", fontWeight: "400", lineHeight: "1.5", letterSpacing: "normal" },
    },
  },
  shapeAndSpacing: {
    radii: ["8px", "12px", "9999px"],
    shadows: ["0 1px 2px rgba(0,0,0,0.08)"],
    containerMaxWidth: "1200px",
    sectionPaddingY: "96px",
  },
  motion: {
    topDurations: [{ value: "0.2s", count: 14 }],
    topEasings: [{ value: "ease-out", count: 12 }],
  },
  cssVariables: { "--primary": "#2563eb" },
  landmarks: [
    { tag: "header", height: 64, textPreview: "Acme" },
    {
      tag: "main",
      sections: [
        { index: 0, height: 640, heading: "Ship faster" },
        { index: 1, height: 420, heading: "Features" },
      ],
    },
    { tag: "footer", height: 120, textPreview: "© Acme" },
  ],
};

test("generateShadcnThemeCss emits Tailwind v4 @theme inline + :root variables and is deterministic", () => {
  const css = generateShadcnThemeCss(LIGHT_TOKENS);
  assert.equal(css, generateShadcnThemeCss(LIGHT_TOKENS), "output is deterministic");

  assert.match(css, /@theme inline \{/);
  for (const variable of [
    "--background",
    "--foreground",
    "--card",
    "--card-foreground",
    "--primary",
    "--primary-foreground",
    "--secondary",
    "--muted",
    "--muted-foreground",
    "--accent",
    "--accent-foreground",
    "--border",
    "--input",
    "--ring",
    "--radius",
  ]) {
    assert.ok(css.includes(`${variable}:`), `:root defines ${variable}`);
    if (variable !== "--radius") {
      assert.ok(css.includes(`--color-${variable.slice(2)}: var(${variable});`), `@theme maps ${variable}`);
    }
  }
  assert.match(css, /:root \{[\s\S]*--background: #ffffff;/);
  assert.match(css, /:root \{[\s\S]*--primary: #2563eb;/);
  assert.match(css, /--primary-foreground: #ffffff;/, "light accent text is white");
  assert.match(css, /--radius: 0\.5rem;/, "8px -> 0.5rem (pill radius skipped)");
  assert.match(css, /--foreground: #0f172a;/);
  assert.doesNotMatch(css, /NaN|undefined/);
});

test("generateShadcnThemeCss picks WCAG contrast foregrounds for light and dark accents", () => {
  const darkAccentTokens = {
    ...LIGHT_TOKENS,
    colors: { ...LIGHT_TOKENS.colors, accent: "#111827" },
  };
  const darkAccentCss = generateShadcnThemeCss(darkAccentTokens);
  assert.match(darkAccentCss, /--primary: #111827;/);
  assert.match(darkAccentCss, /--primary-foreground: #ffffff;/);

  const lightAccentTokens = {
    ...LIGHT_TOKENS,
    colors: { ...LIGHT_TOKENS.colors, accent: "#facc15" },
  };
  const lightAccentCss = generateShadcnThemeCss(lightAccentTokens);
  assert.match(lightAccentCss, /--primary: #facc15;/);
  assert.match(lightAccentCss, /--primary-foreground: #09090b;/, "yellow accent gets dark ink");

  // Dark canvas emits a matching .dark block.
  const darkTokens = {
    ...LIGHT_TOKENS,
    colors: {
      ...LIGHT_TOKENS.colors,
      canvas: "#09090b",
      surface: "#18181b",
      textPrimary: "#fafafa",
      textMuted: "#a1a1aa",
      border: "#27272a",
      accent: "#2563eb",
    },
  };
  const darkCss = generateShadcnThemeCss(darkTokens);
  assert.match(darkCss, /:root \{[\s\S]*--background: #09090b;/);
  assert.match(darkCss, /\.dark \{[\s\S]*--background: #09090b;/);
  assert.match(darkCss, /--primary-foreground: #ffffff;/);
});

test("generateDesignMd includes colors, typography, motion, landmarks, and font fallbacks", () => {
  const md = generateDesignMd(LIGHT_TOKENS);
  assert.equal(md, generateDesignMd(LIGHT_TOKENS), "output is deterministic");
  assert.match(md, /^# Design System — Example/);
  assert.match(md, /## Overview/);
  assert.match(md, /## Color Palette/);
  assert.match(md, /#2563eb/);
  assert.match(md, /#ffffff/);
  assert.match(md, /## Typography/);
  assert.match(md, /56px/);
  assert.match(md, /Suisse Intl/);
  assert.match(md, /not on Google Fonts/);
  assert.match(md, /`Inter` via `next\/font\/google`/);
  assert.match(md, /## Shape, Radii, Shadows & Spacing/);
  assert.match(md, /1200px/);
  assert.match(md, /96px/);
  assert.match(md, /## Motion Tokens/);
  assert.match(md, /0\.2s/);
  assert.match(md, /ease-out/);
  assert.match(md, /## Page Landmarks/);
  assert.match(md, /Ship faster/);
  assert.match(md, /Features/);
  assert.match(md, /Acme/);
  assert.match(md, /## Do's & Don'ts/);
  assert.doesNotMatch(md, /undefined|NaN/);

  // Google-hosted fonts are labeled as available rather than needing a fallback.
  const googleTokens = {
    ...LIGHT_TOKENS,
    typography: {
      loadedFonts: [{ family: "Inter", weight: "400", status: "loaded" }],
      scale: {
        ...LIGHT_TOKENS.typography.scale,
        body: { ...LIGHT_TOKENS.typography.scale.body, fontFamily: "Inter, sans-serif" },
      },
    },
  };
  const googleMd = generateDesignMd(googleTokens);
  assert.match(googleMd, /`Inter` is available on Google Fonts/);
});

test("token-extractor-core.js extracts non-zero motion durations and easings", async () => {
  const source = read("extractor/token-extractor-core.js");
  const moduleUrl = pathToFileURL(path.join(ROOT, "extractor", "token-extractor-core.js")).href;
  await import(moduleUrl);
  assert.equal(typeof globalThis.extractDesignTokens, "function");

  function makeStyle(overrides = {}) {
    return {
      display: "block",
      visibility: "visible",
      opacity: "1",
      position: "static",
      backgroundColor: "rgba(0, 0, 0, 0)",
      color: "rgb(15, 23, 42)",
      fontSize: "16px",
      fontWeight: "400",
      lineHeight: "1.5",
      letterSpacing: "normal",
      fontFamily: "Inter, sans-serif",
      cursor: "auto",
      borderTopStyle: "none",
      borderTopWidth: "0px",
      borderTopColor: "rgb(0, 0, 0)",
      borderRightStyle: "none",
      borderRightWidth: "0px",
      borderRightColor: "rgb(0, 0, 0)",
      borderBottomStyle: "none",
      borderBottomWidth: "0px",
      borderBottomColor: "rgb(0, 0, 0)",
      borderLeftStyle: "none",
      borderLeftWidth: "0px",
      borderLeftColor: "rgb(0, 0, 0)",
      borderTopLeftRadius: "0px",
      borderTopRightRadius: "0px",
      borderBottomRightRadius: "0px",
      borderBottomLeftRadius: "0px",
      boxShadow: "none",
      maxWidth: "none",
      paddingTop: "0px",
      paddingBottom: "0px",
      transitionDuration: "0s",
      transitionTimingFunction: "ease",
      ...overrides,
    };
  }

  function makeElement(tag, style, text) {
    const node = {
      nodeType: 1,
      tagName: tag.toUpperCase(),
      parentElement: null,
      children: [],
      childNodes: text ? [{ nodeType: 3, nodeValue: text }] : [],
      innerText: text || "",
      textContent: text || "",
      getAttribute: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
      getBoundingClientRect: () => ({
        left: 0,
        top: 0,
        right: 200,
        bottom: 80,
        width: 200,
        height: 80,
      }),
      _style: style,
    };
    return node;
  }

  const htmlStyle = makeStyle({ backgroundColor: "rgb(255, 255, 255)" });
  const bodyStyle = makeStyle({ backgroundColor: "rgb(255, 255, 255)" });
  const body = makeElement("body", bodyStyle, "");
  body.parentElement = { nodeType: 1, tagName: "HTML" };

  const children = [
    makeElement("div", makeStyle({ transitionDuration: "0.2s, 0s", transitionTimingFunction: "ease-out, linear" }), "Hello"),
    makeElement("div", makeStyle({ transitionDuration: "200ms", transitionTimingFunction: "ease-out" }), "World"),
    makeElement("div", makeStyle({ transitionDuration: "0s", transitionTimingFunction: "linear" }), "Static"),
    makeElement("div", makeStyle({ transitionDuration: "0.2s", transitionTimingFunction: "cubic-bezier(0.4, 0, 0.2, 1)" }), "Motion"),
    makeElement("div", makeStyle({ transitionDuration: "0ms", transitionTimingFunction: "ease-in" }), "Zero"),
  ];
  for (const child of children) {
    child.parentElement = body;
    body.children.push(child);
  }

  const nodes = [body, ...children];
  let walkerIndex = 0;
  const walker = {
    currentNode: nodes[0],
    nextNode() {
      walkerIndex += 1;
      this.currentNode = nodes[walkerIndex] || null;
      return this.currentNode;
    },
  };

  const html = {
    nodeType: 1,
    tagName: "HTML",
    parentElement: null,
    children: [body],
    childNodes: [],
    getAttribute: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 1440, bottom: 900, width: 1440, height: 900 }),
    clientWidth: 1440,
    scrollHeight: 900,
  };

  const win = {
    innerWidth: 1440,
    innerHeight: 900,
    getComputedStyle: (node) => (node === html ? htmlStyle : node._style),
  };

  const doc = {
    documentElement: html,
    body,
    defaultView: win,
    title: "Motion Fixture",
    URL: "https://example.com/",
    styleSheets: [],
    querySelectorAll: () => [],
    createTreeWalker: () => walker,
    createElement: () => ({ getContext: () => null }),
  };

  const tokens = globalThis.extractDesignTokens({ document: doc });
  assert.ok(tokens.motion, "motion section exists");
  assert.ok(Array.isArray(tokens.motion.topDurations));
  assert.ok(Array.isArray(tokens.motion.topEasings));

  const durations = Object.fromEntries(tokens.motion.topDurations.map((e) => [e.value, e.count]));
  assert.equal(durations["0.2s"], 2, "0.2s counted twice");
  assert.equal(durations["200ms"], 1, "200ms counted once");
  assert.equal(durations["0s"], undefined, "0s ignored");
  assert.equal(durations["0ms"], undefined, "0ms ignored");

  const easings = Object.fromEntries(tokens.motion.topEasings.map((e) => [e.value, e.count]));
  assert.equal(easings["ease-out"], 2, "ease-out paired with 0.2s and 200ms");
  assert.equal(easings["cubic-bezier(0.4, 0, 0.2, 1)"], 1);
  assert.equal(easings["linear"], undefined, "timing function on 0s ignored");
  assert.equal(easings["ease-in"], undefined, "timing function on 0ms ignored");

  // Sorted by count descending.
  assert.equal(tokens.motion.topDurations[0].value, "0.2s");
  assert.equal(tokens.motion.topEasings[0].value, "ease-out");
  assert.ok(source.includes("motion:"), "source returns motion");
});

test("extends/manifest.json declares version_name, _execute_action shortcut, and minimal permissions", () => {
  const manifest = JSON.parse(read("extends/manifest.json"));
  const pkg = JSON.parse(read("package.json"));
  assert.match(manifest.version, /^\d+\.\d+\.\d+/);
  assert.equal(manifest.version_name, pkg.version);
  assert.deepEqual(
    [...manifest.permissions].sort(),
    ["activeTab", "scripting", "storage"],
    "permissions stay minimal"
  );
  assert.ok(!manifest.permissions.includes("debugger"), "no debugger permission");
  assert.ok(!manifest.host_permissions || manifest.host_permissions.length === 0, "no host permissions");

  const command = manifest.commands && manifest.commands._execute_action;
  assert.ok(command, "_execute_action command exists");
  assert.equal(command.suggested_key.default, "Ctrl+Shift+Period");
  assert.equal(command.suggested_key.mac, "Command+Shift+Period");
  assert.equal(command.description, "Toggle CopyDom overlay");
});

test("extends/background.js handles COPYDOM_CAPTURE_TAB via captureVisibleTab", () => {
  const bg = read("extends/background.js");
  assert.match(bg, /COPYDOM_CAPTURE_TAB/);
  assert.match(bg, /chrome\.tabs\.captureVisibleTab\(\s*windowId\s*,\s*\{\s*format:\s*"png"\s*\}/);
  assert.match(bg, /sendResponse\(\{\s*ok:\s*true,\s*dataUrl\s*\}\)/);
  assert.match(bg, /sender\.tab\.windowId/);
  assert.match(bg, /return true;/, "async response channel kept open");
  assert.doesNotMatch(bg, /\bfetch\s*\(/);
  assert.doesNotMatch(bg, /debugger/);
});

test("extends/probe-main.js captures runtime errors in a 5-entry ring buffer with events", () => {
  const probe = read("extends/probe-main.js");
  assert.match(probe, /ERROR_LIMIT\s*=\s*5/);
  assert.match(probe, /ERROR_MAX_LENGTH\s*=\s*300/);
  assert.match(probe, /addEventListener\("error"/);
  assert.match(probe, /addEventListener\("unhandledrejection"/);
  assert.match(probe, /originalConsoleError/);
  assert.match(probe, /console\.error\s*=\s*function/);
  assert.match(probe, /"copydom:get-errors"/);
  assert.match(probe, /"copydom:errors-result"/);
  assert.match(probe, /"copydom:clear-errors"/);
  assert.match(probe, /_debugStack/);
  assert.match(probe, /_debugOwner && formatSource\(cursor\._debugOwner\._debugSource\)\) \|\|\s*sourceFromDebugStack/);

  // Execute the probe in an isolated VM context with a tiny DOM shim.
  const docListeners = new Map();
  const winListeners = new Map();
  const forwarded = [];
  const doc = {
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    dispatchEvent(event) {
      for (const fn of docListeners.get(event.type) || []) fn(event);
      return true;
    },
    querySelector: () => null,
  };
  const sandbox = {
    console: { error: (...args) => forwarded.push(args) },
    CustomEvent: class CustomEvent {
      constructor(type, init) {
        this.type = type;
        this.detail = init && init.detail;
      }
    },
    document: doc,
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    setTimeout,
    clearTimeout,
    Date,
    JSON,
    String,
    Object,
    Set,
    Error,
  };
  sandbox.window = sandbox;
  vm.runInNewContext(probe, sandbox, { filename: "probe-main.js" });

  function emitWindow(type, event) {
    for (const fn of winListeners.get(type) || []) fn(event);
  }
  function getErrors() {
    let result = null;
    doc.addEventListener("copydom:errors-result", (event) => {
      result = JSON.parse(event.detail).errors;
    });
    doc.dispatchEvent({ type: "copydom:get-errors" });
    return result;
  }

  // Original console.error is always forwarded.
  sandbox.console.error("first failure", { code: 42 });
  assert.equal(forwarded.length, 1);
  assert.equal(forwarded[0][0], "first failure");

  emitWindow("error", { error: { message: "boom-error" }, filename: "app.js", lineno: 10 });
  emitWindow("unhandledrejection", { reason: { message: "rejected-reason" } });
  sandbox.console.error("first failure", { code: 42 }); // duplicate, ignored

  let errors = getErrors();
  assert.equal(errors.length, 3, "duplicate console.error is stored once");
  assert.ok(errors.some((e) => e.type === "error" && /boom-error/.test(e.message)));
  assert.ok(errors.some((e) => e.type === "unhandledrejection" && /rejected-reason/.test(e.message)));
  assert.ok(errors.some((e) => e.type === "console.error" && /first failure/.test(e.message)));
  assert.ok(errors.every((e) => typeof e.timestamp === "string" && e.timestamp.length > 0));

  // Ring buffer keeps only the last 5 unique messages and truncates to 300 chars.
  for (let i = 0; i < 6; i++) sandbox.console.error(`unique-${i}`);
  sandbox.console.error("x".repeat(400));
  errors = getErrors();
  assert.equal(errors.length, 5, "ring buffer caps at 5");
  assert.ok(!errors.some((e) => e.message === "first failure"), "oldest entries evicted");
  const longEntry = errors[errors.length - 1];
  assert.equal(longEntry.message.length, 300, "messages truncate to 300 chars");

  // Clear event empties the buffer.
  doc.dispatchEvent({ type: "copydom:clear-errors" });
  assert.deepEqual(getErrors(), []);
});

test("extends/content-ui.js has screenshot button, capture/crop flow, runtime error section, and no base64 in Markdown", () => {
  const ui = read("extends/content-ui.js");

  // Screenshot button + tooltip in toolbar.
  assert.match(ui, /data-action="capture"[^>]*aria-label="Capture screenshot"[^>]*data-tip="Capture screenshot"|data-action="capture"[^>]*title="Capture screenshot"/);
  assert.match(ui, /aria-label="Capture screenshot"/);
  assert.match(ui, /data-tip="Capture screenshot"/);

  // Capture protocol + crop + clipboard + download fallback.
  assert.match(ui, /COPYDOM_CAPTURE_TAB/);
  assert.match(ui, /chrome\.runtime\.sendMessage\(\{\s*type:\s*CAPTURE_MESSAGE/);
  assert.match(ui, /host\.style\.opacity = "0"/);
  assert.match(ui, /window\.devicePixelRatio/);
  assert.match(ui, /createElement\("canvas"\)/);
  assert.match(ui, /drawImage\(img, sx, sy, sw, sh, 0, 0, sw, sh\)/);
  assert.match(ui, /navigator\.clipboard\.write\(\[new ClipboardItem\(\{\s*"image\/png":\s*blob\s*\}\)\]\)/);
  assert.match(ui, /downloadBlob\(blob, "copydom-capture\.png"\)/);
  assert.match(ui, /captureTargetRect/);
  assert.match(ui, /boundingBox/);

  // Runtime error fetch + Markdown section + clear sync.
  assert.match(ui, /copydom:get-errors/);
  assert.match(ui, /copydom:errors-result/);
  assert.match(ui, /copydom:clear-errors/);
  assert.match(ui, /## Recent Console \/ Runtime Errors/);
  assert.match(ui, /fetchRuntimeErrors\(\)/);
  assert.match(ui, /clearRuntimeErrors\(\)/);

  // Exported Markdown never embeds base64 images.
  const start = ui.indexOf("function buildMarkdown");
  const end = ui.indexOf("async function copyAllFeedback");
  assert.ok(start !== -1 && end > start, "buildMarkdown found");
  const buildMarkdownSource = ui.slice(start, end);
  assert.doesNotMatch(buildMarkdownSource, /base64/i);
  assert.doesNotMatch(buildMarkdownSource, /data:image/i);
  assert.doesNotMatch(buildMarkdownSource, /screenshot/i);
  assert.doesNotMatch(buildMarkdownSource, /dataUrl/);
});

test("skill/extractor mirrors extractor byte-for-byte including formatters.mjs", () => {
  for (const file of ["token-extractor-core.js", "playwright-runner.mjs", "formatters.mjs"]) {
    assert.equal(
      read(`skill/extractor/${file}`),
      read(`extractor/${file}`),
      `skill/extractor/${file} matches extractor/${file}`
    );
  }
  const runner = read("extractor/playwright-runner.mjs");
  assert.match(runner, /generateShadcnThemeCss/);
  assert.match(runner, /generateDesignMd/);
  assert.match(runner, /shadcn-theme\.css/);
  assert.match(runner, /DESIGN\.md/);
});

test("docs mention shortcut, screenshot button, runtime errors, DESIGN.md, shadcn-theme.css, motion tokens", () => {
  const skill = read("skill/SKILL.md");
  assert.match(skill, /DESIGN\.md/);
  assert.match(skill, /shadcn-theme\.css/);
  assert.match(skill, /app\/globals\.css/);
  assert.match(skill, /motion/i);

  const rootReadme = read("README.md");
  assert.match(rootReadme, /Cmd\+Shift\+\./);
  assert.match(rootReadme, /Capture screenshot/);
  assert.match(rootReadme, /Recent Console \/ Runtime Errors/);
  assert.match(rootReadme, /DESIGN\.md/);
  assert.match(rootReadme, /shadcn-theme\.css/);
  assert.match(rootReadme, /motion/i);

  const extReadme = read("extends/README.md");
  assert.match(extReadme, /Cmd\+Shift\+\./);
  assert.match(extReadme, /Capture screenshot/);
  assert.match(extReadme, /Recent Console \/ Runtime Errors/);
  assert.match(extReadme, /COPYDOM_CAPTURE_TAB/);
});

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL, fileURLToPath } from "node:url";
import path from "node:path";
import { generateDesignMd } from "../extractor/formatters.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

function read(rel) {
  return readFileSync(path.join(ROOT, rel), "utf8");
}

/* ------------------------------------------------------------------ *
 * Minimal fake DOM for driving extractDesignTokens() in Node.
 * ------------------------------------------------------------------ */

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
    paddingLeft: "0px",
    paddingRight: "0px",
    transitionDuration: "0s",
    transitionTimingFunction: "ease",
    gridTemplateColumns: "none",
    gap: "normal",
    flexDirection: "row",
    stroke: "none",
    fill: "none",
    strokeWidth: "1px",
    ...overrides,
  };
}

function rect(left, top, width, height) {
  return { left, top, right: left + width, bottom: top + height, width, height };
}

function matchesSimple(element, part) {
  const selector = part.trim();
  if (!selector) return false;
  const attrMatch = selector.match(/^\[([a-zA-Z0-9_-]+)\s*=\s*['"]?([^'"\]]+)['"]?\]$/);
  if (attrMatch) return element.getAttribute(attrMatch[1]) === attrMatch[2];
  if (selector.includes("[")) return false;
  return element.tagName.toLowerCase() === selector.toLowerCase();
}

function matchesSelector(element, selector) {
  return selector.split(",").some((part) => matchesSimple(element, part));
}

function collectDescendants(root) {
  const result = [];
  const stack = Array.isArray(root.children) ? [...root.children].reverse() : [];
  while (stack.length) {
    const node = stack.pop();
    if (!node || node.nodeType !== 1) continue;
    result.push(node);
    if (Array.isArray(node.children)) {
      for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i]);
    }
  }
  return result;
}

function makeNode(tag, options = {}) {
  const attrs = { ...(options.attrs || {}) };
  const text = options.text !== undefined ? options.text : "";
  const directText = options.directText !== undefined ? options.directText : text;
  const outerHTML =
    options.outerHTML !== undefined
      ? options.outerHTML
      : `<${tag.toLowerCase()}></${tag.toLowerCase()}>`;
  const node = {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    id: attrs.id || "",
    parentElement: null,
    children: [],
    childNodes: directText ? [{ nodeType: 3, nodeValue: directText }] : [],
    innerText: text,
    textContent: text,
    _style: options.style || makeStyle(),
    _attrs: attrs,
    _rect: options.rect || rect(0, 0, 200, 80),
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(this._attrs, name) ? this._attrs[name] : null;
    },
    getBoundingClientRect() {
      return this._rect;
    },
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    },
    querySelectorAll(selector) {
      return collectDescendants(this).filter((el) => matchesSelector(el, selector));
    },
    get outerHTML() {
      return outerHTML;
    },
  };
  for (const child of options.children || []) {
    child.parentElement = node;
    node.children.push(child);
  }
  return node;
}

function createDocument(bodyChildren) {
  const htmlStyle = makeStyle({ backgroundColor: "rgb(255, 255, 255)" });
  const body = makeNode("body", {
    style: makeStyle({ backgroundColor: "rgb(255, 255, 255)" }),
    rect: rect(0, 0, 1440, 2000),
    children: bodyChildren,
  });
  const html = {
    nodeType: 1,
    tagName: "HTML",
    parentElement: null,
    children: [body],
    childNodes: [],
    getAttribute: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    getBoundingClientRect: () => rect(0, 0, 1440, 2000),
    clientWidth: 1440,
    scrollHeight: 2000,
  };
  body.parentElement = html;

  const win = {
    innerWidth: 1440,
    innerHeight: 900,
    scrollY: 120,
    pageYOffset: 120,
    getComputedStyle: (node) => (node === html ? htmlStyle : node._style || makeStyle()),
  };

  const allNodes = [body, ...collectDescendants(body)];
  let walkerIndex = 0;
  const walker = {
    currentNode: body,
    nextNode() {
      walkerIndex += 1;
      this.currentNode = allNodes[walkerIndex] || null;
      return this.currentNode;
    },
  };

  const doc = {
    documentElement: html,
    body,
    defaultView: win,
    title: "Batch 1 Fixture",
    URL: "https://example.com/",
    styleSheets: [],
    querySelectorAll(selector) {
      return collectDescendants(body).filter((el) => matchesSelector(el, selector));
    },
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    },
    createTreeWalker() {
      return walker;
    },
    createElement() {
      return { getContext: () => null };
    },
  };

  return { doc, win, body, html };
}

function makeSvgIcon({
  width,
  height,
  viewBox = "0 0 24 24",
  attrs = {},
  pathAttrs = {},
  marker = "",
  hugeMarkup = false,
}) {
  const pathNode = makeNode("path", {
    style: makeStyle({ fill: "none", stroke: "none" }),
    rect: rect(0, 0, 0, 0),
    attrs: pathAttrs,
  });
  const outerHTML = hugeMarkup
    ? `<svg viewBox="${viewBox}">${"<path d=\"M0 0\"/>HUGE_MARKUP_MARKER"}${"x".repeat(3000)}</svg>`
    : `<svg viewBox="${viewBox}"${marker ? ` data-icon="${marker}"` : ""}><path d="M0 0h24v24H0z"/></svg>`;
  return makeNode("svg", {
    style: makeStyle({ display: "block" }),
    rect: rect(0, 0, width, height),
    attrs: { viewBox, ...attrs },
    children: [pathNode],
    outerHTML,
  });
}

test("collectLandmarks includes layout fields for header, sections, and footer", async () => {
  await import(pathToFileURL(path.join(ROOT, "extractor", "token-extractor-core.js")).href);
  assert.equal(typeof globalThis.extractDesignTokens, "function");

  const headerHeading = makeNode("span", {
    text: "Acme",
    rect: rect(0, 0, 80, 24),
  });
  const header = makeNode("header", {
    text: "Acme",
    directText: "",
    style: makeStyle({
      display: "flex",
      flexDirection: "row",
      gap: "24px",
      maxWidth: "1200px",
      paddingTop: "16px",
      paddingBottom: "16px",
    }),
    rect: rect(0, 10, 1440, 64),
    children: [headerHeading],
  });

  const heroHeading = makeNode("h2", { text: "Ship faster", rect: rect(0, 0, 300, 40) });
  const hero = makeNode("section", {
    text: "Ship faster copy",
    directText: "",
    style: makeStyle({
      display: "grid",
      gridTemplateColumns: "320px 320px 320px",
      gap: "24px",
      maxWidth: "1200px",
      paddingTop: "96px",
      paddingBottom: "96px",
    }),
    rect: rect(0, 100, 1200, 640),
    children: [heroHeading],
  });

  const featuresHeading = makeNode("h2", { text: "Features", rect: rect(0, 0, 200, 32) });
  const features = makeNode("section", {
    text: "Features copy",
    directText: "",
    style: makeStyle({
      display: "flex",
      flexDirection: "row",
      gap: "16px",
      maxWidth: "none",
      paddingTop: "48px",
      paddingBottom: "32px",
    }),
    rect: rect(0, 800, 1200, 420),
    children: [featuresHeading],
  });

  // Too short to be a major section.
  const tiny = makeNode("section", {
    text: "Tiny strip",
    style: makeStyle({ display: "block" }),
    rect: rect(0, 1300, 1200, 40),
  });

  const main = makeNode("main", {
    style: makeStyle({ display: "block" }),
    rect: rect(0, 74, 1440, 1600),
    children: [hero, features, tiny],
  });

  const footer = makeNode("footer", {
    text: "© Acme",
    style: makeStyle({
      display: "flex",
      gap: "32px",
      paddingTop: "40px",
      paddingBottom: "40px",
    }),
    rect: rect(0, 1800, 1440, 120),
  });

  const { doc } = createDocument([header, main, footer]);
  const tokens = globalThis.extractDesignTokens({ document: doc });

  const headerLandmark = tokens.landmarks.find((l) => l.tag === "header");
  assert.ok(headerLandmark, "header landmark present");
  assert.equal(headerLandmark.display, "flex");
  assert.equal(headerLandmark.flexDirection, "row");
  assert.equal(headerLandmark.gap, "24px");
  assert.equal(headerLandmark.maxWidth, "1200px");
  assert.equal(headerLandmark.paddingTop, 16);
  assert.equal(headerLandmark.paddingBottom, 16);
  assert.equal(headerLandmark.y, 10 + 120, "y is absolute document Y");
  assert.equal(headerLandmark.height, 64);
  assert.equal(headerLandmark.heading, "Acme");
  assert.equal(headerLandmark.textPreview, "Acme");

  const mainLandmark = tokens.landmarks.find((l) => l.tag === "main");
  assert.ok(mainLandmark, "main landmark present");
  assert.equal(mainLandmark.sections.length, 2, "sections shorter than 80px are skipped");

  const [first, second] = mainLandmark.sections;
  assert.equal(first.index, 0);
  assert.equal(first.tag, "section");
  assert.equal(first.display, "grid");
  assert.equal(first.gridColumns, 3);
  assert.equal(first.gap, "24px");
  assert.equal(first.maxWidth, "1200px");
  assert.equal(first.paddingTop, 96);
  assert.equal(first.paddingBottom, 96);
  assert.equal(first.y, 220);
  assert.equal(first.height, 640);
  assert.equal(first.heading, "Ship faster");
  assert.equal(first.textPreview, "Ship faster copy");
  assert.equal(first.id, "");

  assert.equal(second.index, 1);
  assert.equal(second.display, "flex");
  assert.equal(second.flexDirection, "row");
  assert.equal(second.gridColumns, 0);
  assert.equal(second.gap, "16px");
  assert.equal(second.maxWidth, "");
  assert.equal(second.paddingTop, 48);
  assert.equal(second.paddingBottom, 32);
  assert.equal(second.y, 920);
  assert.equal(second.height, 420);
  assert.equal(second.heading, "Features");

  const footerLandmark = tokens.landmarks.find((l) => l.tag === "footer");
  assert.ok(footerLandmark, "footer landmark present");
  assert.equal(footerLandmark.display, "flex");
  assert.equal(footerLandmark.gap, "32px");
  assert.equal(footerLandmark.paddingTop, 40);
  assert.equal(footerLandmark.y, 1800 + 120);
  assert.equal(footerLandmark.height, 120);
  assert.equal(footerLandmark.textPreview, "© Acme");
});

test("collectSvgSummary is bounded: <= 2048 byte snippets, <= 200px, max 5 small SVGs, max 30 inspected", async () => {
  await import(pathToFileURL(path.join(ROOT, "extractor", "token-extractor-core.js")).href);

  const svgs = [];
  // 6 small stroke icons at 20px — only 5 should be captured.
  for (let i = 0; i < 6; i++) {
    svgs.push(
      makeSvgIcon({
        width: 20,
        height: 20,
        attrs: { fill: "none", stroke: "currentColor", "stroke-width": "2" },
        marker: `small-${i}`,
      })
    );
  }
  // One filled icon at 24px.
  svgs.push(
    makeSvgIcon({
      width: 24,
      height: 24,
      viewBox: "0 0 16 16",
      pathAttrs: { fill: "currentColor" },
      marker: "filled",
    })
  );
  // Huge SVG by dimension (> 200px) must not be captured as small.
  svgs.push(
    makeSvgIcon({
      width: 400,
      height: 300,
      viewBox: "0 0 400 300",
      attrs: { fill: "currentColor" },
      marker: "huge-dimensions",
    })
  );
  // Huge SVG by markup (> 2048 bytes) must not be captured as small.
  svgs.push(
    makeSvgIcon({
      width: 48,
      height: 48,
      viewBox: "0 0 48 48",
      attrs: { fill: "none", stroke: "currentColor", "stroke-width": "2" },
      hugeMarkup: true,
    })
  );
  // Hidden SVG (0x0) is ignored entirely.
  svgs.push(
    makeSvgIcon({
      width: 0,
      height: 0,
      attrs: { fill: "none", stroke: "currentColor" },
      marker: "hidden",
    })
  );
  // Push the visible count past 30 to exercise the inspection cap.
  for (let i = 0; i < 25; i++) {
    svgs.push(
      makeSvgIcon({
        width: 16,
        height: 16,
        viewBox: "0 0 16 16",
        attrs: { fill: "none", stroke: "currentColor", "stroke-width": "2" },
        marker: `extra-${i}`,
      })
    );
  }

  const { doc } = createDocument(svgs);
  const tokens = globalThis.extractDesignTokens({ document: doc });
  const summary = tokens.svgSummary;

  assert.ok(summary, "svgSummary is included in extractDesignTokens output");
  assert.equal(summary.count, 30, "inspects at most 30 visible SVGs");
  assert.equal(summary.style, "stroke", "stroke icons dominate");
  assert.ok(summary.sizes.includes("20px"), "20px size detected");
  assert.ok(summary.sizes.includes("24px"), "24px size detected");
  assert.ok(summary.sizes.includes("16px"), "16px size detected");
  assert.equal(summary.strokeWidth, "2px");

  assert.equal(summary.smallSvgs.length, 5, "captures at most 5 small SVGs");
  for (const svg of summary.smallSvgs) {
    assert.ok(svg.snippet.length <= 2048, "snippet is capped at 2048 bytes");
    assert.ok(!svg.snippet.includes("HUGE_MARKUP_MARKER"), "huge markup SVG is skipped");
    assert.ok(svg.width <= 200 && svg.height <= 200, "only small SVGs are captured");
    assert.equal(svg.viewBox, "0 0 24 24");
    assert.equal(svg.pathCount, 1);
  }
  assert.ok(!summary.smallSvgs.some((s) => s.snippet.includes("huge-dimensions")));
});

test("generateDesignMd renders Section Breakdown and Iconography & SVG Style", () => {
  const tokens = {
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
      loadedFonts: [{ family: "Inter", weight: "400", status: "loaded" }],
      scale: {
        h1: { fontFamily: "Inter, sans-serif", fontSize: "56px", fontWeight: "700", lineHeight: "1.05", letterSpacing: "-0.02em" },
        h2: { fontFamily: "Inter, sans-serif", fontSize: "32px", fontWeight: "600", lineHeight: "1.2", letterSpacing: "normal" },
        body: { fontFamily: "Inter, sans-serif", fontSize: "16px", fontWeight: "400", lineHeight: "1.5", letterSpacing: "normal" },
        button: { fontFamily: "Inter, sans-serif", fontSize: "14px", fontWeight: "500", lineHeight: "1.2", letterSpacing: "normal" },
        code: { fontFamily: "ui-monospace, monospace", fontSize: "14px", fontWeight: "400", lineHeight: "1.5", letterSpacing: "normal" },
      },
    },
    shapeAndSpacing: {
      radii: ["8px"],
      shadows: [],
      containerMaxWidth: "1200px",
      sectionPaddingY: "96px",
    },
    motion: { topDurations: [], topEasings: [] },
    landmarks: [
      {
        index: 0,
        tag: "header",
        id: "site-header",
        heading: "Acme",
        y: 0,
        height: 64,
        display: "flex",
        gridColumns: 0,
        flexDirection: "row",
        gap: "24px",
        maxWidth: "1200px",
        paddingTop: 16,
        paddingBottom: 16,
        textPreview: "Acme",
        screenshot: ".frontend-builder/sections/01-header.png",
      },
      {
        tag: "main",
        sections: [
          {
            index: 0,
            tag: "section",
            heading: "Ship faster",
            y: 64,
            height: 640,
            display: "grid",
            gridColumns: 3,
            gap: "24px",
            maxWidth: "1200px",
            paddingTop: 96,
            paddingBottom: 96,
            textPreview: "Ship faster",
            screenshot: ".frontend-builder/sections/02-section.png",
          },
          {
            index: 1,
            tag: "section",
            heading: "Features",
            y: 704,
            height: 420,
            display: "flex",
            flexDirection: "row",
            gridColumns: 0,
            gap: "16px",
            paddingTop: 48,
            paddingBottom: 32,
            textPreview: "Features",
            screenshot: ".frontend-builder/sections/03-section.png",
          },
        ],
      },
      {
        tag: "footer",
        heading: "",
        y: 1124,
        height: 120,
        display: "flex",
        gridColumns: 0,
        gap: "32px",
        paddingTop: 40,
        paddingBottom: 40,
        textPreview: "© Acme",
      },
    ],
    svgSummary: {
      count: 6,
      style: "stroke",
      sizes: ["20px", "24px"],
      strokeWidth: "2px",
      smallSvgs: [
        { viewBox: "0 0 24 24", width: 20, height: 20, pathCount: 2, snippet: "<svg></svg>" },
        { viewBox: "0 0 24 24", width: 20, height: 20, pathCount: 1, snippet: "<svg></svg>" },
      ],
    },
  };

  const md = generateDesignMd(tokens);
  assert.equal(md, generateDesignMd(tokens), "output is deterministic");
  assert.doesNotMatch(md, /undefined|NaN/);

  assert.match(md, /## Section Breakdown/);
  assert.match(md, /\| # \| Tag \/ Heading \| Layout \(display \/ cols \/ gap\) \| Size \(height \/ padding\) \| Screenshot \|/);
  assert.match(md, /\| 1 \| `header` — "Acme" \| flex \(row\) \/ — \/ 24px \| 64px \/ 16px 16px \| `\.frontend-builder\/sections\/01-header\.png` \|/);
  assert.match(md, /\| 2 \| `section` — "Ship faster" \| grid \/ 3 cols \/ 24px \| 640px \/ 96px 96px \| `\.frontend-builder\/sections\/02-section\.png` \|/);
  assert.match(md, /\| 3 \| `section` — "Features" \| flex \(row\) \/ — \/ 16px \| 420px \/ 48px 32px \| `\.frontend-builder\/sections\/03-section\.png` \|/);
  assert.match(md, /\| 4 \| `footer` \| flex \/ — \/ 32px \| 120px \/ 40px 40px \| — \|/);

  assert.match(md, /## Iconography & SVG Style/);
  assert.match(md, /Dominant style:\*\* stroke/);
  assert.match(md, /Common sizes:\*\* `20px`, `24px`/);
  assert.match(md, /Common stroke width:\*\* `2px`/);
  assert.match(md, /Small captured SVGs:\*\* 2/);
});

test("generateDesignMd handles tokens without svgSummary or layout fields", () => {
  const md = generateDesignMd({
    meta: { title: "Legacy" },
    landmarks: [
      { tag: "header", height: 64, textPreview: "Acme" },
      { tag: "main", sections: [{ index: 0, height: 640, heading: "Hero" }] },
    ],
  });
  assert.match(md, /## Section Breakdown/);
  assert.match(md, /`header`/);
  assert.match(md, /`section` — "Hero"/);
  assert.match(md, /## Iconography & SVG Style/);
  assert.doesNotMatch(md, /undefined|NaN/);
});

test("skill/extractor mirrors extractor byte-for-byte (v0.2 batch 1)", () => {
  for (const file of ["token-extractor-core.js", "playwright-runner.mjs", "formatters.mjs"]) {
    assert.equal(
      read(`skill/extractor/${file}`),
      read(`extractor/${file}`),
      `skill/extractor/${file} matches extractor/${file}`
    );
  }
});

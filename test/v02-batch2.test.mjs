import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { pathToFileURL, fileURLToPath } from "node:url";
import path from "node:path";
import { generateDesignMd } from "../extractor/formatters.mjs";
import {
  evaluateAudit,
  evaluateRuntimeHealth,
  evaluateLayoutHealth,
  compareTokens,
  contrastRatio,
  renderAuditReport,
  VERIFY_VIEWPORTS,
} from "../extractor/verify-runner.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const CLI = path.join(ROOT, "bin", "cli.mjs");

function read(rel) {
  return readFileSync(path.join(ROOT, rel), "utf8");
}

function runCli(args) {
  return execFileSync(process.execPath, [CLI, ...args], {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...process.env, NO_COLOR: "1" },
  });
}

/* ------------------------------------------------------------------ *
 * Minimal fake DOM for collectInteractions / extractDesignTokens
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
  const attrMatch = selector.match(/^\[([a-zA-Z0-9_-]+)(?:=["']?([^"'\]]+)["']?)?\]$/);
  if (attrMatch) {
    const value = element.getAttribute(attrMatch[1]);
    if (attrMatch[2] === undefined) return value !== null;
    return value === attrMatch[2];
  }
  if (selector.includes("[") || selector.includes(".")) return false;
  return element.tagName.toLowerCase() === selector.toLowerCase();
}

function makeNode(tag, options = {}) {
  const attrs = { ...(options.attrs || {}) };
  const text = options.text || "";
  return {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    id: attrs.id || "",
    parentElement: null,
    children: [],
    childNodes: text ? [{ nodeType: 3, nodeValue: text }] : [],
    innerText: text,
    textContent: text,
    _attrs: attrs,
    _style: options.style || makeStyle(),
    _rect: options.rect || rect(0, 0, 200, 80),
    _clicked: false,
    _focused: false,
    click() {
      this._clicked = true;
    },
    focus() {
      this._focused = true;
    },
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(this._attrs, name) ? this._attrs[name] : null;
    },
    querySelector() {
      return null;
    },
    querySelectorAll() {
      return [];
    },
    getBoundingClientRect() {
      return this._rect;
    },
    get outerHTML() {
      return `<${tag.toLowerCase()}></${tag.toLowerCase()}>`;
    },
  };
}

function createFakeDoc(elements, styleSheets = []) {
  const html = makeNode("html", {
    style: makeStyle({ backgroundColor: "rgb(255, 255, 255)" }),
    rect: rect(0, 0, 1440, 900),
  });
  html.clientWidth = 1440;
  html.scrollWidth = 1440;
  html.scrollHeight = 900;
  const body = makeNode("body", {
    style: makeStyle({ backgroundColor: "rgb(255, 255, 255)" }),
    rect: rect(0, 0, 1440, 900),
  });
  body.parentElement = html;
  html.children.push(body);
  for (const el of elements) {
    el.parentElement = body;
    body.children.push(el);
  }
  const all = [body, ...elements];
  const win = {
    innerWidth: 1440,
    innerHeight: 900,
    getComputedStyle: (node) => (node && node._style) || makeStyle(),
  };
  const doc = {
    documentElement: html,
    body,
    defaultView: win,
    title: "Batch 2 Fixture",
    URL: "http://localhost:3000/",
    styleSheets,
    fonts: null,
    querySelectorAll(selector) {
      return all.filter((el) => selector.split(",").some((part) => matchesSimple(el, part)));
    },
    querySelector(selector) {
      return doc.querySelectorAll(selector)[0] || null;
    },
    createTreeWalker() {
      return null;
    },
    createElement() {
      return { getContext: () => null };
    },
  };
  return { doc, win };
}

function makeRule(selectorText, properties) {
  const style = { length: properties.length };
  properties.forEach((property, index) => {
    style[index] = property;
  });
  return { selectorText, style };
}

test("collectInteractions detects sticky headers, widget counts, and :hover/:focus-visible rules read-only", async () => {
  await import(pathToFileURL(path.join(ROOT, "extractor", "token-extractor-core.js")).href);
  assert.equal(typeof globalThis.collectInteractions, "function");
  assert.equal(typeof globalThis.extractDesignTokens, "function");

  const styleSheets = [
    {
      cssRules: [
        makeRule(".btn:hover", ["background-color", "transform"]),
        makeRule(".btn:hover", ["color"]),
        makeRule("a:focus-visible", ["outline", "outline-offset"]),
        makeRule(".card", ["color", "border-radius"]),
        { cssRules: [makeRule(".nav-link:hover", ["color"])] },
      ],
    },
    {
      get cssRules() {
        throw new Error("SecurityError: cross-origin stylesheet");
      },
    },
  ];

  const header = makeNode("header", {
    style: makeStyle({ position: "sticky" }),
    rect: rect(0, 0, 1440, 64),
  });
  const elements = [
    header,
    makeNode("div", { attrs: { role: "tablist" } }),
    makeNode("details", {}),
    makeNode("button", { attrs: { "aria-expanded": "false" } }),
    makeNode("button", { attrs: { "aria-haspopup": "dialog" } }),
    makeNode("div", { attrs: { "data-state": "open" } }),
  ];
  const { doc, win } = createFakeDoc(elements, styleSheets);

  const interactions = globalThis.collectInteractions(win, doc);
  assert.equal(interactions.stickyHeader, true);
  assert.equal(interactions.stickyHeight, 64);
  assert.equal(interactions.tabsCount, 1);
  assert.equal(interactions.accordionCount, 2);
  assert.equal(interactions.modalTriggerCount, 2);
  assert.deepEqual(interactions.rules, [
    {
      selector: ".btn:hover",
      pseudo: ":hover",
      properties: ["background-color", "transform", "color"],
    },
    { selector: "a:focus-visible", pseudo: ":focus-visible", properties: ["outline", "outline-offset"] },
    { selector: ".nav-link:hover", pseudo: ":hover", properties: ["color"] },
  ]);

  for (const el of elements) {
    assert.equal(el._clicked, false, "collectInteractions never clicks elements");
    assert.equal(el._focused, false, "collectInteractions never focuses elements");
  }

  const tokens = globalThis.extractDesignTokens({ document: doc });
  assert.deepEqual(tokens.interactions, interactions, "extractDesignTokens outputs interactions");

  const source = read("extractor/token-extractor-core.js");
  assert.doesNotMatch(source, /\.click\s*\(/, "token extractor never clicks elements");
});

test("collectInteractions returns static defaults and caps observed rule summaries at 8", async () => {
  await import(pathToFileURL(path.join(ROOT, "extractor", "token-extractor-core.js")).href);

  const rules = [];
  for (let i = 0; i < 12; i++) {
    rules.push(makeRule(`.item-${i}:hover`, ["color", "opacity"]));
  }
  const header = makeNode("header", {
    style: makeStyle({ position: "static" }),
    rect: rect(0, 0, 1440, 64),
  });
  const { doc, win } = createFakeDoc([header], [{ cssRules: rules }]);

  const interactions = globalThis.collectInteractions(win, doc);
  assert.equal(interactions.stickyHeader, false);
  assert.equal(interactions.stickyHeight, null);
  assert.equal(interactions.tabsCount, 0);
  assert.equal(interactions.accordionCount, 0);
  assert.equal(interactions.modalTriggerCount, 0);
  assert.equal(interactions.rules.length, 8, "rule summaries are capped at 8");
  assert.equal(interactions.rules[0].selector, ".item-0:hover");
  assert.equal(interactions.rules[7].selector, ".item-7:hover");
  assert.deepEqual(interactions.rules[0].properties, ["color", "opacity"]);

  // A fixed-position nav also counts as a sticky header.
  const fixedNav = makeNode("nav", {
    style: makeStyle({ position: "fixed" }),
    rect: rect(0, 0, 1440, 56),
  });
  const fixedDoc = createFakeDoc([fixedNav], []);
  const fixedInteractions = globalThis.collectInteractions(fixedDoc.win, fixedDoc.doc);
  assert.equal(fixedInteractions.stickyHeader, true);
  assert.equal(fixedInteractions.stickyHeight, 56);
});

test("generateDesignMd renders the Interactions section", () => {
  const tokens = {
    meta: { title: "Interactions Fixture", url: "https://example.com/" },
    colors: {
      canvas: "#ffffff",
      surface: "#f8fafc",
      textPrimary: "#0f172a",
      textMuted: "#64748b",
      border: "#e2e8f0",
      accent: "#2563eb",
    },
    interactions: {
      stickyHeader: true,
      stickyHeight: 64,
      tabsCount: 1,
      accordionCount: 3,
      modalTriggerCount: 2,
      rules: [
        { selector: ".btn:hover", pseudo: ":hover", properties: ["background-color", "transform"] },
        { selector: "a:focus-visible", pseudo: ":focus-visible", properties: ["outline"] },
      ],
    },
  };

  const md = generateDesignMd(tokens);
  assert.equal(md, generateDesignMd(tokens), "output is deterministic");
  assert.match(md, /## Interactions/);
  assert.match(md, /Sticky \/ fixed header:\*\* yes \(64px\)/);
  assert.match(md, /Tabs \(`\[role="tablist"\]`\):\*\* 1/);
  assert.match(md, /Accordions \/ expandable \(`details`, `\[aria-expanded\]`\):\*\* 3/);
  assert.match(md, /Modal triggers \(`\[aria-haspopup="dialog"\]`, `\[data-state\]`\):\*\* 2/);
  assert.match(md, /Observed `:hover` \/ `:focus-visible` behaviors:\*\* 2/);
  assert.match(md, /`\.btn:hover` :hover → `background-color`, `transform`/);
  assert.match(md, /`a:focus-visible` :focus-visible → `outline`/);
  assert.doesNotMatch(md, /undefined|NaN/);

  const staticMd = generateDesignMd({
    meta: { title: "Static" },
    interactions: {
      stickyHeader: false,
      stickyHeight: null,
      tabsCount: 0,
      accordionCount: 0,
      modalTriggerCount: 0,
      rules: [],
    },
  });
  assert.match(staticMd, /Sticky \/ fixed header:\*\* no/);
  assert.match(staticMd, /none detected in same-origin stylesheets/);
  assert.doesNotMatch(staticMd, /undefined|NaN/);

  const legacyMd = generateDesignMd({ meta: { title: "Legacy" } });
  assert.match(legacyMd, /## Interactions/);
  assert.match(legacyMd, /No interaction patterns were captured/);
  assert.doesNotMatch(legacyMd, /undefined|NaN/);
});

/* ------------------------------------------------------------------ *
 * verify-runner audit logic
 * ------------------------------------------------------------------ */

const REFERENCE_TOKENS = {
  colors: { canvas: "#ffffff", accent: "#2563eb", textPrimary: "#0f172a" },
  typography: { scale: { h1: { fontSize: "56px" } } },
};

function cloneTokens(overrides = {}) {
  return {
    colors: { ...REFERENCE_TOKENS.colors, ...(overrides.colors || {}) },
    typography: {
      scale: {
        h1: { fontSize: overrides.h1FontSize || REFERENCE_TOKENS.typography.scale.h1.fontSize },
      },
    },
  };
}

function healthyViewport(name, tokens, width = name === "mobile" ? 390 : 1440) {
  return {
    name,
    runtime: { consoleErrors: [], pageErrors: [] },
    layout: { scrollWidth: width, innerWidth: width, overflowPx: 0, brokenImages: [] },
    tokens: name === "desktop" ? tokens : null,
  };
}

test("verify-runner evaluateAudit passes a healthy page with matching tokens", () => {
  const report = evaluateAudit({
    url: "http://localhost:3000",
    httpStatus: 200,
    viewports: [
      healthyViewport("desktop", cloneTokens()),
      healthyViewport("mobile", null),
    ],
    referenceTokens: REFERENCE_TOKENS,
  });

  assert.equal(report.passed, true);
  assert.equal(report.summary.fail, 0);
  assert.equal(report.summary.warn, 0);
  assert.equal(report.summary.total, report.checks.length);
  assert.equal(report.summary.pass, report.checks.length);
  for (const check of report.checks) {
    assert.equal(check.status, "PASS", `${check.id} should pass`);
  }
  assert.ok(report.checks.some((c) => c.id === "desktop-overflow"));
  assert.ok(report.checks.some((c) => c.id === "mobile-broken-images"));
  assert.ok(
    report.checks.some(
      (c) => c.id === "fidelity-contrast" && /minimum 3\.0:1/.test(c.detail)
    )
  );
});

test("verify-runner flags runtime errors, horizontal overflow, broken images, and HTTP failures", () => {
  const overflowReport = evaluateAudit({
    url: "http://localhost:3000",
    httpStatus: 200,
    viewports: [
      {
        name: "desktop",
        runtime: { consoleErrors: [], pageErrors: [] },
        layout: { scrollWidth: 1488, innerWidth: 1440, overflowPx: 48, brokenImages: [] },
        tokens: cloneTokens(),
      },
    ],
    referenceTokens: REFERENCE_TOKENS,
  });
  assert.equal(overflowReport.passed, false);
  const overflowCheck = overflowReport.checks.find((c) => c.id === "desktop-overflow");
  assert.equal(overflowCheck.status, "FAIL");
  assert.match(overflowCheck.detail, /48px/);
  assert.match(overflowCheck.detail, /scrollWidth 1488 > innerWidth 1440/);

  const brokenLayout = evaluateLayoutHealth({
    innerWidth: 390,
    scrollWidth: 390,
    brokenImages: [{ src: "/hero.png" }],
  });
  assert.equal(brokenLayout.brokenImages.status, "FAIL");
  assert.match(brokenLayout.brokenImages.detail, /\/hero\.png/);

  const runtimeHealth = evaluateRuntimeHealth({
    consoleErrors: ["boom"],
    pageErrors: ["TypeError: cannot read"],
  });
  assert.equal(runtimeHealth.status, "FAIL");
  assert.equal(runtimeHealth.count, 2);
  assert.match(runtimeHealth.detail, /console\.error/);
  assert.match(runtimeHealth.detail, /uncaught error/);

  const runtimeReport = evaluateAudit({
    url: "http://localhost:3000",
    httpStatus: 200,
    viewports: [
      {
        name: "mobile",
        runtime: { consoleErrors: [], pageErrors: ["TypeError: cannot read"] },
        layout: { scrollWidth: 390, innerWidth: 390, overflowPx: 0, brokenImages: [] },
      },
    ],
    referenceTokens: null,
  });
  assert.equal(runtimeReport.passed, false);
  assert.equal(runtimeReport.checks.find((c) => c.id === "mobile-runtime").status, "FAIL");

  const brokenReport = evaluateAudit({
    url: "http://localhost:3000",
    httpStatus: 200,
    viewports: [
      {
        name: "desktop",
        runtime: { consoleErrors: [], pageErrors: [] },
        layout: { scrollWidth: 1440, innerWidth: 1440, overflowPx: 0, brokenImages: [{ src: "/missing.png" }] },
        tokens: cloneTokens(),
      },
    ],
    referenceTokens: REFERENCE_TOKENS,
  });
  assert.equal(brokenReport.passed, false);
  assert.equal(brokenReport.checks.find((c) => c.id === "desktop-broken-images").status, "FAIL");

  const httpReport = evaluateAudit({
    url: "http://localhost:3000",
    httpStatus: 404,
    viewports: [],
    referenceTokens: null,
  });
  assert.equal(httpReport.passed, false);
  assert.equal(httpReport.checks.find((c) => c.id === "http-status").status, "FAIL");
  assert.equal(httpReport.summary.fail, 1);
});

test("verify-runner token comparison reports PASS / WARN / FAIL and enforces contrast >= 3.0", () => {
  const exact = compareTokens(REFERENCE_TOKENS, cloneTokens());
  assert.deepEqual(
    exact.map((c) => c.id),
    ["canvas", "accent", "textPrimary", "h1-font-size", "contrast"]
  );
  assert.ok(exact.every((c) => c.status === "PASS"));

  const near = compareTokens(REFERENCE_TOKENS, cloneTokens({ colors: { accent: "#2563ec" } }));
  assert.equal(near.find((c) => c.id === "accent").status, "WARN");

  const far = compareTokens(
    REFERENCE_TOKENS,
    cloneTokens({ colors: { canvas: "#000000", textPrimary: "#111111" } })
  );
  assert.equal(far.find((c) => c.id === "canvas").status, "FAIL");
  assert.equal(far.find((c) => c.id === "contrast").status, "FAIL");

  const h1Warn = compareTokens(REFERENCE_TOKENS, cloneTokens({ h1FontSize: "58px" }));
  assert.equal(h1Warn.find((c) => c.id === "h1-font-size").status, "WARN");
  const h1Fail = compareTokens(REFERENCE_TOKENS, cloneTokens({ h1FontSize: "72px" }));
  assert.equal(h1Fail.find((c) => c.id === "h1-font-size").status, "FAIL");

  const lowContrast = compareTokens(
    REFERENCE_TOKENS,
    cloneTokens({ colors: { textPrimary: "#cccccc" } })
  );
  assert.equal(lowContrast.find((c) => c.id === "contrast").status, "FAIL");
  assert.match(lowContrast.find((c) => c.id === "contrast").detail, /minimum 3\.0:1/);
  assert.ok(Math.abs(contrastRatio("#ffffff", "#000000") - 21) < 0.01);

  const skipped = evaluateAudit({
    url: "http://localhost:3000",
    httpStatus: 200,
    viewports: [healthyViewport("desktop", cloneTokens())],
    referenceTokens: null,
  });
  assert.equal(skipped.passed, true);
  assert.equal(skipped.checks.find((c) => c.id === "design-fidelity").status, "WARN");

  const fidelityFail = evaluateAudit({
    url: "http://localhost:3000",
    httpStatus: 200,
    viewports: [healthyViewport("desktop", cloneTokens({ colors: { accent: "#ff0000" } }))],
    referenceTokens: REFERENCE_TOKENS,
  });
  assert.equal(fidelityFail.passed, false);
  assert.equal(fidelityFail.checks.find((c) => c.id === "fidelity-accent").status, "FAIL");

  const report = evaluateAudit({
    url: "http://localhost:3000",
    httpStatus: 200,
    viewports: [healthyViewport("desktop", cloneTokens())],
    referenceTokens: REFERENCE_TOKENS,
  });
  const rendered = renderAuditReport(report);
  assert.match(rendered, /frontend-builder verify — http:\/\/localhost:3000/);
  assert.match(rendered, /PASS\s+\[desktop\] Runtime health/);
  assert.match(rendered, /Summary: \d+ passed, 0 warnings, 0 failed — PASS/);
});

test("verify-runner reuses playwright-runner and CLI --help documents verify + 0.2.0-alpha.1", () => {
  const verifySource = read("extractor/verify-runner.mjs");
  assert.match(
    verifySource,
    /import \{[^}]*loadPlaywright[^}]*launchBrowser[^}]*\} from "\.\/playwright-runner\.mjs"/
  );
  assert.match(verifySource, /loadPlaywright\(\)/);
  assert.match(verifySource, /launchBrowser\(/);
  assert.match(verifySource, /process\.exitCode/);

  const runnerSource = read("extractor/playwright-runner.mjs");
  assert.match(runnerSource, /export async function loadPlaywright\(/);
  assert.match(runnerSource, /export async function launchBrowser\(/);
  assert.match(runnerSource, /fullPage:\s*true,\s*clip:/, "section screenshots use fullPage + clip");

  assert.equal(VERIFY_VIEWPORTS[0].name, "desktop");
  assert.equal(VERIFY_VIEWPORTS[0].width, 1440);
  assert.equal(VERIFY_VIEWPORTS[0].height, 900);
  assert.equal(VERIFY_VIEWPORTS[1].name, "mobile");
  assert.equal(VERIFY_VIEWPORTS[1].width, 390);
  assert.equal(VERIFY_VIEWPORTS[1].height, 844);

  const pkg = JSON.parse(read("package.json"));
  const help = runCli(["--help"]);
  assert.match(help, /verify \[url\]/);
  assert.match(help, /--tokens/);
  assert.ok(help.includes(pkg.version), `CLI help includes ${pkg.version}`);

  const verifyHelp = runCli(["verify", "--help"]);
  assert.match(verifyHelp, /Usage: frontend-builder verify \[url\]/);
  assert.match(verifyHelp, /--tokens <path>/);
  assert.match(verifyHelp, /http:\/\/localhost:3000/);

  const invalid = spawnSync(process.execPath, [CLI, "verify", "not-a-url"], {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...process.env, NO_COLOR: "1" },
  });
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /Invalid URL/);

  const docs = read("skill/SKILL.md");
  assert.match(docs, /## Phase 3 — Verification Gate/);
  assert.match(docs, /frontend-builder verify \[url\]/);
  assert.match(read("README.md"), /frontend-builder verify \[url\]/);
});

test("skill/extractor mirrors extractor byte-for-byte including verify-runner.mjs", () => {
  for (const file of [
    "token-extractor-core.js",
    "playwright-runner.mjs",
    "formatters.mjs",
    "verify-runner.mjs",
  ]) {
    assert.equal(
      read(`skill/extractor/${file}`),
      read(`extractor/${file}`),
      `skill/extractor/${file} matches extractor/${file}`
    );
  }
});

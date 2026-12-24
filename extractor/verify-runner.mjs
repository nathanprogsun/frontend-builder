#!/usr/bin/env node
/**
 * Frontend Builder - verification audit runner (`frontend-builder verify [url]`).
 *
 * Opens a running app at desktop (1440x900) and mobile (390x844) and reports:
 *   - Runtime health: console.error + uncaught page errors
 *   - Layout health: horizontal overflow + broken images
 *   - Design fidelity (when reference tokens exist): canvas / accent / textPrimary
 *     colors, h1.fontSize, and textPrimary-vs-canvas WCAG contrast >= 3.0
 *
 * Reuses loadPlaywright() / launchBrowser() from playwright-runner.mjs:
 * local Chrome first, Playwright optional, fail-fast with install guidance.
 *
 * CLI:
 *   node extractor/verify-runner.mjs [url] [--tokens <path>] [--timeout <ms>]
 */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadPlaywright, launchBrowser } from "./playwright-runner.mjs";
import { comparePngBuffers } from "./png-diff.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const DEFAULT_URL = "http://localhost:3000";
export const DEFAULT_TOKENS_PATH = ".frontend-builder/reference-tokens.json";
export const DEFAULT_TIMEOUT = 45000;

export const VERIFY_VIEWPORTS = [
  { name: "desktop", width: 1440, height: 900 },
  { name: "mobile", width: 390, height: 844 },
];

const MIN_CONTRAST_RATIO = 3.0;
const COLOR_WARN_MAX_DELTA = 24;
const H1_PASS_TOLERANCE_PX = 1;
const H1_WARN_TOLERANCE_PX = 4;
const MAX_ERROR_SAMPLES = 20;
const MAX_MESSAGE_LENGTH = 300;

/* ------------------------------------------------------------------ *
 * Pure helpers (exported for unit tests)
 * ------------------------------------------------------------------ */

function normalizeHex(value) {
  if (typeof value !== "string") return null;
  const raw = value.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(raw)) return raw;
  if (/^#[0-9a-f]{3}$/.test(raw)) {
    return `#${raw[1]}${raw[1]}${raw[2]}${raw[2]}${raw[3]}${raw[3]}`;
  }
  return null;
}

function hexToRgb(hex) {
  const normalized = normalizeHex(hex);
  if (!normalized) return null;
  return {
    r: parseInt(normalized.slice(1, 3), 16),
    g: parseInt(normalized.slice(3, 5), 16),
    b: parseInt(normalized.slice(5, 7), 16),
  };
}

function relativeLuminance(hex) {
  const rgb = hexToRgb(hex);
  if (!rgb) return null;
  const linear = (channel) => {
    const c = channel / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * linear(rgb.r) + 0.7152 * linear(rgb.g) + 0.0722 * linear(rgb.b);
}

/** WCAG contrast ratio between two hex colors, or null if either is invalid. */
export function contrastRatio(firstHex, secondHex) {
  const l1 = relativeLuminance(firstHex);
  const l2 = relativeLuminance(secondHex);
  if (l1 === null || l2 === null) return null;
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

/** Max per-channel difference between two hex colors (0 = identical), or Infinity. */
export function colorDelta(firstHex, secondHex) {
  const a = hexToRgb(firstHex);
  const b = hexToRgb(secondHex);
  if (!a || !b) return Infinity;
  return Math.max(Math.abs(a.r - b.r), Math.abs(a.g - b.g), Math.abs(a.b - b.b));
}

function messageText(entry) {
  if (entry == null) return "";
  if (typeof entry === "string") return entry;
  if (typeof entry === "object") {
    return String(entry.message || entry.text || entry.detail || "");
  }
  return String(entry);
}

function previewMessages(list) {
  const items = list.slice(0, 3).map((entry) =>
    messageText(entry).replace(/\s+/g, " ").trim().slice(0, MAX_MESSAGE_LENGTH)
  );
  const suffix = list.length > 3 ? ` … (+${list.length - 3} more)` : "";
  return `${items.join(" | ")}${suffix}`;
}

function previewImages(list) {
  const items = list.slice(0, 3).map((entry) => {
    if (typeof entry === "string") return entry;
    if (entry && typeof entry === "object") return String(entry.src || entry.selector || "(image)");
    return String(entry);
  });
  const suffix = list.length > 3 ? ` … (+${list.length - 3} more)` : "";
  return `${items.join(", ")}${suffix}`;
}

/**
 * Evaluate runtime health for one viewport.
 * @param {{ consoleErrors?: unknown[], pageErrors?: unknown[] }} runtime
 */
export function evaluateRuntimeHealth(runtime = {}) {
  const consoleErrors = Array.isArray(runtime.consoleErrors) ? runtime.consoleErrors : [];
  const pageErrors = Array.isArray(runtime.pageErrors) ? runtime.pageErrors : [];
  const total = consoleErrors.length + pageErrors.length;
  const parts = [];
  if (consoleErrors.length) {
    parts.push(`${consoleErrors.length} console.error (${previewMessages(consoleErrors)})`);
  }
  if (pageErrors.length) {
    parts.push(`${pageErrors.length} uncaught error (${previewMessages(pageErrors)})`);
  }
  return {
    status: total === 0 ? "PASS" : "FAIL",
    count: total,
    detail: total === 0 ? "no console.error or uncaught page errors" : parts.join("; "),
  };
}

/**
 * Evaluate layout health for one viewport.
 * @param {{ scrollWidth?: number, innerWidth?: number, overflowPx?: number, brokenImages?: unknown[] }} layout
 */
export function evaluateLayoutHealth(layout = {}) {
  const innerWidth = Number(layout.innerWidth) || 0;
  const scrollWidth = Number(layout.scrollWidth) || 0;
  const overflowPx =
    typeof layout.overflowPx === "number"
      ? Math.max(0, layout.overflowPx)
      : Math.max(0, scrollWidth - innerWidth);
  const brokenImages = Array.isArray(layout.brokenImages) ? layout.brokenImages : [];

  return {
    overflow: {
      status: overflowPx > 0 ? "FAIL" : "PASS",
      overflowPx,
      detail:
        overflowPx > 0
          ? `horizontal overflow of ${overflowPx}px (scrollWidth ${scrollWidth} > innerWidth ${innerWidth})`
          : `no horizontal overflow (scrollWidth ${scrollWidth} <= innerWidth ${innerWidth})`,
    },
    brokenImages: {
      status: brokenImages.length > 0 ? "FAIL" : "PASS",
      count: brokenImages.length,
      detail:
        brokenImages.length > 0
          ? `${brokenImages.length} broken image${brokenImages.length === 1 ? "" : "s"}: ${previewImages(
              brokenImages
            )}`
          : "no broken images",
    },
  };
}

/**
 * Compare locally extracted tokens against the reference tokens.
 * Returns PASS / WARN / FAIL items for canvas, accent, textPrimary, h1.fontSize,
 * and textPrimary-vs-canvas WCAG contrast (>= 3.0).
 */
export function compareTokens(referenceTokens, currentTokens) {
  const checks = [];
  const refColors = (referenceTokens && referenceTokens.colors) || {};
  const curColors = (currentTokens && currentTokens.colors) || {};

  for (const [id, label] of [
    ["canvas", "Canvas color"],
    ["accent", "Accent color"],
    ["textPrimary", "Primary text color"],
  ]) {
    const refHex = normalizeHex(refColors[id]);
    const curHex = normalizeHex(curColors[id]);
    if (!refHex) {
      checks.push({
        id,
        label,
        status: "WARN",
        detail: `reference token colors.${id} missing — check skipped`,
      });
      continue;
    }
    if (!curHex) {
      checks.push({
        id,
        label,
        status: "FAIL",
        detail: `local token colors.${id} missing (reference ${refHex})`,
      });
      continue;
    }
    const delta = colorDelta(refHex, curHex);
    let status = "PASS";
    if (delta > COLOR_WARN_MAX_DELTA) status = "FAIL";
    else if (delta > 0) status = "WARN";
    checks.push({
      id,
      label,
      status,
      detail:
        delta === 0
          ? `reference ${refHex}, local ${curHex} (exact match)`
          : `reference ${refHex}, local ${curHex} (Δ ${delta} per channel, tolerance ≤ ${COLOR_WARN_MAX_DELTA})`,
    });
  }

  const refH1Raw = referenceTokens?.typography?.scale?.h1?.fontSize;
  const curH1Raw = currentTokens?.typography?.scale?.h1?.fontSize;
  const refH1 = parseFloat(refH1Raw);
  const curH1 = parseFloat(curH1Raw);
  if (!Number.isFinite(refH1)) {
    checks.push({
      id: "h1-font-size",
      label: "H1 font size",
      status: "WARN",
      detail: "reference token typography.scale.h1.fontSize missing — check skipped",
    });
  } else if (!Number.isFinite(curH1)) {
    checks.push({
      id: "h1-font-size",
      label: "H1 font size",
      status: "FAIL",
      detail: `local token typography.scale.h1.fontSize missing (reference ${refH1}px)`,
    });
  } else {
    const diff = Math.abs(curH1 - refH1);
    let status = "PASS";
    if (diff > H1_WARN_TOLERANCE_PX) status = "FAIL";
    else if (diff > H1_PASS_TOLERANCE_PX) status = "WARN";
    checks.push({
      id: "h1-font-size",
      label: "H1 font size",
      status,
      detail: `reference ${refH1}px, local ${curH1}px (Δ ${Number(diff.toFixed(2))}px, pass ≤ ${H1_PASS_TOLERANCE_PX}px)`,
    });
  }

  const curText = normalizeHex(curColors.textPrimary);
  const curCanvas = normalizeHex(curColors.canvas);
  const localRatio = contrastRatio(curText, curCanvas);
  const refRatio = contrastRatio(refColors.textPrimary, refColors.canvas);
  if (localRatio === null) {
    checks.push({
      id: "contrast",
      label: "Text contrast",
      status: "FAIL",
      detail: "local textPrimary/canvas colors missing — contrast could not be computed",
    });
  } else {
    const status = localRatio >= MIN_CONTRAST_RATIO ? "PASS" : "FAIL";
    const referenceNote = refRatio !== null ? `, reference ${refRatio.toFixed(2)}:1` : "";
    checks.push({
      id: "contrast",
      label: "Text contrast",
      status,
      detail: `textPrimary ${curText} on canvas ${curCanvas} = ${localRatio.toFixed(2)}:1 (minimum ${MIN_CONTRAST_RATIO.toFixed(1)}:1${referenceNote})`,
    });
  }

  return checks;
}

/**
 * Build the structured audit result from collected viewport measurements.
 *
 * @param {{
 *   url?: string,
 *   httpStatus?: number | null,
 *   viewports?: Array<{ name: string, runtime?: object, layout?: object, tokens?: object }>,
 *   referenceTokens?: object | null,
 * }} input
 * @returns {{ url: string, passed: boolean, checks: object[], summary: { total: number, pass: number, warn: number, fail: number } }}
 */
export function evaluateAudit(input = {}) {
  const { url = "", httpStatus = null, viewports = [], referenceTokens = null, visualDiffs } = input;
  const checks = [];
  const add = (check) => {
    checks.push({
      category: "General",
      status: "PASS",
      viewport: null,
      ...check,
    });
  };

  if (httpStatus !== null && httpStatus !== undefined && httpStatus !== 0) {
    add({
      id: "http-status",
      category: "Network",
      label: "HTTP status",
      status: httpStatus >= 400 ? "FAIL" : "PASS",
      detail: `HTTP ${httpStatus}`,
    });
  }

  const list = Array.isArray(viewports) ? viewports : [];
  for (const viewport of list) {
    if (!viewport) continue;
    const name = viewport.name || "viewport";
    const runtime = evaluateRuntimeHealth(viewport.runtime || {});
    add({
      id: `${name}-runtime`,
      category: "Runtime",
      viewport: name,
      label: "Runtime health",
      status: runtime.status,
      detail: runtime.detail,
    });

    const layout = evaluateLayoutHealth(viewport.layout || {});
    add({
      id: `${name}-overflow`,
      category: "Layout",
      viewport: name,
      label: "Horizontal overflow",
      status: layout.overflow.status,
      detail: layout.overflow.detail,
    });
    add({
      id: `${name}-broken-images`,
      category: "Layout",
      viewport: name,
      label: "Broken images",
      status: layout.brokenImages.status,
      detail: layout.brokenImages.detail,
    });
  }

  if (referenceTokens) {
    const desktop = list.find((viewport) => viewport && viewport.name === "desktop") || list[0];
    const localTokens = desktop && desktop.tokens;
    if (!localTokens) {
      add({
        id: "design-fidelity",
        category: "Design Fidelity",
        viewport: desktop ? desktop.name : null,
        label: "Design fidelity",
        status: "WARN",
        detail: "local page tokens were not captured — token comparison skipped",
      });
    } else {
      for (const tokenCheck of compareTokens(referenceTokens, localTokens)) {
        add({
          ...tokenCheck,
          id: `fidelity-${tokenCheck.id}`,
          category: "Design Fidelity",
          viewport: desktop ? desktop.name : "desktop",
        });
      }
    }
  } else {
    add({
      id: "design-fidelity",
      category: "Design Fidelity",
      label: "Design fidelity",
      status: "WARN",
      detail: "reference tokens not found — token comparison skipped",
    });
  }

  if (Array.isArray(visualDiffs)) {
    for (const diff of visualDiffs) {
      if (!diff) continue;
      const name = diff.name || "desktop";
      if (diff.error) {
        add({
          id: `visual-diff-${name}`,
          category: "Visual Diff",
          viewport: name,
          label: "Visual diff",
          status: "WARN",
          detail: diff.error,
        });
        continue;
      }
      const mismatchPct = Number(diff.mismatchPct || 0);
      const status = mismatchPct > 35 ? "FAIL" : mismatchPct > 15 ? "WARN" : "PASS";
      const worst = diff.worstBand
        ? ` (worst band: ${diff.worstBand.band} ${diff.worstBand.mismatchPct}%)`
        : "";
      const outNote = diff.diffPath ? ` -> ${diff.diffPath}` : "";
      add({
        id: `visual-diff-${name}`,
        category: "Visual Diff",
        viewport: name,
        label: "Visual diff",
        status,
        detail: `similarity ${diff.similarityPct}%, mismatch ${mismatchPct}%${worst}${outNote}`,
      });
    }
  }

  const summary = { total: checks.length, pass: 0, warn: 0, fail: 0 };
  for (const check of checks) {
    if (check.status === "FAIL") summary.fail += 1;
    else if (check.status === "WARN") summary.warn += 1;
    else summary.pass += 1;
  }
  return { url: String(url || ""), passed: summary.fail === 0, checks, summary };
}

/** Render a human-readable audit report. */
export function renderAuditReport(report, options = {}) {
  const lines = [];
  lines.push(`frontend-builder verify — ${report && report.url ? report.url : "(no url)"}`);
  if (options.tokensPath || (report && report.tokensPath)) {
    const tokensPath = options.tokensPath || report.tokensPath;
    const found =
      options.referenceFound !== undefined
        ? options.referenceFound
        : report.referenceFound !== undefined
          ? report.referenceFound
          : true;
    lines.push(`Reference tokens: ${tokensPath}${found ? "" : " (not found — skipped)"}`);
  }
  lines.push("");
  for (const check of (report && report.checks) || []) {
    const scope = check.viewport ? `[${check.viewport}] ` : "";
    lines.push(`${String(check.status || "PASS").padEnd(4)} ${scope}${check.label}: ${check.detail}`);
  }
  lines.push("");
  const summary = (report && report.summary) || { pass: 0, warn: 0, fail: 0 };
  lines.push(
    `Summary: ${summary.pass} passed, ${summary.warn} warning${summary.warn === 1 ? "" : "s"}, ${summary.fail} failed — ${
      report && report.passed ? "PASS" : "FAIL"
    }`
  );
  return lines.join("\n");
}

/* ------------------------------------------------------------------ *
 * Browser inspection
 * ------------------------------------------------------------------ */

async function measurePage(page) {
  return page.evaluate(() => {
    const doc = document.documentElement;
    const innerWidth = window.innerWidth || (doc ? doc.clientWidth : 0) || 0;
    const scrollWidth = Math.max(
      doc ? doc.scrollWidth || 0 : 0,
      document.body ? document.body.scrollWidth || 0 : 0
    );
    const brokenImages = [];
    let count = 0;
    const images = document.querySelectorAll("img");
    for (const img of images) {
      if (img.complete && img.naturalWidth === 0) {
        count += 1;
        if (brokenImages.length < 20) {
          brokenImages.push({
            src: String(img.currentSrc || img.src || ""),
            alt: String(img.alt || ""),
          });
        }
      }
    }
    return {
      scrollWidth,
      innerWidth,
      overflowPx: Math.max(0, scrollWidth - innerWidth),
      brokenImages,
      brokenImageCount: count,
    };
  });
}

async function readReferenceTokens(tokensPath) {
  try {
    const raw = await readFile(tokensPath, "utf8");
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object") {
      return { tokens: parsed, found: true, reason: null };
    }
    return { tokens: null, found: false, reason: "invalid JSON" };
  } catch (error) {
    if (error && error.code === "ENOENT") {
      return { tokens: null, found: false, reason: "not found" };
    }
    return { tokens: null, found: false, reason: error?.message || "could not read" };
  }
}

/**
 * Audit a running app URL.
 *
 * @param {string} [url]
 * @param {{ tokensPath?: string, outDir?: string, timeout?: number, log?: (msg: string) => void }} [options]
 * @returns {Promise<{ passed: boolean, checks: object[], summary: object, url: string }>}
 */
export async function verifyUrl(url = DEFAULT_URL, options = {}) {
  const targetUrl = url || DEFAULT_URL;
  const timeout = Number(options.timeout) || DEFAULT_TIMEOUT;
  const log = typeof options.log === "function" ? options.log : () => {};
  const tokensPath = path.resolve(options.tokensPath || DEFAULT_TOKENS_PATH);
  const outDir = options.outDir ? path.resolve(options.outDir) : null;

  const reference = await readReferenceTokens(tokensPath);
  if (!reference.found) {
    log(`Reference tokens not loaded from ${tokensPath} (${reference.reason}); design fidelity checks will be skipped.`);
  }

  const { chromium } = await loadPlaywright();
  const coreSource = await readFile(path.join(__dirname, "token-extractor-core.js"), "utf8");
  const browser = await launchBrowser(chromium);

  const viewports = [];
  let httpStatus = null;
  try {
    for (const viewport of VERIFY_VIEWPORTS) {
      log(`Inspecting ${viewport.name} (${viewport.width}x${viewport.height})...`);
      const context = await browser.newContext({
        viewport: { width: viewport.width, height: viewport.height },
        deviceScaleFactor: 1,
        isMobile: viewport.name === "mobile",
        hasTouch: viewport.name === "mobile",
      });
      const page = await context.newPage();
      page.on("dialog", (dialog) => dialog.dismiss().catch(() => {}));

      const consoleErrors = [];
      const pageErrors = [];
      page.on("console", (message) => {
        try {
          if (message.type() === "error" && consoleErrors.length < MAX_ERROR_SAMPLES) {
            consoleErrors.push(String(message.text() || "").slice(0, MAX_MESSAGE_LENGTH));
          }
        } catch {
          // ignore malformed console events
        }
      });
      page.on("pageerror", (error) => {
        if (pageErrors.length < MAX_ERROR_SAMPLES) {
          pageErrors.push(String(error?.message || error || "").slice(0, MAX_MESSAGE_LENGTH));
        }
      });

      try {
        let response;
        try {
          response = await page.goto(targetUrl, { waitUntil: "domcontentloaded", timeout });
        } catch (error) {
          throw new Error(`Failed to open ${targetUrl}: ${error?.message || error}`);
        }
        if (viewport.name === "desktop" && response) {
          httpStatus = response.status();
        }

        await page.waitForLoadState("networkidle", { timeout: Math.min(timeout, 6000) }).catch(() => {});
        await page
          .evaluate(() => (document.fonts && document.fonts.ready ? document.fonts.ready : null))
          .catch(() => {});
        await page.waitForTimeout(600);

        const layout = await measurePage(page);
        let tokens = null;
        if (viewport.name === "desktop" && reference.found) {
          tokens = await page.evaluate(`${coreSource}\n;extractDesignTokens();`).catch(() => null);
        }
        let screenshot = null;
        if (options.diffDir) {
          screenshot = await page.screenshot({ fullPage: false }).catch(() => null);
        }

        viewports.push({
          name: viewport.name,
          viewport: { width: viewport.width, height: viewport.height },
          runtime: { consoleErrors, pageErrors },
          layout,
          tokens,
          screenshot,
        });
      } finally {
        await context.close().catch(() => {});
      }
    }
  } finally {
    await browser.close().catch(() => {});
  }

  const visualDiffs = [];
  if (options.diffDir) {
    const diffOutDir = outDir || path.resolve(options.diffDir);
    await mkdir(diffOutDir, { recursive: true });
    for (const vp of viewports) {
      const refPngPath = path.resolve(options.diffDir, `${vp.name}.png`);
      if (!vp.screenshot) {
        visualDiffs.push({ name: vp.name, error: "local screenshot capture failed" });
        continue;
      }
      try {
        const refBuf = await readFile(refPngPath);
        const diff = comparePngBuffers(refBuf, vp.screenshot);
        const diffPath = path.join(diffOutDir, `diff-${vp.name}.png`);
        await writeFile(diffPath, diff.diffPng);
        visualDiffs.push({
          name: vp.name,
          similarityPct: diff.similarityPct,
          mismatchPct: diff.mismatchPct,
          worstBand: diff.worstBand,
          diffPath,
        });
      } catch (err) {
        visualDiffs.push({
          name: vp.name,
          error: `reference screenshot missing or unreadable (${refPngPath}): ${err?.message || err}`,
        });
      }
    }
  }

  const report = evaluateAudit({
    url: targetUrl,
    httpStatus,
    viewports: viewports.map(({ screenshot: _s, ...rest }) => rest),
    referenceTokens: reference.found ? reference.tokens : null,
    visualDiffs: options.diffDir ? visualDiffs : undefined,
  });
  report.tokensPath = tokensPath;
  report.referenceFound = reference.found;
  if (options.diffDir) report.visualDiffs = visualDiffs;

  if (outDir) {
    await mkdir(outDir, { recursive: true });
    await writeFile(
      path.join(outDir, "verify-report.json"),
      JSON.stringify(report, null, 2) + "\n",
      "utf8"
    );
  }

  return report;
}

/* ------------------------------------------------------------------ *
 * CLI
 * ------------------------------------------------------------------ */

function parseCliArgs(argv) {
  const args = { url: null, tokensPath: null, timeout: DEFAULT_TIMEOUT, outDir: null, diffDir: null };
  const positionals = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--tokens") {
      args.tokensPath = argv[++i] || null;
    } else if (arg === "--timeout") {
      args.timeout = Number(argv[++i]) || args.timeout;
    } else if (arg === "--out" || arg === "-o") {
      args.outDir = argv[++i] || null;
    } else if (arg === "--diff") {
      const next = argv[i + 1];
      if (next && !next.startsWith("-")) {
        args.diffDir = argv[++i];
      } else {
        args.diffDir = true;
      }
    } else if (arg === "--help" || arg === "-h") {
      args.help = true;
    } else if (!arg.startsWith("-")) {
      positionals.push(arg);
    }
  }
  args.url = positionals[0] || DEFAULT_URL;
  if (args.diffDir === true) {
    args.diffDir = path.dirname(args.tokensPath || DEFAULT_TOKENS_PATH);
  }
  return args;
}

function printHelp() {
  console.log(
    [
      "Usage: frontend-builder verify [url] [--tokens <path>] [--diff [dir]] [--timeout <ms>]",
      "",
      "Audits a running app (default http://localhost:3000) at desktop 1440x900",
      "and mobile 390x844 for:",
      "  - Runtime health: console.error + uncaught page errors",
      "  - Layout health: horizontal overflow + broken images",
      "  - Design fidelity vs reference tokens (canvas, accent, textPrimary,",
      "    h1.fontSize, textPrimary/canvas contrast >= 3.0)",
      "  - Visual pixel diff (--diff [dir], defaults to tokens dir; writes diff-*.png)",
      "",
      "--tokens <path> defaults to .frontend-builder/reference-tokens.json.",
      "Exits non-zero when any FAIL check is reported.",
    ].join("\n")
  );
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  if (args.help) {
    printHelp();
    return;
  }
  try {
    const report = await verifyUrl(args.url, {
      tokensPath: args.tokensPath || undefined,
      outDir: args.outDir || undefined,
      diffDir: args.diffDir || undefined,
      timeout: args.timeout,
      log: (message) => console.log(`[verify] ${message}`),
    });
    console.log("");
    console.log(renderAuditReport(report));
    process.exitCode = report.passed ? 0 : 1;
  } catch (error) {
    console.error(error?.message || String(error));
    process.exitCode = 1;
  }
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectRun) {
  main();
}

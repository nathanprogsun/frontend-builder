#!/usr/bin/env node
/**
 * Frontend Builder - Optional Playwright fallback runner.
 *
 * Used only when the host agent has no built-in browser available.
 * Playwright is intentionally NOT a dependency of frontend-builder:
 *   1. `playwright` is imported dynamically and a clear install hint is printed if missing.
 *   2. The local Chrome channel is preferred (`channel: "chrome"`), so users do not
 *      have to download a separate Chromium build.
 *   3. Captcha / Cloudflare challenge pages abort immediately with guidance to open
 *      the page in a visible browser. We never attempt to bypass them.
 *
 * CLI:
 *   node extractor/playwright-runner.mjs <url> [outputDir] [--out <dir>] [--timeout <ms>]
 */

import { mkdir, writeFile, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { generateDesignMd, generateShadcnThemeCss } from "./formatters.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const VIEWPORTS = [
  { name: "desktop", width: 1440, height: 900 },
  { name: "mobile", width: 390, height: 844 },
];

const MAX_SECTION_SCREENSHOTS = 8;
const MAX_SECTION_CLIP_HEIGHT = 1200;
const STICKY_HIDE_STYLE_ID = "__fb_hide_sticky";
const STICKY_HIDE_ATTR = "data-fb-hide-sticky";

const CHALLENGE_SELECTORS = [
  "#challenge-form",
  "#cf-challenge-running",
  "iframe[src*='challenges.cloudflare.com']",
  "iframe[src*='captcha']",
  "[id*='captcha' i]",
  "[class*='captcha' i]",
  "#px-captcha",
];

const CHALLENGE_TITLE_PATTERNS = [
  /just a moment/i,
  /attention required/i,
  /checking your browser/i,
  /verify you are human/i,
  /access denied/i,
  /security check/i,
  /ddos-guard/i,
];

const CHALLENGE_TEXT_PATTERNS = [
  /verify you are human/i,
  /checking if the site connection is secure/i,
  /enable javascript and cookies to continue/i,
  /please complete the security check/i,
  /confirm you are not a robot/i,
  /unusual traffic from your computer/i,
  /are you a robot/i,
];

export class ChallengeDetectedError extends Error {
  constructor(url, reason) {
    super(
      `Blocked by a captcha / anti-bot challenge at ${url} (${reason}). ` +
        `This tool will not attempt to bypass it. Open the URL in a visible host browser ` +
        `(the host agent's built-in browser) and run token-extractor-core.js there instead.`
    );
    this.name = "ChallengeDetectedError";
    this.url = url;
    this.reason = reason;
  }
}

export class PlaywrightMissingError extends Error {
  constructor(cause) {
    super(
      "Playwright is not installed. Install it with:\n" +
        "  npm install -D playwright\n" +
        "Tip: this runner reuses your local Google Chrome first (channel: \"chrome\"), " +
        "so you usually do not need to download Chromium. If Chrome is not installed, run " +
        "`npx playwright install chromium`.\n" +
        "Alternative: use your host agent's built-in browser to run extractor/token-extractor-core.js."
    );
    this.name = "PlaywrightMissingError";
    this.cause = cause;
  }
}

function normalizePlaywrightModule(mod) {
  if (mod && mod.chromium) return mod;
  if (mod && mod.default && mod.default.chromium) return mod.default;
  return mod;
}

export async function loadPlaywright() {
  try {
    return normalizePlaywrightModule(await import("playwright"));
  } catch {
    // When invoked via `npx github:nathanprogsun/frontend-builder extract`, Playwright is usually installed
    // in the user's project (cwd), not next to this tool. Resolve it from there too.
    try {
      const requireFromCwd = createRequire(path.join(process.cwd(), "package.json"));
      const resolved = requireFromCwd.resolve("playwright");
      return normalizePlaywrightModule(await import(pathToFileURL(resolved).href));
    } catch (cause) {
      throw new PlaywrightMissingError(cause);
    }
  }
}

export async function launchBrowser(chromium) {
  try {
    return await chromium.launch({ channel: "chrome", headless: true });
  } catch (chromeError) {
    try {
      return await chromium.launch({ headless: true });
    } catch (chromiumError) {
      throw new Error(
        "Could not launch a browser. Tried local Chrome (channel: \"chrome\") and the " +
          "Playwright-managed Chromium.\n" +
          "Install Google Chrome, or run: npx playwright install chromium\n" +
          `Details: ${chromiumError?.message || chromeError?.message || "unknown error"}`
      );
    }
  }
}

export async function detectChallenge(page, url) {
  const title = await page.title().catch(() => "");
  if (title && CHALLENGE_TITLE_PATTERNS.some((pattern) => pattern.test(title))) {
    return `challenge title: "${title.trim().slice(0, 80)}"`;
  }

  const bodyText = await page
    .evaluate(() => (document.body ? document.body.innerText : ""))
    .catch(() => "");
  if (bodyText) {
    const sample = bodyText.slice(0, 4000);
    if (CHALLENGE_TEXT_PATTERNS.some((pattern) => pattern.test(sample))) {
      return "challenge text detected";
    }
  }

  for (const selector of CHALLENGE_SELECTORS) {
    const found = await page
      .evaluate((sel) => {
        try {
          const el = document.querySelector(sel);
          if (!el) return false;
          // Ignore hidden reCAPTCHA/hCaptcha containers that exist on normal pages.
          const rect = el.getBoundingClientRect();
          const style = window.getComputedStyle(el);
          return rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && style.display !== "none";
        } catch {
          return false;
        }
      }, selector)
      .catch(() => false);
    if (found) return `challenge element: ${selector}`;
  }

  let finalUrl = page.url();
  if (/\/cdn-cgi\/challenge-platform|\/challenge\b/i.test(finalUrl)) {
    return "challenge URL";
  }
  return null;
}

function toDisplayPath(filePath) {
  const relative = path.relative(process.cwd(), filePath);
  if (relative && !relative.startsWith("..") && !path.isAbsolute(relative)) {
    return relative.split(path.sep).join("/");
  }
  return filePath;
}

function collectSectionTargets(tokens) {
  const targets = [];
  const landmarks = Array.isArray(tokens && tokens.landmarks) ? tokens.landmarks : [];
  for (const landmark of landmarks) {
    if (!landmark) continue;
    if (landmark.tag === "main") {
      const sections = Array.isArray(landmark.sections) ? landmark.sections : [];
      for (const section of sections) {
        if (!section) continue;
        targets.push({ node: section, kind: "section", label: "section" });
      }
    } else if (landmark.tag === "header") {
      targets.push({ node: landmark, kind: "header", label: "header" });
    } else if (landmark.tag === "footer") {
      targets.push({ node: landmark, kind: "footer", label: "footer" });
    }
  }
  return targets.slice(0, MAX_SECTION_SCREENSHOTS);
}

async function scrollPageToSettle(page) {
  await page
    .evaluate(async () => {
      const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      const doc = document.documentElement;
      const body = document.body;
      const scrollHeight = Math.max(
        doc ? doc.scrollHeight : 0,
        body ? body.scrollHeight : 0,
        window.innerHeight || 0
      );
      const maxY = Math.max(0, scrollHeight - (window.innerHeight || 0));
      if (maxY <= 0) return;
      const stepSize = Math.max(200, Math.round((window.innerHeight || 800) * 0.85));
      const totalSteps = Math.min(5, Math.max(1, Math.ceil(maxY / stepSize)));
      for (let i = 1; i <= totalSteps; i++) {
        window.scrollTo(0, Math.round((maxY * i) / totalSteps));
        await sleep(150);
      }
      window.scrollTo(0, 0);
      await sleep(300);
    })
    .catch(() => {});
}

async function setStickyHeaderHidden(page, hidden) {
  await page
    .evaluate(
      ({ styleId, attr, hidden }) => {
        const previous = document.getElementById(styleId);
        if (previous) previous.remove();
        const marked = document.querySelectorAll(`[${attr}]`);
        for (const el of marked) el.removeAttribute(attr);
        if (!hidden) return;

        let scanned = 0;
        const candidates = document.querySelectorAll("body *");
        for (const el of candidates) {
          if (scanned++ > 4000) break;
          const tag = el.tagName;
          if (tag === "SCRIPT" || tag === "STYLE" || tag === "LINK" || tag === "META") continue;
          let style;
          try {
            style = window.getComputedStyle(el);
          } catch {
            continue;
          }
          if (!style || (style.position !== "fixed" && style.position !== "sticky")) continue;
          const role = el.getAttribute("role") || "";
          const className =
            typeof el.className === "string" ? el.className : el.getAttribute("class") || "";
          const id = el.id || "";
          const signature = `${id} ${className}`;
          const isHeaderNav =
            tag === "HEADER" ||
            tag === "NAV" ||
            role === "banner" ||
            role === "navigation" ||
            /header|nav|navbar|navigation|topbar|menu/i.test(signature);
          if (!isHeaderNav) {
            const rect = el.getBoundingClientRect();
            if (rect.top > 12 || rect.height > 200) continue;
          }
          el.setAttribute(attr, "1");
        }

        const style = document.createElement("style");
        style.id = styleId;
        style.textContent = `[${attr}] { visibility: hidden !important; pointer-events: none !important; }`;
        (document.head || document.documentElement).appendChild(style);
      },
      { styleId: STICKY_HIDE_STYLE_ID, attr: STICKY_HIDE_ATTR, hidden }
    )
    .catch(() => {});
}

async function captureSectionScreenshots(page, tokens, sectionsDir, viewport) {
  const targets = collectSectionTargets(tokens);
  const sectionFiles = [];
  const screenshotMeta = [];
  if (!targets.length) return sectionFiles;

  await mkdir(sectionsDir, { recursive: true });
  const bounds = await page
    .evaluate(() => {
      const doc = document.documentElement;
      const body = document.body;
      return {
        scrollHeight: Math.max(
          doc ? doc.scrollHeight : 0,
          body ? body.scrollHeight : 0,
          window.innerHeight || 0
        ),
        scrollWidth: Math.max(
          doc ? doc.scrollWidth : 0,
          body ? body.scrollWidth : 0,
          window.innerWidth || 0
        ),
        clientWidth: doc ? doc.clientWidth : window.innerWidth || 0,
      };
    })
    .catch(() => ({
      scrollHeight: viewport.height,
      scrollWidth: viewport.width,
      clientWidth: viewport.width,
    }));

  const layoutWidth = Math.min(
    bounds.clientWidth || viewport.width,
    bounds.scrollWidth || viewport.width
  );
  const clipWidth = Math.max(1, Math.round(layoutWidth));
  const scrollHeight = Math.max(1, Math.round(bounds.scrollHeight || viewport.height));

  let stickyHidden = false;
  try {
    for (let i = 0; i < targets.length; i++) {
      const target = targets[i];
      const wantStickyHidden = target.kind !== "header";
      if (wantStickyHidden !== stickyHidden) {
        await setStickyHeaderHidden(page, wantStickyHidden);
        stickyHidden = wantStickyHidden;
      }

      const yValue = Number(target.node.y);
      const heightValue = Number(target.node.height);
      const y = Math.max(
        0,
        Math.min(Math.round(Number.isFinite(yValue) ? yValue : 0), Math.max(0, scrollHeight - 1))
      );
      let height = Math.min(
        Math.round(Number.isFinite(heightValue) ? heightValue : 0),
        MAX_SECTION_CLIP_HEIGHT
      );
      height = Math.min(height, scrollHeight - y);
      if (height < 1) continue;

      await page.evaluate((top) => window.scrollTo(0, top), Math.max(0, y - 40)).catch(() => {});
      await page.waitForTimeout(150);

      const fileName = `${String(i + 1).padStart(2, "0")}-${target.label}.png`;
      const filePath = path.join(sectionsDir, fileName);
      // fullPage + clip lets below-the-fold sections (y beyond the initial viewport)
      // be captured reliably instead of being clipped to the first screen.
      const buffer = await page.screenshot({
        type: "png",
        fullPage: true,
        clip: { x: 0, y, width: clipWidth, height },
      });
      await writeFile(filePath, buffer);

      const displayPath = toDisplayPath(filePath);
      target.node.screenshot = displayPath;
      sectionFiles.push(filePath);
      screenshotMeta.push({
        index: i + 1,
        kind: target.kind,
        sectionIndex: target.node.index != null ? target.node.index : null,
        path: displayPath,
      });
    }
  } finally {
    if (stickyHidden) await setStickyHeaderHidden(page, false);
  }

  if (screenshotMeta.length) tokens.sectionScreenshots = screenshotMeta;
  return sectionFiles;
}

async function captureViewport(browser, coreSource, url, viewport, timeout, options = {}) {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    deviceScaleFactor: 1,
    isMobile: viewport.name === "mobile",
    hasTouch: viewport.name === "mobile",
    colorScheme: options.colorScheme || "light",
  });
  const page = await context.newPage();
  page.on("dialog", (dialog) => dialog.dismiss().catch(() => {}));

  try {
    let response;
    try {
      response = await page.goto(url, { waitUntil: "domcontentloaded", timeout });
    } catch (error) {
      throw new Error(`Failed to open ${url}: ${error?.message || error}`);
    }

    // Give client-rendered pages and web fonts a short window to settle.
    await page.waitForLoadState("networkidle", { timeout: Math.min(timeout, 6000) }).catch(() => {});
    await page.evaluate(() => (document.fonts && document.fonts.ready ? document.fonts.ready : null)).catch(() => {});
    await page.waitForTimeout(600);

    const challenge = await detectChallenge(page, url);
    if (challenge) {
      throw new ChallengeDetectedError(url, challenge);
    }

    const status = response ? response.status() : 0;
    if (status === 403 || status === 429) {
      const challengeAfterStatus = await detectChallenge(page, url);
      if (challengeAfterStatus) {
        throw new ChallengeDetectedError(url, challengeAfterStatus);
      }
    }

    // Desktop only: scroll through the page so scroll-reveal and lazy sections settle
    // (opacity: 0 reveals, IntersectionObserver content, etc.) before extraction.
    if (viewport.name === "desktop") {
      await scrollPageToSettle(page);
    }

    // Inject the shared browser-side extractor and run it in the page context.
    const tokens = await page.evaluate(`${coreSource}\n;extractDesignTokens();`);
    const screenshot = await page.screenshot({ type: "png", fullPage: false });

    let sectionFiles = [];
    if (viewport.name === "desktop" && options.sectionsDir) {
      sectionFiles = await captureSectionScreenshots(
        page,
        tokens,
        options.sectionsDir,
        viewport
      ).catch(() => []);
    }

    let assetRecords = [];
    let assetFiles = [];
    if (viewport.name === "desktop" && options.assetsDir) {
      const downloaded = await downloadPageAssets(page, options.assetsDir).catch(() => ({
        records: [],
        files: [],
      }));
      assetRecords = downloaded.records;
      assetFiles = downloaded.files;
    }

    return { tokens, screenshot, sectionFiles, assetRecords, assetFiles };
  } finally {
    await context.close().catch(() => {});
  }
}

const MAX_ASSETS = 20;
const MAX_ASSET_BYTES = 512 * 1024;

function sanitizeAssetSlug(rawUrl, fallbackIdx) {
  try {
    const u = new URL(rawUrl);
    const base = path.basename(u.pathname || "") || `asset-${fallbackIdx}`;
    const extMatch = base.match(/\.([a-z0-9]{2,5})$/i);
    const ext = extMatch ? extMatch[1].toLowerCase() : "png";
    const stem = base
      .replace(/\.[a-z0-9]{2,5}$/i, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 32) || "asset";
    return `${String(fallbackIdx).padStart(2, "0")}-${stem}.${ext}`;
  } catch {
    return `${String(fallbackIdx).padStart(2, "0")}-asset.png`;
  }
}

async function downloadPageAssets(page, assetsDir) {
  const candidates = await page.evaluate((limit) => {
    const seen = new Set();
    const out = [];
    const pushUrl = (url, kind, width, height) => {
      if (!url || typeof url !== "string") return;
      if (!/^https?:\/\//i.test(url)) return;
      if (seen.has(url)) return;
      seen.add(url);
      out.push({ url, kind, width: Math.round(width || 0), height: Math.round(height || 0) });
    };

    for (const img of document.querySelectorAll("img")) {
      if (out.length >= limit) break;
      const rect = img.getBoundingClientRect();
      if (rect.width < 24 || rect.height < 24) continue;
      const src = img.currentSrc || img.getAttribute("src");
      pushUrl(src, "image", rect.width, rect.height);
    }

    for (const el of document.querySelectorAll("section, header, div")) {
      if (out.length >= limit) break;
      let bg = "";
      try {
        bg = window.getComputedStyle(el).backgroundImage || "";
      } catch {
        continue;
      }
      const match = bg.match(/url\(["']?(https?:\/\/[^"')]+)["']?\)/i);
      if (!match) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width < 40 || rect.height < 40) continue;
      pushUrl(match[1], "background", rect.width, rect.height);
    }
    return out.slice(0, limit);
  }, MAX_ASSETS);

  if (!candidates.length) return { records: [], files: [] };
  await mkdir(assetsDir, { recursive: true });
  const records = [];
  const files = [];

  for (let i = 0; i < candidates.length; i++) {
    const item = candidates[i];
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 5000);
      let res;
      try {
        res = await fetch(item.url, { signal: ctrl.signal });
      } finally {
        clearTimeout(timer);
      }
      if (!res || !res.ok) continue;
      const buf = Buffer.from(await res.arrayBuffer());
      if (!buf.length || buf.length > MAX_ASSET_BYTES) continue;
      const fileName = sanitizeAssetSlug(item.url, records.length + 1);
      const outPath = path.join(assetsDir, fileName);
      await writeFile(outPath, buf);
      files.push(outPath);
      records.push({
        localPath: `assets/${fileName}`,
        kind: item.kind,
        width: item.width,
        height: item.height,
        bytes: buf.length,
        url: item.url,
      });
    } catch {
      // skip unreachable or timed-out asset
    }
  }
  return { records, files };
}

/**
 * Extract design tokens and first-screen screenshots for a URL.
 *
 * @param {string} url
 * @param {{ outDir?: string, timeout?: number, assets?: boolean, noDark?: boolean, log?: (msg: string) => void }} [options]
 * @returns {Promise<{ tokens: object, outputDir: string, files: string[] }>}
 */
export async function extractWithPlaywright(url, options = {}) {
  const outDir = path.resolve(options.outDir || ".frontend-builder");
  const timeout = options.timeout || 45000;
  const log = options.log || (() => {});

  const { chromium } = await loadPlaywright();
  const coreSource = await readFile(path.join(__dirname, "token-extractor-core.js"), "utf8");

  await mkdir(outDir, { recursive: true });

  const browser = await launchBrowser(chromium);
  const results = {};
  const sectionsDir = path.join(outDir, "sections");
  const assetsDir = options.assets ? path.join(outDir, "assets") : null;
  let darkColors = null;
  try {
    for (const viewport of VIEWPORTS) {
      log(`Capturing ${viewport.name} (${viewport.width}x${viewport.height})...`);
      results[viewport.name] = await captureViewport(browser, coreSource, url, viewport, timeout, {
        sectionsDir: viewport.name === "desktop" ? sectionsDir : null,
        assetsDir: viewport.name === "desktop" ? assetsDir : null,
        colorScheme: "light",
      });
    }
    if (!options.noDark) {
      log("Checking dark mode tokens (prefers-color-scheme: dark)...");
      const darkResult = await captureViewport(browser, coreSource, url, VIEWPORTS[0], timeout, {
        colorScheme: "dark",
      }).catch(() => null);
      if (
        darkResult &&
        darkResult.tokens &&
        darkResult.tokens.colors &&
        darkResult.tokens.colors.canvas &&
        darkResult.tokens.colors.canvas !== results.desktop.tokens.colors?.canvas
      ) {
        darkColors = darkResult.tokens.colors;
      }
    }
  } finally {
    await browser.close().catch(() => {});
  }

  // The reference token document uses the desktop viewport; screenshots cover both.
  const tokens = results.desktop.tokens;
  if (darkColors) tokens.darkColors = darkColors;
  if (results.desktop.assetRecords && results.desktop.assetRecords.length) {
    tokens.assets = results.desktop.assetRecords;
  }
  const sectionFiles = results.desktop.sectionFiles || [];
  const assetFiles = results.desktop.assetFiles || [];
  const desktopShot = path.join(outDir, "desktop.png");
  const mobileShot = path.join(outDir, "mobile.png");
  const tokensPath = path.join(outDir, "reference-tokens.json");
  const themeCssPath = path.join(outDir, "shadcn-theme.css");
  const designMdPath = path.join(outDir, "DESIGN.md");

  await writeFile(desktopShot, results.desktop.screenshot);
  await writeFile(mobileShot, results.mobile.screenshot);
  await writeFile(tokensPath, JSON.stringify(tokens, null, 2) + "\n", "utf8");
  await writeFile(themeCssPath, generateShadcnThemeCss(tokens), "utf8");
  await writeFile(designMdPath, generateDesignMd(tokens), "utf8");

  return {
    tokens,
    outputDir: outDir,
    sectionFiles,
    assetFiles,
    files: [
      tokensPath,
      themeCssPath,
      designMdPath,
      desktopShot,
      mobileShot,
      ...sectionFiles,
      ...assetFiles,
    ],
  };
}

function parseCliArgs(argv) {
  const args = { url: null, outDir: null, timeout: 45000, assets: false, noDark: false };
  const positionals = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--out" || arg === "-o") {
      args.outDir = argv[++i];
    } else if (arg === "--timeout") {
      args.timeout = Number(argv[++i]) || args.timeout;
    } else if (arg === "--assets") {
      args.assets = true;
    } else if (arg === "--no-dark") {
      args.noDark = true;
    } else if (arg === "--help" || arg === "-h") {
      args.help = true;
    } else if (!arg.startsWith("-")) {
      positionals.push(arg);
    }
  }
  args.url = positionals[0] || null;
  if (!args.outDir && positionals[1]) args.outDir = positionals[1];
  if (!args.outDir) args.outDir = ".frontend-builder";
  return args;
}

function printHelp() {
  console.log(
    [
      "Usage: frontend-builder extract <url> [outputDir] [--out <dir>] [--assets] [--no-dark] [--timeout <ms>]",
      "",
      "Extracts real design tokens (including paired dark-mode tokens) from a public website",
      "using Playwright (reuses local Google Chrome when available) and saves:",
      "  <out>/reference-tokens.json",
      "  <out>/shadcn-theme.css  (Tailwind v4 @theme inline + :root + .dark variables)",
      "  <out>/DESIGN.md         (design system brief for coding agents)",
      "  <out>/desktop.png       (1440x900)",
      "  <out>/mobile.png        (390x844)",
      "  <out>/sections/NN-*.png (up to 8 per-section screenshots, desktop)",
      "  <out>/assets/*          (when --assets is passed: up to 20 images <= 512KB)",
      "",
      "outputDir defaults to .frontend-builder (a second positional argument or --out overrides it).",
    ].join("\n")
  );
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  if (args.help || !args.url) {
    printHelp();
    process.exitCode = args.help ? 0 : 1;
    return;
  }
  try {
    const result = await extractWithPlaywright(args.url, {
      outDir: args.outDir,
      timeout: args.timeout,
      assets: args.assets,
      noDark: args.noDark,
      log: (message) => console.log(`[extract] ${message}`),
    });
    console.log("");
    console.log("Design tokens extracted:");
    console.log(`  URL:      ${args.url}`);
    console.log(`  Title:    ${result.tokens.meta?.title || "(untitled)"}`);
    console.log(`  Canvas:   ${result.tokens.colors?.canvas}`);
    console.log(`  Accent:   ${result.tokens.colors?.accent}`);
    console.log(`  Text:     ${result.tokens.colors?.textPrimary}`);
    console.log("");
    console.log("Files written:");
    for (const file of result.files) console.log(`  ${file}`);
  } catch (error) {
    if (error instanceof PlaywrightMissingError || error instanceof ChallengeDetectedError) {
      console.error(error.message);
    } else {
      console.error(`[extract] ${error?.message || error}`);
    }
    process.exitCode = 1;
  }
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectRun) {
  main();
}

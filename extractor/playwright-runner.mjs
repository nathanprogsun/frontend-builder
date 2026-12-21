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

async function loadPlaywright() {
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

async function launchBrowser(chromium) {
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

async function captureViewport(browser, coreSource, url, viewport, timeout) {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    deviceScaleFactor: 1,
    isMobile: viewport.name === "mobile",
    hasTouch: viewport.name === "mobile",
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

    // Inject the shared browser-side extractor and run it in the page context.
    const tokens = await page.evaluate(`${coreSource}\n;extractDesignTokens();`);
    const screenshot = await page.screenshot({ type: "png", fullPage: false });
    return { tokens, screenshot };
  } finally {
    await context.close().catch(() => {});
  }
}

/**
 * Extract design tokens and first-screen screenshots for a URL.
 *
 * @param {string} url
 * @param {{ outDir?: string, timeout?: number, log?: (msg: string) => void }} [options]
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
  try {
    for (const viewport of VIEWPORTS) {
      log(`Capturing ${viewport.name} (${viewport.width}x${viewport.height})...`);
      results[viewport.name] = await captureViewport(browser, coreSource, url, viewport, timeout);
    }
  } finally {
    await browser.close().catch(() => {});
  }

  // The reference token document uses the desktop viewport; screenshots cover both.
  const tokens = results.desktop.tokens;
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
    files: [tokensPath, themeCssPath, designMdPath, desktopShot, mobileShot],
  };
}

function parseCliArgs(argv) {
  const args = { url: null, outDir: null, timeout: 45000 };
  const positionals = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--out" || arg === "-o") {
      args.outDir = argv[++i];
    } else if (arg === "--timeout") {
      args.timeout = Number(argv[++i]) || args.timeout;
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
      "Usage: frontend-builder extract <url> [outputDir] [--out <dir>] [--timeout <ms>]",
      "",
      "Extracts real design tokens from a public website using Playwright",
      "(reuses local Google Chrome when available) and saves:",
      "  <out>/reference-tokens.json",
      "  <out>/shadcn-theme.css  (Tailwind v4 @theme inline + :root variables)",
      "  <out>/DESIGN.md         (design system brief for coding agents)",
      "  <out>/desktop.png   (1440x900)",
      "  <out>/mobile.png    (390x844)",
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

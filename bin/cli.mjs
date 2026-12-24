#!/usr/bin/env node
/**
 * frontend-builder CLI
 *
 * Commands:
 *   create <dir>       Scaffold a neutral Next.js App Router project from the embedded template
 *   setup              Guide loading the bundled Chrome extension + installing the skill (read-only)
 *   install-skill      Install the Agent Skill for Claude Code, Codex, Cursor or Antigravity
 *   extract <url>      Extract design tokens + screenshots using optional Playwright fallback
 *   verify [url]       Audit a running app: runtime errors, layout health, design-token fidelity
 *   doctor             Check Node, project, skill, Chrome extension, Chrome / Playwright
 */

import { existsSync, lstatSync, statSync } from "node:fs";
import { cp, mkdir, readFile, readdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PACKAGE_ROOT = path.resolve(__dirname, "..");

const pkg = JSON.parse(await readFile(path.join(PACKAGE_ROOT, "package.json"), "utf8"));

/* ------------------------------------------------------------------ *
 * Terminal helpers
 * ------------------------------------------------------------------ */

const USE_COLOR = Boolean(output.isTTY) && !process.env.NO_COLOR;
const style = {
  bold: (s) => (USE_COLOR ? `\x1b[1m${s}\x1b[0m` : s),
  dim: (s) => (USE_COLOR ? `\x1b[2m${s}\x1b[0m` : s),
  green: (s) => (USE_COLOR ? `\x1b[32m${s}\x1b[0m` : s),
  yellow: (s) => (USE_COLOR ? `\x1b[33m${s}\x1b[0m` : s),
  red: (s) => (USE_COLOR ? `\x1b[31m${s}\x1b[0m` : s),
  cyan: (s) => (USE_COLOR ? `\x1b[36m${s}\x1b[0m` : s),
};

const log = (message = "") => console.log(message);
const warn = (message) => console.error(style.yellow(message));
const fail = (message) => console.error(style.red(message));

let rl = null;
function getRl() {
  if (!rl) rl = readline.createInterface({ input, output });
  return rl;
}
function closeRl() {
  if (rl) {
    rl.close();
    rl = null;
  }
}
async function ask(question) {
  try {
    const answer = await getRl().question(question);
    return String(answer).trim();
  } catch {
    return "";
  }
}
const isYes = (answer) => /^y(es)?$/i.test(answer);

/* ------------------------------------------------------------------ *
 * Argument parsing
 * ------------------------------------------------------------------ */

const BOOLEAN_FLAGS = new Set([
  "yes",
  "force",
  "help",
  "version",
  "no-install",
  "no-install-deps",
]);

function parseArgs(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--") {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (arg === "-h") {
      flags.help = true;
    } else if (arg === "-v") {
      flags.version = true;
    } else if (arg === "-y") {
      flags.yes = true;
    } else if (arg.startsWith("--")) {
      const body = arg.slice(2);
      const eq = body.indexOf("=");
      const key = eq === -1 ? body : body.slice(0, eq);
      if (eq !== -1) {
        flags[key] = body.slice(eq + 1);
      } else if (BOOLEAN_FLAGS.has(key)) {
        flags[key] = true;
      } else if (i + 1 < argv.length && !argv[i + 1].startsWith("-")) {
        flags[key] = argv[++i];
      } else {
        flags[key] = true;
      }
    } else {
      positional.push(arg);
    }
  }
  return { command: positional[0] || null, args: positional.slice(1), flags };
}

/* ------------------------------------------------------------------ *
 * Shared helpers
 * ------------------------------------------------------------------ */

function hostConfig() {
  const home = os.homedir();
  return {
    "claude-code": {
      label: "Claude Code",
      projectDir: ".claude/skills",
      globalDir: path.join(home, ".claude/skills"),
    },
    codex: {
      label: "Codex",
      projectDir: ".agents/skills",
      globalDir: path.join(home, ".agents/skills"),
    },
    cursor: {
      label: "Cursor",
      projectDir: ".cursor/skills",
      globalDir: path.join(home, ".cursor/skills"),
    },
    antigravity: {
      label: "Antigravity",
      projectDir: ".agents/skills",
      globalDir: path.join(home, ".gemini/config/skills"),
    },
  };
}

const HOST_ALIASES = {
  claude: "claude-code",
  "claude-code": "claude-code",
  codex: "codex",
  cursor: "cursor",
  antigravity: "antigravity",
  all: "all",
};

function detectPackageManager(cwd, explicit) {
  if (explicit) {
    const normalized = String(explicit).toLowerCase();
    if (["npm", "pnpm", "yarn", "bun"].includes(normalized)) return normalized;
    return "npm";
  }
  const ua = process.env.npm_config_user_agent || "";
  const match = ua.match(/^(pnpm|yarn|bun|npm)\//);
  if (match) return match[1];
  if (existsSync(path.join(cwd, "pnpm-lock.yaml"))) return "pnpm";
  if (existsSync(path.join(cwd, "yarn.lock"))) return "yarn";
  if (existsSync(path.join(cwd, "bun.lockb")) || existsSync(path.join(cwd, "bun.lock"))) return "bun";
  if (existsSync(path.join(cwd, "package-lock.json"))) return "npm";
  return "npm";
}

function pmBinary(pm) {
  if (process.platform === "win32") return `${pm}.cmd`;
  return pm;
}

function installAllArgs(pm) {
  if (pm === "yarn") return ["install"];
  return ["install"];
}

function runCommand(command, args, cwd) {
  const result = spawnSync(pmBinary(command), args, { cwd, stdio: "inherit" });
  if (result.error) {
    return { ok: false, error: result.error };
  }
  return { ok: result.status === 0, status: result.status };
}

async function readJson(file) {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch {
    return null;
  }
}

function extensionDir() {
  return path.join(PACKAGE_ROOT, "extends");
}

function printExtractFallbackNote() {
  log(
    style.dim(
      "  CLI fallback (optional, uses Playwright): npx github:nathanprogsun/frontend-builder extract <url>"
    )
  );
}

/* ------------------------------------------------------------------ *
 * create
 * ------------------------------------------------------------------ */

function sanitizePackageName(name) {
  let sanitized = String(name || "")
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[._-]+/, "")
    .replace(/-+$/, "");
  if (!sanitized) sanitized = "frontend-builder-app";
  if (!/^[a-z0-9]/.test(sanitized)) sanitized = `app-${sanitized}`;
  return sanitized.slice(0, 214);
}

async function cmdCreate(args, flags) {
  const dirArg = args[0];
  if (!dirArg) {
    fail("Usage: frontend-builder create <dir> [--pm npm|pnpm|yarn|bun] [--no-install]");
    process.exitCode = 1;
    return;
  }

  const targetDir = path.resolve(process.cwd(), dirArg);
  const templateDir = path.join(PACKAGE_ROOT, "templates", "nextjs");

  if (!existsSync(path.join(templateDir, "package.json"))) {
    fail(`Embedded template is missing at ${templateDir}.`);
    process.exitCode = 1;
    return;
  }

  if (existsSync(targetDir)) {
    let entries = [];
    try {
      entries = await readdir(targetDir);
    } catch {
      entries = ["?"];
    }
    if (entries.length > 0) {
      fail(`Target directory is not empty: ${targetDir}`);
      fail("Choose a new directory or remove the existing contents first.");
      process.exitCode = 1;
      return;
    }
  }

  await mkdir(targetDir, { recursive: true });
  const skipNames = new Set(["node_modules", ".next", ".git", "package-lock.json"]);
  await cp(templateDir, targetDir, {
    recursive: true,
    force: true,
    filter: (src) => {
      const base = path.basename(src);
      if (skipNames.has(base)) return false;
      return true;
    },
  });

  // Package tooling can strip `.gitignore` from packed tarballs, so the template
  // stores it as `gitignore`; restore the dotfile name in the generated project.
  const gitignoreSrc = path.join(targetDir, "gitignore");
  if (existsSync(gitignoreSrc)) {
    await rename(gitignoreSrc, path.join(targetDir, ".gitignore"));
  }

  // Give the generated project a package name derived from its directory.
  const targetPkgPath = path.join(targetDir, "package.json");
  const targetPkg = await readJson(targetPkgPath);
  if (targetPkg) {
    targetPkg.name = sanitizePackageName(path.basename(targetDir));
    await writeFile(targetPkgPath, JSON.stringify(targetPkg, null, 2) + "\n", "utf8");
  }

  let relDir = path.relative(process.cwd(), targetDir) || ".";
  if (relDir.startsWith("..") || path.isAbsolute(relDir)) relDir = targetDir;
  log(style.green(`Created Next.js project in ${targetDir}`));
  log("Included: Next.js App Router + TypeScript + Tailwind CSS + shadcn/ui + Lucide");
  log("Zero project intrusion: no feedback package, dev overlay, or layout mount.");
  log("");

  const pm = detectPackageManager(targetDir, typeof flags.pm === "string" ? flags.pm : undefined);
  const skipInstall = Boolean(flags["no-install"] || flags["no-install-deps"]);

  if (skipInstall) {
    log(style.bold("Next steps:"));
    log(`  cd ${relDir}`);
    log(`  ${pm} install`);
    log(`  ${pm} run dev`);
  } else {
    log(`Installing dependencies with ${pm}...`);
    const result = runCommand(pm, installAllArgs(pm), targetDir);
    if (!result.ok) {
      warn(`Dependency installation failed (${pm}). The project files were created.`);
      warn("Fix the network/package-manager issue, then run:");
      log(`  cd ${relDir}`);
      log(`  ${pm} install`);
      log(`  ${pm} run dev`);
      process.exitCode = 1;
      return;
    }
    log(style.bold("Next steps:"));
    log(`  cd ${relDir}`);
    log(`  ${pm} run dev`);
  }
  log("  Open http://localhost:3000");
  log("");
  log("Then ask your coding agent (with the frontend-builder skill installed):");
  log('  "Use frontend-builder to build <your page>. Reference: <url>"');
  log("");
  log("Visual feedback (zero-server): load the bundled Chrome extension:");
  log(`  ${extensionDir()}`);
  log("  chrome://extensions -> Developer mode -> Load unpacked -> select that folder");
  log("  (or run `npx github:nathanprogsun/frontend-builder setup` for guided steps; Antigravity @Quote also works).");
  printExtractFallbackNote();
}

/* ------------------------------------------------------------------ *
 * setup (read-only guide — never modifies project files)
 * ------------------------------------------------------------------ */

async function cmdSetup(args, flags) {
  const projectDir = path.resolve(flags.dir ? String(flags.dir) : process.cwd());
  const extDir = extensionDir();
  const manifestPath = path.join(extDir, "manifest.json");

  log(style.bold("frontend-builder setup — zero-server, zero project intrusion"));
  log("");
  log("No project files are modified: no package.json, layout, or global config changes.");
  log("");
  log(style.bold("1. Load the bundled Chrome extension (any URL, no server):"));
  if (existsSync(manifestPath)) {
    log(`   Extension folder: ${extDir}`);
  } else {
    log("   Local extension folder not found here — download the extension from:");
    log("   https://github.com/nathanprogsun/frontend-builder/releases");
    log("   (or use the extends/ folder from a repository checkout).");
  }
  log("   a) Open chrome://extensions");
  log("   b) Enable Developer mode");
  log("   c) Click Load unpacked and select the extension folder above");
  log("      (or the folder unpacked from https://github.com/nathanprogsun/frontend-builder/releases)");
  log("   d) Open your app, click the extension icon, pick an element or drag an area");
  log("   e) Add a comment, then click Copy Markdown and paste it into your coding agent");
  log("");
  log(style.bold("2. Install the frontend-builder Agent Skill (optional):"));
  log("   npx github:nathanprogsun/frontend-builder install-skill");
  log(`   Project directory for reference: ${projectDir}`);
  log("   Or repository-native: npx skills add nathanprogsun/frontend-builder");
  log("");
  log("Alternative visual feedback: host-native element pickers such as Antigravity @Quote.");
  log("");
  log(style.dim("The extension keeps annotations local in your browser and copies structured"));
  log(style.dim("Markdown (URL, viewport, component stack, CSS selector, computed styles, comment)."));
}

/* ------------------------------------------------------------------ *
 * install-skill
 * ------------------------------------------------------------------ */

function resolveDestinations(hostKeys, scope, projectDir) {
  const hosts = hostConfig();
  const destinations = [];
  const seen = new Set();
  for (const key of hostKeys) {
    const host = hosts[key];
    if (!host) continue;
    const base = scope === "global" ? host.globalDir : path.join(projectDir, host.projectDir);
    const dest = path.join(base, "frontend-builder");
    if (seen.has(dest)) continue;
    seen.add(dest);
    destinations.push({ host: host.label, key, dest });
  }
  return destinations;
}

const SUB_SKILLS = ["create", "extract", "build", "edit", "verify"];

async function copySkillTo(dest) {
  const rootSkillMd = path.join(PACKAGE_ROOT, "SKILL.md");
  const skillsSrc = path.join(PACKAGE_ROOT, "skills");
  const extractorSrc = path.join(PACKAGE_ROOT, "extractor");
  const pluginSrc = path.join(PACKAGE_ROOT, ".claude-plugin");
  if (!existsSync(rootSkillMd)) {
    throw new Error(`Skill source is missing at ${rootSkillMd}`);
  }
  await mkdir(path.dirname(dest), { recursive: true });
  await rm(dest, { recursive: true, force: true });
  await cp(rootSkillMd, path.join(dest, "SKILL.md"), { force: true });
  await cp(path.join(skillsSrc, "references"), path.join(dest, "references"), {
    recursive: true,
    force: true,
  });
  for (const sub of SUB_SKILLS) {
    const src = path.join(skillsSrc, sub);
    if (!existsSync(src)) continue;
    await cp(src, path.join(dest, "skills", sub), { recursive: true, force: true });
  }
  await cp(extractorSrc, path.join(dest, "extractor"), { recursive: true, force: true });
  if (existsSync(pluginSrc)) {
    await cp(pluginSrc, path.join(dest, ".claude-plugin"), { recursive: true, force: true });
  }
}

async function linkSkillTo(canonicalDest, linkDest) {
  if (path.resolve(canonicalDest) === path.resolve(linkDest)) return "canonical";
  await mkdir(path.dirname(linkDest), { recursive: true });
  try {
    const st = lstatSync(linkDest);
    if (st) await rm(linkDest, { recursive: true, force: true });
  } catch {
    // does not exist
  }
  const relTarget = path.relative(path.dirname(linkDest), canonicalDest);
  try {
    await symlink(relTarget || canonicalDest, linkDest, "dir");
    return "symlink";
  } catch {
    await copySkillTo(linkDest);
    return "copy";
  }
}

async function cmdInstallSkill(args, flags) {
  const hosts = hostConfig();
  const hostKeys = ["claude-code", "codex", "cursor", "antigravity"];

  let selectedHosts = null;
  const hostFlag =
    typeof flags.host === "string"
      ? flags.host
      : typeof flags.target === "string"
        ? flags.target
        : typeof flags.agent === "string"
          ? flags.agent
          : typeof flags.a === "string"
            ? flags.a
            : null;
  if (hostFlag) {
    const canonical = HOST_ALIASES[hostFlag.toLowerCase()];
    if (!canonical) {
      fail(`Unknown host "${hostFlag}". Use one of: claude-code, codex, cursor, antigravity, all.`);
      process.exitCode = 1;
      return;
    }
    selectedHosts = canonical === "all" ? hostKeys : [canonical];
  } else if (flags.yes) {
    selectedHosts = hostKeys;
  } else {
    log(style.bold("Select target host:"));
    log(`  1) All hosts (.agents/skills + symlinks for Claude Code & Cursor) (Recommended)`);
    hostKeys.forEach((key, index) => {
      log(`  ${index + 2}) ${hosts[key].label}`);
    });
    const answer = await ask("> ");
    const index = Number(answer) - 1;
    if (index === 0) {
      selectedHosts = hostKeys;
    } else if (Number.isInteger(index) && index >= 1 && index <= hostKeys.length) {
      selectedHosts = [hostKeys[index - 1]];
    } else {
      fail("Invalid selection. Nothing was installed.");
      process.exitCode = 1;
      return;
    }
  }

  let scope = typeof flags.scope === "string" ? flags.scope.toLowerCase() : null;
  if (scope && !["project", "global"].includes(scope)) {
    fail(`Unknown scope "${flags.scope}". Use "project" or "global".`);
    process.exitCode = 1;
    return;
  }
  if (!scope && flags.yes) {
    scope = "project";
  }
  if (!scope) {
    const projectDirForMenu = path.resolve(flags.dir ? String(flags.dir) : process.cwd());
    log("");
    log(style.bold("Select install scope:"));
    log(`  1) Project (${projectDirForMenu}/.agents/skills/frontend-builder)`);
    log(`  2) Global (${os.homedir()}/.agents/skills/frontend-builder)`);
    const answer = await ask("> ");
    if (answer === "1") scope = "project";
    else if (answer === "2") scope = "global";
    else {
      fail("Invalid selection. Nothing was installed.");
      process.exitCode = 1;
      return;
    }
  }

  const projectDir = path.resolve(flags.dir ? String(flags.dir) : process.cwd());
  const canonicalDest =
    scope === "global"
      ? path.join(os.homedir(), ".agents", "skills", "frontend-builder")
      : path.join(projectDir, ".agents", "skills", "frontend-builder");

  const destinations = resolveDestinations(selectedHosts, scope, projectDir);
  const installed = [];

  // Always maintain a single canonical copy under .agents/skills/frontend-builder
  if (existsSync(canonicalDest) && !flags.yes && !flags.force) {
    const answer = await ask(`${canonicalDest} already exists. Overwrite? (y/N) `);
    if (!isYes(answer)) {
      log(`Skipped ${canonicalDest}`);
      return;
    }
  }
  try {
    await copySkillTo(canonicalDest);
    log(`  ${style.green("canonical")} .agents/skills: ${canonicalDest}`);
  } catch (error) {
    fail(`Failed to install canonical skill at ${canonicalDest}: ${error?.message || error}`);
    process.exitCode = 1;
    return;
  }

  for (const item of destinations) {
    if (path.resolve(item.dest) === path.resolve(canonicalDest)) {
      installed.push(item);
      log(`  ${style.green("installed")} ${item.host}: ${item.dest}`);
      continue;
    }
    try {
      const mode = await linkSkillTo(canonicalDest, item.dest);
      installed.push(item);
      log(`  ${style.green(mode)} ${item.host}: ${item.dest} -> ${canonicalDest}`);
    } catch (error) {
      fail(`Failed to link for ${item.host}: ${error?.message || error}`);
      process.exitCode = 1;
    }
  }

  if (installed.length) {
    log("");
    log(style.green(`Installed the frontend-builder skill (${scope} scope).`));
    log("Restart your agent, then prompt:");
    log('  "Use the frontend-builder skill to build <page>. Reference: <url>"');
    log("");
    log("Visual feedback (zero-server): load the bundled Chrome extension:");
    log(`  ${extensionDir()}`);
    log("  chrome://extensions -> Developer mode -> Load unpacked -> select that folder");
    log("  (or run `npx github:nathanprogsun/frontend-builder setup`; host-native Antigravity @Quote also works).");
    log("");
    log("Alternative install paths:");
    log("  npx skills add nathanprogsun/frontend-builder");
    printExtractFallbackNote();
  }
}

/* ------------------------------------------------------------------ *
 * extract
 * ------------------------------------------------------------------ */

async function cmdExtract(args, flags) {
  const url = args[0];
  if (!url || flags.help) {
    log("Usage: frontend-builder extract <url> [outputDir] [--out <dir>] [--timeout <ms>]");
    log("");
    log("Extracts real design tokens, a shadcn theme CSS, a DESIGN.md brief, and desktop/mobile screenshots from a website.");
    log("Writes reference-tokens.json, shadcn-theme.css, DESIGN.md, desktop.png, mobile.png to .frontend-builder/ by default;");
    log("pass a second positional argument or --out <dir> to change it.");
    log("Requires optional Playwright (`npm install -D playwright`); reuses local Chrome.");
    if (!url) process.exitCode = 1;
    return;
  }
  const outputDir =
    typeof flags.out === "string"
      ? flags.out
      : args[1] && !String(args[1]).startsWith("-")
        ? args[1]
        : ".frontend-builder";
  try {
    new URL(url);
  } catch {
    fail(`Invalid URL: ${url}`);
    process.exitCode = 1;
    return;
  }

  let runner;
  try {
    runner = await import("../extractor/playwright-runner.mjs");
  } catch (error) {
    fail(`Could not load the Playwright runner: ${error?.message || error}`);
    process.exitCode = 1;
    return;
  }

  try {
    const result = await runner.extractWithPlaywright(url, {
      outDir: outputDir,
      timeout: Number(flags.timeout) || 45000,
      assets: Boolean(flags.assets),
      noDark: Boolean(flags["no-dark"]),
      log: (message) => log(`[extract] ${message}`),
    });
    log("");
    log(style.green("Design tokens extracted:"));
    log(`  URL:      ${url}`);
    log(`  Title:    ${result.tokens.meta?.title || "(untitled)"}`);
    log(`  Canvas:   ${result.tokens.colors?.canvas}`);
    log(`  Accent:   ${result.tokens.colors?.accent}`);
    log(`  Primary:  ${result.tokens.colors?.textPrimary}`);
    log("");
    log("Files written:");
    for (const file of result.files) log(`  ${file}`);
  } catch (error) {
    fail(error?.message || String(error));
    process.exitCode = 1;
  }
}

/* ------------------------------------------------------------------ *
 * verify
 * ------------------------------------------------------------------ */

async function cmdVerify(args, flags) {
  if (flags.help) {
    log("Usage: frontend-builder verify [url] [--tokens <path>] [--diff [dir]] [--timeout <ms>]");
    log("");
    log("Audits a running app (default http://localhost:3000) at desktop 1440x900 and mobile 390x844:");
    log("  - Runtime health: console.error + uncaught page errors");
    log("  - Layout health: horizontal overflow + broken images");
    log("  - Design fidelity vs reference tokens (default .frontend-builder/reference-tokens.json):");
    log("    canvas / accent / textPrimary colors, h1.fontSize, and textPrimary/canvas contrast >= 3.0");
    log("  - Visual pixel diff (--diff [dir], defaults to tokens dir; writes diff-*.png)");
    log("Exits non-zero on hard failures (HTTP >= 400, overflow, broken images, runtime errors) or failed fidelity checks.");
    log("Requires optional Playwright (`npm install -D playwright`); reuses local Chrome.");
    return;
  }

  const url = args[0] || "http://localhost:3000";
  try {
    new URL(url);
  } catch {
    fail(`Invalid URL: ${url}`);
    process.exitCode = 1;
    return;
  }

  let runner;
  try {
    runner = await import("../extractor/verify-runner.mjs");
  } catch (error) {
    fail(`Could not load the verify runner: ${error?.message || error}`);
    process.exitCode = 1;
    return;
  }

  try {
    const tokensPath = typeof flags.tokens === "string" ? flags.tokens : undefined;
    const diffDir =
      typeof flags.diff === "string"
        ? flags.diff
        : flags.diff === true
          ? path.dirname(tokensPath || ".frontend-builder/reference-tokens.json")
          : undefined;
    const report = await runner.verifyUrl(url, {
      tokensPath,
      diffDir,
      timeout: Number(flags.timeout) || 45000,
      log: (message) => log(`[verify] ${message}`),
    });
    log("");
    log(runner.renderAuditReport(report));
    process.exitCode = report.passed ? 0 : 1;
  } catch (error) {
    fail(error?.message || String(error));
    process.exitCode = 1;
  }
}

/* ------------------------------------------------------------------ *
 * doctor
 * ------------------------------------------------------------------ */

function findChrome() {
  const candidates = [];
  if (process.env.CHROME_PATH) candidates.push(process.env.CHROME_PATH);
  if (process.platform === "darwin") {
    candidates.push(
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      path.join(os.homedir(), "Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
    );
  } else if (process.platform === "win32") {
    candidates.push(
      "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
      "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe"
    );
  } else {
    const pathDirs = (process.env.PATH || "").split(path.delimiter).filter(Boolean);
    for (const name of ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser"]) {
      for (const dir of pathDirs) candidates.push(path.join(dir, name));
    }
  }
  for (const candidate of candidates) {
    try {
      if (candidate && statSync(candidate).isFile()) return candidate;
    } catch {
      // keep looking
    }
  }
  return null;
}

function resolvePlaywrightFrom(projectDir) {
  try {
    const req = createRequire(path.join(projectDir, "package.json"));
    const resolved = req.resolve("playwright");
    return resolved;
  } catch {
    return null;
  }
}

async function cmdDoctor(args, flags) {
  const projectDir = path.resolve(flags.dir ? String(flags.dir) : process.cwd());
  const results = [];
  const record = (status, label, detail, fix) => {
    results.push({ status, label, detail, fix });
    const tag =
      status === "pass"
        ? style.green("PASS")
        : status === "warn"
          ? style.yellow("WARN")
          : style.red("FAIL");
    log(`${tag}  ${label}${detail ? ` — ${detail}` : ""}`);
    if (fix) log(style.dim(`      fix: ${fix}`));
  };

  log(style.bold(`frontend-builder doctor — ${projectDir}`));
  log("");

  // 1. Node version
  const nodeMajor = Number(process.versions.node.split(".")[0]);
  if (nodeMajor >= 20) {
    record("pass", "Node.js", `v${process.versions.node}`, null);
  } else {
    record("fail", "Node.js", `v${process.versions.node} (requires >= 20, 24 LTS recommended)`, "Install Node.js 20+ from https://nodejs.org");
  }

  // 2. Project: Next.js / Vite detection
  const pkgPath = path.join(projectDir, "package.json");
  if (!existsSync(pkgPath)) {
    record("fail", "Project", `no package.json in ${projectDir}`, "Run inside a project or pass --dir <path>");
  } else {
    const projectPkg = await readJson(pkgPath);
    if (!projectPkg) {
      record("fail", "Project", `could not parse ${pkgPath}`, "Fix package.json syntax");
    } else {
      const deps = { ...(projectPkg.dependencies || {}), ...(projectPkg.devDependencies || {}) };
      const type = deps.next ? "Next.js" : deps.vite ? "Vite" : null;
      if (type) {
        record("pass", "Project", `${projectPkg.name || "(unnamed)"} (${type})`, null);
      } else {
        record(
          "warn",
          "Project",
          `${projectPkg.name || "(unnamed)"} (not Next.js/Vite)`,
          "frontend-builder works best with Next.js App Router or Vite + React"
        );
      }
    }
  }

  // 3. Host skill status (project + global)
  const hosts = hostConfig();
  const foundSkillPaths = [];
  for (const key of Object.keys(hosts)) {
    const host = hosts[key];
    const projectSkill = path.join(projectDir, host.projectDir, "frontend-builder", "SKILL.md");
    const globalSkill = path.join(host.globalDir, "frontend-builder", "SKILL.md");
    if (existsSync(projectSkill) && !foundSkillPaths.includes(projectSkill)) {
      foundSkillPaths.push(projectSkill);
    }
    if (existsSync(globalSkill) && !foundSkillPaths.includes(globalSkill)) {
      foundSkillPaths.push(globalSkill);
    }
  }
  if (foundSkillPaths.length) {
    record("pass", "Host skill", foundSkillPaths.join(", "), null);
  } else {
    record(
      "fail",
      "Host skill",
      "frontend-builder skill not found in any host skill directory",
      "npx github:nathanprogsun/frontend-builder install-skill"
    );
  }

  // 4. Bundled Chrome extension directory
  const extDir = extensionDir();
  const manifestPath = path.join(extDir, "manifest.json");
  if (existsSync(manifestPath)) {
    record("pass", "Chrome Extension", `${extDir} (load unpacked via chrome://extensions)`, null);
  } else {
    record(
      "fail",
      "Chrome Extension",
      `missing ${manifestPath}`,
      "Reinstall from github:nathanprogsun/frontend-builder or download extends/ from https://github.com/nathanprogsun/frontend-builder/releases"
    );
  }

  // 5. Chrome
  const chrome = findChrome();
  if (chrome) {
    record("pass", "Google Chrome", chrome, null);
  } else {
    record(
      "warn",
      "Google Chrome",
      "not found",
      "Install Google Chrome (CLI extract reuses it), or use your host agent's built-in browser"
    );
  }

  // 6. Playwright (optional)
  const playwrightPath = resolvePlaywrightFrom(projectDir);
  if (playwrightPath) {
    record("pass", "Playwright (optional)", playwrightPath, null);
  } else {
    record(
      "warn",
      "Playwright (optional)",
      "not installed in this project (only needed for `frontend-builder extract` fallback)",
      "npm install -D playwright   (reuses local Chrome; host built-in browser needs no install)"
    );
  }

  const failures = results.filter((r) => r.status === "fail").length;
  const warnings = results.filter((r) => r.status === "warn").length;
  log("");
  if (failures === 0) {
    log(style.green(`All required checks passed${warnings ? ` (${warnings} warning${warnings > 1 ? "s" : ""})` : ""}.`));
  } else {
    log(style.red(`${failures} required check${failures > 1 ? "s" : ""} failed${warnings ? `, ${warnings} warning${warnings > 1 ? "s" : ""}` : ""}.`));
    process.exitCode = 1;
  }
}

/* ------------------------------------------------------------------ *
 * Help / dispatch
 * ------------------------------------------------------------------ */

function printHelp() {
  log(`${style.bold("frontend-builder")} v${pkg.version}`);
  log("Headless v0 workflow for coding agents: Next.js + shadcn/ui + real-site tokens + zero-server visual feedback.");
  log("");
  log(style.bold("Usage:"));
  log("  npx github:nathanprogsun/frontend-builder <command> [options]");
  log("");
  log(style.bold("Commands:"));
  log("  create <dir>       Create a Next.js App Router project from the embedded template");
  log("                     Options: --pm npm|pnpm|yarn|bun, --no-install");
  log("  setup              Guide loading the bundled Chrome extension + installing the skill (read-only)");
  log("                     Options: --dir <path>");
  log("  install-skill      Install the Agent Skill for Claude Code / Codex / Cursor / Antigravity");
  log("                     Options: --host (or --target) claude-code|codex|cursor|antigravity|all,");
  log("                              --scope project|global, --dir <path>, --force");
  log("  extract <url>      Extract design tokens + screenshots (optional Playwright fallback)");
  log("                     [outputDir] defaults to .frontend-builder; options: --out <dir>, --assets, --no-dark, --timeout <ms>");
  log("  verify [url]       Audit a running app (default http://localhost:3000): runtime errors,");
  log("                     overflow, broken images, design-token fidelity, and visual diff");
  log("                     Options: --tokens <path> (default .frontend-builder/reference-tokens.json), --diff [dir], --timeout <ms>");
  log("  doctor             Check Node, project (Next.js/Vite), skill, Chrome extension, Chrome / Playwright");
  log("                     Options: --dir <path>");
  log("");
  log(style.bold("Examples:"));
  log("  npx github:nathanprogsun/frontend-builder create my-app");
  log("  npx github:nathanprogsun/frontend-builder setup");
  log("  npx github:nathanprogsun/frontend-builder extract https://example.com");
  log("  npx github:nathanprogsun/frontend-builder verify http://localhost:3000");
  log("  npx github:nathanprogsun/frontend-builder install-skill");
  log("  npx github:nathanprogsun/frontend-builder doctor");
}

async function main() {
  const parsed = parseArgs(process.argv.slice(2));

  if (parsed.flags.version) {
    log(pkg.version);
    return;
  }
  if (parsed.flags.help) {
    // Commands with their own usage text handle --help after dispatch.
    if (parsed.command !== "verify" && parsed.command !== "extract") {
      printHelp();
      return;
    }
  }
  if (!parsed.command) {
    printHelp();
    process.exitCode = 1;
    return;
  }

  switch (parsed.command) {
    case "create":
      await cmdCreate(parsed.args, parsed.flags);
      break;
    case "setup":
      await cmdSetup(parsed.args, parsed.flags);
      break;
    case "install-skill":
    case "install":
      await cmdInstallSkill(parsed.args, parsed.flags);
      break;
    case "extract":
      await cmdExtract(parsed.args, parsed.flags);
      break;
    case "verify":
      await cmdVerify(parsed.args, parsed.flags);
      break;
    case "doctor":
      await cmdDoctor(parsed.args, parsed.flags);
      break;
    default:
      fail(`Unknown command: ${parsed.command}`);
      log("");
      printHelp();
      process.exitCode = 1;
  }
}

main()
  .catch((error) => {
    fail(error?.stack || String(error));
    process.exitCode = 1;
  })
  .finally(() => {
    closeRl();
  });

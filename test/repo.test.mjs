import test from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const CLI = path.join(ROOT, "bin", "cli.mjs");
// Built at runtime so the test suite itself contains no legacy brand references.
const LEGACY_BRAND = "agent" + "ation";
const LEGACY_RE = new RegExp(LEGACY_BRAND, "i");
const LEGACY_DEV_RE = new RegExp(
  `Dev${LEGACY_BRAND}|<${LEGACY_BRAND}|${LEGACY_BRAND}_get_all_pending|${LEGACY_BRAND}_resolve`,
  "i"
);
const LEGACY_DEV_FILE = `dev-${LEGACY_BRAND}.tsx`;

function runCli(args, options = {}) {
  return execFileSync(process.execPath, [CLI, ...args], {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...process.env, NO_COLOR: "1", ...(options.env || {}) },
    input: options.input,
  });
}

function runCliResult(args, options = {}) {
  return spawnSync(process.execPath, [CLI, ...args], {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...process.env, NO_COLOR: "1", ...(options.env || {}) },
    input: options.input,
  });
}

test("package.json matches the zero-server package contract and ships extends/", () => {
  const pkg = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8"));
  assert.equal(pkg.name, "frontend-builder");
  assert.match(pkg.version, /^\d+\.\d+\.\d+/);
  assert.equal(pkg.type, "module");
  assert.deepEqual(pkg.repository, {
    type: "git",
    url: "git+https://github.com/nathanprogsun/frontend-builder.git",
  });
  assert.equal(pkg.homepage, "https://github.com/nathanprogsun/frontend-builder#readme");
  assert.deepEqual(pkg.bugs, {
    url: "https://github.com/nathanprogsun/frontend-builder/issues",
  });
  assert.equal(pkg.bin["frontend-builder"], "./bin/cli.mjs");
  assert.deepEqual(pkg.files, [
    "bin/",
    "skill/",
    "skills/",
    ".claude-plugin/",
    "extractor/",
    "templates/",
    "extends/",
    "README.md",
    "LICENSE",
  ]);
  assert.ok(pkg.files.includes("extends/"), "extends/ is shipped with the package");
  assert.equal(pkg.license, "MIT");
  assert.equal(pkg.dependencies, undefined, "no heavy runtime dependencies");
  const raw = JSON.stringify(pkg);
  assert.doesNotMatch(raw, /4747/i);
  assert.doesNotMatch(raw, LEGACY_RE);
  const cli = readFileSync(CLI, "utf8");
  assert.ok(cli.startsWith("#!/usr/bin/env node"), "cli has a node shebang");
  assert.ok((statSync(CLI).mode & 0o111) !== 0, "cli is executable");
});

test("skill/ is self-contained, zero-server, and extractor copies stay in sync", () => {
  const files = [
    "token-extractor-core.js",
    "playwright-runner.mjs",
    "formatters.mjs",
    "verify-runner.mjs",
  ];
  for (const file of files) {
    const rootFile = path.join(ROOT, "extractor", file);
    const skillFile = path.join(ROOT, "skill", "extractor", file);
    assert.ok(existsSync(rootFile), `extractor/${file} exists`);
    assert.ok(existsSync(skillFile), `skill/extractor/${file} exists`);
    assert.equal(
      readFileSync(rootFile, "utf8"),
      readFileSync(skillFile, "utf8"),
      `skill/extractor/${file} must match extractor/${file}`
    );
  }
  assert.ok(existsSync(path.join(ROOT, "skill", "SKILL.md")));
  assert.ok(existsSync(path.join(ROOT, "skill", "references", "nextjs-rules.md")));
  assert.ok(existsSync(path.join(ROOT, "skill", "references", "edit-constraints.md")));
  const skill = readFileSync(path.join(ROOT, "skill", "SKILL.md"), "utf8");
  assert.match(skill, /^---\nname: frontend-builder\ndescription: /);
  assert.match(skill, /0 → 1 build/i);
  assert.match(skill, /Zero-Drift Visual Edits/);
  assert.match(skill, /npx github:nathanprogsun\/frontend-builder create/);
  assert.match(skill, /npx github:nathanprogsun\/frontend-builder extract <url> \[outputDir\]/);
  assert.match(skill, /github\.com\/nathanprogsun\/frontend-builder\/releases/);
  assert.match(skill, /npx tsc --noEmit/);
  assert.match(skill, /extends\//);
  assert.match(skill, /@Quote/);
  assert.match(skill, /Copy Markdown/);
  assert.doesNotMatch(skill, /Phase 0/);
  assert.doesNotMatch(skill, /localhost:4747/i);
  assert.doesNotMatch(skill, LEGACY_RE);

  for (const ref of ["nextjs-rules.md", "edit-constraints.md"]) {
    const content = readFileSync(path.join(ROOT, "skill", "references", ref), "utf8");
    assert.doesNotMatch(content, LEGACY_DEV_RE);
    assert.doesNotMatch(content, LEGACY_RE);
    assert.doesNotMatch(content, /localhost:4747|4747/i);
  }
});

test("embedded Next.js template is pure, clean, and has no legacy overlay dependency or mount", () => {
  const templateDir = path.join(ROOT, "templates", "nextjs");
  assert.ok(existsSync(path.join(templateDir, "package.json")));
  assert.ok(!existsSync(path.join(templateDir, "node_modules")));
  assert.ok(!existsSync(path.join(templateDir, ".next")));
  assert.ok(
    !existsSync(path.join(templateDir, "components", LEGACY_DEV_FILE)),
    "legacy overlay component is removed"
  );
  const pkg = JSON.parse(readFileSync(path.join(templateDir, "package.json"), "utf8"));
  assert.ok(pkg.dependencies.next);
  assert.ok(pkg.dependencies["lucide-react"]);
  assert.ok(pkg.devDependencies.tailwindcss);
  assert.equal(pkg.devDependencies[LEGACY_BRAND], undefined);
  assert.equal(pkg.dependencies[LEGACY_BRAND], undefined);
  assert.doesNotMatch(JSON.stringify(pkg), LEGACY_RE);

  const globals = readFileSync(path.join(templateDir, "app", "globals.css"), "utf8");
  for (const variable of [
    "--background",
    "--foreground",
    "--card",
    "--primary",
    "--secondary",
    "--muted",
    "--accent",
    "--border",
    "--radius",
  ]) {
    assert.ok(globals.includes(`${variable}:`), `globals.css defines ${variable}`);
  }
  const layout = readFileSync(path.join(templateDir, "app", "layout.tsx"), "utf8");
  assert.match(layout, /next\/font\/google/);
  assert.doesNotMatch(layout, LEGACY_DEV_RE);
  assert.doesNotMatch(layout, new RegExp(`dev-${LEGACY_BRAND}`));
  assert.doesNotMatch(layout, /localhost:4747|4747/);
  assert.doesNotMatch(layout, LEGACY_RE);

  const uiDir = path.join(templateDir, "components", "ui");
  const uiFiles = readdirSync(uiDir);
  for (const name of [
    "button",
    "card",
    "input",
    "textarea",
    "badge",
    "avatar",
    "dialog",
    "dropdown-menu",
    "tabs",
    "table",
    "select",
    "separator",
    "sheet",
    "tooltip",
    "scroll-area",
  ]) {
    assert.ok(uiFiles.includes(`${name}.tsx`), `components/ui/${name}.tsx is included`);
  }

  // No text file anywhere in the template references the legacy brand or port 4747.
  const textFiles = [];
  function collect(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) collect(full);
      else if (/\.(ts|tsx|js|mjs|json|css|md|txt)$/.test(entry.name) || entry.name === "gitignore") {
        textFiles.push(full);
      }
    }
  }
  collect(templateDir);
  for (const file of textFiles) {
    const content = readFileSync(file, "utf8");
    const rel = path.relative(ROOT, file);
    assert.doesNotMatch(content, /4747/, `${rel} has no 4747 reference`);
    assert.doesNotMatch(content, LEGACY_RE, `${rel} has no legacy brand reference`);
  }

  assert.ok(existsSync(path.join(templateDir, "skills.sh.json")) === false);
  assert.ok(existsSync(path.join(ROOT, "skills.sh.json")), "skills.sh.json exists at repo root");
});

test("CLI help, setup guide, and error paths", () => {
  const help = runCli(["--help"]);
  for (const command of ["create", "setup", "install-skill", "extract", "doctor"]) {
    assert.ok(help.includes(command), `help lists ${command}`);
  }
  assert.match(help, /zero-server/i);
  assert.match(help, /read-only/);
  assert.doesNotMatch(help, /4747/);
  assert.doesNotMatch(help, LEGACY_RE);
  assert.doesNotMatch(help, /--url/);
  assert.throws(
    () => runCli(["nope"]),
    (error) => error.status === 1 && /Unknown command/.test(error.stderr)
  );

  // setup is a read-only guide: prints extension path + steps, touches no project files.
  const tmp = mkdtempSync(path.join(os.tmpdir(), "fb-setup-"));
  try {
    const pkgPath = path.join(tmp, "package.json");
    const pkgBefore = JSON.stringify(
      { name: "my-app", dependencies: { next: "16.5.3", react: "19.3.1" } },
      null,
      2
    ) + "\n";
    writeFileSync(pkgPath, pkgBefore, "utf8");
    mkdirSync(path.join(tmp, "app"), { recursive: true });
    const layoutPath = path.join(tmp, "app", "layout.tsx");
    const layoutBefore = "export default function RootLayout({ children }) {\n  return <html><body>{children}</body></html>;\n}\n";
    writeFileSync(layoutPath, layoutBefore, "utf8");

    const output = runCli(["setup", "--dir", tmp]);
    assert.ok(output.includes(path.join(ROOT, "extends")), "prints the bundled extends/ directory");
    assert.match(output, /chrome:\/\/extensions/);
    assert.match(output, /Load unpacked/);
    assert.match(output, /install-skill/);
    assert.match(output, /npx github:nathanprogsun\/frontend-builder install-skill/);
    assert.match(output, /npx skills add nathanprogsun\/frontend-builder/);
    assert.match(output, /github\.com\/nathanprogsun\/frontend-builder\/releases/);
    assert.match(output, /zero-server/i);
    assert.doesNotMatch(output, /4747/);
    assert.doesNotMatch(output, LEGACY_RE);

    assert.equal(readFileSync(pkgPath, "utf8"), pkgBefore, "setup never edits package.json");
    assert.equal(readFileSync(layoutPath, "utf8"), layoutBefore, "setup never edits app/layout.tsx");
    assert.ok(!existsSync(path.join(tmp, "components")), "setup creates no component files");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("create scaffolds a clean Next.js project with no overlay or legacy brand dependency", () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "fb-create-"));
  try {
    const target = path.join(tmp, "My Cool App");
    const output = runCli(["create", target, "--no-install"]);
    assert.match(output, /Created Next\.js project/);
    assert.match(output, /Next\.js App Router \+ TypeScript \+ Tailwind CSS \+ shadcn\/ui \+ Lucide/);
    assert.match(output, /chrome:\/\/extensions/);
    assert.doesNotMatch(output, /4747/);
    assert.doesNotMatch(output, LEGACY_RE);

    assert.ok(existsSync(path.join(target, "package.json")));
    assert.ok(existsSync(path.join(target, ".gitignore")));
    assert.ok(!existsSync(path.join(target, "gitignore")));
    assert.ok(!existsSync(path.join(target, "components", LEGACY_DEV_FILE)));
    assert.ok(!existsSync(path.join(target, "node_modules")));

    const pkg = JSON.parse(readFileSync(path.join(target, "package.json"), "utf8"));
    assert.equal(pkg.name, "my-cool-app");
    assert.equal(pkg.devDependencies[LEGACY_BRAND], undefined);
    assert.ok(pkg.dependencies.next);
    assert.ok(pkg.devDependencies.tailwindcss);

    const layout = readFileSync(path.join(target, "app", "layout.tsx"), "utf8");
    assert.doesNotMatch(layout, LEGACY_DEV_RE);
    assert.doesNotMatch(layout, LEGACY_RE);
    assert.doesNotMatch(layout, /4747/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("install-skill copies skill and extractor for project and global scope", () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "fb-test-"));
  try {
    const home = path.join(tmp, "home");
    const project = path.join(tmp, "project");
    runCli(["install-skill", "--host", "all", "--scope", "global", "--yes"], {
      env: { HOME: home },
    });
    const expectedGlobal = [
      path.join(home, ".claude", "skills", "frontend-builder", "SKILL.md"),
      path.join(home, ".agents", "skills", "frontend-builder", "SKILL.md"),
      path.join(home, ".cursor", "skills", "frontend-builder", "SKILL.md"),
      path.join(home, ".gemini", "config", "skills", "frontend-builder", "SKILL.md"),
    ];
    for (const file of expectedGlobal) assert.ok(existsSync(file), `installed ${file}`);
    assert.ok(
      existsSync(path.join(home, ".claude", "skills", "frontend-builder", "extractor", "token-extractor-core.js"))
    );

    runCli(["install-skill", "--host", "claude-code", "--scope", "project", "--dir", project, "--yes"], {
      env: { HOME: home },
    });
    assert.ok(existsSync(path.join(project, ".claude", "skills", "frontend-builder", "SKILL.md")));

    // Non-interactive aliases: --target=claude / --scope=project.
    const project2 = path.join(tmp, "project2");
    runCli(["install-skill", "--target=claude", "--scope=project", "--dir", project2, "--yes"], {
      env: { HOME: home },
    });
    assert.ok(existsSync(path.join(project2, ".claude", "skills", "frontend-builder", "SKILL.md")));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("doctor checks Node, project, skill, Chrome extension path, Chrome, optional Playwright — no legacy references/4747", () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "fb-doctor-"));
  try {
    const home = path.join(tmp, "home");
    const project = path.join(tmp, "project");
    mkdirSync(project, { recursive: true });
    writeFileSync(
      path.join(project, "package.json"),
      JSON.stringify({ name: "doctor-app", dependencies: { next: "16.5.3", react: "19.3.1" } }, null, 2),
      "utf8"
    );

    runCli(["install-skill", "--host", "claude-code", "--scope", "global", "--yes"], {
      env: { HOME: home },
    });

    const result = runCliResult(["doctor", "--dir", project], { env: { HOME: home } });
    const output = `${result.stdout}\n${result.stderr}`;
    assert.equal(result.status, 0, `doctor should pass required checks:\n${output}`);

    assert.match(output, /PASS\s+Node\.js/);
    assert.match(output, /PASS\s+Project — doctor-app \(Next\.js\)/);
    assert.match(output, /PASS\s+Host skill/);
    assert.match(output, /PASS\s+Chrome Extension/);
    assert.ok(output.includes(path.join(ROOT, "extends")), "doctor prints the extends/ directory path");
    assert.match(output, /manifest\.json|load unpacked/i);
    assert.match(output, /Google Chrome/);
    assert.match(output, /Playwright \(optional\)/);
    assert.doesNotMatch(output, /4747/);
    assert.doesNotMatch(output, LEGACY_RE);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("skill documentation covers host-specific browser constraints and CLI options", () => {
  const skill = readFileSync(path.join(ROOT, "skill", "SKILL.md"), "utf8");
  assert.match(skill, /Antigravity/);
  assert.match(skill, /page\.evaluate/);
  assert.match(skill, /npx github:nathanprogsun\/frontend-builder extract <url> \[outputDir\]/);
  const help = runCli(["--help"]);
  assert.match(help, /npx github:nathanprogsun\/frontend-builder/);
  assert.match(help, /--target/);
  assert.match(help, /outputDir/);
});

test("README documents the ultra-minimal zero-server workflow", () => {
  const readme = readFileSync(path.join(ROOT, "README.md"), "utf8");
  assert.match(readme, /zero-server/i);
  assert.match(readme, /zero-intrusion/i);
  assert.match(readme, /npx github:nathanprogsun\/frontend-builder install-skill/);
  assert.match(readme, /npx github:nathanprogsun\/frontend-builder setup/);
  assert.match(readme, /npm install -g github:nathanprogsun\/frontend-builder/);
  assert.match(readme, /npx skills add nathanprogsun\/frontend-builder/);
  assert.match(readme, /github\.com\/nathanprogsun\/frontend-builder\/releases/);
  assert.doesNotMatch(readme, /npx frontend-builder|npx skills add <owner>|npmjs\.com|npm publish/i);
  assert.match(readme, /chrome:\/\/extensions/);
  assert.match(readme, /Load unpacked/);
  assert.match(readme, /Copy Markdown/);
  assert.match(readme, /zero-drift/i);
  assert.match(readme, /@Quote/);
  assert.doesNotMatch(readme, /4747/);
  assert.doesNotMatch(readme, LEGACY_DEV_RE);
  assert.doesNotMatch(readme, LEGACY_RE);
});

test("distribution is GitHub-native with no npm registry or placeholder references", () => {
  const files = [
    "package.json",
    "README.md",
    "bin/cli.mjs",
    "skill/SKILL.md",
    "extends/README.md",
    "templates/nextjs/README.md",
  ];
  for (const rel of files) {
    const content = readFileSync(path.join(ROOT, rel), "utf8");
    assert.doesNotMatch(content, /npmjs\.com|npm publish|registry\.npmjs|<owner>\/frontend-builder/i, `${rel} has no npm registry publish references`);
  }
  const pkg = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8"));
  const help = runCli(["--help"]);
  assert.ok(help.includes(`v${pkg.version}`), `CLI help includes v${pkg.version}`);
  assert.match(help, /npx github:nathanprogsun\/frontend-builder/);
  assert.doesNotMatch(help, /npx frontend-builder|npmjs\.com|npm publish|<owner>/i);
});

test("do not ship node_modules or Playwright binaries", () => {
  const files = readFileSync(path.join(ROOT, "package.json"), "utf8");
  assert.ok(!/"playwright"/.test(files));
  assert.ok(!LEGACY_RE.test(files));
});

test("repository contains zero legacy brand references anywhere (excluding .git)", () => {
  const files = [];
  function collect(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === ".git" || entry.name === "node_modules") continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) collect(full);
      else if (entry.isFile()) files.push(full);
    }
  }
  collect(ROOT);
  assert.ok(files.length > 0, "found repository files to scan");
  for (const file of files) {
    const buf = readFileSync(file);
    if (buf.includes(0)) continue; // skip binary assets
    const rel = path.relative(ROOT, file);
    assert.doesNotMatch(
      buf.toString("utf8"),
      new RegExp(LEGACY_BRAND, "i"),
      `${rel} contains a legacy brand reference`
    );
  }
});

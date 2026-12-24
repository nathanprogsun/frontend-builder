import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";

const ROOT = path.resolve(import.meta.dirname, "..");

test("plugin manifest and 5 modular sub-skills exist and declare progressive names", () => {
  const plugin = JSON.parse(fs.readFileSync(path.join(ROOT, ".claude-plugin", "plugin.json"), "utf8"));
  assert.equal(plugin.name, "frontend-builder");
  assert.equal(plugin.skills, "./skills/");

  const marketplace = JSON.parse(
    fs.readFileSync(path.join(ROOT, ".claude-plugin", "marketplace.json"), "utf8")
  );
  assert.equal(marketplace.plugins[0].name, "frontend-builder");

  for (const sub of ["create", "extract", "build", "edit", "verify"]) {
    const md = fs.readFileSync(path.join(ROOT, "skills", sub, "SKILL.md"), "utf8");
    assert.match(md, new RegExp(`^---[\\s\\S]*name:\\s*${sub}\\b`), `skills/${sub}/SKILL.md has name: ${sub}`);
    assert.match(md, /description:/, `skills/${sub}/SKILL.md has description`);
  }
});

test("install-skill --yes installs canonical .agents/skills + symlinks for Claude Code & Cursor", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fb-v040-"));
  try {
    const home = path.join(tmp, "home");
    const project = path.join(tmp, "project");
    fs.mkdirSync(project, { recursive: true });

    const out = execFileSync(
      process.execPath,
      [path.join(ROOT, "bin/cli.mjs"), "install-skill", "--dir", project, "--yes"],
      { env: { ...process.env, HOME: home }, encoding: "utf8" }
    );
    assert.match(out, /canonical.*\.agents\/skills/);

    const canonical = path.join(project, ".agents", "skills", "frontend-builder");
    assert.ok(fs.existsSync(path.join(canonical, "SKILL.md")));
    assert.ok(fs.existsSync(path.join(canonical, ".claude-plugin", "plugin.json")));
    assert.ok(fs.existsSync(path.join(canonical, "skills", "extract", "SKILL.md")));
    assert.ok(fs.existsSync(path.join(canonical, "skills", "verify", "SKILL.md")));

    const claudeLink = path.join(project, ".claude", "skills", "frontend-builder");
    const cursorLink = path.join(project, ".cursor", "skills", "frontend-builder");
    assert.ok(fs.lstatSync(claudeLink).isSymbolicLink(), ".claude/skills/frontend-builder is a symlink");
    assert.ok(fs.lstatSync(cursorLink).isSymbolicLink(), ".cursor/skills/frontend-builder is a symlink");
    assert.equal(fs.realpathSync(claudeLink), fs.realpathSync(canonical));
    assert.equal(fs.realpathSync(cursorLink), fs.realpathSync(canonical));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

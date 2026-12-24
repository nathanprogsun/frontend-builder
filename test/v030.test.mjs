import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { encodePng, decodePng, comparePngBuffers } from "../extractor/png-diff.mjs";
import { evaluateAudit } from "../extractor/verify-runner.mjs";
import { generateShadcnThemeCss, generateDesignMd } from "../extractor/formatters.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");

function makeSolidPng(width, height, rgbaTuple, bottomPatchTuple = null) {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const isBottom = bottomPatchTuple && y >= Math.floor((height * 3) / 4);
    const [r, g, b, a] = isBottom ? bottomPatchTuple : rgbaTuple;
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
      data[i + 3] = a;
    }
  }
  return encodePng(width, height, data);
}

test("png-diff encodes, decodes, and identifies mismatched bands accurately", () => {
  const ref = makeSolidPng(40, 40, [250, 250, 250, 255]);
  const decoded = decodePng(ref);
  assert.equal(decoded.width, 40);
  assert.equal(decoded.height, 40);

  const same = comparePngBuffers(ref, ref);
  assert.equal(same.similarityPct, 100);
  assert.equal(same.mismatchPct, 0);

  // Modify the bottom 25% band
  const changed = makeSolidPng(40, 40, [250, 250, 250, 255], [0, 104, 214, 255]);
  const diff = comparePngBuffers(ref, changed);
  assert.equal(diff.mismatchPct, 25);
  assert.equal(diff.similarityPct, 75);
  assert.equal(diff.worstBand.band, "bottom");
  assert.equal(diff.worstBand.mismatchPct, 100);
  const diffDecoded = decodePng(diff.diffPng);
  assert.equal(diffDecoded.width, 40);
  assert.equal(diffDecoded.height, 40);
});

test("evaluateAudit reports Visual diff PASS, WARN, and FAIL thresholds", () => {
  const base = {
    url: "http://localhost:3000",
    httpStatus: 200,
    viewports: [],
    referenceTokens: null,
  };
  const passReport = evaluateAudit({
    ...base,
    visualDiffs: [{ name: "desktop", similarityPct: 92, mismatchPct: 8, worstBand: { band: "top", mismatchPct: 12 } }],
  });
  assert.equal(passReport.checks.find((c) => c.id === "visual-diff-desktop")?.status, "PASS");

  const warnReport = evaluateAudit({
    ...base,
    visualDiffs: [{ name: "desktop", similarityPct: 78, mismatchPct: 22, worstBand: { band: "bottom", mismatchPct: 40 } }],
  });
  assert.equal(warnReport.checks.find((c) => c.id === "visual-diff-desktop")?.status, "WARN");

  const failReport = evaluateAudit({
    ...base,
    visualDiffs: [{ name: "desktop", similarityPct: 50, mismatchPct: 50, worstBand: { band: "bottom", mismatchPct: 80 } }],
  });
  assert.equal(failReport.checks.find((c) => c.id === "visual-diff-desktop")?.status, "FAIL");
  assert.equal(failReport.passed, false);
});

test("generateShadcnThemeCss emits paired .dark block and generateDesignMd renders Dark Mode + Downloaded Assets", () => {
  const tokens = {
    meta: { title: "Demo", url: "https://example.com" },
    colors: {
      canvas: "#fafafa",
      surface: "#ffffff",
      textPrimary: "#171717",
      textMuted: "#666666",
      accent: "#0068d6",
      border: "#e5e5e5",
    },
    darkColors: {
      canvas: "#0a0a0a",
      surface: "#141414",
      textPrimary: "#ededed",
      textMuted: "#a1a1a1",
      accent: "#3291ff",
      border: "#262626",
    },
    assets: [
      { localPath: "assets/01-hero.webp", kind: "image", width: 800, height: 450, url: "https://example.com/hero.webp" },
    ],
  };

  const css = generateShadcnThemeCss(tokens);
  assert.match(css, /:root \{[\s\S]*--background: #fafafa;/);
  assert.match(css, /\.dark \{[\s\S]*--background: #0a0a0a;/);
  assert.match(css, /\.dark \{[\s\S]*--primary: #3291ff;/);

  const md = generateDesignMd(tokens);
  assert.match(md, /## Dark Mode Palette/);
  assert.match(md, /#0a0a0a/);
  assert.match(md, /## Downloaded Assets/);
  assert.match(md, /assets\/01-hero\.webp/);
});

test("skill/extractor mirrors extractor byte-for-byte including png-diff.mjs", () => {
  const files = fs.readdirSync(path.join(ROOT, "extractor"));
  assert.ok(files.includes("png-diff.mjs"));
  for (const file of files) {
    const src = fs.readFileSync(path.join(ROOT, "extractor", file));
    const copy = fs.readFileSync(path.join(ROOT, "skill/extractor", file));
    assert.ok(src.equals(copy), `skill/extractor/${file} matches extractor/${file}`);
  }
});

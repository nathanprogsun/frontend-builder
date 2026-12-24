import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const ROOT = path.resolve(import.meta.dirname, "..");

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}

test("probe-main.js filters framework internal Fiber names, extracts componentKey, and decodes Source Maps", async () => {
  const source = read("extends/probe-main.js");
  assert.match(source, /isInternalFrameworkName/, "filters internal router/boundary components");
  assert.match(source, /AppRouter/, "skips Next.js AppRouter wrapper");
  assert.match(source, /SegmentViewNode/, "skips Next.js SegmentViewNode wrapper");
  assert.match(source, /isLibraryFrame/, "skips node_modules/next/dist stack frames");
  assert.match(source, /lookupSourceMapPosition/, "includes VLQ source-map decoder");
  assert.match(source, /componentKey/, "extracts list key hint");

  // Run probe-main.js in a lightweight DOM/Event sandbox to verify behavior
  const listeners = new Map();
  const dispatched = [];
  const fakeElement = {
    nodeType: 1,
    tagName: "H1",
    parentElement: null,
    __reactFiber$test: {
      type: function HeroTitle() {},
      key: "hero-1",
      _debugStack: {
        stack: [
          "Error",
          "    at HeroTitle (http://localhost:3000/_next/static/chunks/app_page.js:1:10)"
        ].join("\n")
      },
      return: {
        type: function SegmentViewNode() {},
        return: {
          type: function AppRouter() {},
          return: {
            type: function LandingPage() {},
            return: null
          }
        }
      }
    }
  };

  const sandbox = {
    window: {
      addEventListener() {},
      __copyDomExtensionProbeInstalled: false
    },
    document: {
      addEventListener(type, fn) {
        listeners.set(type, fn);
      },
      dispatchEvent(ev) {
        dispatched.push(ev);
      },
      querySelector(sel) {
        return sel.includes("tok-1") ? fakeElement : null;
      }
    },
    location: { origin: "http://localhost:3000" },
    CustomEvent: class CustomEvent {
      constructor(type, init) {
        this.type = type;
        this.detail = init?.detail;
      }
    },
    AbortController,
    URL,
    fetch: async (url) => {
      if (String(url).endsWith("app_page.js.map")) {
        return {
          ok: true,
          // Line 1, col 10 -> sources[0] ("turbopack:///[project]/components/hero.tsx"), line 39 (0-based 38), col 4
          // VLQ: col 10 ('U'), srcIdx 0 ('A'), srcLine 38 ('sC'), srcCol 4 ('I') -> "UA+BI"
          // Actually encode (10 -> 20='U', 0 -> 0='A', 38 -> 76 -> 0x4C: low 12|32=44='s', high 2='C', 4 -> 8='I')
          json: async () => ({
            version: 3,
            sources: ["turbopack:///[project]/components/hero.tsx"],
            mappings: "UAsCI"
          })
        };
      }
      return { ok: false };
    },
    setTimeout,
    clearTimeout,
    console
  };
  sandbox.window.document = sandbox.document;
  vm.runInNewContext(source, sandbox);

  const handler = listeners.get("copydom-extension:probe-request");
  assert.ok(handler, "probe-request listener registered");
  await handler({ detail: JSON.stringify({ token: "tok-1", attr: "data-copydom-probe" }) });

  const respEvent = dispatched.find((e) => e.type === "copydom-extension:probe-response");
  assert.ok(respEvent, "probe-response dispatched");
  const payload = JSON.parse(respEvent.detail);
  assert.equal(payload.reactComponents, "<LandingPage> <HeroTitle>");
  assert.equal(payload.componentKey, "hero-1");
  assert.equal(payload.sourceFile, "components/hero.tsx:39:5");
});

test("content-ui.js maps Computed Styles to Tailwind v4 Hints and renders Key in Markdown", () => {
  const source = read("extends/content-ui.js");
  assert.match(source, /function suggestTailwindClasses\(/);
  assert.match(source, /Tailwind Hints:/);
  assert.match(source, /componentKey/);

  // Extract suggestTailwindClasses + helpers to test pure output
  const start = source.indexOf("function pxToTailwindScale(");
  const end = source.indexOf("function buildMarkdown(");
  assert.ok(start !== -1 && end > start, "helper functions found");
  const snippet = source.slice(start, end) + "\nreturn suggestTailwindClasses;";
  const suggest = new Function(snippet)();

  const hints = suggest({
    display: "flex",
    flexDirection: "column",
    gap: "16px",
    padding: "24px 16px",
    borderRadius: "12px",
    fontSize: "60px",
    fontWeight: "600",
    lineHeight: "60px"
  });
  assert.deepEqual(hints, [
    "flex",
    "flex-col",
    "gap-4",
    "py-6",
    "px-4",
    "rounded-xl",
    "text-6xl",
    "font-semibold",
    "leading-none"
  ]);
});

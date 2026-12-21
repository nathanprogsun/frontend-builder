#!/usr/bin/env node
/**
 * Frontend Builder — optional webhook auto-trigger example (Phase 3).
 *
 * Listens on http://localhost:4748/trigger and launches a coding agent when
 * CopyDom submits annotations from the browser.
 *
 * 1. Point CopyDom at this endpoint (keep the MCP endpoint too if desired):
 *
 *      <CopyDom
 *        endpoint="http://localhost:4747"
 *        webhookUrl="http://localhost:4748/trigger"
 *      />
 *
 * 2. Run this script (the agent CLI must be installed and authenticated):
 *
 *      node examples/webhook-trigger.mjs --agent claude --cwd ./my-app
 *      node examples/webhook-trigger.mjs --agent codex --cwd ./my-app
 *      node examples/webhook-trigger.mjs --agent antigravity --cwd ./my-app
 *
 *    Supported agents:
 *      claude       -> claude -p "<prompt>"
 *      codex        -> codex exec "<prompt>"
 *      antigravity  -> agent -p "<prompt>"
 *
 *    Options:
 *      --port <n>     listen port (default 4748 or PORT env)
 *      --cwd <dir>    working directory for the agent (default: current dir)
 *      --dry-run      print the agent command instead of executing it
 *      --prefix <s>   extra instructions prepended to the prompt
 *
 * CopyDom POSTs JSON shaped as:
 *   { event: "submit", timestamp, url, output, annotations }
 * (other events such as annotation edits may also arrive; they are ignored here).
 */

import http from "node:http";
import path from "node:path";
import { spawn } from "node:child_process";

const AGENT_COMMANDS = {
  claude: { command: "claude", buildArgs: (prompt) => ["-p", prompt] },
  codex: { command: "codex", buildArgs: (prompt) => ["exec", prompt] },
  antigravity: { command: "agent", buildArgs: (prompt) => ["-p", prompt] },
};

const AGENT_ALIASES = {
  claude: "claude",
  "claude-code": "claude",
  codex: "codex",
  antigravity: "antigravity",
  agent: "antigravity",
};

function parseArgs(argv) {
  const options = {
    agent: process.env.AGENT_CLI || "claude",
    port: Number(process.env.PORT) || 4748,
    cwd: process.cwd(),
    dryRun: false,
    prefix: "",
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--agent" || arg === "-a") options.agent = argv[++i];
    else if (arg === "--port" || arg === "-p") options.port = Number(argv[++i]) || options.port;
    else if (arg === "--cwd" || arg === "-c") options.cwd = argv[++i];
    else if (arg === "--prefix") options.prefix = argv[++i];
    else if (arg === "--dry-run") options.dryRun = true;
    else if (arg === "--help" || arg === "-h") options.help = true;
  }
  return options;
}

function buildPrompt(payload, prefix) {
  const lines = [];
  if (prefix) lines.push(prefix.trim(), "");
  lines.push(
    "New visual feedback was submitted from CopyDom. Use the frontend-builder skill (Phase 2) to process every pending annotation with minimal, zero-drift edits, then verify with `npx tsc --noEmit`."
  );
  if (payload.url) lines.push("", `Page: ${payload.url}`);
  if (typeof payload.output === "string" && payload.output.trim()) {
    lines.push("", "Structured feedback (markdown):", payload.output.trim());
  }
  if (Array.isArray(payload.annotations) && payload.annotations.length) {
    lines.push(
      "",
      "Annotations (JSON):",
      JSON.stringify(
        payload.annotations.map((annotation) => ({
          id: annotation.id,
          comment: annotation.comment,
          element: annotation.element,
          elementPath: annotation.elementPath || annotation.selector,
          source: annotation.source || annotation.sourceFile || annotation.componentPath,
          component: annotation.component || annotation.componentName,
          section: annotation.section,
        })),
        null,
        2
      )
    );
  }
  return lines.join("\n");
}

const options = parseArgs(process.argv.slice(2));

if (options.help) {
  console.log(
    [
      "Usage: node examples/webhook-trigger.mjs [--agent claude|codex|antigravity] [--cwd <dir>]",
      "                                       [--port 4748] [--dry-run] [--prefix <text>]",
      "",
      "Listens on http://localhost:<port>/trigger and invokes the selected coding agent",
      "when CopyDom sends a `submit` webhook event.",
    ].join("\n")
  );
  process.exit(0);
}

const agentKey = AGENT_ALIASES[String(options.agent).toLowerCase()];
if (!agentKey) {
  console.error(
    `Unknown agent "${options.agent}". Use one of: claude, codex, antigravity (or agent).`
  );
  process.exit(1);
}
const agentSpec = AGENT_COMMANDS[agentKey];
const targetDir = path.resolve(options.cwd);
let activeChild = null;
let pendingPayload = null;

function runAgent(payload) {
  const prompt = buildPrompt(payload, options.prefix);
  const args = agentSpec.buildArgs(prompt);
  const printable = `cd ${JSON.stringify(targetDir)} && ${agentSpec.command} ${args
    .map((arg) => JSON.stringify(arg.length > 120 ? arg.slice(0, 117) + "..." : arg))
    .join(" ")}`;

  if (options.dryRun) {
    console.log(`[dry-run] would run:\n${printable}`);
    return;
  }

  console.log(`[trigger] launching ${agentSpec.command} (${args.length} args)`);
  const child = spawn(agentSpec.command, args, {
    cwd: targetDir,
    stdio: "inherit",
    env: process.env,
  });
  activeChild = child;
  child.on("error", (error) => {
    console.error(`[trigger] failed to launch ${agentSpec.command}: ${error.message}`);
    activeChild = null;
    flushPending();
  });
  child.on("exit", (code, signal) => {
    console.log(`[trigger] ${agentSpec.command} finished (code=${code}${signal ? `, signal=${signal}` : ""})`);
    activeChild = null;
    flushPending();
  });
}

function flushPending() {
  if (activeChild || !pendingPayload) return;
  const next = pendingPayload;
  pendingPayload = null;
  runAgent(next);
}

function sendJson(res, statusCode, body) {
  const data = JSON.stringify(body);
  res.writeHead(statusCode, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(data),
  });
  res.end(data);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);

  if (req.method === "GET" && url.pathname === "/health") {
    sendJson(res, 200, {
      ok: true,
      agent: agentKey,
      cwd: targetDir,
      busy: Boolean(activeChild),
      queued: Boolean(pendingPayload),
    });
    return;
  }

  if (req.method !== "POST" || url.pathname !== "/trigger") {
    sendJson(res, 404, { ok: false, error: "POST /trigger or GET /health" });
    return;
  }

  const chunks = [];
  let received = 0;
  const MAX_BODY = 1024 * 1024;
  req.on("data", (chunk) => {
    received += chunk.length;
    if (received > MAX_BODY) {
      sendJson(res, 413, { ok: false, error: "payload too large" });
      req.destroy();
      return;
    }
    chunks.push(chunk);
  });
  req.on("end", () => {
    let payload;
    try {
      payload = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    } catch {
      sendJson(res, 400, { ok: false, error: "invalid JSON" });
      return;
    }

    if (payload.event !== "submit") {
      console.log(`[trigger] ignored event: ${payload.event || "(none)"}`);
      sendJson(res, 202, { ok: true, ignored: true });
      return;
    }

    console.log(
      `[trigger] submit received from ${payload.url || "(unknown page)"} — ${Array.isArray(payload.annotations) ? payload.annotations.length : 0} annotation(s)`
    );

    if (activeChild || pendingPayload) {
      pendingPayload = payload;
      console.log("[trigger] agent is busy; queued the latest submission");
      sendJson(res, 200, { ok: true, queued: true });
      return;
    }

    runAgent(payload);
    sendJson(res, 200, { ok: true, started: true });
  });
});

server.listen(options.port, "127.0.0.1", () => {
  console.log(`[trigger] listening on http://localhost:${options.port}/trigger`);
  console.log(`[trigger] agent: ${agentKey} (${agentSpec.command}) | cwd: ${targetDir}${options.dryRun ? " | DRY RUN" : ""}`);
  console.log(`[trigger] add webhookUrl="http://localhost:${options.port}/trigger" to <CopyDom />`);
});

process.on("SIGINT", () => {
  if (activeChild) activeChild.kill("SIGINT");
  server.close(() => process.exit(0));
});

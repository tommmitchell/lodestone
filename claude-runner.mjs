// Runs Claude through the Claude Code CLI (`claude -p`) so that every call is
// billed to the user's Claude subscription, never to an API key.
//
// Two kinds of run:
//   panel     — the in-app assistant. Claude Code gets LODESTONE's ACTIONS as
//               MCP tools (agent-bridge.mjs); each call is relayed to the
//               browser, executed against the live workspace, and the result
//               relayed back. No built-in tools except, optionally, web search
//               and fetch.
//   external  — the "Claude Code" assistant, launched rather than pasted. It
//               reads its briefing and writes one changeset file, which the
//               existing inbox collects.
//
// BILLING GUARANTEE. In print mode the CLI silently prefers an API key over the
// subscription login whenever one is in its environment. So the child
// environment is scrubbed of every credential and provider switch, and before
// each run `claude auth status` (with that same environment) must report a
// subscription login. If it does not, the run is refused — there is no
// fallback to API billing anywhere in LODESTONE.
import { spawn, execFile } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { randomBytes } from "node:crypto";
import os from "node:os";
import path from "node:path";

const SUBSCRIPTION_METHODS = new Set(["claude.ai", "oauth_token"]);
const SCRUB = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "MY_ANTHROPIC_KEY",
               "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY",
               "COMTRADE_API_KEY", "NLR_API_KEY", "OPENAI_API_KEY"];

function childEnv(extra = {}) {
  const env = { ...process.env };
  for (const k of SCRUB) delete env[k];
  // Claude Code may defer MCP tools behind a search tool when there are many;
  // the panel's tools must all be directly callable.
  env.ENABLE_TOOL_SEARCH = "false";
  return { ...env, ...extra };
}

function claudeBin() {
  if (process.env.CLAUDE_BIN) return process.env.CLAUDE_BIN;
  const local = path.join(os.homedir(), ".local", "bin", "claude");
  return existsSync(local) ? local : "claude";
}

/* ---------------- Subscription check ---------------- */
let authCache = null;   // {at, status}
export function subscriptionStatus({ fresh = false } = {}) {
  if (!fresh && authCache && Date.now() - authCache.at < 60_000) return Promise.resolve(authCache.status);
  return new Promise((resolve) => {
    execFile(claudeBin(), ["auth", "status"], { env: childEnv(), timeout: 20_000 }, (err, stdout) => {
      let status;
      try {
        const j = JSON.parse(stdout);
        const ok = !!j.loggedIn && SUBSCRIPTION_METHODS.has(j.authMethod);
        status = {
          ok, authMethod: j.authMethod || "none", subscriptionType: j.subscriptionType || null,
          reason: ok ? null
            : !j.loggedIn ? "The Claude Code CLI is not logged in. Run `claude` in a terminal and use /login with your Claude subscription."
            : `The Claude Code CLI is authenticated by ${j.authMethod}, which bills the API rather than your subscription. Run \`claude auth login\` with your Claude subscription (and remove any apiKeyHelper from ~/.claude/settings.json).`,
        };
      } catch {
        status = { ok: false, authMethod: "unknown", subscriptionType: null,
          reason: err && err.code === "ENOENT"
            ? "The Claude Code CLI (`claude`) was not found. Install Claude Code, or set CLAUDE_BIN to its path."
            : `Could not read \`claude auth status\`: ${(err && err.message) || "unexpected output"}` };
      }
      authCache = { at: Date.now(), status };
      resolve(status);
    });
  });
}

/* ---------------- Runs ---------------- */
const runs = new Map();
let seq = 0;

function newRun(kind) {
  const run = { id: `run-${Date.now().toString(36)}-${(++seq).toString(36)}`, kind,
                token: randomBytes(18).toString("hex"), events: [], waiters: new Set(),
                pending: new Map(), callSeq: 0, proc: null, finished: false, files: [] };
  runs.set(run.id, run);
  return run;
}
function push(run, ev) {
  run.events.push(ev);
  for (const w of run.waiters) w();
  run.waiters.clear();
}
function finish(run, ev) {
  if (run.finished) return;
  run.finished = true;
  for (const [, p] of run.pending) p.respond({ error: "The run ended before this tool call completed." });
  run.pending.clear();
  for (const f of run.files) { try { rmSync(f, { force: true }); } catch {} }
  push(run, { kind: "done", ...ev });
  setTimeout(() => runs.delete(run.id), 15 * 60_000).unref();
}

const short = (v) => (typeof v === "object" ? JSON.stringify(v) : String(v)).slice(0, 80);
function toolLogArgs(input) {
  return Object.entries(input || {}).filter(([k]) => ["query", "url", "file_path", "pattern", "path"].includes(k))
    .map(([k, v]) => `${k}=${short(v)}`).join(" ");
}

/* Parse the CLI's stream-json output. Panel tool calls (mcp__lodestone__*) are
   already reported by the bridge, so only Claude Code's own tools are logged
   from the stream. */
function attachStream(run, proc, ctx) {
  let buf = "", stderr = "", result = null, initSeen = false;
  proc.stdout.setEncoding("utf8");
  proc.stdout.on("data", (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      if (!line.trim()) continue;
      let ev; try { ev = JSON.parse(line); } catch { continue; }
      if (ev.type === "system" && ev.subtype === "init" && !initSeen) {
        initSeen = true;
        const bridge = (ev.mcp_servers || []).find((s) => s.name === "lodestone");
        if (run.kind === "panel" && bridge && bridge.status !== "connected") {
          push(run, { kind: "log", name: "lodestone tools", args: `MCP bridge ${bridge.status}`, bad: true });
        }
      } else if (ev.type === "assistant") {
        for (const b of (ev.message && ev.message.content) || []) {
          if (b.type === "tool_use" && !String(b.name).startsWith("mcp__lodestone__")) {
            push(run, { kind: "log", name: b.name, args: toolLogArgs(b.input) });
          }
        }
      } else if (ev.type === "result") {
        result = ev;
      }
    }
  });
  proc.stderr.setEncoding("utf8");
  proc.stderr.on("data", (c) => { stderr = (stderr + c).slice(-4000); });
  proc.on("error", (e) => finish(run, { ok: false, error: `Could not start Claude Code: ${e.message}` }));
  proc.on("close", async (code) => {
    if (run.finished) return;
    if (!result) {
      return finish(run, { ok: false, error: run.cancelled ? "Cancelled." :
        `Claude Code exited (code ${code}) without a result.${stderr ? " " + stderr.trim().split("\n").slice(-3).join(" ") : ""}` });
    }
    const usd = Number(result.total_cost_usd) || 0;
    await ctx.addSpend(usd);
    const model = Object.keys(result.modelUsage || {})[0] || ctx.model;
    const base = {
      sessionId: result.session_id || null, model, turns: result.num_turns,
      usage: result.usage ? { input_tokens: result.usage.input_tokens, output_tokens: result.usage.output_tokens,
                              cache_read_input_tokens: result.usage.cache_read_input_tokens,
                              cache_creation_input_tokens: result.usage.cache_creation_input_tokens } : null,
      cost: { request_usd: usd, today_usd: ctx.todaySpend(), daily_limit_usd: ctx.limit(), billing: "subscription" },
    };
    if (result.subtype === "success" && !result.is_error) {
      return finish(run, { ok: true, text: result.result || "", ...base });
    }
    const why = {
      error_max_turns: "max_turns",
      error_max_budget_usd: "max_budget",
    }[result.subtype] || "error";
    finish(run, { ok: false, stop: why, text: result.result || "",
                  error: why === "error" ? (result.result || `Claude Code reported ${result.subtype}.`) : null, ...base });
  });
}

function spawnClaude(run, args, prompt, cwd, ctx) {
  const proc = spawn(claudeBin(), args, { cwd, env: childEnv(), stdio: ["pipe", "pipe", "pipe"] });
  run.proc = proc;
  proc.stdin.on("error", () => {});
  proc.stdin.end(prompt);
  attachStream(run, proc, ctx);
}

/* Shared gate: subscription login, and the daily cap on API-equivalent usage. */
async function gate(ctx) {
  const auth = await subscriptionStatus();
  if (!auth.ok) return { status: 401, error: auth.reason };
  const remaining = ctx.limit() - ctx.todaySpend();
  if (remaining <= 0) return { status: 429, error:
    `Daily usage cap reached (≈$${ctx.todaySpend().toFixed(2)} API-equivalent of $${ctx.limit().toFixed(2)}). Raise it in Settings & data, or wait until tomorrow.` };
  return { remaining };
}

export async function startPanelRun(body, ctx) {
  const g = await gate(ctx);
  if (g.error) return g;
  const model = ctx.models.has(body.model) ? body.model : "claude-sonnet-5-5";
  const text = typeof body.text === "string" ? body.text : "";
  if (!text.trim()) return { status: 400, error: "No request text." };
  const tools = Array.isArray(body.tools) ? body.tools : [];
  const maxTurns = Math.max(1, Math.min(40, Number(body.maxTurns) || 12));

  const run = newRun("panel");
  const toolsFile = path.join(os.tmpdir(), `lodestone-tools-${run.id}.json`);
  writeFileSync(toolsFile, JSON.stringify(tools));
  run.files.push(toolsFile);
  const mcp = { mcpServers: { lodestone: { type: "stdio", command: process.execPath, args: [ctx.bridgePath],
    env: { LODESTONE_URL: ctx.baseUrl, LODESTONE_RUN: run.id, LODESTONE_TOKEN: run.token, LODESTONE_TOOLS_FILE: toolsFile } } } };

  const web = !!body.webTools;
  const system = ctx.systemPrompt(typeof body.task === "string" ? body.task : "", web);
  const args = ["-p", "--model", model, "--output-format", "stream-json", "--verbose",
    "--restricted", "--strict-mcp-config", "--mcp-config", JSON.stringify(mcp),
    "--tools", web ? "WebSearch,WebFetch" : "",
    "--allowedTools", ...(web ? ["mcp__lodestone", "WebSearch", "WebFetch"] : ["mcp__lodestone"]),
    "--permission-mode", "dontAsk",
    "--system-prompt", system,
    "--max-turns", String(maxTurns),
    "--max-budget-usd", g.remaining.toFixed(2)];
  if (typeof body.sessionId === "string" && /^[0-9a-f-]{36}$/i.test(body.sessionId)) args.push("--resume", body.sessionId);

  // A dedicated, empty working directory: no project instructions to load, and
  // a stable place for the session files that --resume reads back.
  mkdirSync(ctx.agentHome, { recursive: true });
  spawnClaude(run, args, text, ctx.agentHome, { ...ctx, model });
  return { run: run.id, token: run.token };
}

export async function startExternalRun(body, ctx) {
  const g = await gate(ctx);
  if (g.error) return g;
  const model = ctx.models.has(body.model) ? body.model : "claude-opus-5-5";
  const requestId = String(body.requestId || "");
  const briefingFile = path.basename(String(body.briefingFile || ""));
  if (!/^req-[a-z0-9]+$/.test(requestId)) return { status: 400, error: "Bad request id." };
  if (!briefingFile.endsWith(".md") || !existsSync(path.join(ctx.briefingDir, briefingFile))) {
    return { status: 400, error: "Briefing file not found." };
  }
  const target = path.join(ctx.changesetDir, `${requestId}.json`);
  const run = newRun("external");
  // --restricted confines the file tools to the working directories, so the
  // agent can read briefings and write into changesets/ and nothing else — in
  // particular not lodestone/.env. Writing is allowed for exactly one file.
  // File-write permission rules are spelled Edit(...), with "//" marking an
  // absolute path — a Write(...) rule never matches (verified with the CLI).
  const args = ["-p", "--model", model, "--output-format", "stream-json", "--verbose",
    "--restricted", "--strict-mcp-config",
    "--add-dir", ctx.changesetDir,
    "--tools", "Read,Glob,Grep,Write,WebSearch,WebFetch",
    "--allowedTools", "Read", "Glob", "Grep", "WebSearch", "WebFetch", `Edit(/${target})`,
    "--permission-mode", "dontAsk",
    "--max-turns", "80",
    "--max-budget-usd", g.remaining.toFixed(2),
    "--no-session-persistence"];
  const prompt = `Read the briefing at ${path.join(ctx.briefingDir, briefingFile)} and follow the request made there. ` +
    `Write your changeset to exactly ${target}.`;
  spawnClaude(run, args, prompt, ctx.briefingDir, { ...ctx, model });
  return { run: run.id, token: run.token };
}

/* ---------------- HTTP: event polling, tool relay, cancel ---------------- */
function authed(run, token) { return run && typeof token === "string" && token === run.token; }

export function pollEvents(runId, token, after) {
  const run = runs.get(runId);
  if (!authed(run, token)) return Promise.resolve({ status: 404, json: { error: "Unknown run." } });
  const from = Math.max(0, Number(after) || 0);
  const ready = () => ({ status: 200, json: { events: run.events.slice(from), next: run.events.length } });
  if (run.events.length > from) return Promise.resolve(ready());
  return new Promise((resolve) => {
    const t = setTimeout(() => { run.waiters.delete(w); resolve(ready()); }, 25_000);
    const w = () => { clearTimeout(t); resolve(ready()); };
    run.waiters.add(w);
  });
}

/* From the bridge: hold the request until the browser has executed the call. */
export function relayToolCall(body, token) {
  const run = runs.get(body && body.run);
  if (!authed(run, token)) return Promise.resolve({ status: 403, json: { error: "Unknown run or bad token." } });
  if (run.finished) return Promise.resolve({ status: 200, json: { result: { error: "The run has ended." } } });
  const callId = ++run.callSeq;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      run.pending.delete(callId);
      resolve({ status: 200, json: { result: { error: "The browser did not execute this tool call within 10 minutes. Is the LODESTONE tab still open?" } } });
    }, 10 * 60_000);
    run.pending.set(callId, { respond: (result) => { clearTimeout(timer); resolve({ status: 200, json: { result } }); } });
    push(run, { kind: "call", callId, name: String(body.name || ""), input: body.input || {} });
  });
}

/* From the browser: the result of an executed call. */
export function deliverToolResult(body) {
  const run = runs.get(body && body.run);
  if (!authed(run, body && body.token)) return { status: 404, json: { error: "Unknown run." } };
  const p = run.pending.get(Number(body.callId));
  if (!p) return { status: 409, json: { error: "No such pending call." } };
  run.pending.delete(Number(body.callId));
  p.respond(body.result ?? null);
  return { status: 200, json: { ok: true } };
}

export function cancelRun(body) {
  const run = runs.get(body && body.run);
  if (!authed(run, body && body.token)) return { status: 404, json: { error: "Unknown run." } };
  run.cancelled = true;
  if (run.proc && !run.finished) run.proc.kill("SIGTERM");
  return { status: 200, json: { ok: true } };
}

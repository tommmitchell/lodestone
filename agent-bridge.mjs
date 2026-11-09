// LODESTONE tool bridge — a minimal MCP server (stdio, JSON-RPC 2.0) that
// Claude Code launches for an in-app assistant turn.
//
// The workspace lives in the browser's localStorage, so the ACTIONS registry
// can only execute there. This process exposes those actions to Claude Code as
// MCP tools and relays each call to the LODESTONE server, which holds it until
// the browser has executed it and posted the result back. Parity is preserved:
// the assistant still acts only through the registry the interface uses.
//
// Contract (environment, set by claude-runner.mjs):
//   LODESTONE_URL         base URL of the LODESTONE server (loopback)
//   LODESTONE_RUN         run id this bridge serves
//   LODESTONE_TOKEN       per-run secret; the server refuses calls without it
//   LODESTONE_TOOLS_FILE  JSON array of {name, description, input_schema}
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";

const BASE = process.env.LODESTONE_URL;
const RUN = process.env.LODESTONE_RUN;
const TOKEN = process.env.LODESTONE_TOKEN;
let TOOLS = [];
try { TOOLS = JSON.parse(readFileSync(process.env.LODESTONE_TOOLS_FILE, "utf8")); } catch {}

const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\n");
const reply = (id, result) => send({ jsonrpc: "2.0", id, result });
const fail = (id, code, message) => send({ jsonrpc: "2.0", id, error: { code, message } });

async function callTool(id, name, input) {
  if (!TOOLS.some((t) => t.name === name)) return fail(id, -32602, `Unknown tool: ${name}`);
  let out;
  try {
    const r = await fetch(`${BASE}/api/agent/toolcall`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-lodestone-token": TOKEN },
      body: JSON.stringify({ run: RUN, name, input: input || {} }),
    });
    const d = await r.json();
    out = r.ok ? d.result : { error: d.error || `LODESTONE server returned HTTP ${r.status}` };
  } catch (e) {
    out = { error: `Could not reach the LODESTONE server: ${e.message}` };
  }
  reply(id, {
    content: [{ type: "text", text: JSON.stringify(out ?? null).slice(0, 60000) }],
    ...(out && out.error ? { isError: true } : {}),
  });
}

createInterface({ input: process.stdin }).on("line", (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  const { id, method, params } = msg;
  if (id === undefined) return;                     // notifications need no answer
  switch (method) {
    case "initialize":
      return reply(id, {
        protocolVersion: params?.protocolVersion || "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "lodestone", version: "1.0.0" },
      });
    case "ping":
      return reply(id, {});
    case "tools/list":
      return reply(id, {
        tools: TOOLS.map((t) => ({ name: t.name, description: t.description, inputSchema: t.input_schema })),
      });
    case "tools/call":
      return void callTool(id, params?.name, params?.arguments);
    default:
      return fail(id, -32601, `Method not found: ${method}`);
  }
});

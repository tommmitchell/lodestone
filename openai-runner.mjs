// GPT-6 models through the OpenAI Responses API — PAID API, billed per token
// to the OPENAI_API_KEY account. Kept apart from the Claude route on purpose:
// its own ledger (.spend-api.json) and its own daily cap, because this is real
// money while the Claude figure is only a subscription-usage estimate.
//
// Same shape as the original Claude loop: one model call per round-trip, and
// the browser owns the tools (the workspace lives in its localStorage). The
// conversation is chained server-side at OpenAI with previous_response_id.
import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";

/* Standard tier, USD per million tokens, short context (≤272K input).
   Source: developers.openai.com/api/docs/pricing, checked 2026-10-14. */
export const OPENAI_PRICES = {
  "gpt-6-astra": { input: 10, cached: 1, output: 50 },
  "gpt-6-sol":   { input: 2,  cached: 0.2, output: 10 },
};

export function createOpenAIRunner({ ledgerPath, getLimit }) {
  let ledger = {};
  try { ledger = JSON.parse(readFileSync(ledgerPath, "utf8")); } catch {}
  const todayKey = () => new Date().toISOString().slice(0, 10);
  const todaySpend = () => ledger[todayKey()] ?? 0;
  async function addSpend(usd) {
    ledger[todayKey()] = todaySpend() + usd;
    try { await writeFile(ledgerPath, JSON.stringify(ledger, null, 1)); } catch (e) { console.error("API ledger write failed:", e.message); }
  }
  function cost(model, u) {
    const p = OPENAI_PRICES[model];
    const cached = (u && u.input_tokens_details && u.input_tokens_details.cached_tokens) || 0;
    const fresh = Math.max(0, ((u && u.input_tokens) || 0) - cached);
    return (fresh * p.input + cached * p.cached + ((u && u.output_tokens) || 0) * p.output) / 1e6;
  }

  async function turn(body, systemPrompt) {
    const key = process.env.OPENAI_API_KEY;
    if (!key) return { status: 401, json: { error: "OPENAI_API_KEY is not set in the environment `npm start` runs from (or lodestone/.env), so the GPT models cannot run." } };
    const model = String(body.model || "");
    if (!OPENAI_PRICES[model]) return { status: 400, json: { error: `Unknown OpenAI model "${model}".` } };
    if (todaySpend() >= getLimit()) {
      return { status: 429, json: { error: `Daily paid-API cap reached ($${todaySpend().toFixed(2)} of $${getLimit().toFixed(2)}). Raise it in Settings & data, or wait until tomorrow.` } };
    }
    const input = Array.isArray(body.input) ? body.input : [];
    if (!input.length) return { status: 400, json: { error: "input is required." } };
    const tools = (Array.isArray(body.tools) ? body.tools : []).map((t) => ({
      // strict:false — the registry's schemas have optional fields, which
      // strict mode would force into `required`.
      type: "function", name: t.name, description: t.description, parameters: t.input_schema, strict: false,
    }));
    if (body.webTools) tools.push({ type: "web_search" });

    const req = {
      model, input, tools,
      // Not carried across previous_response_id, so sent on every call.
      instructions: systemPrompt(typeof body.task === "string" ? body.task : "", !!body.webTools),
      max_output_tokens: 8000,
      ...(typeof body.previousResponseId === "string" && body.previousResponseId ? { previous_response_id: body.previousResponseId } : {}),
    };
    let r, d;
    try {
      r = await fetch("https://api.openai.com/v1/responses", {
        method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
        body: JSON.stringify(req),
      });
      d = await r.json();
    } catch (e) {
      return { status: 502, json: { error: `Could not reach the OpenAI API: ${e.message}` } };
    }
    if (!r.ok || d.error) {
      const msg = (d && d.error && d.error.message) || `HTTP ${r.status}`;
      console.error(`[openai] ${model}: ${msg}`);
      return { status: r.ok ? 500 : r.status, json: { error: `OpenAI API error: ${msg}` } };
    }
    const usd = cost(model, d.usage);
    await addSpend(usd);
    return { status: 200, json: {
      id: d.id, model: d.model || model, status: d.status, output: d.output || [],
      incomplete: d.incomplete_details || null,
      usage: d.usage ? { input_tokens: d.usage.input_tokens, output_tokens: d.usage.output_tokens,
                         cache_read_input_tokens: (d.usage.input_tokens_details || {}).cached_tokens || 0 } : null,
      cost: { request_usd: usd, today_usd: todaySpend(), daily_limit_usd: getLimit(), billing: "api" },
    } };
  }

  return { turn, todaySpend, available: () => !!process.env.OPENAI_API_KEY };
}

# LODESTONE — local deployment with agentic assistant

The LODESTONE evidence workbench plus the **live LLM assistant** the
published-artifact version cannot run. The assistant is agentic: it operates the
workbench through the same action layer the interface uses, so it can read every
card, source, run and audit, and can run any model you can run.

## Run it

```sh
cd lodestone
npm install                     # first time only
cp .env.example .env            # optional: data-connector keys, usage cap
npm start                       # → http://localhost:8787 (loopback only)
```

The assistant runs through the **Claude Code CLI on your Claude subscription**
— install Claude Code and log in with `/login` using your Pro/Max account. No
Anthropic API key is used anywhere. Without a subscription login the UI still
works fully; the assistant panel says why it cannot run.

### Configuration (.env)

| Variable | Required | Default | Meaning |
|---|---|---|---|
| `LODESTONE_DAILY_LIMIT_USD` | no | `2` | Daily cap on assistant usage, as Claude Code's API-equivalent estimate (USD). Runs are refused at the cap. |
| `OPENAI_API_KEY` | no | — | Enables GPT-6-Astra and GPT-6-Sol (paid API, billed per token to the OpenAI account) |
| `LODESTONE_API_DAILY_LIMIT_USD` | no | `5` | Daily cap on paid-API (OpenAI) spend, in real USD |
| `CLAUDE_BIN` | no | `claude` on PATH, else `~/.local/bin/claude` | Path to the Claude Code CLI |
| `COMTRADE_API_KEY` | no | — | UN Comtrade subscription key (free tier). Enables the Comtrade model runner. |
| `NLR_API_KEY` | no | — | National Laboratory of the Rockies API key (free, developer.nlr.gov/signup). Enables the Battery Policies and Incentives runner. |
| `PORT` | no | `8787` | Server port |

A real environment variable takes precedence over `.env`. `.env` and the
usage ledger (`.spend.json`) are gitignored.

### Billing: your Claude subscription, never the API

Every Anthropic model — Opus 5.5, Sonnet 5.5, Haiku 5.5, Fable 5.1 —
runs as a `claude -p` process (`claude-runner.mjs`), so usage counts against
your Claude subscription's limits. In print mode the CLI silently prefers an
API key whenever one is in its environment, so LODESTONE:

* strips `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_BASE_URL` and
  the Bedrock/Vertex/Foundry switches from every child process, and
* checks `claude auth status` before each run, refusing unless it reports a
  subscription login (`claude.ai`). There is no fallback to API billing.

Each reply shows Claude Code's **API-equivalent estimate** for the turn and the
day's running total. That is a usage gauge, not a charge; the daily cap bounds
it so a runaway task cannot exhaust your plan's limits.

### GPT-6-Astra and GPT-6-Sol: paid API

The two GPT models are the exception, and the menu says so ("· paid API").
They call the OpenAI Responses API (`openai-runner.mjs`) with
`OPENAI_API_KEY` from the environment or `.env`, and **are billed per token to
that OpenAI account**: Astra $10 / $50 and Sol $2 / $10 per million input /
output tokens (OpenAI's standard tier, checked 2026-10-14). That is real money,
so it has its own ledger (`.spend-api.json`) and its own daily cap (default
$5, `LODESTONE_API_DAILY_LIMIT_USD` or Settings & data), separate from the
subscription cap — neither can consume the other's allowance.

The subscription terms cover your own use of Claude Code. The server binds to
`127.0.0.1` only — do not expose it to other people.

## Sharing a workspace

A workspace travels as one JSON file. Anyone with LODESTONE installed can open
it, including on a fresh install with nothing in it yet.

**To send one:** open the workspace, go to **Settings & data → Data** and click
**Export workspace (.json)**. The download is named after the workspace and
the time of export, e.g.
`lodestone-battery-recycling-research-funding-fy2028-2026-12-06-181502.json`.
Send that file to the other person.

**To open one:** install LODESTONE (see *Run it* above), go to **Settings &
data → Data**, click **Import workspace or changeset (.json)** and pick the
file. It arrives as a **new** workspace next to the ones already there, so
nothing is overwritten. On a fresh install the only other workspace is the
empty "New LODESTONE workspace" created at first launch, which can be deleted.

What the file carries: the decision question and criteria, cards, sources,
lists, recorded model runs, the journal, the model registry, the actors, and
the sender's assistant settings (which the recipient may want to change in
Settings & data).

What it does not carry:

- **Other workspaces.** Export covers the open workspace only.
- **Third-party model files** (EverBatt, BLAST-Lite, …). Recorded runs are
  visible, but re-running those models needs the recipient's own copies — see
  `models/README.md`.
- **Keys and logs.** `.env`, conversation logs, briefings and backups stay on
  the sender's machine. The recipient needs their own Claude login for the
  assistant.

The file contains the full evidence, which this repository deliberately keeps
off GitHub, so send it only to people meant to see the analysis.

To give every new workspace on your own machine a starting evidence set
instead, copy `public/seed.example.js` to `public/seed.js` and edit it.

### Starting again from empty

Workspaces are stored by the browser, not in this folder, so deleting and
re-cloning the repository does **not** give you an empty LODESTONE — the old
workspaces are still there when you open it. To clear them in Chrome:

1. Export any workspace you want to keep (see above). The next steps delete
   every workspace in this browser, permanently.
2. Open LODESTONE (`http://localhost:8787`) and press **Option-Command-I**
   (or right-click the page and choose **Inspect**) to open DevTools.
3. Click the **Application** tab. If it is not visible, click **»** at the end
   of the tab row and pick it from the list.
4. In the left sidebar, under **Storage**, expand **Local storage**.
5. Right-click `http://localhost:8787` and choose **Clear**.
6. Reload the page. LODESTONE starts with one empty workspace.

It must be **Local storage**: LODESTONE keeps nothing in *Session storage*, so
clearing that entry changes nothing.

Two ways to get an empty LODESTONE without deleting anything: open it in an
Incognito window (storage starts empty and is discarded when the window
closes), or start it on another port with `PORT=8788 npm start` (each port has
its own store).

## How the assistant works

The assistant rail is persistent on the right of **every** view, collapsible.
Each card carries an **⚡ Ask** button that hands that card over as context, so
"justify this" needs no ID typed.

- **The browser owns the tools.** Workspace state lives in browser
  `localStorage`, so the actions can only execute there. Each turn is one
  `claude -p` run whose only tools are LODESTONE's actions, served by a small
  MCP bridge (`agent-bridge.mjs`): each call is relayed to the browser,
  executed through the same registry the interface uses, and the result relayed
  back. Claude Code's own tools are off, except WebSearch/WebFetch when web
  access is on. The conversation continues across turns by resuming the
  Claude Code session.
- **Claude Code · Opus 5.5** is the external-changeset route without the
  pasting: LODESTONE writes the briefing, launches Claude Code on it, and
  collects the changeset. It can read briefings and write exactly one file —
  its own changeset — and nothing else in the project (not `.env`).
- **The assistant sees live state**, not a snapshot — it reads through tools, so
  edits you make mid-conversation are visible to it.
- **An activity log renders each action as it executes** (`→ run_model
  modelId=m9 · 3 rows`). You watch it work with the visibility you would have
  watching a colleague drive the interface.
- **Citations are validated**: `[F-1]` and `(s5)` become live links only if the
  ID resolves; an invented ID renders as a visible broken reference, so citation
  hallucination is structurally visible rather than plausible-looking.
- The stable system prompt and tool schemas are cached
  by Claude Code; the meter under each reply shows tokens and the
  API-equivalent estimate against the daily cap.

### What it can do today (P1)

Thirteen actions: workspace, cards (list and full detail), justifications with
inverse trace, sources, models with live runnability, runs, six deterministic
audits, the actor registry, and **model execution**. Try:

* *"search for conflicts with F-14"*
* *"run the USGS model with year set to 2026"*
* *"which criteria have no supporting cards?"*

**It cannot yet write.** Creating cards, links and citations arrives in P2
behind changesets with in-situ review.

### Actors — every edit is credited

`db.actors` is a first-class registry of humans and LLMs; an LLM actor is a
*named configuration* (a role plus a model), not a bare model string, which is
how several coexist. Entities carry `createdBy`/`updatedBy`, and assistant model
runs record which actor ran them. Pick who you are editing as, and which LLM
actor the panel drives, in **Settings & data**.

*Attribution, not identity:* the prototype has no authentication, so the human
actor is declared and taken on trust. The registry is the hook real identity
would attach to.

## Notes

- Workspace data lives in the **browser's localStorage** (per origin — the
  localhost app and the published artifact have separate stores, as do
  different ports and browser profiles; move data between them as described in
  *Sharing a workspace*). Deleting the repository folder does not delete it.
- Refusals (`stop_reason: "refusal"`) are surfaced as a plain message, not an
  error.
- Rough usage: a short Q&A turn measured ≈$0.04–0.07 API-equivalent (Sonnet 5
  / Opus 5.5 at the time of measurement), drawn from your subscription's limits rather than billed.
- `PORT=xxxx npm start` to change the port.

## Which models LODESTONE can actually run

Of the 13 registered models, only those with a callable, documented interface
can be executed by the app. The **Models & runs** view shows one card per model
with an honest badge:

**10 of the 13 registered models are runnable in-app.**

| Badge | Meaning | Models |
|---|---|---|
| ▶ **LODESTONE can run this** | One click, no credential | IEA Critical Minerals (m7), IEA Global EV (m8), USGS Mineral Commodity Summaries (m9), USAspending (m10), FAST-41 Permitting Dashboard (m12) |
| ▶ **Runs, with local setup** | Runnable once a prerequisite is in place | IRA Mineral Price Simulator (m1, needs Chrome), EverBatt (m2, needs your workbook + Excel), BLAST-Lite (m5, needs the venv), UN Comtrade (m11, needs `COMTRADE_API_KEY`), Battery Policies & Incentives (m13, needs `NLR_API_KEY`) |
| **Manual capture** | No callable interface. You run it; LODESTONE records parameters, outputs and provenance | BatPaC (m3) and GREET (m6) — both gated behind an email request or registration form; LIBRA (m4) — a public online interface exists but is not linked from any published page |

Capability is verified empirically rather than assumed, and the app probes
`/api/capabilities` at start-up so a badge reflects what is actually available
on *this* machine. Some findings were surprising: the IEA data explorers call a
completely open JSON API (`api.iea.org`) — the sign-in prompts on iea.org govern
report PDFs, not the data; the FAST-41 dashboard publishes a Socrata endpoint
linked only as the word "HERE"; and USGS has no query API at all, so the runner
discovers the newest annual ScienceBase data release, downloads its commodity
CSV once per session and queries it in memory.

### Empty results are explained, never left bare

Several of these APIs answer a bad request with `HTTP 200` and an empty array,
which reads exactly like a real "no data" answer. Each runner therefore
diagnoses its own empty results:

* **Comtrade** — HS 854810 was abolished in the HS2022 revision (battery scrap
  moved to heading 8549), so a pre-2022 code silently returns nothing for a
  recent year. The runner says so, and flags that the chemistry-sorted lines
  854913/854914 are barely populated.
* **IEA** — distinguishes a value that is not in the vocabulary at all (naming
  the term and listing valid values) from a set of individually valid values
  whose *combination* is simply not published. Telling an analyst to check their
  spelling when nothing is misspelled sends them hunting for a mistake that
  isn't there.
* **USGS** — offers a near-match for a misspelled commodity, and otherwise
  reports which filter did the excluding. Its `Value` column carries survey
  codes (`W` withheld, `NA`, `E` estimated, `-` zero) which are passed through
  verbatim with a legend: a withheld figure is **not** a zero and must never be
  summed as one.
* **Battery Policies (m13)** — the exception that proves the rule. This API
  validates every parameter and answers an invalid one with `HTTP 422` naming
  the permitted values, so the runner passes that text straight through rather
  than reporting a bare status code.

Runs executed in-app are recorded with `runner: "LODESTONE (automatic)"`, the
exact endpoint, and the elapsed time, then can be promoted to library sources
and cited from cards like any other evidence.

**In the published artifact these badges read "Runs only in the local
deployment"** — the page probes `/api/capabilities` at start-up and reports what
is actually available rather than what is theoretically possible.

## Running web models and spreadsheets (general adapters)

Three generic adapters let LODESTONE drive models it has no bespoke code for.
**Adding a model is a data change, not a code change:** add an entry to
`model-bindings.mjs` describing where its inputs and outputs are. The run form
in the UI is generated from that binding, so no client change is needed either.

### `adapter: "browser"` — any interactive web app
Drives the page in headless **system Chrome** (via `puppeteer-core`, so there is
no 300 MB browser download). Sets inputs through `Shiny.setInputValue` or plain
DOM events, waits until the outputs stop changing, and captures them.

```js
m1: {
  adapter: "browser", url: "https://…", framework: "shiny",
  inputs:  { mineralCreditPct: { id: "CM_slider", kind: "number" } },
  outputs: [{ id: "comparePlot_LFP", label: "LFP cost & incentives", type: "image" }],
}
```

Two things learned from the IRA simulator and baked into the adapter: Shiny
keeps **hidden-tab outputs permanently marked `recalculating`**, so the settle
check is scoped to the outputs the binding requests rather than the whole page
(a global check waits out the timeout every time); and `setInputValue` updates
the server but **not** the visible widget, so the recorded parameter set — not
the DOM — is the authoritative record of what was run.

### `adapter: "xlsx"` — any workbook
Writes inputs, recalculates, reads outputs.

* **With Microsoft Excel (macOS):** driven via AppleScript, so formulas and
  macros behave exactly as the model author intended. Every written cell is
  **read back and compared**; if a write did not land, the run is **refused**
  rather than returning numbers that would be labelled exact but be wrong.
  First use raises a macOS automation-permission prompt.
* **Without Excel:** SheetJS reads cached values only, and changing an input is
  refused rather than silently returning a stale number.

Registration-walled workbooks (EverBatt, BatPaC) are not redistributable — save
your copy under `models/` and correct the cell references in the binding.

### Provenance: `extraction`
Every run records how trustworthy its numbers are, and the UI shows a matching
banner:

| `extraction` | Meaning |
|---|---|
| `exact`    | Recalculated by the model's own engine — citable as model output |
| `cached`   | Read from a workbook without recalculation |
| `artifact` | **Charts only.** The tool has no data export, so any figure read off the plot is an *estimate* — record it at *probable* confidence at best, never *established* |

That last row is why the LLM is deliberately kept out of the execution path:
The LLM translates a question into parameters and interprets the resulting
chart, but it never "runs" the model, because a language model asked to run a
simulator will produce fluent, plausible, fabricated numbers.

## Design principles

LODESTONE is built on seven principles. They are numbered because the
specifications refer to them by number.

1. **Every claim carries its provenance.** A card without a source is visibly
   marked unverified. The assistant cites card and source IDs inline, and each
   citation is validated against the workspace, so an invented reference shows
   as broken rather than looking plausible.
2. **Human in the loop for anything durable.** The assistant proposes; only a
   user accepts. Accepted cards are marked as assistant-proposed and stay
   distinguishable afterwards.
3. **Models are evidence too.** A run is captured with its parameters, outputs,
   endpoint, elapsed time and runner, and can be promoted to a library source
   and cited like any document.
4. **Freshness is first-class.** Sources carry freshness notes, and the USGS
   connector always resolves the newest annual release rather than a pinned
   one. Automated re-checking of monitored URLs is not built.
5. **Divergence is content, not noise.** Conflicting cards are linked
   `conflicts-with`, and both display the conflict until a user resolves it.
6. **Refuse rather than mislead.** Where the system cannot produce a
   trustworthy number it says so instead of producing a plausible one: a
   spreadsheet write that does not land aborts the run, an empty API result
   explains why it is empty, and withheld statistical values are never coerced
   to zero.
7. **Interface parity.** Described below.

### Principle 7 — interface parity

> The assistant can **see** anything the user can see through the interface, and
> **do** anything the user can do through it.

Capability comes from one **ACTIONS registry** from which both the interface
handlers and the assistant's tool schemas are generated, so the two cannot drift
apart — parity is structural, not aspirational. A capability withheld from the
assistant is a documented exception, not an accident of plumbing.

Parity appears to collide with the human-in-the-loop principle. The
reconciliation: **parity governs capability; principle 2 governs commitment.**
The assistant executes real actions through real handlers, but durable mutations
accumulate into a reviewable, revertible changeset. Reads and model runs are not
durable mutations and execute directly.

Full design: `LODESTONE-Assistant-Spec.md`.

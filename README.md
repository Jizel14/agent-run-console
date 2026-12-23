# Agent Run Console

Status: prototype.

**The problem.** An AI agent takes many model and tool calls to do one job. Afterwards it is hard to say what
it did and what it cost, and when a guard holds a risky call, someone has to see it and decide in time.

**What this does.** A self-hosted web console for one person:

- agents send each run and its steps to a small HTTP API;
- you see the runs, a step tree with timings, inputs and outputs, and cost per step;
- you can replay a recorded run step by step (it shows the record; nothing is executed again);
- you approve or reject the calls held by [mcp-warden](https://github.com/Jizel14/mcp-warden). Warden decides
  and holds; this console is where the human answers.

![Runs list with four demo runs](docs/img/runs.png)

![One run: replay bar, step tree with timings, step details and cost by step](docs/img/run-detail.png)

All data in the screenshots is made up by `clients/python/demo.py`. Prices are examples.

## Quick start

Needs Docker with Compose, and Python 3 for the demo client (tried with 3.14).

```sh
git clone https://github.com/Jizel14/agent-run-console && cd agent-run-console
sh scripts/setup-env.sh          # writes .env with random secrets
docker compose up -d --build
python3 clients/python/demo.py   # sends four made-up runs
```

Open <http://127.0.0.1:18790> and sign in with the `USER_TOKEN` value from `.env`.
`docker compose down -v` removes the containers and the data.

Demo output:

```text
demo-research-agent: 7 steps, succeeded
demo-support-agent: 3 steps, succeeded
demo-migration-agent: 3 steps, failed
demo-triage-agent: 2 steps, left running
```

`python3 clients/python/demo.py --live 1` adds a run one step per second, to watch the live view.

## With mcp-warden

mcp-warden's admin API listens on `127.0.0.1` and checks the `Host` header, so a container cannot reach it.
Run the console API on the host and keep only the database in Docker. This needs Node 22.12 or newer and pnpm.

```sh
docker compose stop app          # if the quick start is running
docker compose up -d db
pnpm install && pnpm build
# in .env:  WARDEN_URL=http://127.0.0.1:8765
#           WARDEN_TOKEN=<contents of warden's <state_dir>/admin.token, or your MCP_WARDEN_TOKEN>
pnpm start
```

The console asks warden for the queue every 3 seconds (warden has no push). Reject is one click. Approve
appears only after the arguments and reasons are open. After approval the agent has to retry the same call,
and approvals expire (300 s by default in warden).

This was tried with the real mcp-warden and its example servers, driven by a script: the call was held, approved
in this console, and the retry went through.

## Sending your own runs

`clients/python/run_console.py` is one file, standard library only:

```python
from run_console import RunConsole

console = RunConsole("http://127.0.0.1:18790", ingest_token)
with console.run("my-agent") as run:
    plan = run.step("model_call", "plan", model="my-model", tokens_in=1200, tokens_out=200, duration_ms=900)
    run.step("tool_call", "search", parent=plan, input={"q": "..."}, output={"hits": 3})
```

| Route | Token | What |
|---|---|---|
| `POST /v1/runs` | ingest | start a run (`Idempotency-Key` optional) |
| `POST /v1/runs/{id}/steps` | ingest | 1 to 100 steps (`Idempotency-Key` required) |
| `POST /v1/runs/{id}/end` | ingest | `succeeded`, `failed` or `cancelled` |
| `GET /v1/runs`, `/v1/runs/{id}`, `/v1/runs/{id}/steps` | session | filters and cursor pagination |
| `GET /v1/events` | session | server-sent events: ids of changed runs |
| `GET /v1/approvals`, `POST /v1/approvals/{id}/decision` | session, CSRF on POST | proxy to warden |
| `POST`, `GET`, `DELETE /v1/session` | user token, then session | sign in and out |

The full description is in [docs/openapi.json](docs/openapi.json), also served at `/openapi.json`.

## Prices

`config/prices.example.json` holds **example** prices for two made-up models (`demo-large`, `demo-small`), in
micro-units per million tokens. They are no provider's prices. Copy the file, enter your own models and set
`PRICES_FILE` (for compose, edit the file and rebuild).

Cost is computed on the server, per step, in integers, rounded half up. A model call with no price or no token
counts is **unknown**, not zero; a run with some unknown steps shows `≥` before the known sum. The cost is fixed
when the step is received: changing the price table does not reprice old runs.

## Tests

```sh
pnpm install && pnpm build
eval "$(sh scripts/test-db.sh start)"   # throwaway PostgreSQL on 127.0.0.1:18792
pnpm lint && pnpm typecheck
pnpm test                                # API against real PostgreSQL, fake warden; web components
pnpm test:e2e                            # built server + Python demo client
sh scripts/test-db.sh stop
```

`USER_TOKEN=... node scripts/screenshots.mjs docs/img` retakes the screenshots with headless Chrome from a
running console that holds the demo runs.

## Architecture

```mermaid
flowchart LR
  A[agent code<br/>Python client] -- ingest token --> API
  B[browser<br/>React] -- session cookie, CSRF, SSE --> API
  subgraph API[API: Fastify + zod]
    I[ingest: limits, redaction, price] ~~~ R[read, events] ~~~ P[approval proxy]
  end
  API --> DB[(PostgreSQL 16)]
  P -- warden token, server side --> W[mcp-warden admin API]
  W --> Q[(held calls)]
```

## Design decisions

- **One origin.** The API serves the built web app, so the cookie can be `SameSite=Strict`, there is no CORS
  and the CSP can be `script-src 'self'`.
- **Fastify with zod.** One schema per route validates the request, types the handler and produces the OpenAPI
  document. A test fails if the committed document is out of date.
- **Plain SQL.** One migration file and parameterised queries. Run totals are updated in the same transaction
  as the steps, with the run row locked.
- **Idempotency is stored with the write**, so a retried batch returns the first answer and is counted once.
- **Server-sent events carry only run ids.** The browser reads the data through the same authenticated API.
  Only a visible tab keeps a stream open: browsers allow few HTTP/1.1 connections per host.
- **The approval proxy adds nothing to warden's decisions.** It hides the token, checks ids and shapes, and
  requires the argument hash to approve.

## Limits

Read [docs/threat-model.md](docs/threat-model.md). Also:

- The record is what the agent's code sends. The console does not observe the agent.
- Redaction is pattern based and will miss some secrets.
- One user, no roles, no TLS (ports are bound to 127.0.0.1), one API instance.
- No rate limit on ingest, no quota, no retention or delete.
- A run whose agent dies stays `running`.
- The run page loads all steps at once (at most 5000) without virtualisation.
- Costs are estimates from your price table, not a provider's invoice. Cached or reasoning token prices are
  not modelled.

## Never tried

No model API is used anywhere: there is no model call in this project, and no real agent has sent runs to it.
The CI workflow has not been run. No screen reader or automated accessibility audit was run. Only tried on
Linux, with Node 24 (tests) and Node 22 (container image), and in Chrome.

## How it was built

Prototype built with AI coding agents under Jizel Ziadi's direction, December 2026.

## Licence

MIT, (c) 2026 Jizel Ziadi.

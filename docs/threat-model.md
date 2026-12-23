# Threat model

Status: prototype. This has not had an outside security review.

## Assets

- The warden token and, through it, the power to approve a held tool call.
- The user token and browser sessions.
- Recorded runs: prompts, tool arguments and outputs can hold private data.
- The integrity of the record: what an agent did and what it cost.

## Trust boundaries

1. Agent process to the ingest API. The agent may be following an attacker's text. Everything it sends
   (names, inputs, outputs, errors) is untrusted.
2. Browser to the API. One human user.
3. API to mcp-warden, with a token only the API holds.
4. API to PostgreSQL.

## Attacks and mitigations

| Attack | Mitigation |
|---|---|
| Agent text runs script in the reviewer's browser | React text nodes only; a lint rule forbids `dangerouslySetInnerHTML` and `innerHTML`; CSP `default-src 'none'; script-src 'self'`. Agent text is never turned into a link. |
| Text reordered or hidden to mislead the reviewer (bidi, zero width) | Control and format characters are shown as `⟨U+202E⟩`. |
| Another site makes the browser approve a call | `SameSite=Strict` cookie, CSRF token header, `Origin` check, JSON bodies only. |
| The agent approves its own call | The ingest token opens no read or approval route. |
| Approving without having seen the call | The interface shows "Approve" only after the details are open; the API requires the hash of the arguments and compares it with warden's. This stops accidents and stale pages, not a script that holds the user token. |
| Path tricks through the proxy (SSRF) | The upstream URL is fixed by configuration; an approval id must be 16 hex characters; redirects are not followed. |
| Token theft from the browser | The warden token never leaves the API process. The session cookie is `HttpOnly`; the database keeps only its hash. |
| Guessing the user token | Tokens of 24 characters or more, constant-time comparison, 5 login attempts per minute per address. |
| Secrets in recorded payloads | Pattern-based redaction before storage (key names and well-known token shapes). |
| Huge or deeply nested bodies | 1 MiB body, 64 KiB per input or output, depth 32, 100 steps per batch, 5000 per run, 20 event streams. |
| Replayed or retried writes | Idempotency keys; a reused key with another body is refused. |
| SQL injection | Parameterised queries only; `LIKE` wildcards are escaped. |

## Not covered

- **The record is what the agent's code reports.** An agent that controls its own logging can omit or invent
  steps, costs and errors. This is not an audit log; mcp-warden keeps its own hash-chained one.
- **Redaction misses things.** Personal data, secrets in unusual shapes and secrets split across fields are
  stored as sent. Anyone with database access reads all of it. No encryption at rest.
- **No TLS.** Ports are bound to localhost. Remote use needs a TLS proxy and `COOKIE_SECURE=true`.
- **One user, no roles, no record of who approved** beyond what warden logs.
- **Whoever holds the ingest token** can fill the disk over time: there is no rate limit on ingest, no quota
  and no retention job.
- **One API instance.** Live updates and the login limit are kept in process memory.
- **Behind a proxy** all clients share one address for the login limit.
- A program on the same machine that listens on the warden port before warden does would receive the warden
  token (see mcp-warden's docs/api.md).

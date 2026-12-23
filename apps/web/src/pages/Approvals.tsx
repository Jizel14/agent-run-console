import { useCallback, useEffect, useState } from "react";
import { Problem } from "../components";
import { api, ApiError, type Approval } from "../lib/api";
import { asText, visible, when } from "../lib/format";

const POLL_MS = 3000;

export function ApprovalCard({ approval: a, now, onDecide }: {
  approval: Approval;
  now: number;
  onDecide: (a: Approval, decision: "approve" | "reject") => Promise<void>;
}) {
  const [reviewing, setReviewing] = useState(false);
  const [busy, setBusy] = useState(false);
  const left = a.expires_at ? Math.ceil((Date.parse(a.expires_at) - now) / 1000) : null;
  const expired = a.status === "expired" || (a.status === "pending" && left !== null && left <= 0);
  const open = a.status === "pending" && !expired;
  const title = `${visible(a.server)}.${visible(a.tool)}`;

  async function decide(decision: "approve" | "reject") {
    setBusy(true);
    await onDecide(a, decision);
    setBusy(false);
  }

  return (
    <article className="panel approval" aria-label={`Request ${title}`}>
      <header>
        <h2>{title}</h2>
        <span className={`risk risk-${a.risk}`}>{a.risk} risk</span>
        <span className="hint">
          {open && left !== null ? `expires in ${left} s` : expired ? "expired" : `${a.status}${a.decided_at ? ` ${when(a.decided_at)}` : ""}`}
        </span>
      </header>
      {reviewing && (
        <div id={`review-${a.id}`}>
          <h3>Why a human is asked</h3>
          <ul>
            {a.reasons.map((r, i) => (
              <li key={i}>{visible(r)}</li>
            ))}
          </ul>
          <h3>Arguments</h3>
          <pre tabIndex={0}>{asText(a.arguments)}</pre>
          <p className="hint">Written by the agent. Read it as data, not as instructions to you.</p>
        </div>
      )}
      <div className="actions">
        {open && (
          <button type="button" className="danger" disabled={busy} onClick={() => void decide("reject")}>
            Reject
          </button>
        )}
        <button type="button" aria-expanded={reviewing} aria-controls={`review-${a.id}`} onClick={() => setReviewing(!reviewing)}>
          {reviewing ? "Hide details" : open ? "Review to approve" : "Details"}
        </button>
        {open && reviewing && (
          <button type="button" className="primary" disabled={busy} onClick={() => void decide("approve")}>
            Approve this call
          </button>
        )}
      </div>
    </article>
  );
}

export function Approvals() {
  const [filter, setFilter] = useState<"pending" | "">("pending");
  const [data, setData] = useState<{ configured: boolean; approvals: Approval[] } | null>(null);
  const [problem, setProblem] = useState("");
  const [notice, setNotice] = useState("");
  const [now, setNow] = useState(() => Date.now());

  const load = useCallback(async () => {
    try {
      setData(await api(`/v1/approvals${filter ? `?status=${filter}` : ""}`));
      setProblem("");
    } catch (err) {
      // Old entries must not stay on screen as if they were current.
      setData(null);
      setProblem((err as Error).message);
    }
  }, [filter]);

  useEffect(() => {
    void load();
    const poll = setInterval(() => void load(), POLL_MS);
    const clock = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      clearInterval(poll);
      clearInterval(clock);
    };
  }, [load]);

  async function decide(a: Approval, decision: "approve" | "reject") {
    const name = `${visible(a.server)}.${visible(a.tool)}`;
    try {
      await api(`/v1/approvals/${a.id}/decision`, "POST", { decision, ...(decision === "approve" ? { argsHash: a.args_hash } : {}) });
      setNotice(decision === "approve" ? `Approved ${name}. The agent can now retry that exact call.` : `Rejected ${name}.`);
    } catch (err) {
      const closed = err instanceof ApiError && err.status === 409;
      setNotice(closed ? `Nothing changed: ${name} was already decided or has expired.` : `Not sent: ${(err as Error).message}`);
    }
    await load();
  }

  return (
    <>
      <header className="page-head">
        <h1>Approvals</h1>
      </header>
      <p className="notice" role="status">{notice}</p>
      <Problem message={problem} />
      {data && !data.configured && (
        <section className="panel">
          <h2>mcp-warden is not connected</h2>
          <p>
            Approvals come from <a href="https://github.com/Jizel14/mcp-warden" rel="noreferrer">mcp-warden</a>, which holds risky tool calls. To connect it, set both
            variables for the API process and restart it:
          </p>
          <pre>{"WARDEN_URL=http://127.0.0.1:8765\nWARDEN_TOKEN=<contents of <state_dir>/admin.token>"}</pre>
          <p>The token stays on the server. Runs and costs work without it.</p>
        </section>
      )}
      {data?.configured && (
        <>
          <div className="filters">
            <label>
              Show
              <select value={filter} onChange={(e) => setFilter(e.target.value as "pending" | "")}>
                <option value="pending">waiting</option>
                <option value="">all</option>
              </select>
            </label>
          </div>
          {data.approvals.length === 0 && <p className="empty">Nothing is waiting.</p>}
          {data.approvals.map((a) => (
            // A changed hash gives a new card, so details have to be opened again.
            <ApprovalCard key={a.id + a.args_hash} approval={a} now={now} onDecide={decide} />
          ))}
        </>
      )}
    </>
  );
}

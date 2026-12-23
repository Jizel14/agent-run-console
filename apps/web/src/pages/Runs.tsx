import { useCallback, useEffect, useRef, useState } from "react";
import { Live, Problem, Status } from "../components";
import { api, type Run, type RunStatus } from "../lib/api";
import { count, duration, runCost, when } from "../lib/format";
import { Link, useLive } from "../lib/hooks";

interface Page {
  runs: Run[];
  nextCursor: string | null;
}

const newestFirst = (a: Run, b: Run) => b.startedAt.localeCompare(a.startedAt) || b.id.localeCompare(a.id);

export function Runs() {
  const [status, setStatus] = useState<RunStatus | "">("");
  const [agent, setAgent] = useState("");
  const [page, setPage] = useState<Page | null>(null);
  const [problem, setProblem] = useState("");
  // Answers to requests made for an older filter are dropped.
  const generation = useRef(0);

  const load = useCallback(
    async (mode: "replace" | "more" | "refresh", cursor?: string) => {
      const mine = generation.current;
      const query = new URLSearchParams({ limit: "25" });
      if (status) query.set("status", status);
      if (agent) query.set("agent", agent);
      if (cursor) query.set("cursor", cursor);
      try {
        const next = await api<Page>(`/v1/runs?${query}`);
        if (mine !== generation.current) return;
        setProblem("");
        setPage((old) => {
          if (mode === "replace" || !old) return next;
          const byId = new Map(old.runs.map((r) => [r.id, r]));
          for (const run of next.runs) byId.set(run.id, run);
          return { runs: [...byId.values()].sort(newestFirst), nextCursor: mode === "more" ? next.nextCursor : old.nextCursor };
        });
      } catch (err) {
        if (mine === generation.current) setProblem((err as Error).message);
      }
    },
    [status, agent],
  );

  useEffect(() => {
    generation.current++;
    void load("replace");
  }, [load]);

  // With a status filter a changed run may have left the list, so the page is read again from the start.
  const connected = useLive(() => void load(status ? "replace" : "refresh"));

  return (
    <>
      <header className="page-head">
        <h1>Runs</h1>
        <Live on={connected} />
      </header>
      <form className="filters" role="search" onSubmit={(e) => e.preventDefault()}>
        <label>
          Agent
          <input type="search" value={agent} maxLength={200} placeholder="name contains" onChange={(e) => setAgent(e.target.value)} />
        </label>
        <label>
          Status
          <select value={status} onChange={(e) => setStatus(e.target.value as RunStatus | "")}>
            <option value="">all</option>
            <option>running</option>
            <option>succeeded</option>
            <option>failed</option>
            <option>cancelled</option>
          </select>
        </label>
      </form>
      <Problem message={problem} />
      {page && page.runs.length === 0 && <p className="empty">No runs match. Send one with the demo script in clients/python.</p>}
      {page && page.runs.length > 0 && (
        <div className="panel">
          <table className="runs">
            <thead>
              <tr>
                <th scope="col">Agent</th>
                <th scope="col">Status</th>
                <th scope="col">Started</th>
                <th scope="col" className="num">Duration</th>
                <th scope="col" className="num">Steps</th>
                <th scope="col" className="num">Tokens</th>
                <th scope="col" className="num">Cost</th>
              </tr>
            </thead>
            <tbody>
              {page.runs.map((r) => (
                <tr key={r.id}>
                  <th scope="row">
                    <Link href={`/runs/${r.id}`}>{r.agentName}</Link>
                  </th>
                  <td data-label="Status">
                    <Status value={r.status} />
                  </td>
                  <td data-label="Started">{when(r.startedAt)}</td>
                  <td data-label="Duration" className="num">{duration(r.durationMs)}</td>
                  <td data-label="Steps" className="num">
                    <span>
                      {r.stepCount}
                      {r.errorCount > 0 && <span className="errors"> ({r.errorCount} failed)</span>}
                    </span>
                  </td>
                  <td data-label="Tokens" className="num">{count(r.tokensIn + r.tokensOut)}</td>
                  <td data-label="Cost" className="num" title={r.cost.unpricedSteps ? `${r.cost.unpricedSteps} step(s) without a known price` : undefined}>
                    {runCost(r)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {page?.nextCursor && (
        <button type="button" onClick={() => void load("more", page.nextCursor!)}>
          Load older runs
        </button>
      )}
    </>
  );
}

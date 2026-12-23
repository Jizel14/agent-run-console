import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Live, Problem, Status } from "../components";
import { allSteps, api, type Run, type Step } from "../lib/api";
import { asText, count, duration, money, runCost, visible, when } from "../lib/format";
import { Link, useLive } from "../lib/hooks";
import { totals, tree } from "../lib/steps";

const TYPE_LABEL = { model_call: "model", tool_call: "tool", approval: "approval", note: "note" };

export function RunDetail({ id }: { id: string }) {
  const [run, setRun] = useState<Run | null>(null);
  const [steps, setSteps] = useState<Step[]>([]);
  const [problem, setProblem] = useState("");
  const [selected, setSelected] = useState<number | null>(null);
  /** null: everything is shown. A number: replay position. */
  const [position, setPosition] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const known = useRef<Step[]>([]);
  const queue = useRef(Promise.resolve());

  // Loads run one after the other, so that two live events cannot append the same steps twice.
  const load = useCallback(() => {
    queue.current = queue.current.then(async () => {
      try {
        const nextRun = await api<Run>(`/v1/runs/${id}`);
        const more = await allSteps(id, known.current.at(-1)?.seq ?? 0);
        known.current = [...known.current, ...more];
        setRun(nextRun);
        setSteps(known.current);
        setProblem("");
      } catch (err) {
        setProblem((err as Error).message);
      }
    });
  }, [id]);

  useEffect(load, [load]);
  const connected = useLive((ids) => {
    if (!ids || ids.has(id)) load();
  });

  const nodes = useMemo(() => tree(steps), [steps]);
  const shown = position ?? steps.length;

  const goTo = useCallback(
    (n: number) => {
      const next = Math.min(Math.max(n, 1), steps.length);
      setPosition(next);
      setSelected(steps[next - 1]?.seq ?? null);
    },
    [steps],
  );

  useEffect(() => {
    if (!playing) return;
    if (shown >= steps.length) {
      setPlaying(false);
      return;
    }
    const timer = setTimeout(() => goTo(shown + 1), 900);
    return () => clearTimeout(timer);
  }, [playing, shown, steps.length, goTo]);

  if (!run) return problem ? <Problem message={problem} /> : <p>Loading…</p>;

  const start = Date.parse(run.startedAt);
  const offset = (s: Step) => Math.max(0, Date.parse(s.startedAt) - start);
  const span = Math.max(1, run.durationMs ?? 0, ...steps.map((s) => offset(s) + (s.durationMs ?? 0)));
  const current = steps.find((s) => s.seq === selected) ?? steps[0];
  const soFar = totals(steps, shown);
  const priced = steps.filter((s) => s.priceStatus !== "not_applicable").sort((a, b) => (b.costMicros ?? -1) - (a.costMicros ?? -1));
  const dearest = Math.max(1, ...priced.map((s) => s.costMicros ?? 0));

  return (
    <>
      <p className="crumb">
        <Link href="/">← All runs</Link>
      </p>
      <header className="page-head">
        <h1>{visible(run.agentName)}</h1>
        <Status value={run.status} />
        <Live on={connected} />
      </header>
      <dl className="facts">
        <div><dt>Started</dt><dd>{when(run.startedAt)}</dd></div>
        <div><dt>Duration</dt><dd>{duration(run.durationMs)}</dd></div>
        <div><dt>Cost</dt><dd>{runCost(run)}</dd></div>
        <div><dt>Unpriced steps</dt><dd>{run.cost.unpricedSteps}</dd></div>
        <div><dt>Tokens in / out</dt><dd>{count(run.tokensIn)} / {count(run.tokensOut)}</dd></div>
        <div><dt>Steps</dt><dd>{run.stepCount}{run.errorCount > 0 && `, ${run.errorCount} failed`}</dd></div>
      </dl>
      {run.error && <p className="problem">{visible(run.error)}</p>}
      <Problem message={problem} />

      {steps.length > 0 && (
        <section className="panel replay" aria-labelledby="replay-title">
          <h2 id="replay-title">Replay</h2>
          <div className="replay-controls">
            <button
              type="button"
              className="primary"
              onClick={() => {
                if (playing) return setPlaying(false);
                if (position === null || position >= steps.length) goTo(1);
                setPlaying(true);
              }}
            >
              {playing ? "Pause" : "Play"}
            </button>
            <button type="button" onClick={() => goTo(shown - 1)} disabled={shown <= 1}>Back</button>
            <button type="button" onClick={() => goTo(shown + 1)} disabled={shown >= steps.length}>Next</button>
            <input
              type="range"
              aria-label="Replay position"
              aria-valuetext={`step ${shown} of ${steps.length}`}
              min={1}
              max={steps.length}
              value={shown}
              onChange={(e) => {
                setPlaying(false);
                goTo(Number(e.target.value));
              }}
            />
            <output>
              step {shown}/{steps.length} · {count(soFar.tokens)} tokens ·{" "}
              {soFar.priced === 0 && soFar.unpriced > 0 ? "cost unknown" : `${soFar.unpriced ? "≥ " : ""}${money(soFar.knownMicros, run.cost.currency)}`}
            </output>
            {position !== null && (
              <button type="button" onClick={() => { setPlaying(false); setPosition(null); }}>Show all</button>
            )}
          </div>
          <p className="hint">Replays the recorded steps. No model is called and no tool is run again.</p>
        </section>
      )}

      <div className="split">
        <section className="panel" aria-labelledby="timeline-title">
          <h2 id="timeline-title">Timeline</h2>
          {steps.length === 0 && <p className="empty">No steps recorded yet.</p>}
          <ol className="timeline">
            {nodes.map(({ step: s, depth }) => (
              <li key={s.seq} className={s.seq > (steps[shown - 1]?.seq ?? 0) ? "future" : ""}>
                <button type="button" aria-current={current?.seq === s.seq ? "step" : undefined} onClick={() => setSelected(s.seq)}>
                  <span className="label" style={{ paddingLeft: `${Math.min(depth, 8) * 1.1}rem` }}>
                    <span className={`type type-${s.type}`}>{TYPE_LABEL[s.type]}</span>
                    <span className="name">{visible(s.name)}</span>
                    {depth > 0 && <span className="sr-only">, level {depth + 1}</span>}
                    {s.error && <span className="errors">failed</span>}
                  </span>
                  <span className="track" aria-hidden="true">
                    <span
                      className={`bar type-${s.type}`}
                      style={{ marginLeft: `${(offset(s) / span) * 100}%`, width: `${((s.durationMs ?? 0) / span) * 100}%` }}
                    />
                  </span>
                  <span className="num">{duration(s.durationMs)}</span>
                </button>
              </li>
            ))}
          </ol>
        </section>

        <div className="side">
          {current && (
            <section className="panel" aria-labelledby="details-title">
              <h2 id="details-title">Step {current.seq}: {visible(current.name)}</h2>
              <dl className="facts compact">
                <div><dt>Type</dt><dd>{TYPE_LABEL[current.type]}</dd></div>
                <div><dt>Model</dt><dd>{current.model ? visible(current.model) : "–"}</dd></div>
                <div><dt>Tokens</dt><dd>{current.tokensIn ?? "–"} / {current.tokensOut ?? "–"}</dd></div>
                <div>
                  <dt>Cost</dt>
                  <dd>
                    {current.priceStatus === "not_applicable" ? "–" : current.priceStatus === "unknown" ? "unknown price" : money(current.costMicros, run.cost.currency)}
                  </dd>
                </div>
              </dl>
              {current.error && <p className="problem">{visible(current.error)}</p>}
              {current.input !== null && <><h3>Input</h3><pre tabIndex={0}>{asText(current.input)}</pre></>}
              {current.output !== null && <><h3>Output</h3><pre tabIndex={0}>{asText(current.output)}</pre></>}
            </section>
          )}
          {priced.length > 0 && (
            <section className="panel" aria-labelledby="cost-title">
              <h2 id="cost-title">Cost by step</h2>
              <ol className="costs">
                {priced.map((s) => (
                  <li key={s.seq}>
                    <button type="button" onClick={() => setSelected(s.seq)}>
                      <span className="name">{s.seq}. {visible(s.name)}</span>
                      <span className="num">{s.costMicros === null ? "unknown price" : money(s.costMicros, run.cost.currency)}</span>
                      <span className="track" aria-hidden="true">
                        <span className="bar" style={{ width: `${((s.costMicros ?? 0) / dearest) * 100}%` }} />
                      </span>
                    </button>
                  </li>
                ))}
              </ol>
            </section>
          )}
        </div>
      </div>
    </>
  );
}

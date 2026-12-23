import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Approval, Step } from "../src/lib/api";
import { money, runCost, visible } from "../src/lib/format";
import { totals, tree } from "../src/lib/steps";
import { ApprovalCard, Approvals } from "../src/pages/Approvals";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const approval: Approval = {
  id: "00112233445566ff",
  server: "email",
  tool: "send_email",
  arguments: { to: "x@example.invalid", body: '<img src=x onerror="alert(1)">' },
  risk: "high",
  reasons: ["<script>alert(2)</script> from the agent"],
  taint_sources: [],
  status: "pending",
  created_at: "2026-12-23T03:00:00.000Z",
  expires_at: "2099-01-01T00:00:00.000Z",
  decided_at: null,
  note: "",
  args_hash: "abc",
};

describe("approval card", () => {
  it("hides Approve until the arguments and reasons are open; Reject is one click", async () => {
    const onDecide = vi.fn(async () => {});
    render(<ApprovalCard approval={approval} now={Date.now()} onDecide={onDecide} />);
    expect(screen.queryByRole("button", { name: /approve this call/i })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Reject" }));
    expect(onDecide).toHaveBeenLastCalledWith(approval, "reject");
    await userEvent.click(screen.getByRole("button", { name: "Review to approve" }));
    expect(screen.getByText(/alert\(2\)/)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: /approve this call/i }));
    expect(onDecide).toHaveBeenLastCalledWith(approval, "approve");
  });

  it("renders agent text as text, never as markup", async () => {
    const { container } = render(<ApprovalCard approval={approval} now={Date.now()} onDecide={vi.fn()} />);
    await userEvent.click(screen.getByRole("button", { name: "Review to approve" }));
    expect(container.querySelector("img, script")).toBeNull();
    expect(container.querySelector("pre")!.textContent).toContain("<img src=x");
  });

  it("offers no decision once the time is over", () => {
    render(<ApprovalCard approval={{ ...approval, expires_at: "2000-01-01T00:00:00Z" }} now={Date.now()} onDecide={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "Reject" })).toBeNull();
    expect(screen.getByText("expired")).toBeTruthy();
  });
});

describe("approvals page", () => {
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

  it("says nothing changed when the server answers 409", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${url}`);
      if (init?.method === "POST") return json(409, { error: "approval_closed" });
      return json(200, { configured: true, approvals: calls.length === 1 ? [approval] : [] });
    });
    render(<Approvals />);
    await userEvent.click(await screen.findByRole("button", { name: "Reject" }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toContain("already decided or has expired"));
  });

  it("explains the setup when warden is not configured", async () => {
    vi.stubGlobal("fetch", async () => json(200, { configured: false, approvals: [] }));
    render(<Approvals />);
    expect(await screen.findByText("mcp-warden is not connected")).toBeTruthy();
  });
});

describe("formatting and tree", () => {
  const run = { cost: { knownMicros: null as number | null, unpricedSteps: 2, currency: "USD" } };

  it("never shows an unknown cost as zero", () => {
    expect(money(null, "USD")).toBe("unknown");
    expect(runCost(run as never)).toBe("unknown");
    expect(runCost({ cost: { ...run.cost, knownMicros: 10_500 } } as never)).toBe("≥ $0.0105");
  });

  it("makes reordering and invisible characters visible", () => {
    expect(visible("a\u202Eb\u200Bc\n")).toBe("a⟨U+202E⟩b⟨U+200B⟩c\n");
  });

  it("orders steps as a tree and totals them up to a replay position", () => {
    const step = (seq: number, parentId: string | null, costMicros: number | null) =>
      ({ seq, id: `s${seq}`, parentId, costMicros, priceStatus: costMicros === null ? "unknown" : "priced", tokensIn: 1, tokensOut: 1 }) as Step;
    const steps = [step(1, null, 5), step(2, null, null), step(3, "s1", 7)];
    expect(tree(steps).map((n) => [n.step.seq, n.depth])).toEqual([[1, 0], [3, 1], [2, 0]]);
    expect(totals(steps, 2)).toEqual({ knownMicros: 5, unpriced: 1, priced: 1, tokens: 4 });
  });
});

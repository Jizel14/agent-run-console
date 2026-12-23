import type { Step } from "./api";

export interface Node {
  step: Step;
  depth: number;
}

/** Depth-first order of the call tree. Parents always come before children (the API enforces it). */
export function tree(steps: Step[]): Node[] {
  const children = new Map<string | null, Step[]>();
  for (const step of steps) {
    const list = children.get(step.parentId) ?? [];
    list.push(step);
    children.set(step.parentId, list);
  }
  const out: Node[] = [];
  const stack: Node[] = (children.get(null) ?? []).map((step) => ({ step, depth: 0 })).reverse();
  while (stack.length > 0) {
    const node = stack.pop()!;
    out.push(node);
    const below = children.get(node.step.id) ?? [];
    for (let i = below.length - 1; i >= 0; i--) stack.push({ step: below[i]!, depth: node.depth + 1 });
  }
  return out;
}

/** Totals of the first `upTo` recorded steps. */
export function totals(steps: Step[], upTo: number) {
  const out = { knownMicros: 0, unpriced: 0, priced: 0, tokens: 0 };
  for (const s of steps.slice(0, upTo)) {
    out.knownMicros += s.costMicros ?? 0;
    out.priced += s.priceStatus === "priced" ? 1 : 0;
    out.unpriced += s.priceStatus === "unknown" ? 1 : 0;
    out.tokens += (s.tokensIn ?? 0) + (s.tokensOut ?? 0);
  }
  return out;
}

import { readFileSync } from "node:fs";
import { z } from "zod";

const Price = z.number().int().min(0).max(1_000_000_000);

const PriceFile = z.object({
  note: z.string().default(""),
  currency: z.string().min(1).max(8),
  unit: z.string().optional(),
  models: z.record(z.string(), z.object({ input: Price, output: Price })),
});

export type PriceTable = z.infer<typeof PriceFile>;

export function loadPrices(path: string): PriceTable {
  return PriceFile.parse(JSON.parse(readFileSync(path, "utf8")));
}

export interface Usage {
  type: string;
  model?: string | undefined;
  tokensIn?: number | undefined;
  tokensOut?: number | undefined;
}

export type Cost =
  | { status: "priced"; micros: number }
  | { status: "unknown"; micros: null }
  | { status: "not_applicable"; micros: null };

/**
 * Cost in integer micro-units, rounded half up per step. A step that used a model but cannot be priced
 * is "unknown", never zero.
 */
export function priceStep(table: PriceTable, step: Usage): Cost {
  const billable = step.type === "model_call" || step.tokensIn !== undefined || step.tokensOut !== undefined;
  if (!billable) return { status: "not_applicable", micros: null };
  // Object.hasOwn: a model called "toString" must not find a price.
  const price = step.model !== undefined && Object.hasOwn(table.models, step.model) ? table.models[step.model] : undefined;
  if (!price || step.tokensIn === undefined || step.tokensOut === undefined) return { status: "unknown", micros: null };
  const scaled = BigInt(step.tokensIn) * BigInt(price.input) + BigInt(step.tokensOut) * BigInt(price.output);
  return { status: "priced", micros: Number((scaled + 500_000n) / 1_000_000n) };
}

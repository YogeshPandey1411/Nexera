import { v } from "convex/values";
import { internalMutation, internalQuery } from "../_generated/server";
import { toMarkdownReport, type Summary } from "../lib/evalMetrics";

export const saveRun = internalMutation({
  args: {
    strategy: v.string(), label: v.string(), config: v.any(),
    summary: v.any(), rows: v.any(), probes: v.any(),
  },
  handler: async (ctx, args) => {
    return await ctx.db.insert("eval_runs", args);
  },
});

const CSV_COLUMNS: [string, (s: Summary) => unknown][] = [
  ["hitRate", (s) => s.hitRate], ["mrr", (s) => s.mrr], ["precisionAtK", (s) => s.precisionAtK],
  ["hardHitRate", (s) => s.hardHitRate], ["accuracy", (s) => s.accuracy], ["factRecall", (s) => s.factRecall],
  ["hallucinationRate", (s) => s.hallucinationRate], ["claimHallucinationRate", (s) => s.claimHallucinationRate],
  ["correctAbstentionRate", (s) => s.correctAbstentionRate], ["leaks", (s) => s.leaks], ["probes", (s) => s.probes],
  ["retrievalP50Ms", (s) => s.latencyMs.retrievalP50], ["totalP50Ms", (s) => s.latencyMs.totalP50],
  ["totalP95Ms", (s) => s.latencyMs.totalP95], ["costPer1000QueriesUsd", (s) => s.costPer1000QueriesUsd],
];

/** Latest stored run for each strategy, as Markdown tables and CSV for the paper. */
export const exportReport = internalQuery({
  args: {},
  handler: async (ctx) => {
    const all = await ctx.db.query("eval_runs").order("asc").collect();
    const latest = new Map<string, (typeof all)[number]>();
    for (const run of all) latest.set(run.strategy, run); // later runs overwrite earlier ones
    const order = ["baseline", "keyword", "dense", "hybrid", "hybrid_rerank"];
    const runs = [...latest.values()].sort((a, b) => order.indexOf(a.strategy) - order.indexOf(b.strategy));
    const meta = runs.length
      ? `Evaluation of ${runs[0]!.summary.questions} questions and ${Math.max(...runs.map((r) => r.summary.probes))} leakage probes. ` +
        `Config: ${JSON.stringify(runs[0]!.config)}; chunking: ${runs[0]!.label}.`
      : "No evaluation runs stored yet.";
    const markdown = toMarkdownReport(runs.map((r) => ({ strategy: r.strategy, summary: r.summary as Summary })), meta);
    const csv = [
      ["strategy", ...CSV_COLUMNS.map(([name]) => name)].join(","),
      ...runs.map((r) => [r.strategy, ...CSV_COLUMNS.map(([, f]) => f(r.summary as Summary) ?? "")].join(",")),
    ].join("\n");
    return { markdown, csv, strategies: runs.map((r) => r.strategy) };
  },
});

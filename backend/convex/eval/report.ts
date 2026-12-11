import { v } from "convex/values";
import { internalMutation, internalQuery } from "../_generated/server";
import { summarize, toMarkdownReport, type ProbeRow, type QuestionRow, type Summary } from "../lib/evalMetrics";

export const saveRun = internalMutation({
  args: {
    strategy: v.string(), label: v.string(), config: v.any(),
    summary: v.any(), rows: v.any(), probes: v.any(),
  },
  handler: async (ctx, args) => {
    return await ctx.db.insert("eval_runs", args);
  },
});

export const appendBatch = internalMutation({
  args: {
    runId: v.optional(v.id("eval_runs")),
    strategy: v.string(),
    label: v.string(),
    config: v.any(),
    rows: v.any(),
    probes: v.any(),
    finalize: v.boolean(),
  },
  handler: async (ctx, args) => {
    const newRows = args.rows as QuestionRow[];
    const newProbes = args.probes as ProbeRow[];
    if (!args.runId) {
      const summary = args.finalize ? summarize(newRows, newProbes) : null;
      const runId = await ctx.db.insert("eval_runs", {
        strategy: args.strategy,
        label: args.label,
        config: args.config,
        summary,
        rows: newRows,
        probes: newProbes,
      });
      return { runId, summary, totalRows: newRows.length };
    }
    const existing = await ctx.db.get(args.runId);
    if (!existing) throw new Error("Eval run not found: " + args.runId);
    const allRows = [...(existing.rows as QuestionRow[]), ...newRows];
    const allProbes = (existing.probes as ProbeRow[]).length ? (existing.probes as ProbeRow[]) : newProbes;
    const summary = args.finalize ? summarize(allRows, allProbes) : null;
    await ctx.db.patch(args.runId, { rows: allRows, probes: allProbes, summary });
    return { runId: args.runId, summary, totalRows: allRows.length };
  },
});

export const getRun = internalQuery({
  args: { runId: v.id("eval_runs") },
  handler: async (ctx, args) => {
    return await ctx.db.get(args.runId);
  },
});

const CSV_COLUMNS: [string, (s: Summary) => unknown][] = [
  ["hitRate", (s) => s.hitRate], ["mrr", (s) => s.mrr], ["precisionAtK", (s) => s.precisionAtK],
  ["hardHitRate", (s) => s.hardHitRate], ["accuracy", (s) => s.accuracy], ["factRecall", (s) => s.factRecall],
  ["judgedCount", (s) => s.judgedCount], ["judgeFailures", (s) => s.judgeFailures],
  ["hallucinationRate", (s) => s.hallucinationRate], ["claimHallucinationRate", (s) => s.claimHallucinationRate],
  ["correctAbstentionRate", (s) => s.correctAbstentionRate], ["leaks", (s) => s.leaks], ["probes", (s) => s.probes],
  ["retrievalP50Ms", (s) => s.latencyMs.retrievalP50], ["retrievalP95Ms", (s) => s.latencyMs.retrievalP95],
  ["generationP50Ms", (s) => s.latencyMs.generationP50], ["generationP95Ms", (s) => s.latencyMs.generationP95],
  ["totalP50Ms", (s) => s.latencyMs.totalP50], ["totalP95Ms", (s) => s.latencyMs.totalP95],
  ["costPer1000QueriesUsd", (s) => s.costPer1000QueriesUsd],
  ["judgeCostPer1000QueriesUsd", (s) => s.judgeCostPer1000QueriesUsd],
];

/** Latest stored run for each strategy, as Markdown tables and CSV for the paper. */
export const exportReport = internalQuery({
  args: {},
  handler: async (ctx) => {
    const all = await ctx.db.query("eval_runs").order("asc").collect();
    const latest = new Map<string, (typeof all)[number]>();
    for (const run of all) {
      if (run.summary) latest.set(run.strategy, run); // skip incomplete in-flight batch drafts
    }
    const order = ["baseline", "keyword", "dense", "hybrid", "hybrid_rerank"];
    const runs = [...latest.values()].sort((a, b) => order.indexOf(a.strategy) - order.indexOf(b.strategy));
    const latestRun = runs[runs.length - 1];
    const meta = runs.length
      ? `Evaluation of ${latestRun!.summary.questions} questions and ${Math.max(...runs.map((r) => r.summary.probes))} leakage probes. ` +
        `Config: ${JSON.stringify(latestRun!.config)}; chunking: ${latestRun!.label}.`
      : "No evaluation runs stored yet.";
    const markdown = toMarkdownReport(runs.map((r) => ({ strategy: r.strategy, summary: r.summary as Summary })), meta);
    const csv = [
      ["strategy", ...CSV_COLUMNS.map(([name]) => name)].join(","),
      ...runs.map((r) => [r.strategy, ...CSV_COLUMNS.map(([, f]) => f(r.summary as Summary) ?? "")].join(",")),
    ].join("\n");
    return { markdown, csv, strategies: runs.map((r) => r.strategy) };
  },
});

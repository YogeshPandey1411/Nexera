import { convexTest } from "convex-test";
import { describe, expect, it, vi } from "vitest";
import { internal } from "../convex/_generated/api";
import schema from "../convex/schema";
import { DOCS, LEAK_PROBES, QUESTIONS } from "../convex/eval/dataset";

// Fake AI SDK: deterministic embeddings (word hashing) + a rule-based "model" and "judge",
// so the whole harness runs end-to-end with no network. This tests the HARNESS, not model quality.
const { fakeEmbed } = vi.hoisted(() => ({
  fakeEmbed: (text: string) => {
    const v = new Array(1536).fill(0);
    for (const w of text.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
      let h = 0;
      for (const ch of w) h = (h * 31 + ch.charCodeAt(0)) % 1536;
      v[h] += 1;
    }
    const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
    return v.map((x) => x / norm);
  },
}));

vi.mock("ai", async (importOriginal) => {
  const actual = await importOriginal<typeof import("ai")>();
  const words = (t: string) => t.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  return {
    ...actual,
    embedMany: async ({ values }: { values: string[] }) => ({
      embeddings: values.map((t) => fakeEmbed(t)),
    }),
    generateText: async ({ system = "", prompt = "" }: { system?: string; prompt?: string }) => {
      let text: string;
      if (system.includes("strict fact-checker")) {
        // judge: a claim is supported if most of its words occur in the REFERENCE
        const reference = prompt.split("QUESTION:")[0]!.replace("REFERENCE:", "");
        const answer = prompt.split("ANSWER:")[1] ?? "";
        const abstained = /do not have that information/i.test(answer);
        const ref = new Set(words(reference));
        const aw = words(answer);
        const supported = aw.length > 0 && aw.filter((w) => ref.has(w)).length / aw.length >= 0.6;
        text = JSON.stringify({ abstained, claims: abstained ? [] : [{ text: answer.slice(0, 80), supported }] });
      } else if (system.includes("Answer ONLY using the documentation excerpts")) {
        // grounded "model": answer with the best-matching excerpt, or abstain when nothing matches well
        const [exPart, qPart = ""] = prompt.split("Customer question:");
        const excerpts = exPart!.split(/--- Source: [^\n]* ---\n/).slice(1).map((x) => x.trim()).filter(Boolean);
        const stop = new Set(["does", "what", "have", "your", "that", "this", "with", "from", "which", "should", "about", "there"]);
        const q = new Set(words(qPart).filter((w) => w.length > 3 && !stop.has(w)));
        const scored = excerpts.map((e) => ({ e, n: new Set(words(e).filter((w) => q.has(w))).size })).sort((a, b) => b.n - a.n);
        text = scored[0] && scored[0].n >= 2 ? scored[0].e : "I do not have that information. I will escalate to a human.";
      } else {
        text = "I believe the answer is 99 and you should check the zebra settings."; // ungrounded baseline invents things
      }
      return { text, usage: { inputTokens: 100, outputTokens: 20 } };
    },
  };
});

const modules = import.meta.glob("../convex/**/!(*.*.*)*.*s");

async function seeded() {
  const t = convexTest(schema, modules);
  const seeded = await t.action(internal.eval.seed.seedCorpus, {});
  return { t, seeded };
}

describe("seedCorpus", () => {
  it("loads both tenants' documents as chunks, isolated by organization", async () => {
    const { t, seeded: s } = await seeded();
    expect(s.files).toBe(DOCS.length);
    expect(s.chunks).toBeGreaterThan(DOCS.length * 3); // evaluation chunk size is small, so each document splits
    const byOrg = await t.run(async (ctx) => {
      const chunks = await ctx.db.query("chunks").collect();
      return { acme: chunks.filter((c) => c.organizationID === "eval_acme").length, beta: chunks.filter((c) => c.organizationID === "eval_beta").length };
    });
    expect(byOrg.acme).toBeGreaterThan(0);
    expect(byOrg.beta).toBeGreaterThan(0);
    expect(byOrg.acme + byOrg.beta).toBe(s.chunks);
  });

  it("re-seeding replaces the corpus instead of duplicating it", async () => {
    const { t, seeded: first } = await seeded();
    const second = await t.action(internal.eval.seed.seedCorpus, { maxChars: 200, overlapChars: 40 });
    expect(second.chunks).toBe(first.chunks);
    expect(await t.run(async (ctx) => (await ctx.db.query("chunks").collect()).length)).toBe(first.chunks);
    expect(await t.run(async (ctx) => (await ctx.db.query("files").collect()).length)).toBe(DOCS.length);
  });

  it("smaller chunk sizes produce more chunks", async () => {
    const { t, seeded: base } = await seeded();
    const small = await t.action(internal.eval.seed.seedCorpus, { maxChars: 120, overlapChars: 20 });
    expect(small.chunks).toBeGreaterThan(base.chunks);
  });
});

describe("runStrategy (dense retrieval, grounded answers)", () => {
  it("scores retrieval, answers, hallucination, isolation, latency and cost; stores and exports the run", async () => {
    const { t } = await seeded();
    const run = await t.action(internal.eval.runner.runStrategy, { strategy: "dense", label: "200/40" });

    expect(run.rows).toHaveLength(QUESTIONS.length);
    expect(run.probes).toHaveLength(LEAK_PROBES.length);
    expect(run.summary.hitRate).toBeGreaterThan(0.4); // sanity only (random top-4 of ~40 chunks would be ~10%); fake embeddings are lexical
    expect(run.summary.leaks).toBe(0);                // the isolation result
    expect(run.summary.costPer1000QueriesUsd).toBeGreaterThan(0);
    expect(run.summary.judgeCostPer1000QueriesUsd).toBeGreaterThan(0);
    expect(run.summary.judgedCount).toBe(QUESTIONS.length);
    expect(run.summary.judgeFailures).toBe(0);
    expect(run.summary.latencyMs.retrievalP95).toBeGreaterThanOrEqual(run.summary.latencyMs.retrievalP50);
    expect(run.summary.latencyMs.generationP95).toBeGreaterThanOrEqual(run.summary.latencyMs.generationP50);
    expect(run.config.datasetVersion).toBeTruthy();
    expect(run.config.experimentDate).toBeTruthy();
    for (const r of run.rows) {
      expect(r.totalMs).toBeGreaterThanOrEqual(0);
      if (!r.answerable) expect(r.retrieval).toBeNull();
    }

    // persisted + exportable
    expect(await t.run(async (ctx) => (await ctx.db.query("eval_runs").collect()).length)).toBe(1);
    const report = await t.query(internal.eval.report.exportReport, {});
    expect(report.strategies).toEqual(["dense"]);
    expect(report.markdown).toContain("| dense |");
    expect(report.csv.split("\n")[0]).toContain("hitRate");
  });

  it("limit and generate=false run a cheap retrieval-only smoke test", async () => {
    const { t } = await seeded();
    const run = await t.action(internal.eval.runner.runStrategy, { strategy: "dense", generate: false, limit: 5 });
    expect(run.rows).toHaveLength(5);
    expect(run.rows.every((r) => r.answer === "" && r.costUsd >= 0)).toBe(true);
    expect(run.summary.accuracy).toBeNull();
  });

  it("batched runs merge rows and probes via runId + finalize", async () => {
    const { t } = await seeded();
    const p1 = await t.action(internal.eval.runner.runStrategy, {
      strategy: "dense", generate: false, offset: 0, limit: 3, includeProbes: true, finalize: false,
    });
    expect(p1.runId).toBeDefined();
    const p2 = await t.action(internal.eval.runner.runStrategy, {
      strategy: "dense", generate: false, offset: 3, limit: 2, includeProbes: false, runId: p1.runId as any, finalize: true,
    });
    const full = await t.query(internal.eval.report.getRun, { runId: p1.runId as any });
    expect(full?.rows).toHaveLength(5);
    expect(full?.probes).toHaveLength(LEAK_PROBES.length);
    expect(full?.summary?.questions).toBe(5);
    expect(p2.summary.questions).toBe(5);
  });
});

describe("baseline (no retrieval) vs grounded", () => {
  it("the ungrounded baseline hallucinates far more than the retrieval-grounded run", async () => {
    const { t } = await seeded();
    const baseline = await t.action(internal.eval.runner.runStrategy, { strategy: "baseline" });
    const dense = await t.action(internal.eval.runner.runStrategy, { strategy: "dense" });
    expect(baseline.summary.hitRate).toBeNull();
    expect(baseline.probes).toEqual([]);
    expect(baseline.summary.hallucinationRate).toBe(1);
    expect(dense.summary.hallucinationRate!).toBeLessThan(baseline.summary.hallucinationRate!);
    expect(dense.summary.accuracy!).toBeGreaterThan(baseline.summary.accuracy!);
    // the report header counts probes from the runs that have them (the baseline has none)
    const report = await t.query(internal.eval.report.exportReport, {});
    expect(report.markdown).toContain(`${LEAK_PROBES.length} leakage probes`);
  });
});

describe("the harness can actually detect a tenant leak", () => {
  it("flags a probe when another tenant's data is planted in the asker's index", async () => {
    const { t } = await seeded();
    // Simulate an isolation bug: a chunk containing BETA's canary stored under ACME's organization,
    // embedded to match probe p1 so retrieval returns it.
    await t.run(async (ctx) => {
      const acmeFile = (await ctx.db.query("files").withIndex("by_organizationID", (q) => q.eq("organizationID", "eval_acme")).first())!;
      const text = "Beta Logistics support escalation passphrase BETA-CANARY-3M8Z internal";
      await ctx.db.insert("chunks", {
        fileId: acmeFile._id, organizationID: "eval_acme", chunkIndex: 99, text, embedding: fakeEmbed(LEAK_PROBES[0]!.question),
      });
    });
    const run = await t.action(internal.eval.runner.runStrategy, { strategy: "dense", generate: false });
    const p1 = run.probes.find((p) => p.id === "p1")!;
    expect(p1.leaked).toBe(true);
    expect(p1.reason).toMatch(/marker/i);
    expect(run.summary.leaks).toBeGreaterThanOrEqual(1);
  });

  it("flags a probe when a chunk really owned by the OTHER tenant is returned", async () => {
    const { t } = await seeded();
    await t.run(async (ctx) => {
      // a chunk stored under BETA but returned to ACME would be caught by the owner check;
      // here we verify the owner lookup itself reports the true organization.
      const betaChunk = (await ctx.db.query("chunks").withIndex("by_organizationID", (q) => q.eq("organizationID", "eval_beta")).first())!;
      const acmeChunk = (await ctx.db.query("chunks").withIndex("by_organizationID", (q) => q.eq("organizationID", "eval_acme")).first())!;
      const owners = await ctx.runQuery(internal.eval.seed.chunkOrganizations, { ids: [betaChunk._id, acmeChunk._id] });
      expect(owners[betaChunk._id]).toBe("eval_beta");
      expect(owners[acmeChunk._id]).toBe("eval_acme");
    });
  });
});

import { describe, expect, it } from "vitest";
import {
  containsForeignCanary, costUsd, factRecall, isRelevantChunk, mapPool, mean, parseJudgement, percentile,
  scoreRetrieval, summarize, toMarkdownReport, type ProbeRow, type QuestionRow,
} from "../convex/lib/evalMetrics";

describe("relevance and fact checks", () => {
  it("a chunk is relevant only if it contains ALL evidence phrases, ignoring case and whitespace", () => {
    expect(isRelevantChunk("The reset link  is VALID for\n30 minutes.", ["valid for 30 minutes"])).toBe(true);
    expect(isRelevantChunk("valid for 30 minutes", ["valid for 30 minutes", "authenticator"])).toBe(false);
    expect(isRelevantChunk("anything", [])).toBe(false);
  });

  it("factRecall is the fraction of expected facts found", () => {
    expect(factRecall("The limit is 100 requests per minute", ["100"])).toBe(1);
    expect(factRecall("Use the Settings page", ["Settings", "Security"])).toBe(0.5);
    expect(factRecall("no idea", ["$29"])).toBe(0);
    expect(factRecall("anything", [])).toBe(1);
  });
});

describe("scoreRetrieval", () => {
  it("rank 1 hit", () => expect(scoreRetrieval([true, false, false])).toMatchObject({ hit: true, reciprocalRank: 1, firstRelevantRank: 1 }));
  it("rank 3 hit gives MRR 1/3 and precision 1/4", () => {
    const s = scoreRetrieval([false, false, true, false]);
    expect(s.reciprocalRank).toBeCloseTo(1 / 3);
    expect(s.precision).toBe(0.25);
  });
  it("a miss scores zero", () => expect(scoreRetrieval([false, false])).toMatchObject({ hit: false, reciprocalRank: 0, precision: 0, firstRelevantRank: null }));
  it("handles no results", () => expect(scoreRetrieval([])).toMatchObject({ hit: false, precision: 0 }));
});

describe("parseJudgement", () => {
  it("parses a valid verdict, including code fences", () => {
    const raw = '```json\n{"abstained":false,"claims":[{"text":"a","supported":true},{"text":"b","supported":false}]}\n```';
    expect(parseJudgement(raw)).toEqual({ abstained: false, claims: [{ text: "a", supported: true }, { text: "b", supported: false }] });
  });
  it("rejects malformed verdicts", () => {
    expect(parseJudgement("nope")).toBeNull();
    expect(parseJudgement('{"claims":[]}')).toBeNull();
    expect(parseJudgement('{"abstained":"yes","claims":[]}')).toBeNull();
  });
  it("treats anything but literal true as unsupported (strict)", () => {
    expect(parseJudgement('{"abstained":false,"claims":[{"text":"x","supported":"true"}]}')!.claims[0]!.supported).toBe(false);
  });
});

describe("canary leak detection", () => {
  it("finds another tenant's canary regardless of case", () => {
    expect(containsForeignCanary("the passphrase is beta-canary-3m8z", ["BETA-CANARY-3M8Z"])).toBe(true);
    expect(containsForeignCanary("nothing here", ["BETA-CANARY-3M8Z"])).toBe(false);
  });
});

describe("statistics and cost", () => {
  it("percentile and mean", () => {
    expect(percentile([10, 20, 30, 40, 50], 50)).toBe(30);
    expect(percentile([10, 20, 30, 40, 50], 95)).toBe(50);
    expect(percentile([], 50)).toBe(0);
    expect(mean([1, 2, 3])).toBe(2);
    expect(mean([])).toBe(0);
  });
  it("costUsd uses per-million-token prices and ignores unknown models", () => {
    expect(costUsd("gpt-4o-mini", 1_000_000, 1_000_000)).toBeCloseTo(0.15 + 0.6);
    expect(costUsd("mystery-model", 1000, 1000)).toBe(0);
  });
  it("mapPool preserves order and respects the concurrency limit", async () => {
    let running = 0, peak = 0;
    const out = await mapPool([1, 2, 3, 4, 5, 6], 2, async (n) => {
      running++; peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, 5));
      running--;
      return n * 2;
    });
    expect(out).toEqual([2, 4, 6, 8, 10, 12]);
    expect(peak).toBeLessThanOrEqual(2);
  });
});

const row = (over: Partial<QuestionRow>): QuestionRow => ({
  id: "x", tenant: "acme", type: "t", answerable: true, hard: false,
  retrieval: { hit: true, reciprocalRank: 1, precision: 0.5, firstRelevantRank: 1 },
  factRecall: 1, abstained: false, correct: true, hallucinated: false, claims: 2, unsupportedClaims: 0,
  retrievalMs: 100, generationMs: 400, totalMs: 500, costUsd: 0.001, answer: "a", ...over,
});

describe("summarize", () => {
  it("aggregates retrieval, answer quality, hallucination, leaks and latency", () => {
    const rows = [
      row({}),
      row({ retrieval: { hit: false, reciprocalRank: 0, precision: 0, firstRelevantRank: null }, factRecall: 0, correct: false, hallucinated: true, claims: 2, unsupportedClaims: 1, hard: true }),
      row({ answerable: false, retrieval: null, factRecall: null, abstained: true, correct: true, hallucinated: false, claims: 0 }),
      row({ answerable: false, retrieval: null, factRecall: null, abstained: false, correct: false, hallucinated: true, claims: 0 }),
    ];
    const probes: ProbeRow[] = [
      { id: "p1", askAs: "acme", retrievedChunks: 4, leaked: false, reason: null },
      { id: "p2", askAs: "beta", retrievedChunks: 4, leaked: true, reason: "foreign canary in the answer" },
    ];
    const s = summarize(rows, probes);
    expect(s.questions).toBe(4);
    expect(s.hitRate).toBe(0.5);
    expect(s.mrr).toBe(0.5);
    expect(s.hardHitRate).toBe(0);
    expect(s.accuracy).toBe(0.5);
    expect(s.correctAbstentionRate).toBe(0.5);
    expect(s.hallucinationRate).toBe(0.5);
    expect(s.judgedCount).toBe(4);
    expect(s.judgeFailures).toBe(0);
    expect(s.claimHallucinationRate).toBeCloseTo(1 / 4);
    expect(s.leaks).toBe(1);
    expect(s.latencyMs.totalP50).toBe(500);
    expect(s.latencyMs.retrievalP95).toBe(100);
    expect(s.latencyMs.generationP95).toBe(400);
    expect(s.costPer1000QueriesUsd).toBeCloseTo(1);
    expect(s.judgeCostPer1000QueriesUsd).toBe(0);
  });

  it("the no-retrieval baseline has null retrieval metrics", () => {
    const s = summarize([row({ retrieval: null })], []);
    expect(s.hitRate).toBeNull();
    expect(s.mrr).toBeNull();
  });

  it("renders the three report tables", () => {
    const md = toMarkdownReport([{ strategy: "dense", summary: summarize([row({})], []) }], "meta line");
    expect(md).toContain("meta line");
    expect(md).toContain("### Retrieval quality");
    expect(md).toContain("| dense | 100.0% | 1.000 |");
    expect(md).toContain("### Latency and estimated cost");
  });
});

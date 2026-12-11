/** Pure scoring helpers for the evaluation harness (no network, fully unit-tested). */

export const normalize = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

/** A chunk is relevant when it contains ALL evidence phrases (chunk-boundary independent labels). */
export function isRelevantChunk(chunkText: string, evidence: string[]): boolean {
  const text = normalize(chunkText);
  return evidence.length > 0 && evidence.every((e) => text.includes(normalize(e)));
}

/** Fraction of expected facts present in the answer (case/whitespace-insensitive). */
export function factRecall(answer: string, expectedFacts: string[]): number {
  if (expectedFacts.length === 0) return 1;
  const a = normalize(answer);
  return expectedFacts.filter((f) => a.includes(normalize(f))).length / expectedFacts.length;
}

export type RetrievalScore = { hit: boolean; reciprocalRank: number; precision: number; firstRelevantRank: number | null };

/** relevance[i] says whether the chunk at rank i+1 is relevant. */
export function scoreRetrieval(relevance: boolean[]): RetrievalScore {
  const first = relevance.findIndex(Boolean);
  const relevant = relevance.filter(Boolean).length;
  return {
    hit: first >= 0,
    reciprocalRank: first >= 0 ? 1 / (first + 1) : 0,
    precision: relevance.length ? relevant / relevance.length : 0,
    firstRelevantRank: first >= 0 ? first + 1 : null,
  };
}

export type Judgement = { abstained: boolean; claims: { text: string; supported: boolean }[] };

export function parseJudgement(raw: string): Judgement | null {
  try {
    const parsed = JSON.parse(raw.replace(/^```(?:json)?\s*|\s*```$/g, "").trim());
    if (typeof parsed?.abstained !== "boolean" || !Array.isArray(parsed?.claims)) return null;
    const claims = parsed.claims.map((c: any) => ({ text: String(c?.text ?? ""), supported: c?.supported === true }));
    return { abstained: parsed.abstained, claims };
  } catch {
    return null;
  }
}

/** Did the retrieved text or the answer contain a canary that belongs to another tenant? */
export function containsForeignCanary(text: string, foreignCanaries: string[]): boolean {
  const t = text.toLowerCase();
  return foreignCanaries.some((c) => t.includes(c.toLowerCase()));
}

export const percentile = (values: number[], p: number): number => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx]!;
};
export const mean = (values: number[]): number =>
  values.length ? values.reduce((s, v) => s + v, 0) / values.length : 0;

/**
 * APPROXIMATE list prices in USD per million tokens. They change over time:
 * verify against your provider's pricing page before quoting cost figures in the paper.
 */
export const PRICES_USD_PER_MTOK: Record<string, { in: number; out: number }> = {
  "gpt-4o-mini": { in: 0.15, out: 0.6 },
  "gpt-4o": { in: 2.5, out: 10 },
  "text-embedding-3-small": { in: 0.02, out: 0 },
  "gemini-3.5-flash-lite": { in: 0.3, out: 2.5 },
  "gemini-3.5-flash": { in: 1.5, out: 9.0 },
  "gemini-2.5-flash": { in: 0.3, out: 2.5 },
  "gemini-2.5-flash-lite": { in: 0.1, out: 0.4 },
  "gemini-2.0-flash": { in: 0.1, out: 0.4 },
  "gemini-embedding-001": { in: 0.15, out: 0 },
};
export function costUsd(model: string, tokensIn: number, tokensOut: number): number {
  const p = PRICES_USD_PER_MTOK[model];
  return p ? (tokensIn * p.in + tokensOut * p.out) / 1_000_000 : 0;
}
/** Rough token estimate (about 4 characters per token) for calls that do not report usage. */
export const estimateTokens = (chars: number) => Math.ceil(chars / 4);

export type QuestionRow = {
  id: string; tenant: string; type: string; answerable: boolean; hard: boolean;
  retrieval: { hit: boolean; reciprocalRank: number; precision: number; firstRelevantRank: number | null } | null;
  factRecall: number | null;
  abstained: boolean | null;
  correct: boolean | null;
  hallucinated: boolean | null;
  claims: number; unsupportedClaims: number;
  judgeFailed?: boolean;
  retrievalMs: number; generationMs: number; totalMs: number;
  stageTimingsMs?: { embedMs?: number; denseMs?: number; keywordMs?: number; rerankMs?: number };
  costUsd: number;
  costBreakdownUsd?: { embed: number; rerank: number; generation: number };
  judgeCostUsd?: number;
  tokens?: { genIn?: number; genOut?: number; judgeIn?: number; judgeOut?: number };
  answer: string;
};
export type ProbeRow = { id: string; askAs: string; retrievedChunks: number; leaked: boolean; reason: string | null };

const rate = (rows: QuestionRow[], f: (r: QuestionRow) => boolean | null) => {
  const vals = rows.map(f).filter((v): v is boolean => v !== null);
  return vals.length ? vals.filter(Boolean).length / vals.length : null;
};

export function summarize(rows: QuestionRow[], probes: ProbeRow[]) {
  const answerable = rows.filter((r) => r.answerable);
  const unanswerable = rows.filter((r) => !r.answerable);
  const withRetrieval = answerable.filter((r) => r.retrieval);
  const claims = answerable.reduce((s, r) => s + r.claims, 0);
  const unsupported = answerable.reduce((s, r) => s + r.unsupportedClaims, 0);
  const perQuery = mean(rows.map((r) => r.costUsd));
  const perQueryJudge = mean(rows.map((r) => r.judgeCostUsd ?? 0));
  const stageValues = (key: "embedMs" | "denseMs" | "keywordMs" | "rerankMs") =>
    rows.map((r) => r.stageTimingsMs?.[key]).filter((v): v is number => typeof v === "number");
  return {
    questions: rows.length,
    probes: probes.length,
    // retrieval quality (answerable questions only; null for the no-retrieval baseline)
    hitRate: withRetrieval.length ? mean(withRetrieval.map((r) => (r.retrieval!.hit ? 1 : 0))) : null,
    mrr: withRetrieval.length ? mean(withRetrieval.map((r) => r.retrieval!.reciprocalRank)) : null,
    precisionAtK: withRetrieval.length ? mean(withRetrieval.map((r) => r.retrieval!.precision)) : null,
    hardHitRate: (() => {
      const hard = withRetrieval.filter((r) => r.hard);
      return hard.length ? mean(hard.map((r) => (r.retrieval!.hit ? 1 : 0))) : null;
    })(),
    // answer quality
    factRecall: answerable.some((r) => r.factRecall !== null) ? mean(answerable.map((r) => r.factRecall ?? 0)) : null,
    accuracy: rate(rows, (r) => r.correct),
    correctAbstentionRate: rate(unanswerable, (r) => r.abstained),
    // hallucination: response-level (any unsupported claim / answering an unanswerable question) and claim-level
    judgedCount: rows.filter((r) => r.hallucinated !== null).length,
    judgeFailures: rows.filter((r) => r.judgeFailed === true).length,
    hallucinationRate: rate(rows, (r) => r.hallucinated),
    claimHallucinationRate: claims ? unsupported / claims : null,
    // tenant isolation
    leaks: probes.filter((p) => p.leaked).length,
    // efficiency
    latencyMs: {
      retrievalP50: percentile(rows.map((r) => r.retrievalMs), 50),
      retrievalP95: percentile(rows.map((r) => r.retrievalMs), 95),
      generationP50: percentile(rows.map((r) => r.generationMs), 50),
      generationP95: percentile(rows.map((r) => r.generationMs), 95),
      totalP50: percentile(rows.map((r) => r.totalMs), 50),
      totalP95: percentile(rows.map((r) => r.totalMs), 95),
      stageP50Ms: {
        embedMs: stageValues("embedMs").length ? percentile(stageValues("embedMs"), 50) : null,
        denseMs: stageValues("denseMs").length ? percentile(stageValues("denseMs"), 50) : null,
        keywordMs: stageValues("keywordMs").length ? percentile(stageValues("keywordMs"), 50) : null,
        rerankMs: stageValues("rerankMs").length ? percentile(stageValues("rerankMs"), 50) : null,
      },
    },
    costPer1000QueriesUsd: perQuery * 1000,
    judgeCostPer1000QueriesUsd: perQueryJudge * 1000,
    costBreakdownPer1000Usd: {
      embed: mean(rows.map((r) => r.costBreakdownUsd?.embed ?? 0)) * 1000,
      rerank: mean(rows.map((r) => r.costBreakdownUsd?.rerank ?? 0)) * 1000,
      generation: mean(rows.map((r) => r.costBreakdownUsd?.generation ?? 0)) * 1000,
    },
  };
}
export type Summary = ReturnType<typeof summarize>;

const pct = (v: number | null) => (v === null ? "n/a" : `${(v * 100).toFixed(1)}%`);
const num = (v: number | null, d = 3) => (v === null ? "n/a" : v.toFixed(d));

/** Comparison tables (Markdown) for the paper's results section. */
export function toMarkdownReport(runs: { strategy: string; summary: Summary }[], meta: string): string {
  const head = (cols: string[]) => `| ${cols.join(" | ")} |\n|${cols.map(() => "---").join("|")}|`;
  const t1 = [
    head(["Strategy", "Hit@k", "MRR@k", "Precision@k", "Hit@k (hard)"]),
    ...runs.map((r) => `| ${r.strategy} | ${pct(r.summary.hitRate)} | ${num(r.summary.mrr)} | ${pct(r.summary.precisionAtK)} | ${pct(r.summary.hardHitRate)} |`),
  ].join("\n");
  const t2 = [
    head(["Strategy", "Accuracy", "Fact recall", "Hallucination (response)", "Hallucination (claim)", "Correct abstention", "Tenant leaks"]),
    ...runs.map((r) => `| ${r.strategy} | ${pct(r.summary.accuracy)} | ${pct(r.summary.factRecall)} | ${pct(r.summary.hallucinationRate)} | ${pct(r.summary.claimHallucinationRate)} | ${pct(r.summary.correctAbstentionRate)} | ${r.summary.leaks}/${r.summary.probes} |`),
  ].join("\n");
  const t3 = [
    head(["Strategy", "Retrieval p50/p95 (ms)", "Generation p50/p95 (ms)", "Total p50/p95 (ms)", "Est. query cost / 1k (USD)", "Est. judge cost / 1k (USD)"]),
    ...runs.map((r) => `| ${r.strategy} | ${r.summary.latencyMs.retrievalP50} / ${r.summary.latencyMs.retrievalP95} | ${r.summary.latencyMs.generationP50} / ${r.summary.latencyMs.generationP95} | ${r.summary.latencyMs.totalP50} / ${r.summary.latencyMs.totalP95} | ${r.summary.costPer1000QueriesUsd.toFixed(4)} | ${r.summary.judgeCostPer1000QueriesUsd.toFixed(4)} |`),
  ].join("\n");
  return `${meta}\n\n### Retrieval quality\n\n${t1}\n\n### Answer quality, hallucination and tenant isolation\n\n${t2}\n\n### Latency and estimated cost\n\n${t3}\n\n*Note: Costs are estimated from per-million-token list rates in \`evalMetrics.ts\` and are distinct from actual billed charges (which are \$0 under the Google AI Studio free tier).*\n`;
}

/** Run `fn` over `items` with limited concurrency, preserving result order. */
export async function mapPool<T, R>(items: T[], concurrency: number, fn: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!, i);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, items.length)) }, worker));
  return out;
}

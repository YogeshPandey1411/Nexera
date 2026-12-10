import { v } from "convex/values";
import { OpenAI } from "openai";
import { internal } from "../../_generated/api";
import type { Id } from "../../_generated/dataModel";
import { internalAction, type ActionCtx } from "../../_generated/server";
import { embedTexts } from "../../lib/embeddings";
import { parseRerankScores, reciprocalRankFusion, toSearchTerms } from "../../lib/retrievalMath";

declare var process: { env: Record<string, string | undefined> };

/**
 * Retrieval strategies compared in the project's experiments:
 *  - dense:          vector search over chunk embeddings
 *  - keyword:        BM25 full-text search over chunk text
 *  - hybrid:         dense + keyword fused with Reciprocal Rank Fusion
 *  - hybrid_rerank:  hybrid, then an LLM re-ranks the top candidates
 */
export const STRATEGIES = ["dense", "keyword", "hybrid", "hybrid_rerank"] as const;
export type Strategy = (typeof STRATEGIES)[number];

export function parseStrategy(value: string | undefined): Strategy {
  return (STRATEGIES as readonly string[]).includes(value ?? "") ? (value as Strategy) : "hybrid";
}

export type RetrievedChunk = {
  chunkId: string;
  fileId: string;
  fileName: string;
  chunkIndex: number;
  text: string;
  score: number;
};

export type RetrievalResult = {
  strategy: Strategy;
  chunks: RetrievedChunk[];
  timingsMs: Record<string, number>;
};

export type RetrievalDeps = {
  embed: (query: string) => Promise<number[]>;
  rerank: (query: string, passages: string[]) => Promise<string>;
};

export const defaultDeps: RetrievalDeps = {
  embed: async (query) => (await embedTexts([query]))[0]!,
  rerank: async (query, passages) => {
    const openai = new OpenAI();
    const numbered = passages.map((p, i) => `[${i}] ${p.slice(0, 700)}`).join("\n\n");
    const res = await openai.chat.completions.create({
      model: "gpt-4o-mini",
      temperature: 0,
      response_format: { type: "json_object" },
      messages: [
        {
          role: "system",
          content:
            "You rate how well each passage helps answer a customer question. " +
            'Reply ONLY with JSON: {"scores":[...]} containing one number from 0 (irrelevant) to 10 ' +
            "(fully answers) for each passage, in the order given.",
        },
        { role: "user", content: `Question: ${query}\n\nPassages:\n${numbered}` },
      ],
    });
    return res.choices[0]?.message?.content ?? "";
  },
};

const timed = async <T>(timings: Record<string, number>, name: string, fn: () => Promise<T>) => {
  const start = Date.now();
  const out = await fn();
  timings[name] = Date.now() - start;
  return out;
};

/**
 * Retrieve the most relevant chunks for a query from ONE organization.
 * `organizationID` must come from server code (never from the model or the browser).
 */
export async function retrieveChunks(
  ctx: ActionCtx,
  args: {
    organizationID: string;
    query: string;
    strategy?: Strategy;
    topK?: number;
    candidateK?: number;
    rerankPool?: number;
  },
  deps: RetrievalDeps = defaultDeps
): Promise<RetrievalResult> {
  const strategy = args.strategy ?? "hybrid";
  const topK = args.topK ?? 4;
  const candidateK = args.candidateK ?? 20;
  const rerankPool = Math.min(args.rerankPool ?? 10, candidateK);
  const timings: Record<string, number> = {};
  const startAll = Date.now();

  let denseIds: string[] = [];
  const denseScores = new Map<string, number>();
  let keywordIds: string[] = [];

  if (strategy !== "keyword") {
    const vector = await timed(timings, "embedMs", () => deps.embed(args.query));
    const hits = await timed(timings, "denseMs", () =>
      ctx.vectorSearch("chunks", "by_embedding", {
        vector,
        limit: candidateK,
        filter: (q) => q.eq("organizationID", args.organizationID),
      })
    );
    denseIds = hits.map((h) => h._id);
    hits.forEach((h) => denseScores.set(h._id, h._score));
  }
  if (strategy !== "dense") {
    keywordIds = await timed(timings, "keywordMs", () =>
      ctx.runQuery(internal.chunks.keywordSearchIds, {
        organizationID: args.organizationID,
        terms: toSearchTerms(args.query),
        limit: candidateK,
      })
    );
  }

  // Rank candidates according to the strategy.
  let ranked: { id: string; score: number }[];
  if (strategy === "dense") ranked = denseIds.map((id) => ({ id, score: denseScores.get(id) ?? 0 }));
  else if (strategy === "keyword") ranked = keywordIds.map((id, i) => ({ id, score: 1 / (i + 1) }));
  else ranked = reciprocalRankFusion([denseIds, keywordIds]);

  const poolSize = strategy === "hybrid_rerank" ? rerankPool : topK;
  const pool = ranked.slice(0, poolSize);
  if (pool.length === 0) {
    timings.totalMs = Date.now() - startAll;
    return { strategy, chunks: [], timingsMs: timings };
  }

  // Load chunk text; the server re-checks that every chunk belongs to this organization.
  const loaded = await ctx.runQuery(internal.chunks.getByIds, {
    ids: pool.map((p) => p.id as Id<"chunks">),
    organizationID: args.organizationID,
  });
  const byId = new Map(loaded.map((c) => [c._id as string, c]));
  let results: RetrievedChunk[] = pool.flatMap((p) => {
    const c = byId.get(p.id);
    return c
      ? [{ chunkId: c._id, fileId: c.fileId, fileName: c.fileName, chunkIndex: c.chunkIndex, text: c.text, score: p.score }]
      : [];
  });

  if (strategy === "hybrid_rerank" && results.length > 1) {
    try {
      const raw = await timed(timings, "rerankMs", () =>
        deps.rerank(args.query, results.map((r) => r.text))
      );
      const scores = parseRerankScores(raw, results.length);
      if (scores) {
        results = results
          .map((r, i) => ({ ...r, score: scores[i]! }))
          .sort((a, b) => b.score - a.score); // stable: ties keep the fused order
      } // else: unusable reply, keep the hybrid order
    } catch (e) {
      console.error("Re-rank failed, using hybrid order:", e);
    }
  }

  timings.totalMs = Date.now() - startAll;
  return { strategy, chunks: results.slice(0, topK), timingsMs: timings };
}

/** Entry point for experiments: `npx convex run system/AI/retrieval:retrieve '{...}'` */
export const retrieve = internalAction({
  args: {
    organizationID: v.string(),
    query: v.string(),
    strategy: v.optional(
      v.union(v.literal("dense"), v.literal("keyword"), v.literal("hybrid"), v.literal("hybrid_rerank"))
    ),
    topK: v.optional(v.number()),
    candidateK: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    return await retrieveChunks(ctx, {
      ...args,
      strategy: args.strategy ?? parseStrategy(process.env.RETRIEVAL_STRATEGY),
    });
  },
});

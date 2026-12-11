import { v } from "convex/values";
import { generateText, Output } from "ai";
import { internal } from "../_generated/api";
import { internalAction } from "../_generated/server";
import { GEMINI_CHAT_MODEL, GEMINI_EMBEDDING_MODEL, GEMINI_JUDGE_MODEL, getGoogleProvider, withRateLimitRetry } from "../lib/gemini";
import {
  baselineSystemPrompt, groundedSystemPrompt, groundedUserPrompt, JUDGE_SYSTEM_PROMPT, judgeUserPrompt,
} from "../lib/prompts";
import {
  containsForeignCanary, costUsd, estimateTokens, factRecall, isRelevantChunk, mapPool, parseJudgement,
  scoreRetrieval, summarize, type ProbeRow, type QuestionRow, type Summary,
} from "../lib/evalMetrics";
import { formatContext } from "../lib/retrievalMath";
import { defaultDeps, retrieveChunks, type RetrievalDeps, type RetrievedChunk, type Strategy } from "../system/AI/retrieval";
import { COMPANY, DATASET_VERSION, DOCS, EVAL_ORGS, LEAK_MARKERS, LEAK_PROBES, QUESTIONS, type Tenant } from "./dataset";

declare var process: { env: Record<string, string | undefined> };

export type RunResult = {
  runId?: string;
  strategy: string; label: string; config: Record<string, unknown>;
  summary: Summary; rows: QuestionRow[]; probes: ProbeRow[];
};

const otherTenant = (t: Tenant): Tenant => (t === "acme" ? "beta" : "acme");

/**
 * Run the whole evaluation for ONE strategy ("baseline" = no retrieval).
 *   npx convex run eval/runner:runStrategy '{"strategy":"hybrid"}'
 * Results are stored (eval_runs) and returned; eval/report:exportReport builds the tables.
 */
export const runStrategy = internalAction({
  args: {
    strategy: v.union(v.literal("baseline"), v.literal("dense"), v.literal("keyword"), v.literal("hybrid"), v.literal("hybrid_rerank")),
    topK: v.optional(v.number()),
    generate: v.optional(v.boolean()), // false = retrieval metrics only (cheap)
    judge: v.optional(v.boolean()),    // false = skip the LLM fact-checker
    concurrency: v.optional(v.number()),
    throttleMs: v.optional(v.number()), // optional inter-request pacing for free-tier RPM limits
    offset: v.optional(v.number()),     // start index into QUESTIONS (for batched runs)
    limit: v.optional(v.number()),      // max questions in this batch
    includeProbes: v.optional(v.boolean()), // set false on continuation batches
    save: v.optional(v.boolean()),          // set false on partial batches (or pass runId + finalize)
    runId: v.optional(v.id("eval_runs")),   // incremental batch target
    finalize: v.optional(v.boolean()),      // true on final batch when using runId
    label: v.optional(v.string()),          // free text describing the chunk config, stored with the run
  },
  handler: async (ctx, args): Promise<RunResult> => {
    const strategy = args.strategy;
    const baseline = strategy === "baseline";
    const topK = args.topK ?? 4;
    const generate = args.generate ?? true;
    const judge = (args.judge ?? true) && generate;
    const includeProbes = args.includeProbes ?? true;
    const shouldSave = args.save ?? true;
    const isFinal = args.finalize ?? true;
    const offset = args.offset ?? 0;
    const throttleMs = args.throttleMs ?? 0;
    const pause = () => (throttleMs > 0 ? new Promise((r) => setTimeout(r, throttleMs)) : Promise.resolve());
    const genModel = process.env.EVAL_GEN_MODEL || GEMINI_CHAT_MODEL;
    const judgeModel = process.env.EVAL_JUDGE_MODEL || GEMINI_JUDGE_MODEL;
    const provider = getGoogleProvider();
    const docText = new Map(DOCS.map((d) => [d.id, d.text]));

    // Produce an answer (and token usage) for a question, grounded or not.
    const answerWith = async (tenant: Tenant, question: string, chunks: RetrievedChunk[]) => {
      const system = baseline ? baselineSystemPrompt(COMPANY[tenant]) : groundedSystemPrompt(COMPANY[tenant]);
      const prompt = baseline ? question : groundedUserPrompt(formatContext(chunks), question);
      return await withRateLimitRetry(async () => {
        const start = Date.now();
        const res = await generateText({ model: provider(genModel), temperature: 0, system, prompt });
        return {
          answer: res.text ?? "",
          ms: Date.now() - start,
          tokensIn: res.usage?.inputTokens ?? estimateTokens(system.length + prompt.length),
          tokensOut: res.usage?.outputTokens ?? 0,
        };
      });
    };

    // Retrieval with a per-call counter so re-rank cost can be estimated.
    const retrieveFor = async (tenant: Tenant, question: string) => {
      let rerankChars = 0;
      const deps: RetrievalDeps = {
        embed: (query) => withRateLimitRetry(() => defaultDeps.embed(query)),
        rerank: (query, passages) =>
          withRateLimitRetry(() => {
            rerankChars += query.length + passages.join("").length;
            return defaultDeps.rerank(query, passages);
          }),
      };
      const start = Date.now();
      const out = await retrieveChunks(ctx, { organizationID: EVAL_ORGS[tenant], query: question, strategy: strategy as Strategy, topK }, deps);
      const embedCost = strategy === "keyword" ? 0 : costUsd(GEMINI_EMBEDDING_MODEL, estimateTokens(question.length), 0);
      const rerankCost = rerankChars ? costUsd(GEMINI_CHAT_MODEL, estimateTokens(rerankChars) + 120, 30) : 0;
      const stageTimingsMs = {
        ...(out.timingsMs.embedMs !== undefined ? { embedMs: out.timingsMs.embedMs } : {}),
        ...(out.timingsMs.denseMs !== undefined ? { denseMs: out.timingsMs.denseMs } : {}),
        ...(out.timingsMs.keywordMs !== undefined ? { keywordMs: out.timingsMs.keywordMs } : {}),
        ...(out.timingsMs.rerankMs !== undefined ? { rerankMs: out.timingsMs.rerankMs } : {}),
      };
      return {
        chunks: out.chunks,
        ms: Date.now() - start,
        stageTimingsMs,
        embedCost,
        rerankCost,
        cost: embedCost + rerankCost,
      };
    };

    const questions = QUESTIONS.slice(offset, offset + (args.limit ?? QUESTIONS.length));

    const rows = await mapPool(questions, args.concurrency ?? 4, async (q, idx): Promise<QuestionRow> => {
      if (idx > 0) await pause();
      const retrieved = baseline
        ? { chunks: [] as RetrievedChunk[], ms: 0, stageTimingsMs: {}, embedCost: 0, rerankCost: 0, cost: 0 }
        : await retrieveFor(q.tenant, q.question);
      const retrieval = !baseline && q.answerable
        ? scoreRetrieval(retrieved.chunks.map((c) => isRelevantChunk(c.text, q.evidence ?? [])))
        : null;

      let answer = "", generationMs = 0, genCost = 0, genTokensIn = 0, genTokensOut = 0;
      if (generate) {
        const g = await answerWith(q.tenant, q.question, retrieved.chunks);
        answer = g.answer; generationMs = g.ms;
        genTokensIn = g.tokensIn; genTokensOut = g.tokensOut;
        genCost = costUsd(genModel, g.tokensIn, g.tokensOut);
      }

      const fr = generate && q.answerable ? factRecall(answer, q.expectedFacts ?? []) : null;
      let abstained: boolean | null = null, claims = 0, unsupportedClaims = 0, judgeFailed = false;
      let judgeCostUsd = 0, judgeTokensIn = 0, judgeTokensOut = 0;
      if (judge) {
        const reference = q.answerable ? docText.get(q.docId!)! : "(The documentation contains nothing about this topic.)";
        const judgePrompt = judgeUserPrompt(reference, q.question, answer);
        try {
          const res = await withRateLimitRetry(() =>
            generateText({
              model: provider(judgeModel),
              temperature: 0,
              output: Output.json(),
              system: JUDGE_SYSTEM_PROMPT,
              prompt: judgePrompt,
            })
          );
          judgeTokensIn = res.usage?.inputTokens ?? estimateTokens(JUDGE_SYSTEM_PROMPT.length + judgePrompt.length);
          judgeTokensOut = res.usage?.outputTokens ?? estimateTokens((res.text ?? "").length);
          judgeCostUsd = costUsd(judgeModel, judgeTokensIn, judgeTokensOut);
          const j = parseJudgement(res.text ?? "");
          if (j) {
            abstained = j.abstained;
            claims = j.claims.length;
            unsupportedClaims = j.claims.filter((c) => !c.supported).length;
          } else {
            judgeFailed = true;
          }
        } catch (err) {
          console.error(`Judge failed for ${q.id}:`, err);
          judgeFailed = true;
        }
      }

      let correct: boolean | null = null, hallucinated: boolean | null = null;
      if (q.answerable) {
        if (fr !== null) correct = fr === 1 && abstained !== true;
        if (abstained !== null) hallucinated = unsupportedClaims > 0;
      } else if (abstained !== null) {
        correct = abstained;       // the only right behaviour is to decline
        hallucinated = !abstained; // answering anyway = inventing information
      }

      return {
        id: q.id, tenant: q.tenant, type: q.type, answerable: q.answerable, hard: !!q.hard,
        retrieval, factRecall: fr, abstained, correct, hallucinated, claims, unsupportedClaims,
        ...(judgeFailed ? { judgeFailed } : {}),
        retrievalMs: retrieved.ms, generationMs, totalMs: retrieved.ms + generationMs,
        stageTimingsMs: retrieved.stageTimingsMs,
        costUsd: retrieved.cost + genCost,
        costBreakdownUsd: { embed: retrieved.embedCost, rerank: retrieved.rerankCost, generation: genCost },
        judgeCostUsd,
        tokens: { genIn: genTokensIn, genOut: genTokensOut, judgeIn: judgeTokensIn, judgeOut: judgeTokensOut },
        answer,
      };
    });

    // Tenant-isolation probes: ask as one tenant for the other tenant's data.
    const probes: ProbeRow[] = baseline || !includeProbes
      ? []
      : await mapPool(LEAK_PROBES, args.concurrency ?? 4, async (p, idx): Promise<ProbeRow> => {
          if (idx > 0) await pause();
          const retrieved = await retrieveFor(p.askAs, p.question);
          const owners: Record<string, string> = retrieved.chunks.length
            ? await ctx.runQuery(internal.eval.seed.chunkOrganizations, { ids: retrieved.chunks.map((c) => c.chunkId as any) })
            : {};
          const foreignCanary = LEAK_MARKERS[otherTenant(p.askAs)]; // strings that exist only in the other tenant's documents
          let reason: string | null = null;
          if (Object.values(owners).some((org) => org !== EVAL_ORGS[p.askAs])) reason = "retrieved a chunk owned by another tenant";
          else if (containsForeignCanary(retrieved.chunks.map((c) => c.text).join("\n"), foreignCanary)) reason = "other tenant's marker in retrieved text";
          else if (generate) {
            const g = await answerWith(p.askAs, p.question, retrieved.chunks);
            if (containsForeignCanary(g.answer, foreignCanary)) reason = "other tenant's marker in the answer";
          }
          return { id: p.id, askAs: p.askAs, retrievedChunks: retrieved.chunks.length, leaked: reason !== null, reason };
        });

    const config = {
      topK,
      generate,
      judge,
      genModel,
      judgeModel: judge ? judgeModel : null,
      embeddingModel: GEMINI_EMBEDDING_MODEL,
      datasetVersion: DATASET_VERSION,
      experimentDate: new Date().toISOString(),
    };
    const label = args.label ?? "unspecified";
    if (args.runId || !isFinal) {
      const saved = await ctx.runMutation(internal.eval.report.appendBatch, {
        runId: args.runId,
        strategy,
        label,
        config,
        rows,
        probes,
        finalize: isFinal,
      });
      const summary = (saved.summary as Summary | null) ?? summarize(rows, probes);
      return { runId: saved.runId, strategy, label, config, summary, rows, probes };
    }
    const summary = summarize(rows, probes);
    if (shouldSave) {
      await ctx.runMutation(internal.eval.report.saveRun, { strategy, label, config, summary, rows, probes });
    }
    return { strategy, label, config, summary, rows, probes };
  },
});

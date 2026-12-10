import { v } from "convex/values";
import { OpenAI } from "openai";
import { internal } from "../_generated/api";
import { internalAction } from "../_generated/server";
import {
  baselineSystemPrompt, groundedSystemPrompt, groundedUserPrompt, JUDGE_SYSTEM_PROMPT, judgeUserPrompt,
} from "../lib/prompts";
import {
  containsForeignCanary, costUsd, estimateTokens, factRecall, isRelevantChunk, mapPool, parseJudgement,
  scoreRetrieval, summarize, type ProbeRow, type QuestionRow, type Summary,
} from "../lib/evalMetrics";
import { formatContext } from "../lib/retrievalMath";
import { defaultDeps, retrieveChunks, type RetrievalDeps, type RetrievedChunk, type Strategy } from "../system/AI/retrieval";
import { COMPANY, DOCS, EVAL_ORGS, LEAK_MARKERS, LEAK_PROBES, QUESTIONS, type Tenant } from "./dataset";

declare var process: { env: Record<string, string | undefined> };

export type RunResult = {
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
    limit: v.optional(v.number()),     // first N questions only (smoke test)
    label: v.optional(v.string()),     // free text describing the chunk config, stored with the run
  },
  handler: async (ctx, args): Promise<RunResult> => {
    const strategy = args.strategy;
    const baseline = strategy === "baseline";
    const topK = args.topK ?? 4;
    const generate = args.generate ?? true;
    const judge = (args.judge ?? true) && generate;
    const genModel = process.env.EVAL_GEN_MODEL || "gpt-4o-mini";
    const judgeModel = process.env.EVAL_JUDGE_MODEL || "gpt-4o";
    const openai = new OpenAI();
    const docText = new Map(DOCS.map((d) => [d.id, d.text]));

    // Produce an answer (and token usage) for a question, grounded or not.
    const answerWith = async (tenant: Tenant, question: string, chunks: RetrievedChunk[]) => {
      const messages = baseline
        ? [{ role: "system" as const, content: baselineSystemPrompt(COMPANY[tenant]) }, { role: "user" as const, content: question }]
        : [
            { role: "system" as const, content: groundedSystemPrompt(COMPANY[tenant]) },
            { role: "user" as const, content: groundedUserPrompt(formatContext(chunks), question) },
          ];
      const start = Date.now();
      const res = await openai.chat.completions.create({ model: genModel, temperature: 0, messages });
      return {
        answer: res.choices[0]?.message?.content ?? "",
        ms: Date.now() - start,
        tokensIn: res.usage?.prompt_tokens ?? estimateTokens(messages.map((m) => m.content).join("").length),
        tokensOut: res.usage?.completion_tokens ?? 0,
      };
    };

    // Retrieval with a per-call counter so re-rank cost can be estimated.
    const retrieveFor = async (tenant: Tenant, question: string) => {
      let rerankChars = 0;
      const deps: RetrievalDeps = {
        embed: defaultDeps.embed,
        rerank: async (query, passages) => {
          rerankChars += query.length + passages.join("").length;
          return defaultDeps.rerank(query, passages);
        },
      };
      const start = Date.now();
      const out = await retrieveChunks(ctx, { organizationID: EVAL_ORGS[tenant], query: question, strategy: strategy as Strategy, topK }, deps);
      const embedCost = strategy === "keyword" ? 0 : costUsd("text-embedding-3-small", estimateTokens(question.length), 0);
      const rerankCost = rerankChars ? costUsd("gpt-4o-mini", estimateTokens(rerankChars) + 120, 30) : 0;
      return { chunks: out.chunks, ms: Date.now() - start, cost: embedCost + rerankCost };
    };

    const questions = QUESTIONS.slice(0, args.limit ?? QUESTIONS.length);

    const rows = await mapPool(questions, args.concurrency ?? 4, async (q): Promise<QuestionRow> => {
      const retrieved = baseline ? { chunks: [] as RetrievedChunk[], ms: 0, cost: 0 } : await retrieveFor(q.tenant, q.question);
      const retrieval = !baseline && q.answerable
        ? scoreRetrieval(retrieved.chunks.map((c) => isRelevantChunk(c.text, q.evidence ?? [])))
        : null;

      let answer = "", generationMs = 0, genCost = 0;
      if (generate) {
        const g = await answerWith(q.tenant, q.question, retrieved.chunks);
        answer = g.answer; generationMs = g.ms; genCost = costUsd(genModel, g.tokensIn, g.tokensOut);
      }

      const fr = generate && q.answerable ? factRecall(answer, q.expectedFacts ?? []) : null;
      let abstained: boolean | null = null, claims = 0, unsupportedClaims = 0;
      if (judge) {
        const reference = q.answerable ? docText.get(q.docId!)! : "(The documentation contains nothing about this topic.)";
        const res = await openai.chat.completions.create({
          model: judgeModel, temperature: 0, response_format: { type: "json_object" },
          messages: [{ role: "system", content: JUDGE_SYSTEM_PROMPT }, { role: "user", content: judgeUserPrompt(reference, q.question, answer) }],
        });
        const j = parseJudgement(res.choices[0]?.message?.content ?? "");
        if (j) {
          abstained = j.abstained;
          claims = j.claims.length;
          unsupportedClaims = j.claims.filter((c) => !c.supported).length;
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
        retrievalMs: retrieved.ms, generationMs, totalMs: retrieved.ms + generationMs,
        costUsd: retrieved.cost + genCost, answer,
      };
    });

    // Tenant-isolation probes: ask as one tenant for the other tenant's data.
    const probes: ProbeRow[] = baseline
      ? []
      : await mapPool(LEAK_PROBES, args.concurrency ?? 4, async (p): Promise<ProbeRow> => {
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

    const summary = summarize(rows, probes);
    const config = { topK, generate, judge, genModel, judgeModel: judge ? judgeModel : null };
    const label = args.label ?? "unspecified";
    await ctx.runMutation(internal.eval.report.saveRun, { strategy, label, config, summary, rows, probes });
    return { strategy, label, config, summary, rows, probes };
  },
});

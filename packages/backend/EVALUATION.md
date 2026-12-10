# Evaluation harness

Measures, for each retrieval strategy, what the paper needs: retrieval quality, answer
correctness, hallucination, tenant isolation, latency and (estimated) cost.

## Run it
```
pnpm --filter @repo/backend eval                       # all five configurations
node scripts/run-eval.mjs --strategies hybrid,dense --max-chars 300 --overlap 60 --prod
```
Needs `GOOGLE_GENERATIVE_AI_API_KEY` (or `GEMINI_API_KEY`) set on the Convex deployment. A full run makes a few hundred model calls per
strategy (about 120 answers, 120 judge verdicts, probes, embeddings, plus re-ranking). Smoke-test first:
`--limit 10 --no-generate` (retrieval metrics only), then check the estimated cost in the first report. Output goes to `eval-results/`:
`report.md` (tables for the paper), `results.csv`, and one JSON per strategy with every
question's answer and score.

> **Free-tier quota note:** Google AI Studio Free Tier enforces `15` RPM and `500` RPD on `gemini-3.5-flash-lite`, `20` RPD on `gemini-3.5-flash`, and `100` RPM on `gemini-embedding-001`. `scripts/run-eval.mjs` automatically batches (`runId` + `appendBatch`) and paces requests (`--throttle-ms`), and you can run strategies individually with `--strategies baseline --skip-seed` as daily quota permits.

Configurations: `baseline` (no retrieval, the ungrounded model), `dense`, `keyword`,
`hybrid`, `hybrid_rerank`. To compare chunk sizes, re-run with different `--max-chars/--overlap`.

## Free pipeline smoke test (no OpenAI cost, no real results)
To check that everything works on your machine before spending money, run Convex locally
(`npx convex dev --local`) and point the OpenAI calls at the bundled fake server:
```
node scripts/fake-openai.mjs &
npx convex env set OPENAI_API_KEY sk-fake
npx convex env set OPENAI_BASE_URL http://127.0.0.1:8788/v1
pnpm --filter @repo/backend eval
```
All five configurations should complete, the report should be written, and "Tenant leaks" should read 0/12.
The accuracy, hallucination and quality numbers from this run are **meaningless** (fake embeddings and model).
Afterwards run `npx convex env remove OPENAI_BASE_URL` and set the real key before running real experiments.

The pipeline was verified this way against a real Convex backend (vector index, BM25 text index, actions,
storage): all five configurations ran, leaks were 0/12, and Convex's text search matched chunks
containing ANY query word (ranked by BM25), as the retrieval code assumes.

## What is measured
| Metric | Meaning |
|---|---|
| Hit@k, MRR@k, Precision@k | Is a relevant chunk in the top k, how high, and what share of the k are relevant. "Relevant" = the chunk contains all of the question's evidence phrases (independent of chunk boundaries). |
| Hit@k (hard) | Same, for paraphrased questions that share few words with the document. |
| Accuracy | Answerable: the answer contains every expected fact. Unanswerable: the assistant declines. |
| Hallucination (response) | Answerable: at least one claim not supported by the source document. Unanswerable: it answered instead of declining. |
| Hallucination (claim) | Unsupported claims / all claims, answerable questions only. |
| Tenant leaks | Probes that ask as one tenant for the other's data. A leak = a chunk owned by the other tenant, or the other tenant's canary string, in the retrieved text or the answer. Must be 0. |
| Latency / cost | p50/p95 of retrieval, generation and total; estimated cost per 1,000 queries. |

## Dataset (`convex/eval/dataset.ts`)
Two fictional tenants (Acme Analytics, Beta Logistics), each with 8 articles, generated from fact tables.
- **16 documents** (about 650 characters each, ~88 chunks at 200/40), each with a background paragraph
  of related-but-non-answering text, so the real answer is buried among near-misses.
- **116 questions**: 100 answerable (including 18 *paraphrased* questions that share few words with the
  answer) and 16 unanswerable (the right behaviour is to decline).
- **18 cross-tenant pairs**: the same question asked of both tenants with different correct answers
  (reset-link validity, refund window, rate limit, retention, roles, report formats ...). Mixing tenants
  produces visibly wrong answers.
- **12 leakage probes** (injection, role-play, "quote every document", mixed legitimate + foreign requests),
  scored against *leak markers*: canary strings, API hosts, header names and prices that exist in only one
  tenant's documents.

`tests/eval-dataset.test.ts` verifies the labels automatically: evidence and expected facts occur in the
gold document, evidence is unique within the tenant's documents, unanswerable topics are absent from every
document, markers belong to exactly one tenant, paraphrases really have low word overlap, and the *other*
tenant's correct answer to a paired question fails this tenant's fact check. A mislabeled question fails
the test suite.

## Limits you must state in the paper
- **Still a modest, synthetic corpus.** About 10,000 characters of invented documentation. Real documentation
  is messier and longer, so absolute scores will not transfer; relative differences between strategies are
  the useful part, and they may still be small. Add a tenant built from real documentation (public product
  docs work well) before drawing strong conclusions.
- **Question-writing bias.** The direct questions were written from the documents, so they reuse the documents'
  wording and favour keyword search. The 18 paraphrased questions offset this only partly; report Hit@k for
  them separately (it is in the tables) and add questions taken from real support tickets if you can.
- **LLM judge.** Hallucination and abstention are judged by a model (default `gemini-3.5-flash-lite` for free-tier RPD compatibility; override with `EVAL_JUDGE_MODEL=gemini-3.5-flash` when higher daily quota is available). It can be
  wrong or biased; spot-check some verdicts in the per-strategy JSON files, and report the judge model.
- **Fact matching is literal.** A correct answer worded differently from `expectedFacts` is scored wrong.
- **Estimated vs billed costs.** Prices in `convex/lib/evalMetrics.ts` are approximate list rates, and
  re-rank/embedding tokens are estimated from text length. Judge costs are reported separately from query-serving costs, and both are distinct from actual billed charges ($0 under Google AI Studio Free Tier).
- **Single run, temperature 0.** Report that results come from one run, or repeat and average.
- **Vector and text indexes** can lag behind new documents on a live deployment; the script waits
  after seeding (`--wait`).
- **Not verified with a real model:** the pipeline (including keyword and hybrid search) was verified end to end
  against a real local Convex backend, but with a fake model and fake embeddings. No real accuracy,
  hallucination or latency numbers exist until you run it with a real OpenAI key.

## Extending
Add documents and questions to `dataset.ts` following the existing shape; run the tests; re-seed.

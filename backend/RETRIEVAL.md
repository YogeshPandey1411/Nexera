# Retrieval: chunking + switchable strategies

Documents are split into overlapping chunks (`convex/lib/chunking.ts`). Each chunk is
embedded (vector index) and text-indexed (BM25). Every query is scoped to one organization
at three layers: vector filter, BM25 filter, and a final ownership check when chunks are loaded.

## Strategies (`convex/system/AI/retrieval.ts`)
| strategy | what it does |
|---|---|
| `dense` | vector search over chunk embeddings |
| `keyword` | BM25 full-text search |
| `hybrid` (default) | dense + keyword, merged with Reciprocal Rank Fusion |
| `hybrid_rerank` | hybrid, then an LLM re-ranks the top candidates (extra call + latency) |

## Settings (Convex environment variables)
- `RETRIEVAL_STRATEGY` — strategy used by the support agent (default `hybrid`)
- `CHUNK_MAX_CHARS` (default 1000), `CHUNK_OVERLAP_CHARS` (default 200)
- `ORG_AUTH_MODE=monitor` — log instead of block while verifying the access checks

## After deploying
1. `npx convex dev` (creates the `chunks` table and both indexes; the generated API types are already updated)
2. `npx convex run files:reindexAll` — chunks documents uploaded before this change.
   Re-run it after changing the chunk settings.

## Running an experiment query
```
npx convex run system/AI/retrieval:retrieve '{"organizationID":"org_xxx","query":"how do I reset my password","strategy":"hybrid_rerank","topK":4}'
```
Returns the chunks, their scores and per-step timings (`embedMs`, `denseMs`, `keywordMs`, `rerankMs`, `totalMs`).

## Tests
`pnpm --filter @repo/backend test`. The BM25 keyword path cannot run in the test harness
(no text-index support), so it is covered by mocks only. Try it once on a real deployment.

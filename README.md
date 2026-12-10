# Design and Evaluation of a Retrieval-Augmented Conversational AI Agent for Multi-Tenant B2B Customer Support Platforms

Major Project Phase-I, Department of Computer Science and Engineering, Graphic Era Hill University

| | |
|---|---|
| Team | Context Crew (Project Team ID: CSE27-173) |
| Students | Yogesh Pandey (2319912), Vivek Butola (2319945), Dev Sharma (2318707) |
| Mentor | Mr. Ayush Kumar, Assistant Professor |

## What it is
A multi-tenant customer-support platform in which an AI agent answers visitors' questions from each client organization's own documents (Retrieval-Augmented Generation), and an evaluation harness that compares retrieval strategies on accuracy, hallucination, tenant isolation, latency and cost.

Core ideas:
- **Tenant identity is derived on the server**, never supplied by the browser or the AI model. Visitors need a chat session; operators must be signed in and belong to the organization.
- **Chunked hybrid retrieval.** Documents are split into overlapping chunks, indexed for vector search and BM25 keyword search (both filtered by organization), and searched with one of four strategies: `dense`, `keyword`, `hybrid` (Reciprocal Rank Fusion) or `hybrid_rerank`.
- **Grounding policy.** The agent answers only from retrieved excerpts, declines and escalates otherwise, and treats customer text as data. The same rules drive the product and the evaluation.
- **Evaluation harness.** 116 labelled questions over two fictional organizations, 12 tenant-leak probes, a no-retrieval baseline, and report export.

## Repository layout
```
apps/web                      operator dashboard (Next.js)
apps/widget                   embeddable visitor chat widget (Next.js)
packages/backend/convex       backend (Convex)
    lib/                      access checks, chunking, indexing, rank fusion, prompts, metrics
    system/AI/                support agent, retrieval engine, search tool
    eval/                     evaluation dataset, runner, report
    files.ts chunks.ts messages.ts conversations.ts ...
packages/backend/tests        automated tests (Vitest + convex-test)
packages/backend/scripts      evaluation script and a fake model server for free smoke tests
```
More detail: `packages/backend/RETRIEVAL.md`, `EVALUATION.md`, `GROUNDING.md`. Step-by-step run and demo instructions: `DEMO_RUNBOOK.md`.

## Getting started
```
pnpm install --no-frozen-lockfile
cd packages/backend
npx convex dev                     # deploys the backend and creates the indexes (leave running)
npx convex run files:reindexAll    # chunks documents uploaded earlier
```
Start the apps from the repository root (`pnpm dev`): the dashboard and the widget run as separate Next.js apps.

### Environment variables (names read by the code)
| Where | Variables |
|---|---|
| Convex deployment | `OPENAI_API_KEY`, `CLERK_JWT_ISSUER_DOMAIN`, `CLERK_SECRET_KEY`; optional: `RETRIEVAL_STRATEGY` (dense, keyword, hybrid, hybrid_rerank), `CHUNK_MAX_CHARS`, `CHUNK_OVERLAP_CHARS`, `ORG_AUTH_MODE` (`monitor` logs instead of blocking), `EVAL_GEN_MODEL`, `EVAL_JUDGE_MODEL` |
| Dashboard (`apps/web`) | `NEXT_PUBLIC_CONVEX_URL`, `CLERK_WEBHOOK_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, `NEXT_PUBLIC_VAPI_PUBLIC_KEY`, `NEXT_PUBLIC_VAPI_ASSISTANT_ID`, plus the standard Clerk keys |
| Widget (`apps/widget`) | `NEXT_PUBLIC_CONVEX_URL`, `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `NEXT_PUBLIC_VAPI_PUBLIC_KEY`, `GEMINI_API_KEY` |

Never commit real keys or `.env` files.

## Tests and evaluation
```
pnpm --filter @repo/backend test      # 115 automated tests
pnpm --filter @repo/backend eval      # run the evaluation (needs an OpenAI key on the Convex deployment)
```
Use `-- --limit 10 --no-generate` for a cheap retrieval-only check first.

## Status and limitations (Phase-I)
- Implemented: multi-tenant platform, access checks, chunked ingestion, four retrieval strategies, grounding policy, evaluation harness, 115 automated tests.
- Verified end to end against a real local Convex backend with a stand-in model. **No real-model accuracy or hallucination results exist yet**; those are Phase-II work.
- Known gaps: user-sync and billing functions called by webhooks, organization settings, call logging and telemetry are still callable without credentials. Only plain-text documents are supported, and the evaluation dataset is small and synthetic.
"# Nexera" 

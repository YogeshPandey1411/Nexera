import { describe, expect, it, vi } from "vitest";
import { retrieveChunks, parseStrategy, type RetrievalDeps } from "../convex/system/AI/retrieval";

/** A fake action ctx that records exactly what retrieval asks the database for. */
function makeCtx(opts: { dense?: string[]; keyword?: string[]; failRerank?: boolean } = {}) {
  const calls = { vectorFilters: [] as any[], keywordArgs: [] as any[], getByIdsArgs: [] as any[] };
  const chunkDocs = new Map<string, any>();
  for (const id of ["d1", "d2", "d3", "k1", "k2"]) {
    chunkDocs.set(id, { _id: id, fileId: "f1", fileName: "faq.txt", chunkIndex: Number(id.slice(1)), text: `text of ${id}` });
  }
  const ctx: any = {
    vectorSearch: vi.fn(async (_table: string, _index: string, params: any) => {
      calls.vectorFilters.push(params.filter({ eq: (field: string, value: string) => ({ field, value }) }));
      return (opts.dense ?? []).map((id, i) => ({ _id: id, _score: 1 - i * 0.1 }));
    }),
    runQuery: vi.fn(async (_ref: any, args: any) => {
      if ("terms" in args) {
        calls.keywordArgs.push(args);
        return opts.keyword ?? [];
      }
      calls.getByIdsArgs.push(args);
      return args.ids.map((id: string) => chunkDocs.get(id)).filter(Boolean);
    }),
  };
  return { ctx, calls };
}

const deps = (over: Partial<RetrievalDeps> = {}) => ({
  embed: vi.fn(async () => [0.1, 0.2]),
  rerank: vi.fn(async () => '{"scores":[1,9,5]}'),
  ...over,
});

const base = { organizationID: "org_A", query: "how do I reset my password" };

describe("strategy selection", () => {
  it("dense: embeds, searches vectors, never runs keyword search", async () => {
    const { ctx, calls } = makeCtx({ dense: ["d1", "d2"] });
    const d = deps();
    const out = await retrieveChunks(ctx, { ...base, strategy: "dense" }, d);
    expect(d.embed).toHaveBeenCalledTimes(1);
    expect(calls.keywordArgs).toHaveLength(0);
    expect(out.chunks.map((c) => c.chunkId)).toEqual(["d1", "d2"]);
  });

  it("keyword: never embeds or searches vectors", async () => {
    const { ctx, calls } = makeCtx({ keyword: ["k1", "k2"] });
    const d = deps();
    const out = await retrieveChunks(ctx, { ...base, strategy: "keyword" }, d);
    expect(d.embed).not.toHaveBeenCalled();
    expect(ctx.vectorSearch).not.toHaveBeenCalled();
    expect(calls.keywordArgs[0].terms).toBe("reset password");
    expect(out.chunks.map((c) => c.chunkId)).toEqual(["k1", "k2"]);
  });

  it("hybrid: fuses both lists so a chunk found by both ranks first", async () => {
    const { ctx } = makeCtx({ dense: ["d1", "k1"], keyword: ["k1", "k2"] });
    const out = await retrieveChunks(ctx, { ...base, strategy: "hybrid", topK: 3 }, deps());
    expect(out.chunks[0]!.chunkId).toBe("k1"); // appears in both lists
    expect(out.chunks.map((c) => c.chunkId)).toEqual(expect.arrayContaining(["d1", "k2"]));
  });

  it("hybrid_rerank: the LLM scores reorder the fused candidates", async () => {
    const { ctx } = makeCtx({ dense: ["d1", "d2", "d3"] });
    const out = await retrieveChunks(ctx, { ...base, strategy: "hybrid_rerank", topK: 3 }, deps());
    expect(out.chunks.map((c) => c.chunkId)).toEqual(["d2", "d3", "d1"]);
    expect(out.chunks[0]!.score).toBe(9);
    expect(out.timingsMs.rerankMs).toBeTypeOf("number");
  });

  it("hybrid_rerank falls back to the hybrid order when the re-ranker fails or returns junk", async () => {
    for (const rerank of [vi.fn(async () => { throw new Error("rate limited"); }), vi.fn(async () => "garbage")]) {
      const { ctx } = makeCtx({ dense: ["d1", "d2", "d3"] });
      const out = await retrieveChunks(ctx, { ...base, strategy: "hybrid_rerank", topK: 3 }, deps({ rerank }));
      expect(out.chunks.map((c) => c.chunkId)).toEqual(["d1", "d2", "d3"]);
    }
  });

  it("returns an empty result (and skips loading) when nothing matches", async () => {
    const { ctx, calls } = makeCtx();
    const out = await retrieveChunks(ctx, { ...base, strategy: "hybrid" }, deps());
    expect(out.chunks).toEqual([]);
    expect(calls.getByIdsArgs).toHaveLength(0);
  });

  it("reports timings and respects topK", async () => {
    const { ctx } = makeCtx({ dense: ["d1", "d2", "d3"] });
    const out = await retrieveChunks(ctx, { ...base, strategy: "dense", topK: 2 }, deps());
    expect(out.chunks).toHaveLength(2);
    expect(Object.keys(out.timingsMs)).toEqual(expect.arrayContaining(["embedMs", "denseMs", "totalMs"]));
  });

  it("parseStrategy defaults to hybrid for unknown values", () => {
    expect(parseStrategy(undefined)).toBe("hybrid");
    expect(parseStrategy("nonsense")).toBe("hybrid");
    expect(parseStrategy("dense")).toBe("dense");
  });
});

describe("every retrieval path is scoped to the caller's organization", () => {
  it("applies the organization filter to vector search, keyword search and chunk loading", async () => {
    const { ctx, calls } = makeCtx({ dense: ["d1"], keyword: ["k1"] });
    await retrieveChunks(ctx, { ...base, strategy: "hybrid_rerank" }, deps());
    expect(calls.vectorFilters).toEqual([{ field: "organizationID", value: "org_A" }]);
    expect(calls.keywordArgs.every((a) => a.organizationID === "org_A")).toBe(true);
    expect(calls.getByIdsArgs.every((a) => a.organizationID === "org_A")).toBe(true);
  });
});

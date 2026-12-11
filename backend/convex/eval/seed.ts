import { v } from "convex/values";
import { internal } from "../_generated/api";
import { internalAction, internalMutation, internalQuery } from "../_generated/server";
import { indexDocumentText } from "../lib/indexing";
import { DOCS, EVAL_ORGS } from "./dataset";

const EVAL_ORG_IDS = Object.values(EVAL_ORGS);

// Default chunk size for evaluation: small on purpose. The evaluation documents are only
// ~300-400 characters, so at 400+ each one would be a single chunk and chunking would not be tested.
// At 200/40 they split into 2-3 chunks each and chunking/retrieval differences become measurable.
export const EVAL_CHUNK_DEFAULTS = { maxChars: 200, overlapChars: 40 };

/** Remove any previous evaluation data (only the two evaluation organizations). */
export const clearEvalData = internalMutation({
  args: {},
  handler: async (ctx) => {
    let removed = 0;
    for (const org of EVAL_ORG_IDS) {
      const chunks = await ctx.db.query("chunks").withIndex("by_organizationID", (q) => q.eq("organizationID", org)).collect();
      for (const c of chunks) await ctx.db.delete(c._id);
      const files = await ctx.db.query("files").withIndex("by_organizationID", (q) => q.eq("organizationID", org)).collect();
      for (const f of files) {
        await ctx.storage.delete(f.storageId);
        await ctx.db.delete(f._id);
        removed++;
      }
    }
    return removed;
  },
});

export const insertEvalFile = internalMutation({
  args: { organizationID: v.string(), name: v.string(), storageId: v.id("_storage"), text: v.string() },
  handler: async (ctx, args) => {
    return await ctx.db.insert("files", { ...args, status: "ready" });
  },
});

/** Which organization owns each chunk (used by the leakage probes). */
export const chunkOrganizations = internalQuery({
  args: { ids: v.array(v.id("chunks")) },
  handler: async (ctx, args) => {
    const out: Record<string, string> = {};
    for (const id of args.ids) {
      const c = await ctx.db.get(id);
      if (c) out[id] = c.organizationID;
    }
    return out;
  },
});

/**
 * Load the evaluation corpus into the two evaluation tenants and index it.
 * Re-running replaces the old corpus. Pass maxChars/overlapChars to test other chunk sizes.
 *   npx convex run eval/seed:seedCorpus '{"maxChars":200,"overlapChars":40}'
 * Note: vector indexes can take a few seconds to include new documents on a live deployment.
 */
export const seedCorpus = internalAction({
  args: { maxChars: v.optional(v.number()), overlapChars: v.optional(v.number()) },
  handler: async (ctx, args): Promise<{ files: number; chunks: number; chunkConfig: { maxChars: number; overlapChars: number } }> => {
    const chunkConfig = {
      maxChars: args.maxChars ?? EVAL_CHUNK_DEFAULTS.maxChars,
      overlapChars: args.overlapChars ?? EVAL_CHUNK_DEFAULTS.overlapChars,
    };
    await ctx.runMutation(internal.eval.seed.clearEvalData, {});
    let chunks = 0;
    for (const doc of DOCS) {
      const organizationID = EVAL_ORGS[doc.tenant];
      const storageId = await ctx.storage.store(new Blob([doc.text]));
      const fileId = await ctx.runMutation(internal.eval.seed.insertEvalFile, {
        organizationID, name: doc.name, storageId, text: doc.text,
      });
      chunks += await indexDocumentText(ctx, { fileId, organizationID, text: doc.text }, chunkConfig);
    }
    return { files: DOCS.length, chunks, chunkConfig };
  },
});

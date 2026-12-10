import { v } from "convex/values";
import { internalMutation, internalQuery } from "./_generated/server";
import type { Id } from "./_generated/dataModel";

// All functions here are internal: the organization always comes from server code,
// never from a client or from the model.

export const deleteForFile = internalMutation({
  args: { fileId: v.id("files") },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("chunks")
      .withIndex("by_fileId", (q) => q.eq("fileId", args.fileId))
      .collect();
    for (const chunk of existing) await ctx.db.delete(chunk._id);
    return existing.length;
  },
});

export const insertBatch = internalMutation({
  args: {
    fileId: v.id("files"),
    organizationID: v.string(),
    chunks: v.array(
      v.object({ chunkIndex: v.number(), text: v.string(), embedding: v.array(v.number()) })
    ),
  },
  handler: async (ctx, args) => {
    for (const c of args.chunks) {
      await ctx.db.insert("chunks", {
        fileId: args.fileId,
        organizationID: args.organizationID,
        chunkIndex: c.chunkIndex,
        text: c.text,
        embedding: c.embedding,
      });
    }
  },
});

/** BM25 keyword search (Convex full-text index), scoped to one organization. */
export const keywordSearchIds = internalQuery({
  args: { organizationID: v.string(), terms: v.string(), limit: v.number() },
  handler: async (ctx, args) => {
    if (!args.terms.trim()) return [] as Id<"chunks">[];
    const hits = await ctx.db
      .query("chunks")
      .withSearchIndex("search_text", (q) =>
        q.search("text", args.terms).eq("organizationID", args.organizationID)
      )
      .take(args.limit);
    return hits.map((h) => h._id);
  },
});

/** Load chunks (in the requested order) and drop any that do not belong to the organization. */
export const getByIds = internalQuery({
  args: { ids: v.array(v.id("chunks")), organizationID: v.string() },
  handler: async (ctx, args) => {
    const fileNames = new Map<string, string>();
    const out: {
      _id: Id<"chunks">;
      fileId: Id<"files">;
      fileName: string;
      chunkIndex: number;
      text: string;
    }[] = [];
    for (const id of args.ids) {
      const chunk = await ctx.db.get(id);
      if (!chunk || chunk.organizationID !== args.organizationID) continue; // defence in depth
      if (!fileNames.has(chunk.fileId)) {
        const file = await ctx.db.get(chunk.fileId);
        fileNames.set(chunk.fileId, file?.name ?? "document");
      }
      out.push({
        _id: chunk._id,
        fileId: chunk.fileId,
        fileName: fileNames.get(chunk.fileId)!,
        chunkIndex: chunk.chunkIndex,
        text: chunk.text,
      });
    }
    return out;
  },
});

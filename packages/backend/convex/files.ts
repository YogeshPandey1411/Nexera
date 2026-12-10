import { v } from "convex/values";
import { mutation, query, action, internalMutation, internalAction, internalQuery } from "./_generated/server";
import { api, internal } from "./_generated/api";
import { indexDocumentText } from "./lib/indexing";
import { assertOrgAccess, requireIdentity } from "./lib/orgAccess";

// 1. Generate an upload URL
export const generateUploadUrl = mutation({
  args: {},
  handler: async (ctx) => {
    await requireIdentity(ctx);
    return await ctx.storage.generateUploadUrl();
  }
});

// 2. Save the file metadata after upload
export const saveFile = mutation({
  args: {
    storageId: v.id("_storage"),
    organizationID: v.string(),
    name: v.string(),
  },
  handler: async (ctx, args) => {
    await assertOrgAccess(ctx, args.organizationID);

    // Billing Gate Check
    const existingFiles = await ctx.db
      .query("files")
      .withIndex("by_organizationID", (q) => q.eq("organizationID", args.organizationID))
      .collect();

    if (existingFiles.length > 0) {
      const subscription = await ctx.db
        .query("subscriptions")
        .withIndex("by_organizationID", (q) => q.eq("organizationID", args.organizationID))
        .first();

      const isPro = subscription?.plan === "pro" && subscription?.status === "active";
      
      if (!isPro) {
        throw new Error("Free plan is limited to 1 document. Please upgrade to Pro.");
      }
    }

    const fileId = await ctx.db.insert("files", {
      storageId: args.storageId,
      organizationID: args.organizationID,
      name: args.name,
      status: "processing",
    });

    // Kick off background job to process text and embeddings
    await ctx.scheduler.runAfter(0, internal.files.processFile, {
      fileId,
      storageId: args.storageId,
    });

    return fileId;
  },
});

// 3. Process the file (Extract Text -> Chunk -> Embed -> Save chunks)
export const processFile = internalAction({
  args: {
    fileId: v.id("files"),
    storageId: v.id("_storage"),
  },
  handler: async (ctx, args) => {
    try {
      const url = await ctx.storage.getUrl(args.storageId);
      if (!url) throw new Error("File not found");

      const file = await ctx.runQuery(internal.system.AI.tools.searchKnowledgeBase.getFile, { id: args.fileId });
      if (!file) throw new Error("File record not found");

      // Fetch the file content
      const response = await fetch(url);
      const text = await response.text(); // Assuming simple text files for now

      await indexDocumentText(ctx, { fileId: args.fileId, organizationID: file.organizationID, text });

      await ctx.runMutation(internal.files.updateFileStatus, {
        fileId: args.fileId,
        status: "ready",
        text,
      });
    } catch (e) {
      console.error(e);
      await ctx.runMutation(internal.files.updateFileStatus, {
        fileId: args.fileId,
        status: "failed",
      });
    }
  },
});

// Re-chunk and re-embed a file from its stored text (e.g. after changing chunk size).
export const reindexFile = internalAction({
  args: { fileId: v.id("files") },
  handler: async (ctx, args): Promise<number> => {
    const file = await ctx.runQuery(internal.system.AI.tools.searchKnowledgeBase.getFile, { id: args.fileId });
    if (!file || !file.text) throw new Error("File has no stored text to index");
    return await indexDocumentText(ctx, { fileId: args.fileId, organizationID: file.organizationID, text: file.text });
  },
});

export const listReadyFileIds = internalQuery({
  args: {},
  handler: async (ctx) => {
    const files = await ctx.db.query("files").collect();
    return files.filter((f) => f.status === "ready" && f.text).map((f) => f._id);
  },
});

// One-off: `npx convex run files:reindexAll` after deploying chunked retrieval,
// so documents uploaded before this change get chunks too.
export const reindexAll = internalAction({
  args: {},
  handler: async (ctx): Promise<{ reindexed: number }> => {
    const ids = await ctx.runQuery(internal.files.listReadyFileIds, {});
    let done = 0;
    for (const fileId of ids) {
      await ctx.runAction(internal.files.reindexFile, { fileId });
      done++;
    }
    return { reindexed: done };
  },
});

export const updateFileStatus = internalMutation({
  args: {
    fileId: v.id("files"),
    status: v.union(v.literal("ready"), v.literal("failed")),
    text: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await ctx.db.patch(args.fileId, {
      status: args.status,
      text: args.text,
    });
  },
});

export const getMany = query({
  args: {
    organizationID: v.string(),
  },
  handler: async (ctx, args) => {
    await assertOrgAccess(ctx, args.organizationID);
    return await ctx.db
      .query("files")
      .withIndex("by_organizationID", (q) => q.eq("organizationID", args.organizationID))
      .collect();
  }
});

import { v } from "convex/values";
import { internalMutation, internalQuery } from "../_generated/server";

export const resolveInternal = internalMutation({
  args: {
    conversationID: v.id("conversations"),
  },
  handler: async (ctx, args) => {
    await ctx.db.patch(args.conversationID, { status: "resolved" });
  }
});

export const escalateInternal = internalMutation({
  args: {
    conversationID: v.id("conversations"),
  },
  handler: async (ctx, args) => {
    await ctx.db.patch(args.conversationID, { status: "escalated" });
  }
});

// Resolve the conversation (and therefore the tenant) that owns an agent thread.
// Used by AI tools so the organization is decided by the server, never by the model.
export const getByThreadInternal = internalQuery({
  args: { threadId: v.string() },
  handler: async (ctx, args) => {
    return await ctx.db
      .query("conversations")
      .withIndex("by_threadID", (q) => q.eq("threadID", args.threadId))
      .first();
  },
});

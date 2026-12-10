import { v } from "convex/values";
import { action, internalMutation, internalQuery, mutation, query } from "./_generated/server";
import { internal } from "./_generated/api";
import { supportAgent } from "./system/AI/agents/supportAgent";
import { authorizeConversation } from "./lib/conversationAccess";
import { deny } from "./lib/orgAccess";

// Widget visitors pass their contactSessionID; dashboard operators omit it and are
// authenticated through Clerk instead. See lib/conversationAccess.ts.

export const create = mutation({
  args: {
    conversationID: v.id("conversations"),
    contactSessionID: v.optional(v.id("contact_sessions")),
    content: v.string(),
    role: v.optional(v.union(v.literal("user"), v.literal("assistant"), v.literal("system"))),
  },
  handler: async (ctx, args) => {
    const { conversation, caller } = await authorizeConversation(
      ctx,
      args.conversationID,
      args.contactSessionID
    );
    if (!conversation) {
      throw new Error("Conversation not found");
    }

    const role = args.role ?? "user";
    // Visitors may only speak as themselves; they must not forge AI or operator replies.
    if (caller === "visitor" && role !== "user") {
      deny("Visitors can only send user messages");
    }

    const messageId = await ctx.db.insert("messages", {
      conversationID: args.conversationID,
      role,
      content: args.content,
    });

    // Increment unread count when a visitor sends a message (not operator/AI)
    if (role === "user") {
      const currentUnread = conversation.unreadCount ?? 0;
      await ctx.db.patch(args.conversationID, {
        unreadCount: currentUnread + 1,
      });
    }

    return messageId;
  },
});

export const getMany = query({
  args: {
    conversationID: v.id("conversations"),
    contactSessionID: v.optional(v.id("contact_sessions")),
  },
  handler: async (ctx, args) => {
    const { conversation } = await authorizeConversation(
      ctx,
      args.conversationID,
      args.contactSessionID
    );
    if (!conversation) return [];

    return await ctx.db
      .query("messages")
      .withIndex("by_conversationID", (q) => q.eq("conversationID", args.conversationID))
      .collect();
  },
});

// Only the chat widget triggers the AI, so a valid visitor session is always required
// (strict: not relaxed by the monitor switch, because this path costs LLM money).
export const generateAIResponse = action({
  args: {
    conversationID: v.id("conversations"),
    contactSessionID: v.id("contact_sessions"),
    message: v.string(),
  },
  handler: async (ctx, args) => {
    const conv = await ctx.runQuery(internal.messages.getVisitorConversationInternal, {
      conversationID: args.conversationID,
      contactSessionID: args.contactSessionID,
    });

    if (conv && conv.threadID) {
      try {
        const { thread } = await supportAgent.continueThread(ctx, { threadId: conv.threadID });
        const result = await thread.generateText({
          prompt: args.message,
        });
        const replyText = result.text?.trim();
        if (replyText) {
          await ctx.runMutation(internal.messages.saveAssistantReplyInternal, {
            conversationID: args.conversationID,
            content: replyText,
          });
        }
        // Observability: which tools did the agent call? (check in Convex logs that it searches before answering)
        try {
          const tools = ((result as any)?.steps ?? []).flatMap((st: any) => (st?.toolCalls ?? []).map((c: any) => c?.toolName));
          console.log(JSON.stringify({ event: "agent_run", conversationID: args.conversationID, tools }));
        } catch {
          /* logging must never break a reply */
        }
      } catch (e) {
        console.error("Agent run failed:", e);
      }
    }
  },
});

export const saveAssistantReplyInternal = internalMutation({
  args: {
    conversationID: v.id("conversations"),
    content: v.string(),
  },
  handler: async (ctx, args) => {
    return await ctx.db.insert("messages", {
      conversationID: args.conversationID,
      role: "assistant",
      content: args.content,
    });
  },
});

// Internal only: previously a public query (getConversationDetails) that returned any
// conversation to anyone who knew its ID.
export const getVisitorConversationInternal = internalQuery({
  args: {
    conversationID: v.id("conversations"),
    contactSessionID: v.id("contact_sessions"),
  },
  handler: async (ctx, args) => {
    const { conversation } = await authorizeConversation(
      ctx,
      args.conversationID,
      args.contactSessionID,
      { strict: true }
    );
    return conversation;
  },
});

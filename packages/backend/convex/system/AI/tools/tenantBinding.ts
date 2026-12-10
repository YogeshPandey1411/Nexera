import { z } from "zod";
import { internal } from "../../../_generated/api";

/**
 * Tool input schemas.
 *
 * SECURITY: none of these accept an organization or conversation ID. Anything the
 * model supplies can be wrong or manipulated by a user's prompt ("search org X"),
 * so tenant identity is always derived server-side from the agent thread.
 */
export const toolInputSchemas = {
  searchKnowledgeBase: z.object({
    query: z.string().describe("The search query to find relevant info"),
  }),
  resolveConversation: z.object({}),
  escalateConversation: z.object({}),
};

// Minimal slice of the agent ToolCtx that we need (keeps this unit-testable).
export type TenantToolCtx = {
  threadId?: string;
  runQuery: (ref: any, args: any) => Promise<any>;
  runAction: (ref: any, args: any) => Promise<any>;
};

export type Tenant = { organizationID: string; conversationID: string };

/** Look up the tenant that owns the current agent thread. Returns null if unknown. */
export async function resolveTenantFromThread(ctx: TenantToolCtx): Promise<Tenant | null> {
  if (!ctx.threadId) return null;
  const conversation = await ctx.runQuery(
    internal.system.conversations.getByThreadInternal,
    { threadId: ctx.threadId }
  );
  if (!conversation) return null;
  return { organizationID: conversation.organizationID, conversationID: conversation._id };
}

/** Knowledge-base search, always scoped to the thread's own organization. */
export async function searchForThread(ctx: TenantToolCtx, input: { query: string }) {
  const tenant = await resolveTenantFromThread(ctx);
  if (!tenant) {
    return "Unable to identify which organization this chat belongs to. Escalate to a human.";
  }
  return await ctx.runAction(internal.system.AI.tools.searchKnowledgeBase.search, {
    query: input.query,
    organizationID: tenant.organizationID, // from the server, NOT from the model
  });
}

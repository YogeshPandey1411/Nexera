import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { assertOrgAccess, deny, requireIdentity } from "./orgAccess";

type Ctx = QueryCtx | MutationCtx;
export type Caller = "visitor" | "operator";

/**
 * Decide who is allowed to touch a conversation's messages.
 *
 *  - Visitor (chat widget): must present the contact session that owns the
 *    conversation, and the session must not be expired.
 *  - Operator (dashboard): must be signed in and belong to the conversation's organization.
 *
 * `strict` ignores the ORG_AUTH_MODE=monitor rollout switch. Use it for expensive
 * or irreversible paths (e.g. triggering the AI).
 */
export async function authorizeConversation(
  ctx: Ctx,
  conversationID: Id<"conversations">,
  contactSessionID?: Id<"contact_sessions">,
  opts: { strict?: boolean } = {}
): Promise<{ conversation: Doc<"conversations"> | null; caller: Caller }> {
  const fail = (message: string) => {
    if (opts.strict) throw new Error(message);
    deny(message);
  };

  if (contactSessionID) {
    const [session, conversation] = await Promise.all([
      ctx.db.get(contactSessionID),
      ctx.db.get(conversationID),
    ]);
    const ok =
      !!session &&
      !!conversation &&
      session.expiresAt >= Date.now() &&
      conversation.contactSessionID === session._id &&
      conversation.organizationID === session.organizationID;
    // One message for every failure, so IDs cannot be probed for existence.
    if (!ok) fail("Invalid or expired session");
    return { conversation, caller: "visitor" };
  }

  if (opts.strict) throw new Error("A valid chat session is required");
  const identity = await requireIdentity(ctx);
  const conversation = await ctx.db.get(conversationID);
  if (!conversation) throw new Error("Conversation not found");
  if (identity) await assertOrgAccess(ctx, conversation.organizationID);
  return { conversation, caller: "operator" };
}

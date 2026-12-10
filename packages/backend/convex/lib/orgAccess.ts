import type { MutationCtx, QueryCtx } from "../_generated/server";

declare var process: { env: Record<string, string | undefined> };

/**
 * Operator-side access control.
 *
 * Every dashboard function must prove (a) the caller is signed in and
 * (b) the caller belongs to the organization whose data is being touched.
 * The organization ID sent by the browser is only a *claim* to verify, never trusted.
 *
 * Rollout switch: set the Convex env var ORG_AUTH_MODE=monitor to log violations
 * instead of blocking (useful for checking real Clerk data before enforcing).
 * Default is to enforce.
 */
type Ctx = QueryCtx | MutationCtx;

function isMonitorMode() {
  return process.env.ORG_AUTH_MODE === "monitor";
}

export function deny(message: string) {
  if (isMonitorMode()) {
    console.warn(`[org-auth monitor] would block: ${message}`);
    return;
  }
  throw new Error(message);
}

/** The organization on the caller's Clerk token, if the JWT template includes it. */
function orgFromClaims(identity: Record<string, any>): string | undefined {
  return identity.org_id ?? identity.orgId ?? identity.o?.id ?? undefined;
}

export async function requireIdentity(ctx: Ctx) {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) {
    deny("Not authenticated");
    return null;
  }
  return identity;
}

export async function assertOrgAccess(ctx: Ctx, organizationID: string) {
  const identity = await requireIdentity(ctx);
  if (!identity) return null;

  // Prefer the active organization on the token; fall back to the membership
  // synced from Clerk webhooks into the users table.
  let callerOrg = orgFromClaims(identity as Record<string, any>);
  if (!callerOrg) {
    const user = await ctx.db
      .query("users")
      .withIndex("by_clerk_id", (q) => q.eq("clerkId", identity.subject))
      .unique();
    callerOrg = user?.orgId;
  }

  if (callerOrg !== organizationID) {
    deny("Not authorized for this organization");
  }
  return identity;
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Compute the expected server-to-server webhook token (never accepts raw secrets over RPC). */
export async function computeWebhookToken(secret: string): Promise<string> {
  const bytes = new TextEncoder().encode(`nexera-internal:${secret}`);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** Verify server-to-server webhook mutations (Clerk / Razorpay sync routes). */
export async function assertWebhookToken(token?: string): Promise<void> {
  const secret = process.env.INTERNAL_WEBHOOK_SECRET || process.env.CLERK_SECRET_KEY;
  if (!secret) throw new Error("Unauthorized: webhook secret not configured");
  if (!token) throw new Error("Unauthorized: missing webhook token");
  const expected = await computeWebhookToken(secret);
  if (!constantTimeEqual(token, expected)) {
    throw new Error("Unauthorized: invalid webhook token");
  }
}

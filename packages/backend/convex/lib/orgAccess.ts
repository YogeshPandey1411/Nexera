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

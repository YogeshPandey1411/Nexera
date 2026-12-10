import { convexTest } from "convex-test";

/** Two tenants, each with a conversation (bound to an agent thread) and a document. */
export async function seed(t: ReturnType<typeof convexTest>) {
  return await t.run(async (ctx) => {
    const out: Record<string, any> = {};
    for (const org of ["org_A", "org_B"]) {
      const sessionId = await ctx.db.insert("contact_sessions", {
        organizationID: org,
        name: `visitor ${org}`,
        email: `${org}@example.com`,
        expiresAt: Date.now() + 3_600_000,
      });
      out[`sess_${org}`] = sessionId;
      out[`conv_${org}`] = await ctx.db.insert("conversations", {
        organizationID: org,
        contactSessionID: sessionId,
        threadID: `thread_${org}`,
        status: "unresolved",
        unreadCount: 3,
      });
      const storageId = await ctx.storage.store(new Blob([`secret doc of ${org}`]));
      out[`file_${org}`] = await ctx.db.insert("files", {
        organizationID: org,
        storageId,
        name: `${org}-secrets.txt`,
        status: "ready",
        text: `secret doc of ${org}`,
      });
    }
    await ctx.db.insert("users", { clerkId: "user_B_fallback", email: "b@example.com", orgId: "org_B" });
    return out;
  });
}


import { v } from "convex/values";
import { query } from "./_generated/server";
import { assertOrgAccess } from "./lib/orgAccess";

export const getSubscription = query({
  args: {
    organizationID: v.string(),
  },
  handler: async (ctx, args) => {
    await assertOrgAccess(ctx, args.organizationID);
    const subscription = await ctx.db
      .query("subscriptions")
      .withIndex("by_organizationID", (q) =>
        q.eq("organizationID", args.organizationID)
      )
      .first();

    return subscription;
  },
});

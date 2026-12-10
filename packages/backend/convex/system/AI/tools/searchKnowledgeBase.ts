import { v } from "convex/values";
import { internalAction, internalQuery } from "../../../_generated/server";
import { NO_RESULTS_MESSAGE } from "../../../lib/prompts";
import { formatContext } from "../../../lib/retrievalMath";
import { parseStrategy, retrieveChunks } from "../retrieval";

declare var process: { env: Record<string, string | undefined> };

// Called by the agent's search tool. organizationID is supplied by the server
// (see tenantBinding.ts), never by the model. The strategy is a deployment setting
// (RETRIEVAL_STRATEGY: dense | keyword | hybrid | hybrid_rerank, default hybrid).
export const search = internalAction({
  args: {
    organizationID: v.string(),
    query: v.string(),
  },
  handler: async (ctx, args) => {
    const { chunks } = await retrieveChunks(ctx, {
      organizationID: args.organizationID,
      query: args.query,
      strategy: parseStrategy(process.env.RETRIEVAL_STRATEGY),
    });
    if (chunks.length === 0) {
      return NO_RESULTS_MESSAGE;
    }
    return formatContext(chunks);
  },
});

export const getFile = internalQuery({
  args: { id: v.id("files") },
  handler: async (ctx, args) => {
    return await ctx.db.get(args.id);
  },
});

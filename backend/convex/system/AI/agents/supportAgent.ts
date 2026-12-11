import { Agent, createTool, stepCountIs } from "@convex-dev/agent";
import { google } from "@ai-sdk/google";
import { internal, components } from "../../../_generated/api";
import { GEMINI_CHAT_MODEL } from "../../../lib/gemini";
import { supportAgentInstructions } from "../../../lib/prompts";
import { resolveTenantFromThread, searchForThread, toolInputSchemas } from "../tools/tenantBinding";

export const supportAgent: Agent<any, any> = new Agent(components.agent, {
  name: "supportAgent",
  instructions: supportAgentInstructions(),
  languageModel: google(GEMINI_CHAT_MODEL),
  stopWhen: stepCountIs(5),
  tools: {
    resolveConversation: createTool({
      description: "Mark the current conversation as resolved if the user's problem is completely solved.",
      inputSchema: toolInputSchemas.resolveConversation,
      execute: async (ctx) => {
        const tenant = await resolveTenantFromThread(ctx);
        if (!tenant) return "Could not identify this conversation.";
        await ctx.runMutation(internal.system.conversations.resolveInternal, {
          conversationID: tenant.conversationID as any,
        });
        return "Conversation resolved successfully.";
      },
    }),
    escalateConversation: createTool({
      description: "Escalate the current conversation to a human operator if you cannot help the user.",
      inputSchema: toolInputSchemas.escalateConversation,
      execute: async (ctx) => {
        const tenant = await resolveTenantFromThread(ctx);
        if (!tenant) return "Could not identify this conversation.";
        await ctx.runMutation(internal.system.conversations.escalateInternal, {
          conversationID: tenant.conversationID as any,
        });
        return "Conversation escalated to a human. Stop talking now.";
      },
    }),
    searchKnowledgeBase: createTool({
      description: "Search the current organization's uploaded documentation. ALWAYS call this before answering questions about its product, pricing, policies, setup or troubleshooting.",
      inputSchema: toolInputSchemas.searchKnowledgeBase,
      execute: async (ctx, input) => searchForThread(ctx, input),
    }),
  },
});

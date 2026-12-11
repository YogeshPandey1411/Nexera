/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as calls from "../calls.js";
import type * as chunks from "../chunks.js";
import type * as contact_sessions from "../contact_sessions.js";
import type * as conversations from "../conversations.js";
import type * as eval_dataset from "../eval/dataset.js";
import type * as eval_report from "../eval/report.js";
import type * as eval_runner from "../eval/runner.js";
import type * as eval_seed from "../eval/seed.js";
import type * as files from "../files.js";
import type * as http from "../http.js";
import type * as lib_chunking from "../lib/chunking.js";
import type * as lib_conversationAccess from "../lib/conversationAccess.js";
import type * as lib_embeddings from "../lib/embeddings.js";
import type * as lib_evalMetrics from "../lib/evalMetrics.js";
import type * as lib_gemini from "../lib/gemini.js";
import type * as lib_indexing from "../lib/indexing.js";
import type * as lib_orgAccess from "../lib/orgAccess.js";
import type * as lib_prompts from "../lib/prompts.js";
import type * as lib_retrievalMath from "../lib/retrievalMath.js";
import type * as messages from "../messages.js";
import type * as organizations from "../organizations.js";
import type * as private_analytics from "../private/analytics.js";
import type * as private_billing from "../private/billing.js";
import type * as private_conversations from "../private/conversations.js";
import type * as subscriptions from "../subscriptions.js";
import type * as system_AI_agents_supportAgent from "../system/AI/agents/supportAgent.js";
import type * as system_AI_retrieval from "../system/AI/retrieval.js";
import type * as system_AI_tools_searchKnowledgeBase from "../system/AI/tools/searchKnowledgeBase.js";
import type * as system_AI_tools_tenantBinding from "../system/AI/tools/tenantBinding.js";
import type * as system_conversations from "../system/conversations.js";
import type * as telemetry from "../telemetry.js";
import type * as users from "../users.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  calls: typeof calls;
  chunks: typeof chunks;
  contact_sessions: typeof contact_sessions;
  conversations: typeof conversations;
  "eval/dataset": typeof eval_dataset;
  "eval/report": typeof eval_report;
  "eval/runner": typeof eval_runner;
  "eval/seed": typeof eval_seed;
  files: typeof files;
  http: typeof http;
  "lib/chunking": typeof lib_chunking;
  "lib/conversationAccess": typeof lib_conversationAccess;
  "lib/embeddings": typeof lib_embeddings;
  "lib/evalMetrics": typeof lib_evalMetrics;
  "lib/gemini": typeof lib_gemini;
  "lib/indexing": typeof lib_indexing;
  "lib/orgAccess": typeof lib_orgAccess;
  "lib/prompts": typeof lib_prompts;
  "lib/retrievalMath": typeof lib_retrievalMath;
  messages: typeof messages;
  organizations: typeof organizations;
  "private/analytics": typeof private_analytics;
  "private/billing": typeof private_billing;
  "private/conversations": typeof private_conversations;
  subscriptions: typeof subscriptions;
  "system/AI/agents/supportAgent": typeof system_AI_agents_supportAgent;
  "system/AI/retrieval": typeof system_AI_retrieval;
  "system/AI/tools/searchKnowledgeBase": typeof system_AI_tools_searchKnowledgeBase;
  "system/AI/tools/tenantBinding": typeof system_AI_tools_tenantBinding;
  "system/conversations": typeof system_conversations;
  telemetry: typeof telemetry;
  users: typeof users;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {
  agent: import("@convex-dev/agent/_generated/component.js").ComponentApi<"agent">;
};

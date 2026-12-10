import { createGoogleGenerativeAI, google } from "@ai-sdk/google";

declare var process: { env: Record<string, string | undefined> };

export const GEMINI_CHAT_MODEL = "gemini-3.5-flash-lite";
export const GEMINI_EMBEDDING_MODEL = "gemini-embedding-001";
export const GEMINI_EMBEDDING_DIMENSIONS = 1536;

/**
 * Returns a Google Generative AI provider configured from Convex environment variables.
 * Prefers GOOGLE_GENERATIVE_AI_API_KEY (default for @ai-sdk/google) and falls back to GEMINI_API_KEY.
 */
export function getGoogleProvider() {
  const apiKey = process.env.GOOGLE_GENERATIVE_AI_API_KEY || process.env.GEMINI_API_KEY;
  return apiKey ? createGoogleGenerativeAI({ apiKey }) : google;
}

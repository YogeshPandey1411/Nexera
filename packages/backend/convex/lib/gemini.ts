import { createGoogleGenerativeAI, google } from "@ai-sdk/google";

declare var process: { env: Record<string, string | undefined> };

export const GEMINI_CHAT_MODEL = "gemini-3.5-flash-lite";
// Stronger Flash models (e.g. gemini-3.5-flash) are capped at 20 RPD on Google AI Studio Free Tier,
// so default to gemini-3.5-flash-lite for multi-hundred-call runs; override via EVAL_JUDGE_MODEL when higher quota is available.
export const GEMINI_JUDGE_MODEL = "gemini-3.5-flash-lite";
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

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Retries transient 429 / quota-window errors from Gemini free tier, honouring
 * "Please retry in Xs" hints when present. Keeps latency measurements clean when wrapped around timed calls.
 */
export async function withRateLimitRetry<T>(fn: () => Promise<T>, maxRetries = 4): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (err: any) {
      const msg = String(err?.message ?? "") + " " + String(err?.lastError?.message ?? "") + " " + String(err?.responseBody ?? "");
      const status = err?.statusCode ?? err?.lastError?.statusCode;
      const isDailyQuota = /PerDay|GenerateRequestsPerDay/i.test(msg);
      const isRateLimit = status === 429 || /429|quota exceeded|rate limit|resource_exhausted/i.test(msg);
      if (isDailyQuota || !isRateLimit || attempt >= maxRetries) throw err;
      const match = msg.match(/retry in\s+([\d.]+)s/i);
      const parsedMs = match ? Math.ceil(Number(match[1]) * 1000) + 1500 : 15_000 * (attempt + 1);
      if (parsedMs > 120_000) throw err; // do not hang Convex action on multi-hour quota resets
      await sleep(Math.min(65_000, parsedMs));
    }
  }
}

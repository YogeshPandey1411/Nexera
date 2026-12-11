import { NextResponse } from "next/server";

const DEFAULT_LIVE_MODEL = "gemini-2.5-flash-native-audio-latest";

/**
 * POST /api/gemini-token
 *
 * Returns a short-lived ephemeral auth token for the Gemini Live API (`v1alpha/auth_tokens`).
 * The actual GEMINI_API_KEY stays server-side — never exposed to the browser.
 */
export async function POST(req: Request) {
  const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_GENERATIVE_AI_API_KEY;
  if (!apiKey) {
    return NextResponse.json({ error: "GEMINI_API_KEY not configured" }, { status: 500 });
  }

  try {
    const body = await req.json().catch(() => ({}));
    const rawModel = typeof body.model === "string" && body.model.trim() ? body.model.trim() : DEFAULT_LIVE_MODEL;
    // Upgrade legacy model IDs that are unavailable on newer keys
    const legacy = new Set(["gemini-2.0-flash-live-001", "gemini-2.5-flash-preview-native-audio-dialog"]);
    const model = legacy.has(rawModel) ? DEFAULT_LIVE_MODEL : rawModel;

    const expireTime = new Date(Date.now() + 30 * 60 * 1000).toISOString();
    const newSessionExpireTime = new Date(Date.now() + 60 * 1000).toISOString();

    const tokenRes = await fetch(
      "https://generativelanguage.googleapis.com/v1alpha/auth_tokens",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey,
        },
        body: JSON.stringify({
          uses: 1,
          expireTime,
          newSessionExpireTime,
          bidiGenerateContentSetup: {
            model: `models/${model}`,
          },
        }),
      }
    );

    if (!tokenRes.ok) {
      const err = await tokenRes.text();
      console.error("[gemini-token] Token fetch failed:", tokenRes.status, err);
      return NextResponse.json({ error: "Failed to get Gemini token" }, { status: 502 });
    }

    const { name: token } = await tokenRes.json();
    return NextResponse.json({ token, model });
  } catch (e) {
    console.error("[gemini-token] Error:", e);
    return NextResponse.json({ error: "Internal error" }, { status: 500 });
  }
}

import { NextResponse } from "next/server";

const GEMINI_VOICE_MODEL = "gemini-3.5-flash-lite";

export async function POST(req: Request) {
  const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_GENERATIVE_AI_API_KEY;
  if (!apiKey) {
    return NextResponse.json(
      { error: "GEMINI_API_KEY is not configured on the web server." },
      { status: 500 }
    );
  }

  try {
    const formData = await req.formData();
    const audio = formData.get("audio");

    if (!(audio instanceof Blob) || audio.size === 0) {
      return NextResponse.json({ error: "No audio recording received." }, { status: 400 });
    }

    const bytes = Buffer.from(await audio.arrayBuffer());
    const rawMime = audio.type || "audio/webm";
    const mimeType = rawMime.split(";")[0]?.trim() || "audio/webm";

    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_VOICE_MODEL}:generateContent`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey,
        },
        body: JSON.stringify({
          contents: [
            {
              role: "user",
              parts: [
                {
                  text: "Transcribe the spoken audio accurately into plain text. Return only the transcription with no quotes or commentary. If there is no speech, return an empty string.",
                },
                {
                  inlineData: {
                    mimeType,
                    data: bytes.toString("base64"),
                  },
                },
              ],
            },
          ],
          generationConfig: {
            temperature: 0,
          },
        }),
      }
    );

    if (!res.ok) {
      const errText = await res.text();
      console.error("[gemini-voice] Gemini API error:", res.status, errText);
      return NextResponse.json(
        { error: `Gemini voice request failed (${res.status}).` },
        { status: 502 }
      );
    }

    const data = await res.json();
    const text = (data?.candidates?.[0]?.content?.parts ?? [])
      .map((p: { text?: string }) => p?.text ?? "")
      .join("")
      .trim();

    return NextResponse.json({ text });
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : "Failed to process voice input";
    console.error("[gemini-voice] Error:", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

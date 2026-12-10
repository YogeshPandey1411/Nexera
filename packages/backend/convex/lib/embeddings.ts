import { OpenAI } from "openai";

export const EMBEDDING_MODEL = "text-embedding-3-small"; // 1536 dimensions, matches schema

/** Embed texts in batches. Output order matches input order. */
export async function embedTexts(texts: string[], batchSize = 64): Promise<number[][]> {
  if (texts.length === 0) return [];
  const openai = new OpenAI();
  const out: number[][] = [];
  for (let i = 0; i < texts.length; i += batchSize) {
    const res = await openai.embeddings.create({
      input: texts.slice(i, i + batchSize),
      model: EMBEDDING_MODEL,
    });
    for (const item of res.data) out.push(item.embedding);
  }
  if (out.length !== texts.length) throw new Error("Embedding count mismatch");
  return out;
}

import { embedMany } from "ai";
import { GEMINI_EMBEDDING_DIMENSIONS, GEMINI_EMBEDDING_MODEL, getGoogleProvider } from "./gemini";

export const EMBEDDING_MODEL = GEMINI_EMBEDDING_MODEL; // 1536 dimensions via outputDimensionality, matches schema

/** Embed texts in batches. Output order matches input order. */
export async function embedTexts(texts: string[], batchSize = 64): Promise<number[][]> {
  if (texts.length === 0) return [];
  const provider = getGoogleProvider();
  const model = provider.embedding(EMBEDDING_MODEL);
  const out: number[][] = [];
  for (let i = 0; i < texts.length; i += batchSize) {
    const { embeddings } = await embedMany({
      model,
      values: texts.slice(i, i + batchSize),
      providerOptions: {
        google: { outputDimensionality: GEMINI_EMBEDDING_DIMENSIONS },
      },
    });
    for (const embedding of embeddings) out.push(embedding);
  }
  if (out.length !== texts.length) throw new Error("Embedding count mismatch");
  return out;
}

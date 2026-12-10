import type { Id } from "../_generated/dataModel";
import type { ActionCtx } from "../_generated/server";
import { internal } from "../_generated/api";
import { chunkText, DEFAULT_MAX_CHARS, DEFAULT_OVERLAP_CHARS, type ChunkOptions } from "./chunking";
import { embedTexts } from "./embeddings";

declare var process: { env: Record<string, string | undefined> };

/** Tunable per deployment (these are the knobs the chunking experiments vary). */
export function chunkOptionsFromEnv() {
  return {
    maxChars: Number(process.env.CHUNK_MAX_CHARS) || DEFAULT_MAX_CHARS,
    overlapChars: process.env.CHUNK_OVERLAP_CHARS !== undefined && process.env.CHUNK_OVERLAP_CHARS !== ""
      ? Number(process.env.CHUNK_OVERLAP_CHARS)
      : DEFAULT_OVERLAP_CHARS,
  };
}

/** Chunk, embed and store a document. Replaces any previous chunks for the file. */
export async function indexDocumentText(
  ctx: ActionCtx,
  args: { fileId: Id<"files">; organizationID: string; text: string },
  options?: ChunkOptions // overrides the env settings (used by chunk-size experiments)
): Promise<number> {
  const pieces = chunkText(args.text, { ...chunkOptionsFromEnv(), ...options });
  if (pieces.length === 0) throw new Error("No text content to index");

  await ctx.runMutation(internal.chunks.deleteForFile, { fileId: args.fileId });

  const BATCH = 32;
  for (let i = 0; i < pieces.length; i += BATCH) {
    const slice = pieces.slice(i, i + BATCH);
    const embeddings = await embedTexts(slice);
    await ctx.runMutation(internal.chunks.insertBatch, {
      fileId: args.fileId,
      organizationID: args.organizationID,
      chunks: slice.map((text, j) => ({ chunkIndex: i + j, text, embedding: embeddings[j]! })),
    });
  }
  return pieces.length;
}

/**
 * Split a document into overlapping chunks for retrieval.
 *
 * Why: embedding a whole document (the old behaviour) averages every topic in it
 * into one vector and discards everything past the model's input limit. Smaller,
 * self-contained chunks retrieve far more precisely and keep the prompt short.
 *
 * Strategy: prefer paragraph boundaries, then sentence boundaries, and hard-split
 * only as a last resort. Each chunk starts with a short tail of the previous chunk
 * (overlap) so an answer that straddles a boundary is not lost.
 * Every chunk is guaranteed to be <= maxChars.
 */
export type ChunkOptions = { maxChars?: number; overlapChars?: number };

export const DEFAULT_MAX_CHARS = 1000;
export const DEFAULT_OVERLAP_CHARS = 200;

export function chunkText(text: string, options: ChunkOptions = {}): string[] {
  const maxChars = Math.max(100, Math.floor(options.maxChars ?? DEFAULT_MAX_CHARS));
  const overlap = Math.max(
    0,
    Math.min(Math.floor(options.overlapChars ?? DEFAULT_OVERLAP_CHARS), Math.floor(maxChars / 2))
  );
  const unitMax = maxChars - overlap; // room left for new text once the overlap is prepended

  const normalized = text.replace(/\r\n?/g, "\n").trim();
  if (!normalized) return [];

  // 1. Break into units no longer than unitMax (paragraph -> sentence -> hard split).
  const units: string[] = [];
  for (const paragraph of normalized.split(/\n{2,}/)) {
    const p = paragraph.replace(/\s+/g, " ").trim();
    if (!p) continue;
    if (p.length <= unitMax) {
      units.push(p);
      continue;
    }
    for (const sentence of p.split(/(?<=[.!?])\s+/)) {
      if (sentence.length <= unitMax) {
        units.push(sentence);
      } else {
        for (let i = 0; i < sentence.length; i += unitMax) {
          units.push(sentence.slice(i, i + unitMax));
        }
      }
    }
  }

  // 2. Pack units greedily; start each new chunk with the previous chunk's tail.
  const chunks: string[] = [];
  let current = "";
  let carried = ""; // overlap text already at the start of `current`

  const tailOf = (chunk: string) => {
    if (overlap === 0 || chunk.length <= overlap) return overlap === 0 ? "" : chunk;
    const tail = chunk.slice(chunk.length - overlap);
    const firstSpace = tail.indexOf(" ");
    return firstSpace > 0 ? tail.slice(firstSpace + 1) : tail; // start on a word boundary
  };

  for (const unit of units) {
    const candidate = current ? `${current} ${unit}` : unit;
    if (candidate.length <= maxChars) {
      current = candidate;
      continue;
    }
    if (current.length > carried.length) chunks.push(current);
    carried = tailOf(current);
    const withOverlap = carried ? `${carried} ${unit}` : unit;
    if (withOverlap.length <= maxChars) {
      current = withOverlap;
    } else {
      current = unit;
      carried = "";
    }
  }
  if (current && current.length > carried.length) chunks.push(current);

  return chunks;
}

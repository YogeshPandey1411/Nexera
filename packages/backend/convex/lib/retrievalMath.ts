/** Pure helpers for retrieval: rank fusion, re-rank parsing, query terms, prompt context. */

/**
 * Reciprocal Rank Fusion: merges several ranked lists (e.g. dense + keyword) without
 * needing their scores to be comparable. score(id) = sum over lists of 1 / (k + rank).
 * Ties are broken by best rank, then by first appearance, so output is deterministic.
 */
export function reciprocalRankFusion(
  lists: string[][],
  k = 60
): { id: string; score: number }[] {
  const scores = new Map<string, { score: number; best: number; first: number }>();
  let order = 0;
  for (const list of lists) {
    list.forEach((id, i) => {
      const rank = i + 1;
      const entry = scores.get(id) ?? { score: 0, best: Infinity, first: order++ };
      entry.score += 1 / (k + rank);
      entry.best = Math.min(entry.best, rank);
      scores.set(id, entry);
    });
  }
  return [...scores.entries()]
    .sort((a, b) => b[1].score - a[1].score || a[1].best - b[1].best || a[1].first - b[1].first)
    .map(([id, e]) => ({ id, score: e.score }));
}

/** Parse the LLM re-ranker's JSON reply. Returns null if it is unusable (caller falls back). */
export function parseRerankScores(raw: string, expected: number): number[] | null {
  try {
    const json = raw.replace(/^```(?:json)?\s*|\s*```$/g, "").trim();
    const parsed = JSON.parse(json);
    const scores = Array.isArray(parsed) ? parsed : parsed?.scores;
    if (!Array.isArray(scores) || scores.length !== expected) return null;
    if (!scores.every((s) => typeof s === "number" && Number.isFinite(s))) return null;
    return scores.map((s) => Math.max(0, Math.min(10, s)));
  } catch {
    return null;
  }
}

const STOPWORDS = new Set([
  "the", "and", "for", "are", "but", "not", "you", "your", "can", "how", "what", "when",
  "where", "why", "who", "does", "did", "has", "have", "had", "with", "this", "that",
  "from", "into", "about", "will", "would", "could", "should", "its", "our", "any", "there",
]);

/** Turn a natural-language question into a short list of search terms for BM25. */
export function toSearchTerms(query: string, maxTerms = 16): string {
  const seen = new Set<string>();
  for (const raw of query.toLowerCase().split(/[^a-z0-9_/.-]+/)) {
    const term = raw.replace(/^[./-]+|[./-]+$/g, "").slice(0, 32);
    if (term.length > 2 && !STOPWORDS.has(term)) seen.add(term);
    if (seen.size >= maxTerms) break;
  }
  return [...seen].join(" ");
}

export type ContextChunk = { fileName: string; chunkIndex: number; text: string };

/** Format retrieved chunks for the model, labelled so answers can cite their source. */
export function formatContext(chunks: ContextChunk[]): string {
  return chunks
    .map((c) => `--- Source: ${c.fileName} (excerpt ${c.chunkIndex + 1}) ---\n${c.text}`)
    .join("\n\n");
}

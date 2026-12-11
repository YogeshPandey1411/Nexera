import { describe, expect, it } from "vitest";
import { formatContext, parseRerankScores, reciprocalRankFusion, toSearchTerms } from "../convex/lib/retrievalMath";

describe("reciprocalRankFusion", () => {
  it("rewards items ranked well in both lists", () => {
    const fused = reciprocalRankFusion([["a", "b", "c"], ["c", "a", "d"]]);
    expect(fused.map((f) => f.id)).toEqual(["a", "c", "b", "d"]);
  });

  it("surfaces items found by only one retriever", () => {
    const ids = reciprocalRankFusion([["dense1"], ["kw1"]]).map((f) => f.id);
    expect(ids).toContain("dense1");
    expect(ids).toContain("kw1");
  });

  it("handles empty lists and is deterministic on ties", () => {
    expect(reciprocalRankFusion([[], []])).toEqual([]);
    expect(reciprocalRankFusion([["x"], ["y"]]).map((f) => f.id)).toEqual(["x", "y"]);
  });

  it("computes 1/(k+rank) scores", () => {
    const [top] = reciprocalRankFusion([["a"], ["a"]], 60);
    expect(top!.score).toBeCloseTo(2 / 61, 10);
  });
});

describe("parseRerankScores", () => {
  it("parses a valid reply, including code fences", () => {
    expect(parseRerankScores('{"scores":[9,2,5]}', 3)).toEqual([9, 2, 5]);
    expect(parseRerankScores('```json\n{"scores":[1,2]}\n```', 2)).toEqual([1, 2]);
  });

  it("clamps scores into 0..10", () => {
    expect(parseRerankScores('{"scores":[-3,42]}', 2)).toEqual([0, 10]);
  });

  it("rejects unusable replies so the caller can fall back", () => {
    expect(parseRerankScores("not json", 2)).toBeNull();
    expect(parseRerankScores('{"scores":[1]}', 2)).toBeNull();
    expect(parseRerankScores('{"scores":["a","b"]}', 2)).toBeNull();
    expect(parseRerankScores('{"other":1}', 1)).toBeNull();
  });
});

describe("toSearchTerms", () => {
  it("drops stopwords and short words, keeps meaningful words", () => {
    expect(toSearchTerms("How do I connect my Slack workspace to the /users endpoint?")).toBe("connect slack workspace users endpoint");
  });

  it("caps the number and length of terms", () => {
    const many = Array.from({ length: 40 }, (_, i) => `term${i}`).join(" ");
    expect(toSearchTerms(many).split(" ")).toHaveLength(16);
    expect(toSearchTerms("a".repeat(100)).length).toBeLessThanOrEqual(32);
  });

  it("returns an empty string when nothing searchable remains", () => {
    expect(toSearchTerms("how do you?")).toBe("");
  });
});

describe("formatContext", () => {
  it("labels each excerpt with its source file", () => {
    const out = formatContext([{ fileName: "faq.txt", chunkIndex: 0, text: "Reset via Settings." }]);
    expect(out).toBe("--- Source: faq.txt (excerpt 1) ---\nReset via Settings.");
  });
});

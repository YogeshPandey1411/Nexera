import { describe, expect, it } from "vitest";
import { chunkText } from "../convex/lib/chunking";

const sentences = (n: number) => Array.from({ length: n }, (_, i) => `Sentence number ${i + 1} explains feature ${i + 1} in detail.`);

describe("chunkText", () => {
  it("returns nothing for empty or whitespace text", () => {
    expect(chunkText("")).toEqual([]);
    expect(chunkText("   \n\n  ")).toEqual([]);
  });

  it("keeps a short document as a single chunk", () => {
    expect(chunkText("Reset your password from Settings.")).toEqual(["Reset your password from Settings."]);
  });

  it("never produces a chunk longer than maxChars", () => {
    const text = sentences(200).join(" ");
    for (const maxChars of [100, 300, 1000]) {
      const chunks = chunkText(text, { maxChars, overlapChars: Math.floor(maxChars / 5) });
      expect(chunks.length).toBeGreaterThan(1);
      for (const c of chunks) expect(c.length).toBeLessThanOrEqual(maxChars);
    }
  });

  it("loses no content: every sentence appears in at least one chunk", () => {
    const list = sentences(120);
    const chunks = chunkText(list.join(" "), { maxChars: 400, overlapChars: 80 });
    for (const s of list) expect(chunks.some((c) => c.includes(s)), s).toBe(true);
  });

  it("overlaps consecutive chunks so boundary-straddling answers survive", () => {
    const chunks = chunkText(sentences(60).join(" "), { maxChars: 300, overlapChars: 80 });
    for (let i = 1; i < chunks.length; i++) {
      const tail = chunks[i - 1]!.split(" ").slice(-3).join(" ");
      expect(chunks[i]!.includes(tail), `chunk ${i} should repeat the end of chunk ${i - 1}`).toBe(true);
    }
  });

  it("prefers paragraph boundaries", () => {
    const para = (n: number) => `Paragraph ${n}. ` + "word ".repeat(30).trim() + ".";
    const chunks = chunkText([para(1), para(2), para(3)].join("\n\n"), { maxChars: 260, overlapChars: 0 });
    expect(chunks).toHaveLength(3);
    expect(chunks[0]!.startsWith("Paragraph 1")).toBe(true);
    expect(chunks[1]!.startsWith("Paragraph 2")).toBe(true);
  });

  it("splits a huge unbroken string and always terminates", () => {
    const chunks = chunkText("x".repeat(10_000), { maxChars: 500, overlapChars: 100 });
    expect(chunks.length).toBeGreaterThan(10);
    for (const c of chunks) expect(c.length).toBeLessThanOrEqual(500);
  });

  it("supports zero overlap and clamps unreasonable overlap", () => {
    const text = sentences(50).join(" ");
    for (const c of chunkText(text, { maxChars: 300, overlapChars: 0 })) expect(c.length).toBeLessThanOrEqual(300);
    for (const c of chunkText(text, { maxChars: 300, overlapChars: 9999 })) expect(c.length).toBeLessThanOrEqual(300);
  });
});

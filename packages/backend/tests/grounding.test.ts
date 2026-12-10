import { convexTest } from "convex-test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { internal } from "../convex/_generated/api";
import schema from "../convex/schema";
import { NO_RESULTS_MESSAGE } from "../convex/lib/prompts";

const { fakeEmbed } = vi.hoisted(() => ({
  fakeEmbed: (text: string) => {
    const v = new Array(1536).fill(0);
    for (const w of text.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
      let h = 0;
      for (const ch of w) h = (h * 31 + ch.charCodeAt(0)) % 1536;
      v[h] += 1;
    }
    const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
    return v.map((x) => x / norm);
  },
}));
vi.mock("openai", () => {
  class OpenAI {
    embeddings = { create: async ({ input }: { input: string | string[] }) => ({ data: (Array.isArray(input) ? input : [input]).map((t) => ({ embedding: fakeEmbed(t) })) }) };
  }
  return { OpenAI, default: OpenAI };
});

const modules = import.meta.glob("../convex/**/!(*.*.*)*.*s");

afterEach(() => {
  delete process.env.RETRIEVAL_STRATEGY;
});

describe("what the agent's search tool hands back to the model", () => {
  it("returns exactly the no-results message the agent is told to react to", async () => {
    process.env.RETRIEVAL_STRATEGY = "dense"; // the test database cannot run the text index
    const t = convexTest(schema, modules);
    const out = await t.action(internal.system.AI.tools.searchKnowledgeBase.search, { organizationID: "org_empty", query: "refund policy" });
    expect(out).toBe(NO_RESULTS_MESSAGE);
  });

  it("returns labelled source excerpts when documents exist, never another organization's", async () => {
    process.env.RETRIEVAL_STRATEGY = "dense";
    const t = convexTest(schema, modules);
    const text = "To reset your password open Settings and press Reset password.";
    const other = "Secret: the Beta vault password reset procedure is confidential.";
    const files: Record<string, any> = {};
    for (const [org, body, name] of [["org_A", text, "faq.txt"], ["org_B", other, "secrets.txt"]] as const) {
      files[org] = await t.run(async (ctx) => {
        const storageId = await ctx.storage.store(new Blob([body]));
        return ctx.db.insert("files", { organizationID: org, storageId, name, status: "ready", text: body });
      });
      await t.action(internal.files.reindexFile, { fileId: files[org] });
    }
    const out = await t.action(internal.system.AI.tools.searchKnowledgeBase.search, { organizationID: "org_A", query: "how do I reset my password vault" });
    expect(out).toContain("--- Source: faq.txt (excerpt 1) ---");
    expect(out).not.toMatch(/Secret|Beta|secrets\.txt/);
  });
});

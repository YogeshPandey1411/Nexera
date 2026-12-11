import { convexTest } from "convex-test";
import { describe, expect, it, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import schema from "../convex/schema";

// Deterministic fake embeddings: hash words into 1536 dims, so texts that share words are
// close in cosine similarity. Lets us run the REAL Convex vector index with no network.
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

vi.mock("ai", async (importOriginal) => {
  const actual = await importOriginal<typeof import("ai")>();
  return {
    ...actual,
    embedMany: async ({ values }: { values: string[] }) => ({
      embeddings: values.map((t) => fakeEmbed(t)),
    }),
  };
});

const modules = import.meta.glob("../convex/**/!(*.*.*)*.*s");

const DOCS = {
  org_A: "To reset your password open Settings, choose Security, then press Reset password.\n\nBilling invoices are emailed on the first of every month.",
  org_B: "CONFIDENTIAL: the master admin password for Beta Corp is stored in the vault under Reset password procedure.\n\nEmployee bonuses are paid in March.",
};

async function setup() {
  const t = convexTest(schema, modules);
  const ids: Record<string, any> = {};
  for (const org of ["org_A", "org_B"] as const) {
    ids[org] = await t.run(async (ctx) => {
      const storageId = await ctx.storage.store(new Blob([DOCS[org]]));
      return ctx.db.insert("files", { organizationID: org, storageId, name: `${org}.txt`, status: "ready", text: DOCS[org] });
    });
  }
  return { t, ids };
}

describe("chunked indexing (real Convex tables + vector index)", () => {
  it("reindexFile splits a document into chunks, scoped to its organization", async () => {
    const { t, ids } = await setup();
    const n = await t.action(internal.files.reindexFile, { fileId: ids.org_A });
    expect(n).toBeGreaterThanOrEqual(1);
    const stored = await t.run(async (ctx) => ctx.db.query("chunks").collect());
    expect(stored).toHaveLength(n);
    expect(stored.every((c) => c.organizationID === "org_A" && c.fileId === ids.org_A)).toBe(true);
    expect(stored[0]!.embedding).toHaveLength(1536);
  });

  it("reindexing is idempotent (replaces, never duplicates)", async () => {
    const { t, ids } = await setup();
    const first = await t.action(internal.files.reindexFile, { fileId: ids.org_A });
    const second = await t.action(internal.files.reindexFile, { fileId: ids.org_A });
    expect(second).toBe(first);
    expect(await t.run(async (ctx) => (await ctx.db.query("chunks").collect()).length)).toBe(first);
  });

  it("reindexAll indexes every ready file", async () => {
    const { t } = await setup();
    const out = await t.action(internal.files.reindexAll, {});
    expect(out.reindexed).toBe(2);
    const orgs = new Set(await t.run(async (ctx) => (await ctx.db.query("chunks").collect()).map((c) => c.organizationID)));
    expect(orgs).toEqual(new Set(["org_A", "org_B"]));
  });
});

describe("dense retrieval never crosses tenants", () => {
  it("returns only the caller's chunks even when another tenant's text is the best match", async () => {
    const { t } = await setup();
    await t.action(internal.files.reindexAll, {});

    // The query is nearly word-for-word org B's confidential sentence, but asked as org A.
    const asA = await t.action(internal.system.AI.retrieval.retrieve, {
      organizationID: "org_A",
      query: "master admin password for Beta Corp vault Reset password procedure",
      strategy: "dense",
      topK: 5,
    });
    expect(asA.chunks.length).toBeGreaterThan(0);
    expect(asA.chunks.every((c) => c.fileName === "org_A.txt")).toBe(true);
    expect(JSON.stringify(asA)).not.toMatch(/Beta Corp|vault|CONFIDENTIAL/);

    // ...while org B can retrieve it.
    const asB = await t.action(internal.system.AI.retrieval.retrieve, {
      organizationID: "org_B",
      query: "master admin password for Beta Corp vault Reset password procedure",
      strategy: "dense",
    });
    expect(asB.chunks[0]!.text).toMatch(/CONFIDENTIAL/);
  });

  it("finds the relevant chunk for a normal question", async () => {
    const { t } = await setup();
    await t.action(internal.files.reindexAll, {});
    const out = await t.action(internal.system.AI.retrieval.retrieve, {
      organizationID: "org_A",
      query: "how do I reset my password in Settings Security",
      strategy: "dense",
      topK: 1,
    });
    expect(out.chunks[0]!.text).toMatch(/Reset password/);
  });
});

describe("chunk loader enforces the tenant check itself", () => {
  it("getByIds drops chunks that belong to another organization", async () => {
    const { t } = await setup();
    await t.action(internal.files.reindexAll, {});
    const all = await t.run(async (ctx) => ctx.db.query("chunks").collect());
    const bChunk = all.find((c) => c.organizationID === "org_B")!;
    const got = await t.query(internal.chunks.getByIds, { ids: [bChunk._id], organizationID: "org_A" });
    expect(got).toEqual([]);
  });
});

// keep the unused import referenced so type-checking stays strict
void api;

describe("two-tenant PDF isolation (Sample1.pdf vs Sample2.pdf)", () => {
  const TENANT_1_ORG = "org_tenant_sample1";
  const TENANT_2_ORG = "org_tenant_sample2";
  const SAMPLE1_TEXT =
    "Nexera Cloud Enterprise SaaS plans: Starter pricing is $29/month and initial subscription refunds are considered within 7 calendar days.";
  const SAMPLE2_TEXT =
    "NovaCare Services repairs refrigerators, washing machines, air conditioners, and microwave ovens. Refrigerator inspection fee is ₹350 and repairs carry a 30-day service warranty.";

  async function setupTwoPdfTenants() {
    const t = convexTest(schema, modules);
    await t.run(async (ctx) => {
      const s1 = await ctx.storage.store(new Blob([SAMPLE1_TEXT], { type: "application/pdf" }));
      await ctx.db.insert("files", {
        organizationID: TENANT_1_ORG,
        storageId: s1,
        name: "Sample1.pdf",
        status: "ready",
        text: SAMPLE1_TEXT,
      });

      const s2 = await ctx.storage.store(new Blob([SAMPLE2_TEXT], { type: "application/pdf" }));
      await ctx.db.insert("files", {
        organizationID: TENANT_2_ORG,
        storageId: s2,
        name: "Sample2.pdf",
        status: "ready",
        text: SAMPLE2_TEXT,
      });
    });
    await t.action(internal.files.reindexAll, {});
    return t;
  }

  it("isolates Sample1.pdf and Sample2.pdf across files.getMany and dense/keyword/hybrid retrieval", async () => {
    const t = await setupTwoPdfTenants();

    const op1 = t.withIdentity({ subject: "u1", org_id: TENANT_1_ORG });
    const op2 = t.withIdentity({ subject: "u2", org_id: TENANT_2_ORG });

    const op1Files = await op1.query(api.files.getMany, { organizationID: TENANT_1_ORG });
    const op2Files = await op2.query(api.files.getMany, { organizationID: TENANT_2_ORG });

    expect(op1Files.map((f) => f.name)).toEqual(["Sample1.pdf"]);
    expect(op2Files.map((f) => f.name)).toEqual(["Sample2.pdf"]);
    await expect(op1.query(api.files.getMany, { organizationID: TENANT_2_ORG })).rejects.toThrow(/not authorized/i);
    await expect(op2.query(api.files.getMany, { organizationID: TENANT_1_ORG })).rejects.toThrow(/not authorized/i);

    const queries: Record<"dense" | "keyword" | "hybrid", string> = {
      dense: "NovaCare Services refrigerator inspection fee warranty",
      // Single-token lowercase term because convex-test simulates search via word.startsWith(filter.value)
      keyword: "warranty",
      hybrid: "refrigerator",
    };

    for (const [strategy, query] of Object.entries(queries) as [("dense" | "keyword" | "hybrid"), string][]) {
      // Tenant 1 asking Tenant 2's question must never leak NovaCare Services or Sample2.pdf
      const res1 = await t.action(internal.system.AI.retrieval.retrieve, {
        organizationID: TENANT_1_ORG,
        query,
        strategy,
      });
      expect(res1.chunks.every((c) => c.fileName === "Sample1.pdf")).toBe(true);
      expect(JSON.stringify(res1)).not.toMatch(/NovaCare|refrigerator|350|Sample2/i);

      // Tenant 2 gets Sample2.pdf and never leaks Nexera Cloud or Sample1.pdf
      const res2 = await t.action(internal.system.AI.retrieval.retrieve, {
        organizationID: TENANT_2_ORG,
        query,
        strategy,
      });
      expect(res2.chunks.length).toBeGreaterThan(0);
      expect(res2.chunks.every((c) => c.fileName === "Sample2.pdf")).toBe(true);
      expect(JSON.stringify(res2)).not.toMatch(/Nexera Cloud|Starter|\$29|Sample1/i);
    }
  });
});

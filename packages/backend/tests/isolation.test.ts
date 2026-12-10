import { convexTest } from "convex-test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import schema from "../convex/schema";

import { seed } from "./seed";

const modules = import.meta.glob("../convex/**/!(*.*.*)*.*s");

afterEach(() => {
  delete process.env.ORG_AUTH_MODE;
});

describe("thread -> tenant lookup used by the AI tools", () => {
  it("maps each agent thread to its own organization only", async () => {
    const t = convexTest(schema, modules);
    const ids = await seed(t);
    const a = await t.query(internal.system.conversations.getByThreadInternal, { threadId: "thread_org_A" });
    const b = await t.query(internal.system.conversations.getByThreadInternal, { threadId: "thread_org_B" });
    expect(a?.organizationID).toBe("org_A");
    expect(a?._id).toBe(ids.conv_org_A);
    expect(b?.organizationID).toBe("org_B");
    expect(await t.query(internal.system.conversations.getByThreadInternal, { threadId: "nope" })).toBeNull();
  });
});

describe("knowledge-base files are tenant-isolated", () => {
  it("rejects anonymous callers who know a public organization ID", async () => {
    const t = convexTest(schema, modules);
    await seed(t);
    await expect(t.query(api.files.getMany, { organizationID: "org_A" })).rejects.toThrow(/not authenticated/i);
  });

  it("rejects a signed-in user of org A reading org B's documents", async () => {
    const t = convexTest(schema, modules);
    await seed(t);
    const asA = t.withIdentity({ subject: "user_A", org_id: "org_A" });
    await expect(asA.query(api.files.getMany, { organizationID: "org_B" })).rejects.toThrow(/not authorized/i);
  });

  it("lets a user read only their own organization's documents", async () => {
    const t = convexTest(schema, modules);
    await seed(t);
    const asA = t.withIdentity({ subject: "user_A", org_id: "org_A" });
    const files = await asA.query(api.files.getMany, { organizationID: "org_A" });
    expect(files).toHaveLength(1);
    expect(files[0].organizationID).toBe("org_A");
  });

  it("falls back to the Clerk-synced membership when the token has no org claim", async () => {
    const t = convexTest(schema, modules);
    await seed(t);
    const asB = t.withIdentity({ subject: "user_B_fallback" });
    expect(await asB.query(api.files.getMany, { organizationID: "org_B" })).toHaveLength(1);
    await expect(asB.query(api.files.getMany, { organizationID: "org_A" })).rejects.toThrow(/not authorized/i);
  });

  it("blocks uploading into another organization and anonymous upload URLs", async () => {
    const t = convexTest(schema, modules);
    const ids = await seed(t);
    await expect(t.mutation(api.files.generateUploadUrl, {})).rejects.toThrow(/not authenticated/i);
    const asA = t.withIdentity({ subject: "user_A", org_id: "org_A" });
    const storageId = (await t.run(async (ctx) => (await ctx.db.get(ids.file_org_A))!.storageId)) as any;
    await expect(
      asA.mutation(api.files.saveFile, { storageId, organizationID: "org_B", name: "planted.txt" })
    ).rejects.toThrow(/not authorized/i);
  });
});

describe("operator-side conversations are tenant-isolated", () => {
  it("blocks listing, reading, updating and marking another tenant's conversations", async () => {
    const t = convexTest(schema, modules);
    const ids = await seed(t);
    const asA = t.withIdentity({ subject: "user_A", org_id: "org_A" });
    const victim = ids.conv_org_B;

    await expect(asA.query(api.private.conversations.getMany, { organizationID: "org_B" })).rejects.toThrow(/not authorized/i);
    await expect(asA.query(api.private.conversations.getOne, { conversationID: victim })).rejects.toThrow(/not authorized/i);
    await expect(
      asA.mutation(api.private.conversations.updateStatus, { conversationID: victim, status: "resolved" })
    ).rejects.toThrow(/not authorized/i);
    await expect(asA.mutation(api.private.conversations.markAsRead, { conversationID: victim })).rejects.toThrow(/not authorized/i);

    // and nothing was changed
    const after = await t.run(async (ctx) => ctx.db.get(victim));
    expect(after?.status).toBe("unresolved");
    expect(after?.unreadCount).toBe(3);
  });

  it("still lets operators work on their own conversations", async () => {
    const t = convexTest(schema, modules);
    const ids = await seed(t);
    const asA = t.withIdentity({ subject: "user_A", org_id: "org_A" });
    expect(await asA.query(api.private.conversations.getMany, { organizationID: "org_A" })).toHaveLength(1);
    await asA.mutation(api.private.conversations.updateStatus, { conversationID: ids.conv_org_A, status: "resolved" });
    const after = await t.run(async (ctx) => ctx.db.get(ids.conv_org_A));
    expect(after?.status).toBe("resolved");
  });
});

describe("rollout switch", () => {
  it("ORG_AUTH_MODE=monitor logs violations instead of blocking", async () => {
    const t = convexTest(schema, modules);
    await seed(t);
    process.env.ORG_AUTH_MODE = "monitor";
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const asA = t.withIdentity({ subject: "user_A", org_id: "org_A" });
    await expect(asA.query(api.files.getMany, { organizationID: "org_B" })).resolves.toBeDefined();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("org-auth monitor"));
    warn.mockRestore();
  });
});

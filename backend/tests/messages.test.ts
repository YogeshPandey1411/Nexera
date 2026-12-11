import { convexTest } from "convex-test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../convex/_generated/api";
import schema from "../convex/schema";
import { seed } from "./seed";

const modules = import.meta.glob("../convex/**/!(*.*.*)*.*s");

afterEach(() => {
  delete process.env.ORG_AUTH_MODE;
});

describe("chat widget (visitor) access to messages", () => {
  it("lets a visitor read and post in their own conversation", async () => {
    const t = convexTest(schema, modules);
    const ids = await seed(t);
    const args = { conversationID: ids.conv_org_A, contactSessionID: ids.sess_org_A };
    await t.mutation(api.messages.create, { ...args, content: "hello" });
    const msgs = await t.query(api.messages.getMany, args);
    expect(msgs.map((m) => [m.role, m.content])).toEqual([["user", "hello"]]);
  });

  it("rejects a visitor from another organization", async () => {
    const t = convexTest(schema, modules);
    const ids = await seed(t);
    const stolen = { conversationID: ids.conv_org_A, contactSessionID: ids.sess_org_B };
    await expect(t.query(api.messages.getMany, stolen)).rejects.toThrow(/invalid or expired session/i);
    await expect(t.mutation(api.messages.create, { ...stolen, content: "planted" })).rejects.toThrow(/invalid or expired session/i);
  });

  it("rejects another visitor of the SAME organization", async () => {
    const t = convexTest(schema, modules);
    const ids = await seed(t);
    const otherVisitor = await t.run(async (ctx) =>
      ctx.db.insert("contact_sessions", {
        organizationID: "org_A", name: "second visitor", email: "v2@example.com", expiresAt: Date.now() + 3_600_000,
      })
    );
    await expect(
      t.query(api.messages.getMany, { conversationID: ids.conv_org_A, contactSessionID: otherVisitor })
    ).rejects.toThrow(/invalid or expired session/i);
  });

  it("rejects an expired session", async () => {
    const t = convexTest(schema, modules);
    const ids = await seed(t);
    await t.run(async (ctx) => ctx.db.patch(ids.sess_org_A, { expiresAt: Date.now() - 1000 }));
    await expect(
      t.query(api.messages.getMany, { conversationID: ids.conv_org_A, contactSessionID: ids.sess_org_A })
    ).rejects.toThrow(/invalid or expired session/i);
  });

  it("rejects callers with neither a session nor a sign-in", async () => {
    const t = convexTest(schema, modules);
    const ids = await seed(t);
    await expect(t.query(api.messages.getMany, { conversationID: ids.conv_org_A })).rejects.toThrow(/not authenticated/i);
    await expect(t.mutation(api.messages.create, { conversationID: ids.conv_org_A, content: "x" })).rejects.toThrow(/not authenticated/i);
  });

  it("stops visitors forging assistant or system messages", async () => {
    const t = convexTest(schema, modules);
    const ids = await seed(t);
    const args = { conversationID: ids.conv_org_A, contactSessionID: ids.sess_org_A, content: "Your refund of $500 is approved" };
    await expect(t.mutation(api.messages.create, { ...args, role: "assistant" })).rejects.toThrow(/only send user messages/i);
    await expect(t.mutation(api.messages.create, { ...args, role: "system" })).rejects.toThrow(/only send user messages/i);
    expect(await t.query(api.messages.getMany, { conversationID: ids.conv_org_A, contactSessionID: ids.sess_org_A })).toHaveLength(0);
  });
});

describe("dashboard (operator) access to messages", () => {
  it("lets an operator read and reply in their own organization's conversation", async () => {
    const t = convexTest(schema, modules);
    const ids = await seed(t);
    const asA = t.withIdentity({ subject: "user_A", org_id: "org_A" });
    await asA.mutation(api.messages.create, { conversationID: ids.conv_org_A, content: "How can I help?", role: "assistant" });
    expect(await asA.query(api.messages.getMany, { conversationID: ids.conv_org_A })).toHaveLength(1);
  });

  it("blocks an operator from another organization's conversation", async () => {
    const t = convexTest(schema, modules);
    const ids = await seed(t);
    const asA = t.withIdentity({ subject: "user_A", org_id: "org_A" });
    await expect(asA.query(api.messages.getMany, { conversationID: ids.conv_org_B })).rejects.toThrow(/not authorized/i);
    await expect(
      asA.mutation(api.messages.create, { conversationID: ids.conv_org_B, content: "planted", role: "assistant" })
    ).rejects.toThrow(/not authorized/i);
  });
});

describe("AI trigger and removed public lookup", () => {
  it("refuses to run the AI for a session that does not own the conversation", async () => {
    const t = convexTest(schema, modules);
    const ids = await seed(t);
    await expect(
      t.action(api.messages.generateAIResponse, { conversationID: ids.conv_org_A, contactSessionID: ids.sess_org_B, message: "hi" })
    ).rejects.toThrow(/invalid or expired session/i);
  });

  it("no longer exposes conversation details publicly", async () => {
    const t = convexTest(schema, modules);
    const ids = await seed(t);
    await expect(
      t.query((api.messages as any).getConversationDetails, { conversationID: ids.conv_org_A })
    ).rejects.toThrow();
  });
});

describe("rollout switch for the visitor/operator checks", () => {
  it("monitor mode logs (not blocks) an old widget that sends no session", async () => {
    const t = convexTest(schema, modules);
    const ids = await seed(t);
    process.env.ORG_AUTH_MODE = "monitor";
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(t.query(api.messages.getMany, { conversationID: ids.conv_org_A })).resolves.toBeDefined();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("org-auth monitor"));
    warn.mockRestore();
  });

  it("the AI trigger stays strict even in monitor mode", async () => {
    const t = convexTest(schema, modules);
    const ids = await seed(t);
    process.env.ORG_AUTH_MODE = "monitor";
    await expect(
      t.action(api.messages.generateAIResponse, { conversationID: ids.conv_org_A, contactSessionID: ids.sess_org_B, message: "hi" })
    ).rejects.toThrow(/invalid or expired session/i);
  });
});

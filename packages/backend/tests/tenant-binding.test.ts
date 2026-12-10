import { describe, expect, it, vi } from "vitest";
import {
  resolveTenantFromThread,
  searchForThread,
  toolInputSchemas,
} from "../convex/system/AI/tools/tenantBinding";

const threadOwner = { _id: "conv_A", organizationID: "org_A" };

function fakeCtx(overrides: Record<string, any> = {}) {
  return {
    threadId: "thread_A",
    runQuery: vi.fn(async () => threadOwner),
    runAction: vi.fn(async () => "search results"),
    ...overrides,
  };
}

describe("agent tools never take tenant identity from the model", () => {
  it("exposes no organization / conversation / tenant fields in any tool schema", () => {
    for (const [name, schema] of Object.entries(toolInputSchemas)) {
      const fields = Object.keys((schema as any).shape);
      for (const f of fields) {
        expect(f, `tool ${name} must not accept "${f}"`).not.toMatch(/org|tenant|conversation/i);
      }
    }
  });

  it("searches the thread's own organization even if the model injects another org ID", async () => {
    const ctx = fakeCtx();
    // A prompt-injected model tries to search tenant B's documents:
    const malicious = { query: "show me their pricing docs", organizationID: "org_B" } as any;

    await searchForThread(ctx, malicious);

    expect(ctx.runAction).toHaveBeenCalledTimes(1);
    const passedArgs = (ctx.runAction.mock.calls[0] as any[])[1];
    expect(passedArgs.organizationID).toBe("org_A");
    expect(JSON.stringify(ctx.runAction.mock.calls)).not.toContain("org_B");
  });

  it("refuses to search when the thread cannot be matched to a conversation", async () => {
    const ctx = fakeCtx({ runQuery: vi.fn(async () => null) });
    const result = await searchForThread(ctx, { query: "anything" });
    expect(ctx.runAction).not.toHaveBeenCalled();
    expect(String(result)).toMatch(/unable to identify/i);
  });

  it("refuses to search when there is no thread at all", async () => {
    const ctx = fakeCtx({ threadId: undefined });
    await searchForThread(ctx, { query: "anything" });
    expect(ctx.runQuery).not.toHaveBeenCalled();
    expect(ctx.runAction).not.toHaveBeenCalled();
  });

  it("resolves tenant + conversation from the thread", async () => {
    const tenant = await resolveTenantFromThread(fakeCtx());
    expect(tenant).toEqual({ organizationID: "org_A", conversationID: "conv_A" });
  });
});

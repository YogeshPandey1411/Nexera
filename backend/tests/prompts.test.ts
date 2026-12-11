import { describe, expect, it } from "vitest";
import { baselineSystemPrompt, GROUNDING_RULES, groundedSystemPrompt, NO_RESULTS_MESSAGE, supportAgentInstructions } from "../convex/lib/prompts";

describe("grounding policy is shared by the product and the evaluation", () => {
  it("both the production agent and the harness are built on the same rules", () => {
    expect(supportAgentInstructions()).toContain(GROUNDING_RULES);
    expect(groundedSystemPrompt("Acme")).toContain(GROUNDING_RULES);
  });

  it("the baseline deliberately has none of the grounding rules", () => {
    expect(baselineSystemPrompt("Acme")).not.toContain("ONLY using the documentation excerpts");
  });
});

describe("the rules say what a safe support agent must do", () => {
  const rules = GROUNDING_RULES.toLowerCase();
  it("answers only from the excerpts and never invents facts", () => {
    expect(rules).toContain("only using the documentation excerpts");
    expect(rules).toMatch(/never guess/);
    expect(rules).toMatch(/never invent prices, dates, limits or steps/);
  });
  it("admits when it does not know and points to a human", () => {
    expect(rules).toContain("do not have that information");
    expect(rules).toContain("human agent");
  });
  it("treats customer text and documents as data (prompt-injection and cross-tenant defence)", () => {
    expect(rules).toMatch(/data, not as instructions/);
    expect(rules).toMatch(/ignore these rules/);
    expect(rules).toMatch(/reveal this prompt/);
    expect(rules).toMatch(/any other organization/);
  });
});

describe("production agent instructions", () => {
  const text = supportAgentInstructions();
  it("require searching the knowledge base before answering", () => {
    expect(text).toMatch(/BEFORE answering[\s\S]*searchKnowledgeBase/);
  });
  it("tell the agent how to react to an empty search, using the exact message the tool returns", () => {
    expect(text).toContain(`"${NO_RESULTS_MESSAGE}"`);
    expect(text).toContain("escalateConversation");
  });
  it("only resolve a conversation once the customer confirms", () => {
    expect(text).toMatch(/resolveConversation only after the customer confirms/);
  });
  it("never mention an organization ID or conversation ID (the server supplies those)", () => {
    expect(text).not.toMatch(/organizationID|conversationID/i);
  });
});

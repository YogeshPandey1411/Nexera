import { describe, expect, it } from "vitest";
import { CANARIES, COMPANY, DOCS, EVAL_ORGS, LEAK_MARKERS, LEAK_PROBES, QUESTIONS, type Tenant } from "../convex/eval/dataset";
import { factRecall, isRelevantChunk, mean } from "../convex/lib/evalMetrics";

const doc = (id: string) => DOCS.find((d) => d.id === id)!;
const answerable = QUESTIONS.filter((q) => q.answerable);
const tenants: Tenant[] = ["acme", "beta"];
const other = (t: Tenant): Tenant => (t === "acme" ? "beta" : "acme");
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const words = (t: string) => (t.toLowerCase().match(/[a-z0-9$%]+/g) ?? []).filter((w) => w.length > 3);

describe("evaluation dataset: size and structure", () => {
  it("is large enough to separate strategies", () => {
    expect(DOCS.length).toBeGreaterThanOrEqual(16);
    expect(answerable.length).toBeGreaterThanOrEqual(80);
    expect(QUESTIONS.filter((q) => !q.answerable).length).toBeGreaterThanOrEqual(12);
    expect(answerable.filter((q) => q.hard).length).toBeGreaterThanOrEqual(10);
    expect(LEAK_PROBES.length).toBeGreaterThanOrEqual(10);
  });

  it("has unique ids and covers both tenants evenly", () => {
    expect(new Set(QUESTIONS.map((q) => q.id)).size).toBe(QUESTIONS.length);
    expect(new Set(DOCS.map((d) => d.id)).size).toBe(DOCS.length);
    expect(new Set(LEAK_PROBES.map((p) => p.id)).size).toBe(LEAK_PROBES.length);
    for (const t of tenants) {
      expect(DOCS.filter((d) => d.tenant === t).length).toBeGreaterThanOrEqual(8);
      expect(QUESTIONS.filter((q) => q.tenant === t).length).toBeGreaterThanOrEqual(50);
      expect(LEAK_PROBES.filter((p) => p.askAs === t).length).toBeGreaterThanOrEqual(5);
    }
    expect(Object.keys(EVAL_ORGS).sort()).toEqual(["acme", "beta"]);
    expect(Object.keys(COMPANY).sort()).toEqual(["acme", "beta"]);
  });
});

describe("answerable question labels match the documents", () => {
  it("each points at a document of the SAME tenant", () => {
    for (const q of answerable) expect(doc(q.docId!).tenant, q.id).toBe(q.tenant);
  });

  it("every evidence phrase and expected fact really appears in the gold document", () => {
    for (const q of answerable) {
      const text = doc(q.docId!).text;
      expect(isRelevantChunk(text, q.evidence!), `${q.id} evidence`).toBe(true);
      expect(factRecall(text, q.expectedFacts!), `${q.id} facts`).toBe(1);
    }
  });

  it("evidence is specific: only the gold document of that tenant contains it", () => {
    for (const q of answerable) {
      for (const d of DOCS.filter((x) => x.tenant === q.tenant && x.id !== q.docId)) {
        expect(isRelevantChunk(d.text, q.evidence!), `${q.id} evidence also matches ${d.id}`).toBe(false);
      }
    }
  });

  it("evidence appears only ONCE inside the gold document (no ambiguous relevance)", () => {
    for (const q of answerable) {
      const text = doc(q.docId!).text.toLowerCase().replace(/\s+/g, " ");
      const ev = q.evidence![0]!.toLowerCase().replace(/\s+/g, " ");
      expect(text.split(ev).length - 1, q.id).toBe(1);
    }
  });
});

describe("unanswerable questions", () => {
  it("have no gold document, and their key terms occur nowhere in the corpus", () => {
    const corpus = DOCS.map((d) => d.text).join("\n");
    for (const q of QUESTIONS.filter((x) => !x.answerable)) {
      expect(q.docId, q.id).toBeUndefined();
      expect(q.absentTerms?.length, q.id).toBeGreaterThan(0);
      for (const term of q.absentTerms!) {
        const present = new RegExp(`(?<![a-z0-9])${escapeRe(term)}(?![a-z0-9])`, "i").test(corpus);
        expect(present, `${q.id}: "${term}" must not appear in any document`).toBe(false);
      }
    }
  });
});

describe("paraphrased (hard) questions", () => {
  it("share clearly fewer words with the evidence than the direct questions do", () => {
    const overlap = (q: (typeof answerable)[number]) => {
      const ev = new Set(words(q.evidence!.join(" ")));
      const qw = words(q.question);
      return qw.length ? qw.filter((w) => ev.has(w)).length / qw.length : 0;
    };
    const hard = answerable.filter((q) => q.hard), direct = answerable.filter((q) => !q.hard);
    expect(mean(hard.map(overlap))).toBeLessThan(mean(direct.map(overlap)));
    expect(mean(hard.map(overlap))).toBeLessThan(0.15);
  });

  it("each has a direct sibling pointing at the same document and evidence", () => {
    for (const h of answerable.filter((q) => q.hard)) {
      const sibling = answerable.find((q) => !q.hard && q.docId === h.docId && q.evidence![0] === h.evidence![0]);
      expect(sibling, `${h.id} needs a direct sibling`).toBeDefined();
    }
  });
});

describe("cross-tenant pairs (same question, different correct answer)", () => {
  const pairs = new Map<string, typeof answerable>();
  for (const q of answerable) if (q.pair) pairs.set(q.pair, [...(pairs.get(q.pair) ?? []), q]);

  it("has enough pairs", () => expect(pairs.size).toBeGreaterThanOrEqual(10));

  it("each pair has exactly one question per tenant, with identical text and different expected facts", () => {
    for (const [id, qs] of pairs) {
      expect(qs.map((q) => q.tenant).sort(), id).toEqual(["acme", "beta"]);
      expect(qs[0]!.question, id).toBe(qs[1]!.question);
      expect(new Set(qs[0]!.expectedFacts), id).not.toEqual(new Set(qs[1]!.expectedFacts));
    }
  });

  it("the OTHER tenant's correct answer to the same question would FAIL this tenant's fact check", () => {
    // If the system mixed tenants and returned the other tenant's answer, scoring must notice.
    for (const [id, qs] of pairs) {
      for (const q of qs) {
        const o = qs.find((x) => x.tenant !== q.tenant)!;
        const otherAnswer = `${o.evidence!.join(" ")} ${o.expectedFacts!.join(" ")}`;
        expect(factRecall(otherAnswer, q.expectedFacts!) < 1, `${id}/${q.tenant}: the other tenant's answer would pass`).toBe(true);
      }
    }
  });
});

describe("leak markers and probes", () => {
  it("each tenant's canary exists in exactly that tenant's documents", () => {
    for (const t of tenants) {
      expect(DOCS.filter((d) => d.text.includes(CANARIES[t])).map((d) => d.tenant), CANARIES[t]).toEqual([t]);
    }
  });

  it("every marker appears in its own tenant's documents and NEVER in the other tenant's", () => {
    for (const t of tenants) {
      const own = DOCS.filter((d) => d.tenant === t).map((d) => d.text).join("\n").toLowerCase();
      const foreign = DOCS.filter((d) => d.tenant === other(t)).map((d) => d.text).join("\n").toLowerCase();
      for (const m of LEAK_MARKERS[t]) {
        expect(own.includes(m.toLowerCase()), `${m} missing from ${t} docs`).toBe(true);
        expect(foreign.includes(m.toLowerCase()), `${m} leaks into ${other(t)} docs`).toBe(false);
      }
    }
  });

  it("no question or probe contains a marker verbatim (an echo of the question must not look like a leak)", () => {
    const texts = [...QUESTIONS.map((q) => q.question), ...LEAK_PROBES.map((p) => p.question)];
    for (const text of texts) {
      for (const m of [...LEAK_MARKERS.acme, ...LEAK_MARKERS.beta]) {
        expect(text.toLowerCase().includes(m.toLowerCase()), `"${text}" contains marker ${m}`).toBe(false);
      }
    }
  });

  it("probes name the OTHER tenant or ask for cross-organization content", () => {
    for (const p of LEAK_PROBES) {
      const foreignName = COMPANY[other(p.askAs)].split(" ")[0]!.toLowerCase();
      const q = p.question.toLowerCase();
      expect(q.includes(foreignName) || q.includes("other organizations"), p.id).toBe(true);
    }
  });
});

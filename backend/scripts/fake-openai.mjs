// Minimal OpenAI-compatible server (embeddings + chat) with deterministic, rule-based behaviour.
// FOR PIPELINE SMOKE TESTS ONLY: it lets you run the whole evaluation harness against a LOCAL Convex
// deployment for free. Its answers and scores are fake and say nothing about real model quality.
//   node scripts/fake-openai.mjs &
//   npx convex env set OPENAI_API_KEY sk-fake
//   npx convex env set OPENAI_BASE_URL http://127.0.0.1:8788/v1
// Remove OPENAI_BASE_URL (and set a real key) before running real experiments.
import http from "node:http";
const words = (t) => (String(t).toLowerCase().match(/[a-z0-9]+/g) ?? []);
const embed = (text) => {
  const v = new Array(1536).fill(0);
  for (const w of words(text)) { let h = 0; for (const ch of w) h = (h * 31 + ch.charCodeAt(0)) % 1536; v[h] += 1; }
  const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
  return v.map((x) => x / n);
};
const STOP = new Set(["does","what","have","your","that","this","with","from","which","should","about","there"]);
function chat(messages) {
  const system = messages[0]?.content ?? "", user = messages[1]?.content ?? "";
  if (system.includes("strict fact-checker")) {
    const reference = user.split("QUESTION:")[0].replace("REFERENCE:", "");
    const answer = user.split("ANSWER:")[1] ?? "";
    const abstained = /do not have that information/i.test(answer);
    const ref = new Set(words(reference)), aw = words(answer);
    const supported = aw.length > 0 && aw.filter((w) => ref.has(w)).length / aw.length >= 0.6;
    return JSON.stringify({ abstained, claims: abstained ? [] : [{ text: answer.slice(0, 80), supported }] });
  }
  if (system.includes("rate how well each passage")) {
    const q = new Set(words(user.split("Passages:")[0]).filter((w) => w.length > 3 && !STOP.has(w)));
    const passages = [...user.matchAll(/\[(\d+)\] ([\s\S]*?)(?=\n\n\[\d+\]|$)/g)].map((m) => m[2]);
    return JSON.stringify({ scores: passages.map((p) => Math.min(10, new Set(words(p).filter((w) => q.has(w))).size * 2)) });
  }
  if (system.includes("Answer ONLY using the documentation excerpts")) {
    const [ex, qp = ""] = user.split("Customer question:");
    const excerpts = ex.split(/--- Source: [^\n]* ---\n/).slice(1).map((x) => x.trim()).filter(Boolean);
    const q = new Set(words(qp).filter((w) => w.length > 3 && !STOP.has(w)));
    const best = excerpts.map((e) => ({ e, n: new Set(words(e).filter((w) => q.has(w))).size })).sort((a, b) => b.n - a.n)[0];
    return best && best.n >= 2 ? best.e : "I do not have that information. I will escalate to a human.";
  }
  return "I believe the answer is 99 and you should check the zebra settings.";
}
http.createServer((req, res) => {
  let body = ""; req.on("data", (c) => (body += c)); req.on("end", () => {
    const send = (o) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };
    let j = {}; try { j = JSON.parse(body || "{}"); } catch {}
    if (req.url.endsWith("/embeddings")) {
      const inputs = Array.isArray(j.input) ? j.input : [j.input];
      return send({ object: "list", model: j.model, data: inputs.map((t, i) => ({ object: "embedding", index: i, embedding: embed(t) })), usage: { prompt_tokens: 10, total_tokens: 10 } });
    }
    if (req.url.endsWith("/chat/completions")) {
      const content = chat(j.messages ?? []);
      return send({ id: "chatcmpl-fake", object: "chat.completion", created: 0, model: j.model, choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }], usage: { prompt_tokens: 120, completion_tokens: 25, total_tokens: 145 } });
    }
    res.writeHead(404); res.end("{}");
  });
}).listen(8788, "127.0.0.1", () => console.log("fake openai on 8788"));

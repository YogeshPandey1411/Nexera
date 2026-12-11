#!/usr/bin/env node
// Runs the full retrieval evaluation against your Convex deployment and writes the results.
//   pnpm --filter @repo/backend eval                      (all strategies, default chunking)
//   node scripts/run-eval.mjs --strategies hybrid,dense --max-chars 300 --overlap 60 --prod
//   node scripts/run-eval.mjs --limit 10 --no-generate     (cheap smoke test of the first 10 questions)
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { parseCliJson } from "./cli-json.mjs";

const require = createRequire(import.meta.url);
const convexBin = join(dirname(require.resolve("convex/package.json")), "bin", "main.js");

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(`--${name}`);
const opt = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i !== -1 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : fallback;
};

const strategies = opt("strategies", "baseline,dense,keyword,hybrid,hybrid_rerank").split(",");
const maxChars = Number(opt("max-chars", 200));
const overlapChars = Number(opt("overlap", 40));
const topK = Number(opt("top-k", 4));
const limit = opt("limit", undefined) ? Number(opt("limit")) : undefined; // first N questions only (smoke test)
const totalQuestions = limit ?? 116;
const batchSize = opt("batch-size", undefined) ? Number(opt("batch-size")) : undefined;
const concurrency = Number(opt("concurrency", 2));
const throttleMsOpt = opt("throttle-ms", undefined);
const waitSeconds = Number(opt("wait", 65)); // wait for search indexes + 1-min free-tier embedding window
const cooldownSeconds = Number(opt("cooldown", 5));
const outDir = opt("out", "eval-results");
const generate = !flag("no-generate");
const extra = flag("prod") ? ["--prod"] : [];

function convexRun(fn, args = {}) {
  const res = spawnSync(
    process.execPath,
    [convexBin, "run", ...extra, fn, JSON.stringify(args)],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }
  );
  if (res.status !== 0) {
    console.error(res.error ? res.error.message : (res.stderr || res.stdout));
    throw new Error(`convex run ${fn} failed (exit ${res.status})`);
  }
  const value = parseCliJson(res.stdout);
  if (value === null) {
    // Keep the raw output so it can be inspected (the CLI output format can vary between versions).
    const raw = `${outDir}/last-cli-output.txt`;
    writeFileSync(raw, res.stdout);
    throw new Error(`Could not read the result of ${fn} as JSON. Raw output saved to ${raw}`);
  }
  return value;
}
const sleep = (s) => new Promise((r) => setTimeout(r, s * 1000));

mkdirSync(outDir, { recursive: true });
const label = `${maxChars}/${overlapChars}`;

if (!flag("skip-seed")) {
  console.log(`Seeding evaluation corpus (chunks ${label} chars)...`);
  console.log("  ", JSON.stringify(convexRun("eval/seed:seedCorpus", { maxChars, overlapChars })));
  console.log(`Waiting ${waitSeconds}s for the search indexes to include the new documents...`);
  await sleep(waitSeconds);
}

const pct = (v) => (v === null || v === undefined ? "n/a" : `${(v * 100).toFixed(0)}%`);
for (let i = 0; i < strategies.length; i++) {
  const strategy = strategies[i];
  if (i > 0 && cooldownSeconds > 0 && strategy !== "keyword" && strategies[i - 1] !== "keyword") {
    console.log(`Cooling down ${cooldownSeconds}s between embedding runs...`);
    await sleep(cooldownSeconds);
  }
  const needsLlm = generate || strategy === "hybrid_rerank";
  const effectiveBatch = batchSize ?? (needsLlm ? 15 : totalQuestions);
  const llmCallsPerQ = (generate ? 2 : 0) + (strategy === "hybrid_rerank" ? 1 : 0);
  const effectiveThrottle = throttleMsOpt !== undefined
    ? Number(throttleMsOpt)
    : (llmCallsPerQ > 0 ? llmCallsPerQ * 4200 : (strategy === "keyword" ? 0 : 650));

  console.log(`Running ${strategy} ...`);
  let run;
  if (effectiveBatch >= totalQuestions) {
    run = convexRun("eval/runner:runStrategy", {
      strategy, topK, generate, label, concurrency,
      ...(effectiveThrottle > 0 ? { throttleMs: effectiveThrottle } : {}),
      ...(limit ? { limit } : {}),
    });
  } else {
    let runId;
    for (let offset = 0; offset < totalQuestions; offset += effectiveBatch) {
      const chunkLen = Math.min(effectiveBatch, totalQuestions - offset);
      const isFinal = offset + chunkLen >= totalQuestions;
      console.log(`  batch ${offset}..${offset + chunkLen - 1}`);
      const part = convexRun("eval/runner:runStrategy", {
        strategy, topK, generate, label, concurrency,
        offset, limit: chunkLen,
        includeProbes: offset === 0,
        finalize: isFinal,
        ...(runId ? { runId } : {}),
        ...(effectiveThrottle > 0 ? { throttleMs: effectiveThrottle } : {}),
      });
      runId = part.runId;
    }
    run = convexRun("eval/report:getRun", { runId });
  }
  if (!run.summary) throw new Error(`Unexpected result for ${strategy}: no summary returned`);
  writeFileSync(`${outDir}/${strategy}.json`, JSON.stringify(run, null, 2));
  const s = run.summary;
  console.log(`   hit@k ${pct(s.hitRate)}  accuracy ${pct(s.accuracy)}  hallucination ${pct(s.hallucinationRate)}  leaks ${s.leaks}/${s.probes}  p50 ${s.latencyMs.totalP50}ms`);
}

const report = convexRun("eval/report:exportReport");
if (typeof report.markdown !== "string" || typeof report.csv !== "string") {
  throw new Error("Unexpected report format from eval/report:exportReport");
}
writeFileSync(`${outDir}/report.md`, report.markdown);
writeFileSync(`${outDir}/results.csv`, report.csv);
console.log(`\nDone. Wrote ${outDir}/report.md, ${outDir}/results.csv and one JSON file per strategy.`);

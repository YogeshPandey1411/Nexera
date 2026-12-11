#!/usr/bin/env node
// Upload and index a document (.pdf, .txt, .md, .csv) into Convex for a specific organization.
// Usage (from backend/):
//   node scripts/upload-doc.mjs --org <organizationID> --file ../Sample2.pdf
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, extname, join, resolve } from "node:path";
import { parseCliJson } from "./cli-json.mjs";

const require = createRequire(import.meta.url);
const convexBin = join(dirname(require.resolve("convex/package.json")), "bin", "main.js");

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(`--${name}`);
const opt = (name) => {
  const i = argv.indexOf(`--${name}`);
  return i !== -1 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : undefined;
};

const organizationID = opt("org");
const fileArg = opt("file");
const extra = flag("prod") ? ["--prod"] : [];

if (!organizationID || !fileArg) {
  console.error("Usage: node scripts/upload-doc.mjs --org <organizationID> --file <path> [--prod]");
  process.exit(1);
}

const MIME_BY_EXT = {
  ".pdf": "application/pdf",
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".csv": "text/csv",
};

function convexRun(fn, args = {}) {
  const res = spawnSync(
    process.execPath,
    [convexBin, "run", ...extra, fn, JSON.stringify(args)],
    { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 }
  );
  if (res.status !== 0) {
    console.error(res.error ? res.error.message : (res.stderr || res.stdout));
    throw new Error(`convex run ${fn} failed (exit ${res.status})`);
  }
  return parseCliJson(res.stdout);
}

const filePath = resolve(fileArg);
const name = basename(filePath);
const mimeType = MIME_BY_EXT[extname(filePath).toLowerCase()] ?? "application/octet-stream";
const bytes = readFileSync(filePath);

console.log(`Uploading ${name} (${bytes.length} bytes, ${mimeType}) for org ${organizationID}...`);
const uploadUrl = convexRun("files:generateInternalUploadUrl", {});
if (!uploadUrl) throw new Error("Failed to obtain upload URL from Convex");

const uploadRes = await fetch(uploadUrl, {
  method: "POST",
  headers: { "Content-Type": mimeType },
  body: bytes,
});
if (!uploadRes.ok) {
  throw new Error(`Storage upload failed (${uploadRes.status}): ${await uploadRes.text()}`);
}
const { storageId } = await uploadRes.json();
if (!storageId) throw new Error("Storage upload did not return storageId");

const fileId = convexRun("files:saveInternalFile", { storageId, organizationID, name });
console.log(`Saved file record ${fileId}. Extracting text, chunking, and embedding via Gemini...`);

convexRun("files:processFile", { fileId, storageId });
console.log(`Done! Indexed ${name} for organization ${organizationID} (fileId=${fileId}).`);

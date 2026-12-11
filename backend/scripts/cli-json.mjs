// The Convex CLI prints a function's return value to stdout, sometimes with log lines around it.
// Extract the JSON value leniently; returns null if none can be found.
export function parseCliJson(stdout) {
  const text = String(stdout ?? "").trim();
  if (!text) return null;
  try { return JSON.parse(text); } catch {}
  for (const [open, close] of [["{", "}"], ["[", "]"], ['"', '"']]) {
    const start = text.indexOf(open);
    const end = text.lastIndexOf(close);
    if (start !== -1 && end > start) {
      try { return JSON.parse(text.slice(start, end + 1)); } catch {}
    }
  }
  return null;
}

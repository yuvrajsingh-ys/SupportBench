// Rebuilds the chunk text in data/doc_chunks.jsonl from the Mattermost docs source.
// Usage:
//   1. Get mattermost/docs at commit bd09d959514c34e72a33c24663b5946682b656ec (folder source/end-user-guide)
//   2. Get mattermost/mattermost-plugin-agents at commit 43738eedbd6c55985ee3002d3cbdc5b2f8ec0a85 (docs/user_guide.md)
//   3. node indexer/build-chunks.mjs <path-to-mattermost-docs> <path-to-user_guide.md> chunks.jsonl
// Output: one JSON line per chunk (doc_title, doc_url, section, chunk_index, content, token_count), no embeddings.
// With those two commits this gives the same 359 chunks, word for word, as data/doc_chunks.jsonl.
import fs from "node:fs";
import path from "node:path";
import { processPage } from "./chunker.js";

const [docsRoot, mdPath, out] = process.argv.slice(2);
if (!docsRoot || !mdPath || !out) {
  console.error("usage: node indexer/build-chunks.mjs <mattermost-docs> <user_guide.md> <out.jsonl>");
  process.exit(1);
}
const md = fs.readFileSync(mdPath, "utf8");
const files = [];
(function walk(d) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p);
    else if (p.endsWith(".rst")) files.push(p);
  }
})(path.join(docsRoot, "source/end-user-guide"));
files.sort();

const rows = [];
for (const f of files) {
  const rel = path.relative(docsRoot, f).split(path.sep).join("/");
  const r = processPage(rel, fs.readFileSync(f, "utf8"), md);
  for (const c of r.chunks) {
    rows.push({ doc_title: c.doc_title, doc_url: c.doc_url, section: c.section, chunk_index: c.chunk_index, content: c.content, token_count: c.token_count });
  }
}
fs.writeFileSync(out, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
console.log(`${rows.length} chunks from ${new Set(rows.map((r) => r.doc_url)).size} pages -> ${out}`);

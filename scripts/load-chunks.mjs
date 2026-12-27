// Loads data/doc_chunks.jsonl (text + gte-small embeddings) into YOUR Supabase project's
// public.doc_chunks table, so you can run SupportBench without re-indexing.
// Run the migrations in supabase/migrations first.
//
// Usage (Node 18+):
//   npm install @supabase/supabase-js
//   SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... node scripts/load-chunks.mjs
//
// The service-role key is read from the environment only. Never paste it into a file in this repo.
import fs from "node:fs";
import { createClient } from "@supabase/supabase-js";

const url = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error("Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in your environment first.");
  process.exit(1);
}
const db = createClient(url, key, { auth: { persistSession: false } });

const rows = fs.readFileSync(new URL("../data/doc_chunks.jsonl", import.meta.url), "utf8")
  .trim().split("\n").map((line) => JSON.parse(line))
  .map(({ id, ...r }) => ({ ...r, embedding: JSON.stringify(r.embedding) })); // ids are made by the database

for (let i = 0; i < rows.length; i += 50) {
  const { error } = await db.from("doc_chunks").insert(rows.slice(i, i + 50));
  if (error) { console.error(`batch starting at row ${i} failed:`, error.message); process.exit(1); }
  console.log(`loaded ${Math.min(i + 50, rows.length)} / ${rows.length}`);
}

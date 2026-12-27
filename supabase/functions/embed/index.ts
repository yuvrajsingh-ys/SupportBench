// SupportBench: turns a question into a gte-small embedding (384 numbers).
// Must stay identical to how doc_chunks were embedded: gte-small, mean_pool: true, normalize: true.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const model = new Supabase.ai.Session("gte-small");

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("POST only", { status: 405 });
  const { input } = await req.json();
  if (typeof input !== "string" || !input.trim() || input.length > 4000) return Response.json({ error: "input must be a non-empty string under 4000 characters" }, { status: 400 });
  const embedding = await model.run(input, { mean_pool: true, normalize: true });
  return Response.json({ model: "gte-small", dims: (embedding as number[]).length, embedding });
});

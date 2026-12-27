// SupportBench scorer, step 1: COLLECTION ONLY (Dec 26).
// Sends the test-set questions (table eval_questions) through the same agent as "ask" (agent.ts)
// and saves every answer into eval_results. It does not judge anything: grading with a rubric is a
// separate step, so the same saved answers can be re-graded when the rubric changes, at no Claude cost.
//
// POST {"label": "v1 baseline"}                 -> starts a new run, does the first batch
// POST {"run_id": "<id>"}                        -> continues that run (skips questions already saved ok)
// Optional: "max_questions" (1-15, default 8), "pause_ms" (0-30000, default 8000), "only_ids": [1, 2, 3]
// GET  ?run_id=<id>                              -> progress of a run, no Claude calls
//
// Why batches: Edge Functions stop after 150 s on the free plan, and a new Anthropic account has a
// low tokens-per-minute limit (~4k tokens per question). So each call does a few questions with a
// pause between them, and you call again (the chat page's Scorer tab does this for you).
// Call with header x-region: eu-west-1 (or ?forceFunctionRegion=eu-west-1) so it runs next to the database.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { SETTINGS, CORS_HEADERS, json, region, checkAccess, claimSlot, runAgent, db, type Turn, type AgentResult } from "./agent.ts";

const STOP_STARTING_AFTER_MS = 100_000; // leave room inside the 150 s limit for the last question
const isRateLimit = (e: string | null) => Boolean(e && /\b(429|529)\b|rate.?limit|overloaded/i.test(e));

type Q = { id: number; question: string; history_turns: string[] };

async function progress(runId: string) {
  const [{ data: run }, { count: total }, { data: rows }] = await Promise.all([
    db.from("eval_runs").select("id, label, prompt_version, started_at, finished_at").eq("id", runId).maybeSingle(),
    db.from("eval_questions").select("id", { count: "exact", head: true }),
    db.from("eval_results").select("question_id, status, cost_usd").eq("run_id", runId),
  ]);
  const ok = new Set((rows ?? []).filter((r) => r.status === "ok").map((r) => r.question_id));
  const errors = (rows ?? []).filter((r) => r.status !== "ok").map((r) => r.question_id);
  const cost = (rows ?? []).reduce((s, r) => s + Number(r.cost_usd ?? 0), 0);
  return { run, total: total ?? 0, saved_ok: ok.size, saved_with_error: errors, remaining: (total ?? 0) - ok.size, run_cost_usd: Number(cost.toFixed(4)), ok };
}

function rowFrom(runId: string, q: Q, history: Turn[], r: AgentResult, status: string) {
  return {
    run_id: runId, question_id: q.id, status, question: q.question, history,
    answer: r.answer, action: r.action, handoff: r.handoff, offer_human: r.offer_human, handoff_reason: r.handoff_reason,
    sources: r.sources, cited_chunks: r.cited_chunks, retrieved: r.retrieved, top_score: r.retrieved?.[0]?.score ?? null,
    fallback_used: r.fallback_used, error: r.error, latency_ms: r.latency_ms, latency_total_ms: r.latency_ms?.total ?? null,
    tokens_in: r.tokens?.input ?? null, tokens_out: r.tokens?.output ?? null, cost_usd: r.cost_usd,
    trace_id: r.trace_id, model: r.model, prompt_version: r.prompt_version, region: r.region,
  };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS_HEADERS });
  const url = new URL(req.url);
  if (req.method === "GET") {
    const runId = url.searchParams.get("run_id");
    if (runId) { const p = await progress(runId); return json({ ...p, ok: undefined }); }
    const { data } = await db.from("eval_runs").select("id, label, started_at, finished_at").order("started_at", { ascending: false }).limit(10);
    return json({ recent_runs: data ?? [], region: region() });
  }
  if (req.method !== "POST") return json({ error: "GET or POST only" }, 405);
  const denied = checkAccess(req);
  if (denied) return denied;

  const t0 = Date.now();
  // deno-lint-ignore no-explicit-any
  let body: any = {};
  try { body = await req.json(); } catch { /* empty body = new run with no label */ }
  const maxQ = Math.min(15, Math.max(1, Number(body.max_questions ?? 8) || 8));
  const pauseMs = Math.min(30_000, Math.max(0, Number(body.pause_ms ?? 8000) || 0));
  const onlyIds: number[] | null = Array.isArray(body.only_ids) ? body.only_ids.map(Number).filter(Number.isInteger) : null;

  // 1. Find or start the run.
  let runId: string = typeof body.run_id === "string" ? body.run_id : "";
  if (runId) {
    const { data } = await db.from("eval_runs").select("id").eq("id", runId).maybeSingle();
    if (!data) return json({ error: "no run with that run_id" }, 404);
  } else {
    const { data, error } = await db.from("eval_runs").insert({
      label: String(body.label ?? "").slice(0, 120) || null, agent_settings: SETTINGS, prompt_version: SETTINGS.prompt_version,
    }).select("id").single();
    if (error) return json({ error: "could not start run: " + error.message }, 500);
    runId = data.id;
  }

  // 2. What's left to do.
  const before = await progress(runId);
  const { data: qs, error: qErr } = await db.from("eval_questions").select("id, question, history_turns").order("id");
  if (qErr) return json({ error: "could not read eval_questions: " + qErr.message }, 500);
  const todo = (qs as Q[]).filter((q) => !before.ok.has(q.id) && (!onlyIds || onlyIds.includes(q.id)));

  // 3. Work through a batch.
  const processed: { id: number; status: string; action?: string; cost_usd?: number }[] = [];
  let stoppedBecause = todo.length ? "batch_size_reached" : "nothing_left";
  let spend = 0;
  for (const q of todo) {
    if (processed.length >= maxQ) break;
    if (Date.now() - t0 > STOP_STARTING_AFTER_MS) { stoppedBecause = "time_limit"; break; }
    const tags = ["eval", `run:${runId}`, `q:${q.id}`];
    const meta = { source: "eval", eval_run_id: runId, eval_question_id: q.id };

    // Memory questions: ask the earlier turn(s) first, then the real question with that conversation as history.
    const history: Turn[] = [];
    let blocked: string | null = null;
    for (const turn of q.history_turns ?? []) {
      const slot = await claimSlot();
      if (!slot.allowed) { blocked = slot.error ? "limit_check_failed" : "daily_limit"; break; }
      const r1 = await runAgent(turn, history, [...tags, "turn:1"], { ...meta, turn: 1 });
      spend += r1.cost_usd ?? 0;
      if (isRateLimit(r1.error)) { blocked = "rate_limited"; break; }
      history.push({ role: "user", content: turn }, { role: "assistant", content: r1.answer });
    }
    if (blocked) { stoppedBecause = blocked; break; }

    const slot = await claimSlot();
    if (!slot.allowed) { stoppedBecause = slot.error ? "limit_check_failed" : "daily_limit"; break; }
    const r = await runAgent(q.question, history, tags, meta);
    spend += r.cost_usd ?? 0;
    if (isRateLimit(r.error)) { stoppedBecause = "rate_limited"; processed.push({ id: q.id, status: "rate_limited" }); break; }

    const status = r.fallback_used ? "error" : "ok";
    await db.from("eval_results").delete().eq("run_id", runId).eq("question_id", q.id); // keep one row per question per run
    const { error: insErr } = await db.from("eval_results").insert(rowFrom(runId, q, history, r, status));
    processed.push({ id: q.id, status: insErr ? "save_failed: " + insErr.message : status, action: r.action, cost_usd: r.cost_usd });

    if (pauseMs && processed.length < maxQ) await new Promise((res) => setTimeout(res, pauseMs));
  }

  // 4. Report progress.
  const after = await progress(runId);
  if (after.remaining === 0 && !after.run?.finished_at) {
    await db.from("eval_runs").update({ finished_at: new Date().toISOString() }).eq("id", runId);
    stoppedBecause = "run_complete";
  }
  const next = {
    run_complete: "All questions saved. Grading is the next step.",
    nothing_left: "Nothing left to do for this run.",
    batch_size_reached: "Call again with the same run_id to continue.",
    time_limit: "Call again with the same run_id to continue.",
    rate_limited: "Anthropic rate limit hit. Wait about a minute, then call again with the same run_id.",
    daily_limit: "Daily question limit reached. Raise daily_question_limit in app_settings or continue tomorrow.",
    limit_check_failed: "Could not read the daily counter, so nothing was sent to Claude. Check the database, then call again.",
  }[stoppedBecause];
  return json({
    run_id: runId, label: after.run?.label ?? null, region: region(), processed_now: processed,
    cost_this_call_usd: Number(spend.toFixed(4)), saved_ok: after.saved_ok, total: after.total, remaining: after.remaining,
    saved_with_error: after.saved_with_error, run_cost_usd: after.run_cost_usd, stopped_because: stoppedBecause, next,
    seconds: Math.round((Date.now() - t0) / 1000),
  });
});

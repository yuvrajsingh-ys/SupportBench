// SupportBench "ask" Edge Function (v1 agent, code v1.1, Dec 26).
// The agent itself lives in agent.ts (shared with the scorer). This file only does the web part:
// CORS for the chat window, optional access code, the daily limit, then one agent run.
// Region: call with header x-region: eu-west-1, or ?forceFunctionRegion=eu-west-1 from a browser,
// so the function runs in Ireland next to the database. The response's "region" field shows where it ran.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import {
  SETTINGS, SECRET_NAMES, CORS_HEADERS, json, region, accessCodeRequired, checkAccess,
  claimSlot, todayUsage, limitResponse, cleanHistory, runAgent, langfuseFetch,
} from "./agent.ts";

async function handleGet(url: URL) {
  // Health check. Never returns secret values, only whether they exist.
  const secrets = Object.fromEntries(SECRET_NAMES.map((n) => [n, Boolean(Deno.env.get(n))]));
  const traceId = url.searchParams.get("trace");
  let trace: unknown = undefined;
  if (traceId) {
    const { res, tried } = await langfuseFetch(`/api/public/v2/observations?traceId=${encodeURIComponent(traceId)}`);
    if (!res || !res.ok) trace = { found: false, status: res?.status, tried };
    else {
      const j = await res.json();
      const rows = (j.data ?? []) as { name: string; type: string }[];
      trace = { found: rows.length > 0, observations: rows.map((o) => `${o.type}:${o.name}`) };
    }
  }
  const usage = await todayUsage().catch((e) => ({ error: String(e) }));
  return json({ settings: SETTINGS, region: region(), access_code_required: accessCodeRequired(), secrets, usage_today: usage, trace });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS_HEADERS });
  const url = new URL(req.url);
  if (req.method === "GET") return handleGet(url);
  if (req.method !== "POST") return json({ error: "GET or POST only" }, 405);

  const denied = checkAccess(req);
  if (denied) return denied;

  let question: string, history = [] as ReturnType<typeof cleanHistory>, source = "api";
  try {
    const body = await req.json();
    question = String(body.question ?? "").trim();
    history = cleanHistory(body.history);
    if (typeof body.source === "string" && /^[a-z0-9-]{1,20}$/.test(body.source)) source = body.source; // e.g. "chat-window"
  } catch {
    return json({ error: "Send JSON: {\"question\": \"...\", \"history\": [optional]}" }, 400);
  }
  if (!question || question.length > 2000) return json({ error: "question must be 1-2000 characters" }, 400);

  // Daily limit before any spend. Bad requests above don't use a slot.
  const slot = await claimSlot();
  if (!slot.allowed) return json(limitResponse(slot), slot.error ? 503 : 429);

  const result = await runAgent(question, history, [`source:${source}`], { source });
  return json({ ...result, daily: { used: slot.used, limit: slot.limit } });
});

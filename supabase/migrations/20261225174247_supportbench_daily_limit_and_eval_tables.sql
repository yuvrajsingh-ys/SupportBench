-- SupportBench (Dec 25): daily question limit + scorer (collection only) tables.
-- All tables: RLS on, no policies, so only the server key (service_role) can touch them.

create table if not exists public.app_settings (
  key text primary key,
  value jsonb not null,
  note text,
  updated_at timestamptz not null default now()
);
comment on table public.app_settings is 'SupportBench settings that can change without redeploying. Edit value in the Table Editor.';
insert into public.app_settings (key, value, note) values
  ('daily_question_limit', '200'::jsonb, 'Most questions the ask function answers per day (India time, resets at midnight IST). Counts chat window, dashboard tests and scorer runs. Change the number here; no redeploy needed.')
on conflict (key) do nothing;

create table if not exists public.usage_daily (
  day date primary key,
  questions int not null default 0,
  refused int not null default 0,
  cost_usd numeric(10,5) not null default 0,
  updated_at timestamptz not null default now()
);
comment on table public.usage_daily is 'SupportBench: questions answered, questions refused by the daily limit, and Claude cost per day (India time).';

alter table public.app_settings enable row level security;
alter table public.usage_daily enable row level security;

-- Atomically take one slot for today. Returns allowed=false once the limit is reached.
create or replace function public.claim_question_slot()
returns table (allowed boolean, used int, daily_limit int)
language plpgsql security definer set search_path = '' as $$
declare
  lim int;
  n int;
  today date := (now() at time zone 'Asia/Kolkata')::date;
begin
  select (s.value #>> '{}')::int into lim from public.app_settings s where s.key = 'daily_question_limit';
  lim := coalesce(lim, 200);
  insert into public.usage_daily as u (day, questions) values (today, 1)
  on conflict (day) do update set questions = u.questions + 1, updated_at = now()
    where u.questions < lim
  returning u.questions into n;
  if n is null then
    -- limit reached (or limit set to 0): count the refusal, don't count a question
    insert into public.usage_daily as u (day, questions, refused) values (today, 0, 1)
    on conflict (day) do update set refused = u.refused + 1, updated_at = now()
    returning u.questions into n;
    return query select false, n, lim;
  else
    return query select true, n, lim;
  end if;
end $$;

create or replace function public.add_question_cost(p_cost numeric)
returns void language sql security definer set search_path = '' as $$
  update public.usage_daily set cost_usd = cost_usd + coalesce(p_cost, 0), updated_at = now()
  where day = (now() at time zone 'Asia/Kolkata')::date;
$$;

revoke all on function public.claim_question_slot() from public, anon, authenticated;
revoke all on function public.add_question_cost(numeric) from public, anon, authenticated;
grant execute on function public.claim_question_slot() to service_role;
grant execute on function public.add_question_cost(numeric) to service_role;

-- ---------- Scorer (collection only: no grading columns on purpose) ----------
create table if not exists public.eval_questions (
  id int primary key,                 -- the # in the test set doc
  question text not null,             -- for memory rows: turn 2
  history_turns text[] not null default '{}', -- earlier user turns (memory rows), asked first in the same conversation
  q_type text not null,               -- Type column, as written in the test set
  expected text,                      -- "Correct answer or behaviour" column, as written
  source_doc text,                    -- Source doc column, as written
  expected_handoff text,              -- Hand off? column: Yes / Offer / No
  test_set_version text not null default 'v1-50',
  created_at timestamptz not null default now()
);
comment on table public.eval_questions is 'SupportBench test set v1 (first 50), copied word for word from the test set doc. Edit the doc first, then this table.';

create table if not exists public.eval_runs (
  id uuid primary key default gen_random_uuid(),
  label text,
  test_set_version text not null default 'v1-50',
  agent_settings jsonb,               -- snapshot of the agent SETTINGS when the run started
  prompt_version text,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  notes text
);

create table if not exists public.eval_results (
  id bigint generated always as identity primary key,
  run_id uuid not null references public.eval_runs(id) on delete cascade,
  question_id int not null references public.eval_questions(id),
  status text not null,               -- ok | error | rate_limited
  question text not null,
  history jsonb,                      -- turns sent with the question (memory rows)
  answer text,
  action text,
  handoff boolean,
  offer_human boolean,
  handoff_reason text,
  sources text[],
  cited_chunks int[],
  retrieved jsonb,                    -- 5 chunks with ids, titles and similarity scores
  top_score numeric,
  fallback_used boolean,
  error text,
  latency_ms jsonb,
  latency_total_ms int,
  tokens_in int,
  tokens_out int,
  cost_usd numeric(10,5),
  trace_id text,
  model text,
  prompt_version text,
  region text,
  created_at timestamptz not null default now()
);
create index if not exists eval_results_run_q on public.eval_results (run_id, question_id);
comment on table public.eval_results is 'SupportBench scorer output: one row per question per run. Collection only; judging (rubric) is done separately.';

alter table public.eval_questions enable row level security;
alter table public.eval_runs enable row level security;
alter table public.eval_results enable row level security;

grant select, insert, update, delete on public.app_settings, public.usage_daily, public.eval_questions, public.eval_runs, public.eval_results to service_role;
grant usage, select on all sequences in schema public to service_role;
revoke all on public.app_settings, public.usage_daily, public.eval_questions, public.eval_runs, public.eval_results from anon, authenticated;

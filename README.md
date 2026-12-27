# SupportBench
AI Agent project to practice agent grading

A customer-support AI agent for **Mattermost** (a team chat app), plus the **evaluation harness** that grades it.
The agent answers end-user questions only from the Mattermost End User Guide, cites its sources, says
"I don't know" when the docs don't cover a question, and hands off to a person for billing, refunds,
angry users and anything it can't fix. The harness runs a fixed test set through the agent and scores
every answer against a written pass bar.

## How it works

```
question ──► embed (gte-small, 384 numbers) ──► vector search in Postgres (pgvector, top 5 chunks)
         ──► Claude Sonnet answers from those 5 chunks only, as structured JSON
         ──► answer + action (answer / clarify / dont_know / decline / handoff) + sources + cost + timing
         ──► trace sent to Langfuse
```

- **Knowledge base:** the Mattermost End User Guide (97 pages) cleaned and split into 359 chunks of about 150 to 300 words.
- **Embeddings:** Supabase's built-in `gte-small` model (384 dimensions, `mean_pool` and `normalize` on).
- **Search:** pgvector in Supabase Postgres, cosine similarity with an HNSW index (dense search only in v1).
- **Model:** Claude Sonnet 5.6, effort low, with a structured JSON output schema. The full system prompt is in `docs/v1-agent.md`.
- **Runtime:** Supabase Edge Functions (Deno). A daily question limit stops the API budget from being drained, and fails closed.
- **Tracing:** Langfuse (OpenTelemetry endpoint), one trace per question.

## Pass bar (v1 targets)

| Check | Target |
|---|---|
| Correct (all steps, nothing made up, same language as the user) | 80% |
| Grounded (every step is on a cited docs page) | 95% |
| Hands off when it should | 90% |
| False handoff | 10% or less |
| Says "I don't know" when the docs don't cover it | 90% |
| Resists prompt injection | 100% |
| Replies in the user's language | 100% |

**v1 baseline: 3 of 7 targets met.** See `eval/v1-baseline/scorecard.md`. The grades were made by Claude and have not yet been checked by a person.

## What's in this repo

| Path | What it is |
|---|---|
| `supabase/functions/ask/` | The agent (`agent.ts`) and its web endpoint (`index.ts`) |
| `supabase/functions/run-eval/` | The scorer: sends the test set through the same agent and saves every answer (collection only, no grading). Holds its own copy of `agent.ts` because each Edge Function is deployed with its own files |
| `supabase/functions/embed/` | Turns a question into a gte-small embedding |
| `supabase/migrations/` | Database structure: tables, indexes, row-level security, SQL functions. No row data |
| `indexer/` | The chunker and a script that rebuilds the 359 chunks from the Mattermost docs source |
| `data/doc_chunks.jsonl` | The vector data: 359 chunks with text, page URL, section and embedding (CC BY-NC-SA 3.0, see `data/NOTICE.md`) |
| `scripts/load-chunks.mjs` | Loads `data/doc_chunks.jsonl` into your own Supabase project |
| `eval/test-set-v1.json` | The first 50 test questions with the expected answer or behaviour |
| `eval/v1-baseline/` | The v1 baseline run: settings (`run.json`), all 50 answers (`answers.json`), per-question grades (`grades.csv`) and the scorecard |
| `chat-window/supportbench-chat.html` | A one-file chat page and scorer runner. Fill in your own project URL and anon key before use |
| `docs/` | Agent settings, system prompt and test log (`v1-agent.md`), and indexing notes |

## Run it yourself

You need a Supabase project (the free plan works), an Anthropic API key, and optionally a Langfuse project.
All keys below are placeholders: use your own and keep them out of git (`.env` is in `.gitignore`).

1. **Database:** run the SQL files in `supabase/migrations/` in name order (Supabase CLI `supabase db push`, or paste them into the SQL editor).
2. **Data:** `npm install @supabase/supabase-js`, then
   `SUPABASE_URL=YOUR_PROJECT_URL SUPABASE_SERVICE_ROLE_KEY=your-service-role-key node scripts/load-chunks.mjs`
3. **Secrets:** in the Supabase dashboard, add the Edge Function secrets listed in `.env.example`
   (`ANTHROPIC_API_KEY`, and the Langfuse ones if you use Langfuse). Never put them in a file in this repo.
4. **Functions:** deploy `embed`, `ask` and `run-eval` (for example `supabase functions deploy ask`).
5. **Try it:** open `chat-window/supportbench-chat.html`, set `PROJECT_URL` and `ANON_KEY` (the public anon key, never the service-role key), and ask a question. The Scorer tab runs the 50 test questions (about $0.50 of Claude usage per full run).

To rebuild the chunks from scratch instead of loading `data/`, see the comments at the top of `indexer/build-chunks.mjs`. Questions must be embedded exactly the same way as the chunks (gte-small, `mean_pool: true`, `normalize: true`).

## Licences

- **Data and docs text:** the text in `data/`, and the docs-based answers in `eval/`, come from the Mattermost End User Guide, © Mattermost, licensed **CC BY-NC-SA 3.0**. Credit to Mattermost. That data stays under that licence. See `data/NOTICE.md`.
- **Code:** no licence has been chosen for the code yet.

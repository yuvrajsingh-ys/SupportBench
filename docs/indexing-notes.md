# SupportBench indexing notes (v1, Dec 25, 2026)

## What was indexed
- Source: Mattermost End User Guide, all 7 sections (Access, Collaborate, Workflow automation/Playbooks, Agents, Project management/Boards, Preferences, View system information).
- Read from the public docs source on GitHub: mattermost/docs at commit bd09d959514c34e72a33c24663b5946682b656ec (master, Sep 17, 2026), folder source/end-user-guide (97 .rst pages).
- The Agents page pulls its body from mattermost/mattermost-plugin-agents docs/user_guide.md at commit 43738eedbd6c55985ee3002d3cbdc5b2f8ec0a85 (the docs repo's submodule pin); that text is included.
- docs.mattermost.com itself could not be fetched from the build machine (network block), so source files were used. Licence: CC BY-NC-SA 3.0 (per the mattermost/docs repo); every chunk keeps its page URL for credit.
- doc_url = public page URL in the live site's own form (extensionless), e.g. https://docs.mattermost.com/end-user-guide/collaborate/channel-types. Five pages live at different paths than their source file (checked against live site links Dec 25):
  - messaging-collaboration.rst -> end-user-guide/collaborate/collaborate-index
  - workflow-automation.rst -> end-user-guide/workflow-automation/workflow-automation-index
  - project-task-management.rst -> end-user-guide/project-management/project-management-index
  - preferences.rst -> end-user-guide/preferences/preferences-index
  - collaborate/view-system-information.rst -> end-user-guide/view-system-information
- Caveat: the live site may be slightly newer than the Sep 17 source commit.

## Chunking rules (v1)
- One section = text under one page heading. Headings become doc_title (page title) and section (heading path, e.g. "Custom themes > Custom theme examples").
- Target 150-300 words per chunk body.
  - Section <= 300 words: kept whole.
  - Section > 300 words: cut at paragraph boundaries into pieces of about 250 words (a paragraph over 300 words is cut at sentence ends). Each new piece starts with the last 40 words of the previous piece (overlap, marked with "…").
  - Small neighbouring sections on the same page are merged (while the first is under 150 words or the next is under 50, and the total stays <= 300). section then lists all merged headings joined by "; ".
- "Size" counts words, but long code/JSON counts one word per 6 characters, so theme JSON can't blow past gte-small's 512-token window.
- content = heading line ("Page title > Section", or just the page title for intro text) + blank line + body. The heading line is embedded with the text on purpose (gives the chunk context).
- Cleaned out: images/figures, toctrees, plan badges ("Available on Enterprise plans" includes), comments, link targets, raw HTML, icon substitutions (|gear| etc.; |checkmark| becomes "Yes").
- Kept: notes/tips/warnings (prefixed "Note:", "Tip:" ...), tabs (prefixed "On Web/Desktop:", "On Mobile:"), code blocks as plain text, grid/list tables flattened to one line per row ("- Feature | Web: Yes | Desktop: Yes | Mobile: Yes"), headings inside tabs/notes as "Label:" lines.
- Inline markup removed: **bold**, *italic*, ``literal``, :ref:/:doc:/:kbd: roles (link text kept), `text <url>`_ links (text kept).
- token_count is an estimate (characters / 4), not a real tokenizer count.
- Pages with under 40 words of real text would be skipped (none were).

## Results
- 97 pages, 359 chunks, 0 null embeddings, avg ~185 words per chunk body (min 11, max ~336), est. avg ~300 tokens.
- Size spread: 267 chunks in 150-300 words, 55 in 100-149, 26 in 50-99, 9 under 50, 2 just over 300.
- Earlier rough estimate was 2,000-3,000 chunks; the real guide is ~73k words of source, so ~360 chunks.

## Embedding call (must be identical for questions)
- Model: Supabase built-in gte-small, 384 dims, English only, inputs over 512 tokens are truncated.
- Call: `const model = new Supabase.ai.Session("gte-small"); await model.run(text, { mean_pool: true, normalize: true })`
- Vectors are normalized (length 1.0), so cosine distance (<=>) and inner product rank the same. The HNSW index uses cosine.
- Questions: Edge Function `embed` (verify_jwt on). POST {"input": "question"} with the project's anon/publishable key -> {"model":"gte-small","dims":384,"embedding":[...]}.

## Test searches (top 5 by cosine, Dec 25)
1. "how do i stop pings from one channel" -> #1 Manage your channel-specific notifications (Mute channels). Correct.
2. "how do I rename a sidebar category" -> #1-2 Navigate boards (Boards' own sidebar), right answer (Customize your channel sidebar > Rename categories) at #4. Right page in top 5, wrong #1.
3. "error when my workspace link isn't working" -> Connect to multiple workspaces, Access your workspace (intro + troubleshooting auth secrets). No page directly about a broken workspace link; looks like a good "not in docs / handoff" case.
- Similarity scores are tightly packed (0.84-0.90 for good and bad hits alike), typical for gte-small. A handoff threshold must be calibrated on the test set, not guessed. Hybrid search (fts) should help Q2 (exact words "rename" + "category").

## Left in the Supabase project
- Edge Function `embed` (keep; needed for questions).
- Edge Function `index-docs`: replaced by a disabled stub (returns 410) after the run; safe to delete in the dashboard.
- Extension `http` (enabled in schema extensions, used to call the functions from SQL).
- Grant: service_role got select/insert/update/delete on public.doc_chunks (it had none; anon/authenticated still have no read/write and RLS is on).
- No secrets were created.

## Re-running (v2 experiments)
- Chunker source: indexer/chunker.js (same code as in the one-time index-docs function). Change RULES (targetMaxWords, targetMinWords, splitTargetWords, overlapWords) and re-run into a separate table or after clearing doc_chunks.
- Free-plan Edge Functions have a 2s CPU limit: embed at most 2-3 chunks per call (bigger batches failed with 546 WORKER_RESOURCE_LIMIT).

## Cleanup (Dec 25, 16:30 UTC)
- Deleted one stale row from the first pass (access-your-workspace chunk 13) and dropped the scratch schema indexing_tmp, with Yuvraj's yes.
- Final check: 359 chunks, 97 pages, 0 null embeddings, 0 duplicate (doc_url, chunk_index) pairs.

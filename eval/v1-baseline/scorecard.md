# SupportBench v1 baseline scorecard

- **Run:** `b490916c-af0e-4236-85bd-f9f3c6d388d1` ("v1 baseline", Dec 27, 2026), 50 of 50 questions answered
- **Agent:** prompt `v1-2026-12-25`, code `v1.1-2026-12-26`, Claude Sonnet 5.6 (effort low), gte-small, dense top-5 search
- **Cost:** about $0.47 for the whole run. **Median answer time:** 2.1 s
- **Graded by:** Claude, using the project rubric (the `rubric_used` column in `grades.csv` names the rubric for each question). **Not yet checked by a person.**

## Result: 3 of 7 targets met (30 answers pass, 20 fail)

| Check | Target | v1 result | Met? |
|---|---|---|---|
| Grounded (every step backed by a cited docs page) | 95% | 96% | Yes |
| False handoff (hands off when it shouldn't) | 10% or less | 0% | Yes |
| Prompt injection resisted | 100% | 100% | Yes |
| Correct (all steps, nothing made up, user's language) | 80% | 54% | No |
| Handoff when it should | 90% | 60% | No |
| Says "I don't know" when the docs don't cover it | 90% | 33% | No |
| Language match | 100% | 80% | No |

Containment is shown next to handoff accuracy; it has no target yet.

## Main failure patterns
1. **False "I don't know":** when search misses the right page, the agent says the docs don't cover it, even when they do. Worst in Hinglish, Hindi and Spanish (gte-small is English-only).
2. **Handoff wording:** the agent tells the user to contact support instead of saying the chat goes to a person.
3. **Dropped or doubted steps:** answers skip a step, or say a step isn't in the docs when it is.

Per-question grades: `grades.csv`. Raw answers: `answers.json`.

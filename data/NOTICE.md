# Data notice

The text in this folder (`doc_chunks.jsonl`, the `content` field of every row) comes from the
**Mattermost End User Guide** (https://docs.mattermost.com/end-user-guide/), read from the public
source repository `mattermost/docs` at commit `bd09d959514c34e72a33c24663b5946682b656ec`, plus the
Agents user guide from `mattermost/mattermost-plugin-agents` at commit
`43738eedbd6c55985ee3002d3cbdc5b2f8ec0a85`.

- Original work: © Mattermost, Inc. and contributors. Credit: Mattermost.
- Licence: **Creative Commons Attribution-NonCommercial-ShareAlike 3.0 (CC BY-NC-SA 3.0)**,
  https://creativecommons.org/licenses/by-nc-sa/3.0/
- Changes made: the pages were cleaned (images, toctrees, badges and markup removed), split into
  359 chunks, and each chunk was turned into a 384-number embedding with the gte-small model.
  Every row keeps the URL of the page it came from (`doc_url`).

**This `data/` folder stays under CC BY-NC-SA 3.0.** You may share and adapt it for
non-commercial purposes, with credit to Mattermost and under the same licence.
No endorsement by Mattermost is implied.

The expected answers in `eval/test-set-v1.json` and the agent's answers in
`eval/v1-baseline/answers.json` paraphrase or quote the same guide, so the same credit and
licence apply to that text.

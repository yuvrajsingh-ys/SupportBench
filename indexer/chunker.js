// SupportBench v1 chunker: turns one Mattermost docs page (RST, with an optional
// Markdown include) into clean text chunks. Pure functions, runs in Node and Deno.

export const RULES = {
  targetMaxWords: 300,   // a chunk body never goes above this (except one oversized sentence)
  targetMinWords: 150,   // small sections on the same page are merged until they reach this
  splitTargetWords: 250, // long sections are cut into pieces of about this size
  overlapWords: 40,      // when a long section is cut, the next piece repeats the last ~40 words
  minPageWords: 40,      // pages with less real text than this are skipped (pure link lists)
};

const HEAD_CHARS = "=-~^\"*#+'`:._";
const SKIP_DIRECTIVES = new Set(["image", "figure", "toctree", "raw", "contents", "meta", "youtube", "video", "iframe", "only-skip", "sectionauthor", "index", "rst-class", "highlight", "csv-table-skip"]);
const ADMONITIONS = { note: "Note", tip: "Tip", important: "Important", warning: "Warning", caution: "Caution", attention: "Attention", hint: "Hint", seealso: "See also", danger: "Danger" };

function words(s) { const m = s.trim().match(/\S+/g); return m ? m.length : 0; }
// "size" = words, but long code/JSON strings count as one word per 6 characters so they cannot blow past the embedding model's 512-token window
function size(s) { return Math.max(words(s), Math.ceil(s.trim().length / 6)); }

// ---------- inline cleanup ----------
export function cleanInline(s) {
  let t = s;
  t = t.replace(/\|checkmark\|/g, "Yes");
  t = t.replace(/\|[A-Za-z0-9_-]+\|/g, "");                        // icon substitutions
  t = t.replace(/:(?:ref|doc|any|term):`([^`<]*?)\s*<[^>]*>`/g, "$1"); // :ref:`text <target>`
  t = t.replace(/:doc:`([^`]*)`/g, (_, x) => x.split("/").pop().replace(/[-_]/g, " "));
  t = t.replace(/:(?:ref|any|term):`([^`]*)`/g, (_, x) => x.includes(":") ? x.split(":").pop() : x.split("/").pop().replace(/[-_]/g, " "));
  t = t.replace(/:[a-z-]+:`([^`]*)`/g, "$1");                       // :kbd:, :guilabel:, etc.
  t = t.replace(/`([^`<]+?)\s*<[^>]+>`__?/g, "$1");                  // `text <url>`_
  t = t.replace(/`([^`]+)`__?/g, "$1");                              // `text`_
  t = t.replace(/(^|[^`])`([^`<]+?)\s*<\/[^>]+>`(?!`)/g, "$1$2");   // `text </path>` (malformed link)
  t = t.replace(/``([^`]+)``/g, "$1");                               // ``literal``
  t = t.replace(/\*\*([^*]+)\*\*/g, "$1");                          // **bold**
  t = t.replace(/(^|[\s(])\*([^*\s][^*]*?)\*(?=[\s).,;:!?]|$)/g, "$1$2"); // *emphasis*
  t = t.replace(/\\ /g, "").replace(/\\(.)/g, "$1");
  t = t.replace(/[ \t]+/g, " ");
  return t.trim();
}

function cleanMdInline(s) {
  let t = s;
  t = t.replace(/!\[[^\]]*\]\([^)]*\)/g, "");          // images
  t = t.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");        // links
  t = t.replace(/\*\*([^*]+)\*\*/g, "$1").replace(/__([^_]+)__/g, "$1");
  t = t.replace(/`([^`]+)`/g, "$1");
  t = t.replace(/<[^>]+>/g, "");
  t = t.replace(/[ \t]+/g, " ");
  return t.trim();
}

// ---------- grid tables ----------
function parseGridTable(lines) {
  const border = lines[0];
  const cols = [];
  for (let i = 0; i < border.length; i++) if (border[i] === "+") cols.push(i);
  const rows = []; let cur = null; let headerRows = 0;
  for (const ln of lines) {
    if (/^\s*\+[-=+]+\+\s*$/.test(ln)) {
      if (cur) rows.push(cur);
      cur = null;
      if (ln.includes("=")) headerRows = rows.length;
      continue;
    }
    if (!cur) cur = cols.slice(0, -1).map(() => []);
    for (let c = 0; c < cols.length - 1; c++) cur[c].push(ln.slice(cols[c] + 1, cols[c + 1]).trim());
  }
  if (cur) rows.push(cur);
  const cells = rows.map(r => r.map(parts => cleanInline(parts.filter(Boolean).join(" "))));
  if (!cells.length) return [];
  let header = null, body = cells;
  if (headerRows === 1 || (headerRows === 0 && cells.length > 1)) { header = cells[0]; body = cells.slice(1); }
  const out = [];
  for (const r of body) {
    const parts = [];
    r.forEach((v, i) => { if (v) parts.push(header && header[i] && i > 0 ? `${header[i]}: ${v}` : v); });
    if (parts.length) out.push("- " + parts.join(" | "));
  }
  return out;
}

// ---------- RST body -> blocks of text (no headings) ----------
function indentOf(l) { return l.match(/^\s*/)[0].length; }
function dedent(lines) {
  const ind = Math.min(...lines.filter(l => l.trim()).map(indentOf), 1e9);
  return lines.map(l => l.slice(Math.min(ind, indentOf(l))));
}
function takeBlock(lines, start, baseIndent) {
  // lines after `start` that are blank or indented more than baseIndent
  let j = start;
  while (j < lines.length && (!lines[j].trim() || indentOf(lines[j]) > baseIndent)) j++;
  // do not swallow trailing blank lines
  let end = j; while (end > start && !lines[end - 1].trim()) end--;
  return { body: lines.slice(start, end), next: j };
}

// Parses an RST fragment into an ordered list of items:
// {type:'heading', text, style} or {type:'text', text} or {type:'blank'} or {type:'md', text}
export function parseRst(src, opts = {}) {
  const lines = src.replace(/\r/g, "").replace(/\t/g, "    ").split("\n");
  const items = [];
  let i = 0;
  const pushText = (t) => { if (t && t.trim()) items.push({ type: "text", text: t }); };
  while (i < lines.length) {
    const ln = lines[i];
    const trimmed = ln.trim();
    if (!trimmed) { items.push({ type: "blank" }); i++; continue; }
    // overline+underline heading
    if (opts.headings !== false && /^([=\-~^"*#+'`:._])\1{2,}\s*$/.test(trimmed) && indentOf(ln) === 0 && i + 2 < lines.length
        && lines[i + 1].trim() && lines[i + 2].trim() === trimmed) {
      items.push({ type: "heading", text: cleanInline(lines[i + 1]), style: "o" + trimmed[0] });
      i += 3; continue;
    }
    // underline heading
    if (opts.headings !== false && indentOf(ln) === 0 && i + 1 < lines.length && !/^\.\. /.test(trimmed) && !/^[+|]/.test(trimmed)) {
      const u = lines[i + 1].trim();
      if (u.length >= 3 && HEAD_CHARS.includes(u[0]) && new RegExp("^\\" + u[0] + "+$").test(u) && u.length >= Math.min(trimmed.length, 3) && indentOf(lines[i + 1]) === 0) {
        items.push({ type: "heading", text: cleanInline(trimmed), style: "u" + u[0] });
        i += 2; continue;
      }
    }
    // heading inside a tab or note: keep its text as a label line, drop the underline
    if (opts.headings === false && i + 1 < lines.length && !/^\.\. /.test(trimmed) && !/^[+|]/.test(trimmed)) {
      const u = lines[i + 1].trim();
      if (u.length >= 3 && HEAD_CHARS.includes(u[0]) && new RegExp("^\\" + u[0] + "+$").test(u) && u.length >= Math.min(trimmed.length, 3) && indentOf(lines[i + 1]) === indentOf(ln)) {
        items.push({ type: "blank" });
        pushText(cleanInline(trimmed) + ":");
        i += 2; continue;
      }
    }
    // file-level field (:orphan:, :nosearch:)
    if (/^:[\w-]+:\s*$/.test(trimmed) && indentOf(ln) === 0) { i++; continue; }
    // grid table
    if (/^\s*\+[-=+]+\+\s*$/.test(ln)) {
      let j = i; while (j < lines.length && /^\s*[+|]/.test(lines[j])) j++;
      const tl = lines.slice(i, j).map(l => l.slice(indentOf(lines[i])));
      parseGridTable(tl).forEach(r => pushText(r));
      items.push({ type: "blank" });
      i = j; continue;
    }
    // directive / comment
    const dm = ln.match(/^(\s*)\.\.\s+(?:\|[^|]+\|\s+)?([A-Za-z0-9_:-]+)::\s*(.*)$/);
    if (dm) {
      const base = dm[1].length, name = dm[2].toLowerCase(), arg = dm[3];
      const { body, next } = takeBlock(lines, i + 1, base);
      let b = body.length ? dedent(body) : [];
      const optLines = [];
      while (b.length && /^:[\w-]+:/.test(b[0].trim())) optLines.push(b.shift());
      i = next;
      if (name === "include") {
        if (opts.onInclude) {
          const startAfter = (optLines.find(o => o.trim().startsWith(":start-after:")) || "").replace(/^\s*:start-after:\s*/, "");
          const parser = (optLines.find(o => o.trim().startsWith(":parser:")) || "").replace(/^\s*:parser:\s*/, "");
          const inc = opts.onInclude(arg.trim(), { startAfter, parser });
          if (inc) items.push(inc);
        }
        continue;
      }
      if (SKIP_DIRECTIVES.has(name)) continue;
      if (ADMONITIONS[name]) {
        const sub = parseRst([arg, ...b].join("\n"), { ...opts, headings: false });
        const firstText = sub.findIndex(x => x.type === "text");
        if (firstText >= 0) sub[firstText] = { type: "text", text: ADMONITIONS[name] + ": " + sub[firstText].text };
        items.push({ type: "blank" }, ...sub, { type: "blank" });
        continue;
      }
      if (name === "tab" || name === "tab-item" || name === "group-tab") {
        items.push({ type: "blank" });
        if (arg.trim()) pushText(`On ${cleanInline(arg)}:`);
        items.push(...parseRst(b.join("\n"), { ...opts, headings: false }), { type: "blank" });
        continue;
      }
      if (name === "code-block" || name === "code" || name === "parsed-literal" || name === "sourcecode") {
        items.push({ type: "blank" });
        pushText(b.filter(x => x.trim()).map(x => x.replace(/\s+$/, "")).join("\n"));
        items.push({ type: "blank" });
        continue;
      }
      if (name === "list-table" || name === "csv-table") {
        if (arg.trim()) pushText(cleanInline(arg));
        const rows = []; let row = null;
        for (const x of b) {
          const m1 = x.match(/^\*\s+-\s+(.*)$/), m2 = x.match(/^\s+-\s+(.*)$/);
          if (m1) { if (row) rows.push(row); row = [m1[1]]; }
          else if (m2 && row) row.push(m2[1]);
          else if (row && x.trim()) row[row.length - 1] += " " + x.trim();
        }
        if (row) rows.push(row);
        if (rows.length) {
          const hdr = rows[0].map(cleanInline);
          rows.slice(1).forEach(r => pushText("- " + r.map((v, k) => (k > 0 && hdr[k] ? hdr[k] + ": " : "") + cleanInline(v)).filter(v => v.trim()).join(" | ")));
        }
        continue;
      }
      // unknown container directive (tabs, only, container, grid...): keep its content
      if (arg.trim() && !["tabs", "only", "container", "tab-set", "grid", "rubric-skip"].includes(name)) pushText(cleanInline(arg));
      items.push(...parseRst(b.join("\n"), { ...opts, headings: false }));
      continue;
    }
    if (/^\s*\.\.(\s|$)/.test(ln)) { // comment or link target: skip it and its indented body
      const { next } = takeBlock(lines, i + 1, indentOf(ln));
      i = next; continue;
    }
    // ordinary text line
    let t = ln;
    if (/::\s*$/.test(t)) t = t.replace(/\s*::\s*$/, trimmed === "::" ? "" : ":");
    pushText(cleanInline(t));
    i++;
  }
  return items;
}

// ---------- Markdown (agents user guide) ----------
export function parseMd(src) {
  const items = [];
  let inCode = false;
  for (const raw of src.replace(/\r/g, "").split("\n")) {
    if (/^```/.test(raw.trim())) { inCode = !inCode; items.push({ type: "blank" }); continue; }
    if (inCode) { if (raw.trim()) items.push({ type: "text", text: raw.replace(/\s+$/, "") }); continue; }
    const h = raw.match(/^(#{1,6})\s+(.*)$/);
    if (h) { items.push({ type: "heading", text: cleanMdInline(h[2]), style: "md" + h[1].length }); continue; }
    if (!raw.trim()) { items.push({ type: "blank" }); continue; }
    if (/^\s*\|?\s*:?-{3,}/.test(raw)) continue; // md table separator
    const t = cleanMdInline(raw.replace(/^>\s?/, ""));
    if (t) items.push({ type: "text", text: t });
  }
  return items;
}

// ---------- items -> sections ----------
export function toSections(items) {
  const levels = []; // style order
  const pathStack = []; // [{level, text}]
  let pageTitle = null;
  const sections = [];
  let cur = { path: [], paras: [], buf: [] };
  const flushPara = () => { if (cur.buf.length) { cur.paras.push(cur.buf.join("\n")); cur.buf = []; } };
  const flushSection = () => { flushPara(); if (cur.paras.length) sections.push({ path: cur.path, paras: cur.paras }); };
  const expand = (list) => {
    for (const it of list) {
      if (it.type === "include-items") { expand(it.items); continue; }
      if (it.type === "heading") {
        let lvl;
        if (it.style.startsWith("md")) lvl = Number(it.style.slice(2)) - 1 + (it.mdBase || 0);
        else { if (!levels.includes(it.style)) levels.push(it.style); lvl = levels.indexOf(it.style); }
        if (it.mdBase !== undefined) lvl = Math.max(1, lvl);
        if (lvl === 0 && pageTitle === null) { flushSection(); pageTitle = it.text; cur = { path: [], paras: [], buf: [] }; continue; }
        flushSection();
        while (pathStack.length && pathStack[pathStack.length - 1].level >= lvl) pathStack.pop();
        pathStack.push({ level: Math.max(lvl, 1), text: it.text });
        cur = { path: pathStack.map(p => p.text), paras: [], buf: [] };
        continue;
      }
      if (it.type === "blank") { flushPara(); continue; }
      if (it.type === "text") cur.buf.push(it.text);
    }
  };
  expand(items);
  flushSection();
  return { pageTitle, sections };
}

// ---------- sections -> chunks ----------
function splitLong(paras) {
  // break paragraphs over the limit into sentences
  const units = [];
  for (const p of paras) {
    if (size(p) <= RULES.targetMaxWords) { units.push(p); continue; }
    const sents = p.split(/(?<=[.!?])\s+(?=[A-Z0-9"(])|\n/);
    let acc = "";
    for (const s of sents) {
      if (acc && size(acc) + size(s) > RULES.splitTargetWords) { units.push(acc); acc = s; }
      else acc = acc ? acc + " " + s : s;
    }
    if (acc) units.push(acc);
  }
  return units;
}
function tailWords(text, n) {
  const w = text.trim().split(/\s+/);
  if (w.length <= n) return text.trim();
  return "… " + w.slice(-n).join(" ");
}

export function chunkPage(pageTitle, sections) {
  // 1) cut long sections into pieces with overlap
  const pieces = [];
  for (const s of sections) {
    const label = s.path.length ? s.path.join(" > ") : "Introduction";
    const units = splitLong(s.paras);
    const total = units.reduce((a, u) => a + size(u), 0);
    if (total <= RULES.targetMaxWords) { pieces.push({ section: label, text: units.join("\n\n"), small: true }); continue; }
    let acc = [];
    let accW = 0;
    for (const u of units) {
      const w = size(u);
      if (acc.length && accW + w > RULES.splitTargetWords && accW >= RULES.targetMinWords * 0.6) {
        const text = acc.join("\n\n");
        pieces.push({ section: label, text, small: false });
        const ov = tailWords(text, RULES.overlapWords);
        acc = [ov]; accW = size(ov);
      }
      acc.push(u); accW += w;
    }
    if (acc.length) pieces.push({ section: label, text: acc.join("\n\n"), small: false });
  }
  // 2) merge small neighbouring sections on the same page
  const merged = [];
  for (const p of pieces) {
    const last = merged[merged.length - 1];
    if (last && last.small && p.small && (size(last.text) < RULES.targetMinWords || size(p.text) < 50)
        && size(last.text) + size(p.text) + 6 <= RULES.targetMaxWords) {
      last.sections.push(p.section);
      last.text += `\n\n${p.section}:\n${p.text}`;
      continue;
    }
    merged.push({ sections: [p.section], text: p.section === "Introduction" ? p.text : p.text, small: p.small, first: p.section });
  }
  return merged.map((m, idx) => {
    const section = m.sections.join("; ");
    const header = m.first === "Introduction" ? pageTitle : `${pageTitle} > ${m.first}`;
    const content = `${header}\n\n${m.text}`;
    return { chunk_index: idx, section, content, words: words(m.text), token_count: Math.ceil(content.length / 4) };
  });
}

// Public URL on docs.mattermost.com. The live site uses extensionless links, and a few
// section index pages live at different paths than their source files (checked Dec 25, 2026).
const URL_OVERRIDES = {
  "source/end-user-guide/messaging-collaboration.rst": "end-user-guide/collaborate/collaborate-index",
  "source/end-user-guide/workflow-automation.rst": "end-user-guide/workflow-automation/workflow-automation-index",
  "source/end-user-guide/project-task-management.rst": "end-user-guide/project-management/project-management-index",
  "source/end-user-guide/preferences.rst": "end-user-guide/preferences/preferences-index",
  "source/end-user-guide/collaborate/view-system-information.rst": "end-user-guide/view-system-information",
};
export function pageUrl(repoPath) {
  const p = URL_OVERRIDES[repoPath] || repoPath.replace(/^source\//, "").replace(/\.rst$/, "");
  return "https://docs.mattermost.com/" + p;
}

// Full pipeline for one page. `fetchInclude(path)` returns Markdown text for the agents include, or null.
export function processPage(repoPath, rstText, mdIncludeText) {
  const items = parseRst(rstText, {
    onInclude: (path, o) => {
      if (/_static\/badges\//.test(path)) return null; // plan badges: boilerplate
      if (path.endsWith(".md") && mdIncludeText) {
        let md = mdIncludeText;
        if (o.startAfter && md.includes(o.startAfter)) md = md.slice(md.indexOf(o.startAfter) + o.startAfter.length);
        const mi = parseMd(md).map(x => x.type === "heading" ? { ...x, mdBase: 0 } : x);
        return { type: "include-items", items: mi };
      }
      return null;
    },
  });
  const { pageTitle, sections } = toSections(items);
  const title = pageTitle || repoPath.split("/").pop().replace(/\.rst$/, "");
  const totalWords = sections.reduce((a, s) => a + s.paras.reduce((b, p) => b + words(p), 0), 0);
  if (totalWords < RULES.minPageWords) return { title, url: pageUrl(repoPath), chunks: [], skipped: true, totalWords };
  const chunks = chunkPage(title, sections).map(c => ({ ...c, doc_title: title, doc_url: pageUrl(repoPath) }));
  return { title, url: pageUrl(repoPath), chunks, skipped: false, totalWords };
}

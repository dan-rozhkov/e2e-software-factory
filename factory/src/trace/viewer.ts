import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize, relative } from 'node:path';
import type { RunData } from './recorder.ts';

const MAX_BLOCK = 20_000;

function truncate(value: unknown): unknown {
  if (typeof value === 'string') {
    return value.length > MAX_BLOCK
      ? `${value.slice(0, MAX_BLOCK)}\n… (${value.length - MAX_BLOCK} more characters)`
      : value;
  }
  if (Array.isArray(value)) return value.map(truncate);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, truncate(inner)]));
  }
  return value;
}

function listFiles(dir: string, root: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? listFiles(path, root) : [relative(root, path)];
  });
}

/** Renders a self-contained page for one run, so a downloaded trace artifact opens without a server. */
export function renderRunHtml(dir: string, run: RunData): string {
  const transcripts: Record<string, unknown[]> = {};
  const artifacts: Record<string, string[]> = {};
  for (const stage of run.stages) {
    if (stage.transcript && existsSync(join(dir, stage.transcript))) {
      transcripts[stage.id] = readFileSync(join(dir, stage.transcript), 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => truncate(JSON.parse(line)));
    }
    artifacts[stage.id] = listFiles(join(dir, 'artifacts', stage.id), dir);
  }
  const payload = JSON.stringify({ run, transcripts, artifacts }).replaceAll('</', '<\\/');
  return PAGE.replace('__TITLE__', escapeHtml(`#${run.issue.number} ${run.issue.title}`))
    .replace('__REFRESH__', run.status === 'running' ? '<meta http-equiv="refresh" content="10">' : '')
    .replace('__DATA__', payload);
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char]!);
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.json': 'application/json',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.jpg': 'image/jpeg',
  '.webm': 'video/webm',
  '.mp4': 'video/mp4',
  '.md': 'text/plain; charset=utf-8',
  '.jsonl': 'text/plain; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

/** Serves every run under `runsDir`: a list at `/`, each run's page at `/<run>/`. */
export function serveTraces(runsDir: string, port: number): void {
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost');
    if (url.pathname === '/') {
      const runs = existsSync(runsDir)
        ? readdirSync(runsDir)
            .filter((name) => existsSync(join(runsDir, name, 'run.json')))
            .map((name) => JSON.parse(readFileSync(join(runsDir, name, 'run.json'), 'utf8')) as RunData)
            .toSorted((a, b) => b.startedAt.localeCompare(a.startedAt))
        : [];
      response.writeHead(200, { 'content-type': TYPES['.html'] });
      response.end(renderIndex(runs));
      return;
    }
    const path = normalize(join(runsDir, decodeURIComponent(url.pathname)));
    if (!path.startsWith(runsDir)) {
      response.writeHead(403).end();
      return;
    }
    const file = existsSync(path) && statSync(path).isDirectory() ? join(path, 'index.html') : path;
    if (!existsSync(file)) {
      response.writeHead(404).end('Not found');
      return;
    }
    response.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
    response.end(readFileSync(file));
  });
  server.listen(port, () => console.log(`Factory traces: http://localhost:${port}`));
}

function renderIndex(runs: RunData[]): string {
  const rows = runs
    .map((run) => {
      const seconds = ((run.endedAt ? Date.parse(run.endedAt) : Date.now()) - Date.parse(run.startedAt)) / 1000;
      return `<tr><td><span class="status ${run.status}">${run.status}</span></td>
<td><a href="/${encodeURIComponent(run.id)}/">#${run.issue.number} ${escapeHtml(run.issue.title)}</a></td>
<td>${run.stages
        .filter((stage) => stage.agent)
        .map((stage) => stage.agent)
        .join(' → ')}</td>
<td>${run.pullRequest ? `<a href="${run.pullRequest.url}">#${run.pullRequest.number}</a>` : ''}</td>
<td>${Math.round(seconds / 60)} min</td><td>$${run.costUsd.toFixed(2)}</td>
<td>${new Date(run.startedAt).toLocaleString()}</td></tr>`;
    })
    .join('');
  return `<!doctype html><html><head><meta charset="utf-8"><title>Factory traces</title>
<meta http-equiv="refresh" content="15"><style>${CSS}</style></head><body><main>
<h1>🏭 Factory traces</h1>
<table class="runs"><thead><tr><th>Status</th><th>Issue</th><th>Agents</th><th>PR</th><th>Time</th><th>Cost</th><th>Started</th></tr></thead>
<tbody>${rows || '<tr><td colspan="7">No runs yet. Start one with <code>pnpm factory run &lt;issue&gt;</code>.</td></tr>'}</tbody></table>
</main></body></html>`;
}

const CSS = `
:root{--bg:#0d1117;--panel:#161b22;--line:#30363d;--text:#e6edf3;--dim:#8b949e;--planner:#bc8cff;--implementer:#58a6ff;--reviewer:#e3b341;--merger:#3fb950;--other:#6e7681}
*{box-sizing:border-box}body{margin:0;font:14px/1.5 system-ui,sans-serif;background:var(--bg);color:var(--text)}
main{max-width:1280px;margin:0 auto;padding:24px}a{color:#58a6ff}h1{font-size:22px;margin:0 0 4px}
code,pre{font:12px/1.45 ui-monospace,SFMono-Regular,Menlo,monospace}pre{white-space:pre-wrap;word-break:break-word;margin:0}
table.runs{width:100%;border-collapse:collapse;margin-top:16px}table.runs td,table.runs th{padding:8px;border-bottom:1px solid var(--line);text-align:left}
.status{display:inline-block;padding:1px 8px;border-radius:10px;font-size:12px;background:var(--other)}
.status.passed{background:#238636}.status.failed{background:#da3633}.status.running{background:#9e6a03}.status.skipped{background:var(--other)}
.meta{color:var(--dim);display:flex;gap:16px;flex-wrap:wrap;margin:6px 0 18px}
.timeline{background:var(--panel);border:1px solid var(--line);border-radius:8px;padding:12px}
.row{display:grid;grid-template-columns:170px 1fr 90px;gap:8px;align-items:center;cursor:pointer;padding:3px 4px;border-radius:4px}
.row:hover,.row.selected{background:#1f2630}.track{position:relative;height:18px;background:#0d1117;border-radius:3px}
.bar{position:absolute;top:0;bottom:0;border-radius:3px;min-width:3px;opacity:.9}.bar.failed{outline:2px solid #da3633}
.cost{color:var(--dim);text-align:right;font-size:12px}.layout{display:grid;grid-template-columns:1fr;gap:16px;margin-top:16px}
.panel{background:var(--panel);border:1px solid var(--line);border-radius:8px;padding:16px}
.kv{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:6px 16px;margin-bottom:12px}.kv div span{color:var(--dim);display:block;font-size:12px}
.msg{border-left:3px solid var(--line);padding:6px 10px;margin:6px 0;background:#0d1117;border-radius:0 6px 6px 0}
.msg .head{color:var(--dim);font-size:12px;display:flex;justify-content:space-between}
.msg.text{border-color:#58a6ff}.msg.tool{border-color:#e3b341}.msg.result{border-color:#3fb950}.msg.error{border-color:#da3633}.msg.log{border-color:var(--other)}
details>summary{cursor:pointer;color:var(--dim)}.events li{margin:2px 0}.artifacts{display:flex;flex-wrap:wrap;gap:12px}
.artifacts figure{margin:0;max-width:380px}.artifacts img,.artifacts video{max-width:380px;border:1px solid var(--line);border-radius:6px}
.artifacts figcaption{font-size:12px;color:var(--dim);word-break:break-all}.filter{margin:8px 0}`;

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>__TITLE__</title>__REFRESH__<style>${CSS}</style></head>
<body><main id="app"></main>
<script type="application/json" id="data">__DATA__</script>
<script>
const { run, transcripts, artifacts } = JSON.parse(document.getElementById('data').textContent);
const app = document.getElementById('app');
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const t0 = Date.parse(run.startedAt);
const tEnd = run.endedAt ? Date.parse(run.endedAt) : Date.now();
const span = Math.max(1, tEnd - t0);
const dur = (a, b) => { const s = Math.round(((b ? Date.parse(b) : Date.now()) - Date.parse(a)) / 1000); return s >= 60 ? Math.floor(s / 60) + 'm ' + (s % 60) + 's' : s + 's'; };
const color = (stage) => 'var(--' + (['planner', 'implementer', 'reviewer', 'merger'].includes(stage.agent) ? stage.agent : 'other') + ')';
let selected = location.hash.slice(1) || (run.stages.find((s) => s.agent) || run.stages[0] || {}).id;

function header() {
  return '<h1>#' + run.issue.number + ' ' + esc(run.issue.title) + '</h1><div class="meta">' +
    '<span class="status ' + run.status + '">' + run.status + '</span>' +
    '<span>' + esc(run.repo) + '</span><a href="' + run.issue.url + '">issue</a>' +
    (run.pullRequest ? '<a href="' + run.pullRequest.url + '">PR #' + run.pullRequest.number + '</a>' : '') +
    '<span>' + dur(run.startedAt, run.endedAt) + '</span><span>$' + run.costUsd.toFixed(2) + '</span>' +
    (run.otel ? '<span>OTel trace <code>' + run.otel.traceId + '</code></span>' : '') + '<span>run <code>' + esc(run.id) + '</code></span></div>';
}

function timeline() {
  return '<div class="timeline">' + run.stages.map((s) => {
    const left = ((Date.parse(s.startedAt) - t0) / span) * 100;
    const width = (((s.endedAt ? Date.parse(s.endedAt) : tEnd) - Date.parse(s.startedAt)) / span) * 100;
    return '<div class="row' + (s.id === selected ? ' selected' : '') + '" data-id="' + s.id + '"><div>' +
      (s.status === 'failed' ? '❌ ' : s.status === 'running' ? '⏳ ' : '') + esc(s.name) + '</div>' +
      '<div class="track"><div class="bar ' + s.status + '" style="left:' + left + '%;width:' + width + '%;background:' + color(s) + '" title="' + dur(s.startedAt, s.endedAt) + '"></div></div>' +
      '<div class="cost">' + dur(s.startedAt, s.endedAt) + (s.costUsd ? ' · $' + s.costUsd.toFixed(2) : '') + '</div></div>';
  }).join('') + '</div>';
}

function block(content) {
  if (typeof content === 'string') return '<pre>' + esc(content) + '</pre>';
  if (Array.isArray(content)) return content.map((c) => c.type === 'text' ? '<pre>' + esc(c.text) + '</pre>' : c.type === 'image' ? '<em>[image]</em>' : '<pre>' + esc(JSON.stringify(c, null, 2)) + '</pre>').join('');
  return '<pre>' + esc(JSON.stringify(content, null, 2)) + '</pre>';
}

function message(entry) {
  const at = new Date(entry.at).toLocaleTimeString();
  if (entry.log) return '<div class="msg log"><details><summary>' + at + ' · log</summary><pre>' + esc(entry.log) + '</pre></details></div>';
  const head = (label) => '<div class="head"><span>' + label + '</span><span>' + at + '</span></div>';
  switch (entry.kind) {
    case 'session':
      return '<div class="msg">' + head('session ' + esc(entry.sessionId) + ' · ' + esc(entry.agent || '') + ' · ' + esc(entry.model || '') + (entry.effort ? ' · ' + esc(entry.effort) : '')) + '</div>';
    case 'prompt':
      return '<div class="msg"><details><summary>prompt</summary><pre>' + esc(entry.text) + '</pre></details></div>';
    case 'message':
      return '<div class="msg text">' + head('assistant') + '<pre>' + esc(entry.text) + '</pre></div>';
    case 'thought':
      return '<div class="msg"><details><summary>thinking</summary><pre>' + esc(entry.text) + '</pre></details></div>';
    case 'tool': {
      const input = entry.input || {};
      const short = input.command || input.file_path || input.path || input.pattern || input.url || input.description || '';
      return '<div class="msg ' + (entry.status === 'failed' ? 'error' : 'tool') + '"><details><summary><b>' + esc(entry.title) + '</b> ' + esc(String(short).slice(0, 160)) +
        ' <span style="float:right">' + esc(entry.status) + ' · ' + at + '</span></summary><pre>' + esc(JSON.stringify(input, null, 2)) + '</pre>' +
        (entry.output !== undefined ? block(entry.output) : '') + '</details></div>';
    }
    case 'permission':
      return '<div class="msg ' + (entry.outcome === 'allowed' ? 'log' : 'error') + '">' + head('permission ' + esc(entry.outcome) + ': ' + esc(entry.title)) + '</div>';
    case 'turn':
      return '<div class="msg ' + (entry.stopReason === 'end_turn' ? 'result' : 'error') + '">' + head('turn ended: ' + esc(entry.stopReason) + ' · ' + Math.round(entry.durationMs / 1000) + 's' +
        (entry.costUsd != null ? ' · $' + Number(entry.costUsd).toFixed(2) : '')) + '</div>';
    case 'result':
      return '<div class="msg result"><details open><summary>structured output</summary><pre>' + esc(JSON.stringify(entry.output, null, 2)) + '</pre></details></div>';
    case 'notice':
      return '<div class="msg error">' + head(esc(entry.text)) + '</div>';
    default:
      return '';
  }
}

function artifactList(id) {
  const files = artifacts[id] || [];
  if (!files.length) return '';
  const media = files.filter((f) => /\\.(png|gif|jpe?g|webm|mp4)$/i.test(f));
  const docs = files.filter((f) => /(trace\\.md|summary\\.md|report\\.json)$/.test(f));
  return '<h3>Artifacts</h3><div class="artifacts">' + media.map((f) => '<figure>' +
      (/\\.(webm|mp4)$/i.test(f) ? '<video controls src="' + encodeURI(f) + '"></video>' : '<a href="' + encodeURI(f) + '"><img src="' + encodeURI(f) + '"></a>') +
      '<figcaption>' + esc(f.split('/').pop()) + '</figcaption></figure>').join('') + '</div>' +
    (docs.length ? '<p>e2e verification: ' + docs.map((f) => '<a href="' + encodeURI(f) + '">' + esc(f.split('/').slice(-2).join('/')) + '</a>').join(' · ') + '</p>' : '');
}

function detail() {
  const s = run.stages.find((x) => x.id === selected);
  if (!s) return '';
  const u = s.usage || {};
  const kv = [['agent', s.agent], ['model', s.model], ['effort', s.effort], ['status', s.status], ['duration', dur(s.startedAt, s.endedAt)],
    ['cost', s.costUsd != null ? '$' + s.costUsd.toFixed(3) : ''], ['turns', s.numTurns], ['tokens in / out', u.input != null ? u.input + ' / ' + u.output : ''],
    ['cache read / write', u.cacheRead != null ? u.cacheRead + ' / ' + u.cacheWrite : ''], ['session', s.sessionId], ['sandbox', s.sandboxId]]
    .filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => '<div><span>' + k + '</span><code>' + esc(v) + '</code></div>').join('');
  const entries = transcripts[s.id] || [];
  return '<div class="panel"><h2>' + esc(s.name) + '</h2><div class="kv">' + kv + '</div>' +
    (s.summary ? '<p>' + esc(s.summary) + '</p>' : '') + (s.error ? '<div class="msg error"><pre>' + esc(s.error) + '</pre></div>' : '') +
    artifactList(s.id) + (entries.length ? '<h3>Transcript (' + entries.length + ' messages)</h3>' + entries.map(message).join('') : '') + '</div>';
}

function events() {
  return '<div class="panel"><h3>Events</h3><ul class="events">' + run.events.map((e) =>
    '<li><code>' + new Date(e.at).toLocaleTimeString() + '</code> ' + (e.url ? '<a href="' + e.url + '">' + esc(e.message) + '</a>' : esc(e.message)) + '</li>').join('') + '</ul></div>';
}

function render() {
  app.innerHTML = header() + timeline() + '<div class="layout">' + detail() + events() + '</div>';
  app.querySelectorAll('.row').forEach((row) => row.addEventListener('click', () => { selected = row.dataset.id; location.hash = selected; render(); }));
}
render();
</script></body></html>`;

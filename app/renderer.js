const $ = id => document.getElementById(id);
const W = window.watcher;
let S = null, day = null, tab = 'draft';

const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function inline(s) {
  return esc(s).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/_([^_]+)_/g, '<i>$1</i>');
}
// Small Markdown reader: headings, lists, paragraphs, code, bold.
function md(text) {
  const out = []; let list = false;
  for (const raw of text.split('\n')) {
    const line = raw.trimEnd();
    const h = line.match(/^(#{1,3})\s+(.*)/);
    const li = line.match(/^\s*[-*]\s+(.*)/);
    if (!li && list) { out.push('</ul>'); list = false; }
    if (h) out.push(`<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`);
    else if (li) { if (!list) { out.push('<ul>'); list = true; } out.push(`<li>${inline(li[1])}</li>`); }
    else if (line) out.push(`<p>${inline(line)}</p>`);
  }
  if (list) out.push('</ul>');
  return out.join('');
}
const money = n => '$' + n.toFixed(n < 0.1 && n > 0 ? 4 : 2);
const when = ms => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const nice = d => new Date(d + 'T12:00').toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' });
const today = () => new Date().toLocaleDateString('sv');

async function load() {
  S = await W.state();
  document.body.classList.toggle('win', S.platform !== 'darwin');
  $('active').checked = S.active;
  $('dot').classList.toggle('on', S.active);
  $('statusText').textContent = S.active ? (S.lastRun ? `Watching · last check ${when(S.lastRun)}` : 'Watching · first check pending') : 'Paused';
  if (!S.days.find(d => d.day === today())) S.days.unshift({ day: today(), logs: [], drafts: [] });
  if (!day || !S.days.find(d => d.day === day)) day = S.days[0].day;
  drawDays(); drawProjects(); drawAI();
}

function drawDays() {
  $('dayList').innerHTML = '';
  for (const d of S.days) {
    const b = document.createElement('button');
    b.className = d.day === day ? 'on' : '';
    b.innerHTML = `${esc(nice(d.day))}<small>${d.day === today() ? 'Today · ' : ''}${d.drafts.length ? 'draft ready' : d.logs.length ? 'logged, no draft yet' : 'nothing logged'}</small>`;
    b.onclick = () => { day = d.day; drawDays(); };
    $('dayList').append(b);
  }
  showDay();
}

async function showShots() {
  const items = await W.media(day);
  $('dayBody').className = 'grid';
  $('dayBody').innerHTML = items.length ? '' : '<p class="empty">No screenshots this day yet. They are taken every 15 minutes while you work in a code editor or on a preview of your own site.</p>';
  for (const m of items) {
    const card = document.createElement('div');
    card.className = 'shot' + (m.pick ? ' pick' : '');
    const el = document.createElement(m.video ? 'video' : 'img');
    el.src = m.url; if (m.video) { el.muted = true; el.loop = true; el.onmouseenter = () => el.play(); el.onmouseleave = () => el.pause(); }
    el.onclick = () => openViewer(m);
    const bar = document.createElement('div');
    bar.innerHTML = `<small>${esc(m.name.replace(/\.\w+$/, ''))}</small>`;
    const star = document.createElement('button'); star.className = 'star'; star.textContent = m.pick ? '★' : '☆'; star.title = 'Use in a post';
    star.onclick = async () => { await W.togglePick(day, m.name); showShots(); };
    const show = document.createElement('button'); show.textContent = '↗'; show.title = 'Show in folder'; show.onclick = () => W.reveal(day, m.name);
    const del = document.createElement('button'); del.textContent = '✕'; del.title = 'Move to Trash'; del.onclick = async () => { await W.deleteMedia(day, m.name); showShots(); };
    bar.append(star, show, del); card.append(el, bar); $('dayBody').append(card);
  }
}

function openViewer(m) {
  const v = document.createElement('div'); v.className = 'viewer';
  const el = document.createElement(m.video ? 'video' : 'img'); el.src = m.url;
  if (m.video) { el.controls = true; el.autoplay = true; el.onclick = e => e.stopPropagation(); }
  v.append(el); v.onclick = () => v.remove(); document.body.append(v);
}

let recorder = null;
async function pickSource() {
  const box = $('picker');
  if (box.classList.contains('on')) { box.classList.remove('on'); return; }
  box.innerHTML = '<p class="note">Choose what to film (up to 60 seconds):</p>';
  for (const s of await W.sources()) {
    const b = document.createElement('button');
    b.innerHTML = `<img src="${s.thumb}" alt="">${esc(s.name)}`;
    b.onclick = () => { box.classList.remove('on'); record(s.id); };
    box.append(b);
  }
  box.classList.add('on');
}

async function record(id) {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { mandatory: { chromeMediaSource: 'desktop', chromeMediaSourceId: id, maxFrameRate: 30 } } });
  const chunks = [];
  recorder = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp9' });
  recorder.ondataavailable = e => chunks.push(e.data);
  recorder.onstop = async () => {
    stream.getTracks().forEach(t => t.stop());
    const buf = await new Blob(chunks, { type: 'video/webm' }).arrayBuffer();
    await W.saveClip(new Uint8Array(buf));
    recorder = null; $('recordBtn').textContent = 'Record a clip'; $('recordBtn').classList.remove('recording');
    day = today(); tab = 'shots'; load();
  };
  recorder.start();
  $('recordBtn').textContent = 'Stop recording'; $('recordBtn').classList.add('recording');
  setTimeout(() => recorder && recorder.state === 'recording' && recorder.stop(), 60 * 1000);
}

async function showDay() {
  const d = S.days.find(x => x.day === day);
  $('shotTools').classList.toggle('on', tab === 'shots');
  $('draftNow').style.display = tab === 'shots' ? 'none' : '';
  if (tab === 'shots') {
    $('dayTitle').textContent = nice(day);
    document.querySelectorAll('.tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
    $('draftNote').textContent = '';
    return showShots();
  }
  $('dayBody').className = 'md';
  $('dayTitle').textContent = nice(day);
  document.querySelectorAll('.tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
  const files = tab === 'draft' ? d.drafts : d.logs;
  let text = '';
  for (const f of files) text += (await W.read(f)) + '\n';
  $('draftNote').textContent = tab === 'draft'
    ? (S.ai && S.hasKey ? `Written by Claude (${S.model}). Writing one costs a few cents and shows under AI and spending.` : 'Plain summary, no AI: turn on "Written by Claude" and add a key under AI and spending.')
    : 'What the watcher saw each hour.';
  $('draftNow').textContent = d.drafts.length ? 'Rewrite draft' : 'Write draft now';
  $('dayBody').innerHTML = text.trim() ? md(text) : `<p class="empty">${tab === 'draft' ? 'No draft yet. Days get one automatically once they end, or press Write draft now.' : 'Nothing logged this day.'}</p>`;
}

function drawProjects() {
  const list = $('projectList'); list.innerHTML = '';
  if (!S.projects.length) list.innerHTML = '<p class="empty">Projects appear here after the first hourly check that sees them change.</p>';
  for (const p of S.projects) {
    const row = document.createElement('div'); row.className = 'item';
    row.innerHTML = `<div class="grow"><b>${esc(p.name)}</b><small>${esc(p.path || 'not seen yet')}${p.last ? ' · last change ' + esc(p.last.replace('T', ' ')) : ''}</small></div>`;
    const seg = document.createElement('div'); seg.className = 'seg';
    for (const [lv, label] of [['off', 'Off'], ['names', 'Names'], ['code', 'Code']]) {
      const b = document.createElement('button');
      b.textContent = label;
      b.className = (p.level === lv ? 'on ' : '') + lv;
      b.onclick = async () => { await W.setLevel(p.name, lv); p.level = lv; drawProjects(); };
      seg.append(b);
    }
    row.append(seg); list.append(row);
  }
}

function drawAI() {
  $('aiOn').checked = S.ai;
  $('keyState').textContent = S.hasKey ? 'saved' : 'not set';
  $('keyState').className = 'pill' + (S.hasKey ? ' ok' : '');
  $('keyPlace').textContent = S.platform === 'darwin' ? "Mac's Keychain" : 'user folder, readable only by you,';
  const month = new Date().toISOString().slice(0, 7);
  const total = S.spending.reduce((a, r) => a + (r.cost_usd || 0), 0);
  const thisMonth = S.spending.filter(r => (r.time || '').startsWith(month)).reduce((a, r) => a + (r.cost_usd || 0), 0);
  $('total').textContent = money(total); $('month').textContent = money(thisMonth); $('count').textContent = S.spending.length;
  const list = $('spending'); list.innerHTML = '';
  if (!S.spending.length) list.innerHTML = '<p class="empty">Nothing spent yet. Each draft Claude writes shows up here with its tokens and cost.</p>';
  for (const r of S.spending) {
    const row = document.createElement('div'); row.className = 'item';
    row.innerHTML = `<div class="grow"><b>Draft for ${esc(nice(r.day))}</b><small>${esc((r.time || '').replace('T', ' '))} · ${esc(r.model)} · ${r.input_tokens.toLocaleString()} in, ${r.output_tokens.toLocaleString()} out · ${esc(r.computer || '')}</small></div><b>${money(r.cost_usd || 0)}</b>`;
    list.append(row);
  }
}

document.querySelectorAll('nav [data-view]').forEach(b => b.onclick = () => {
  document.querySelectorAll('nav [data-view]').forEach(x => x.classList.toggle('on', x === b));
  document.querySelectorAll('.view').forEach(v => v.classList.toggle('on', v.id === b.dataset.view));
});
document.querySelectorAll('.tabs button').forEach(b => b.onclick = () => { tab = b.dataset.tab; showDay(); });
$('active').onchange = async e => { await W.setActive(e.target.checked); load(); };
$('aiOn').onchange = async e => { await W.setAI(e.target.checked); load(); };
$('runNow').onclick = async e => { const b = e.target; b.disabled = true; b.textContent = 'Checking…'; const ok = await W.runNow(); b.textContent = ok ? 'Checked ✓' : 'Check failed'; load(); setTimeout(() => { b.disabled = false; b.textContent = 'Check now'; }, 2500); };
$('draftNow').onclick = async e => {
  e.target.disabled = true; e.target.textContent = 'Writing…';
  const r = await W.draft(day);
  e.target.disabled = false; tab = 'draft';
  if (!r.ok) $('draftNote').textContent = 'Could not write it: ' + r.error;
  await load();
};
$('saveKey').onclick = async () => {
  const r = await W.setKey($('key').value);
  $('key').value = '';
  $('keyMsg').textContent = r.ok ? 'Saved.' : 'Not saved: ' + r.error;
  load();
};
$('removeKey').onclick = async () => { await W.removeKey(); $('keyMsg').textContent = 'Removed. Drafts are plain summaries until you add a key.'; load(); };
$('openFolder').onclick = () => W.openFolder();
$('shootNow').onclick = async e => { e.target.disabled = true; const n = await W.captureNow(); e.target.disabled = false; $('shotNote').textContent = n ? `Took ${n}.` : 'No code editor or preview of your work on screen right now.'; day = today(); load(); };
$('recordBtn').onclick = () => recorder ? recorder.stop() : pickSource();
W.onRefresh(load);
setInterval(load, 60 * 1000);
load();

$('update').onclick = async e => { const b = e.target; b.disabled = true; b.textContent = 'Updating…'; const r = await W.update(); b.textContent = r.text; if (!/restarting/.test(r.text)) setTimeout(() => { b.disabled = false; b.textContent = 'Update'; }, 3500); };

// Automatic clips: the app asks for a short silent clip of the window you are working in.
W.onAutoClip(async ({ id, seconds, name }) => {
  if (recorder) return;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { mandatory: { chromeMediaSource: 'desktop', chromeMediaSourceId: id, maxFrameRate: 24, maxWidth: 1920, maxHeight: 1200 } } });
    const chunks = [];
    const rec = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp9', videoBitsPerSecond: 3000000 });
    rec.ondataavailable = e => chunks.push(e.data);
    rec.onstop = async () => {
      stream.getTracks().forEach(t => t.stop());
      const buf = await new Blob(chunks, { type: 'video/webm' }).arrayBuffer();
      if (buf.byteLength > 20000) await W.saveClip(new Uint8Array(buf), name);
    };
    rec.start();
    setTimeout(() => rec.state === 'recording' && rec.stop(), Math.min(15, Math.max(3, seconds)) * 1000);
  } catch {}
});

// Writing settings: one form, saved on every change.
const ST_TEXT = ['language', 'title', 'voice', 'audience', 'extra'], ST_BOOL = ['answer_first', 'faq', 'tags', 'meta_description', 'slug'];
async function loadStyle() {
  const st = await W.getStyle();
  for (const k of ST_TEXT) $('st_' + k).value = st[k] || '';
  $('st_length_words').value = st.length_words;
  $('st_sections').value = (st.sections || []).join('\n');
  $('st_keywords').value = (st.keywords || []).join('\n');
  for (const k of ST_BOOL) $('st_' + k).checked = !!st[k];
}
async function saveStyle() {
  const st = {};
  for (const k of ST_TEXT) st[k] = $('st_' + k).value.trim();
  st.length_words = Math.max(100, Math.min(1500, parseInt($('st_length_words').value, 10) || 350));
  st.sections = $('st_sections').value.split('\n').map(x => x.trim()).filter(Boolean);
  st.keywords = $('st_keywords').value.split('\n').map(x => x.trim()).filter(Boolean);
  for (const k of ST_BOOL) st[k] = $('st_' + k).checked;
  await W.setStyle(st);
  $('stMsg').textContent = 'Saved.'; setTimeout(() => { $('stMsg').textContent = ''; }, 1500);
}
document.querySelectorAll('#writing input, #writing select, #writing textarea').forEach(el => el.addEventListener('change', saveStyle));
$('stReset').onclick = async () => { await W.setStyle(null); await loadStyle(); $('stMsg').textContent = 'Back to the defaults.'; };
loadStyle();

// Backfill history
(() => { const d = new Date(); $('bfUntil').value = d.toLocaleDateString('sv'); d.setFullYear(d.getFullYear() - 1); $('bfFrom').value = d.toLocaleDateString('sv'); })();
W.onBackfill(line => { const l = $('bfLog'); l.textContent += line + '\n'; l.scrollTop = l.scrollHeight; });
$('bfRun').onclick = async e => {
  const b = e.target; b.disabled = true; b.textContent = 'Rebuilding…'; $('bfLog').textContent = ''; $('bfMsg').textContent = '';
  const ok = await W.backfill({ from: $('bfFrom').value, until: $('bfUntil').value, ai: $('bfAI').checked, max: $('bfMax').value });
  b.disabled = false; b.textContent = 'Rebuild these days';
  $('bfMsg').textContent = ok ? 'Done. The rebuilt days are in Days.' : 'It stopped: see the lines below.';
  load();
};

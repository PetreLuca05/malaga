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
  for (const m of items) $('dayBody').append(shotCard(day, m, showShots));
}

function shotCard(d, m, refresh) {
  const card = document.createElement('div');
  card.className = 'shot' + (m.pick ? ' pick' : '');
  const el = document.createElement(m.video ? 'video' : 'img');
  el.src = m.url; if (m.video) { el.muted = true; el.loop = true; el.onmouseenter = () => el.play(); el.onmouseleave = () => el.pause(); }
  el.onclick = () => openViewer(m);
  const bar = document.createElement('div');
  bar.innerHTML = `<small>${esc(m.name.replace(/\.\w+$/, ''))}</small>`;
  const star = document.createElement('button'); star.className = 'star'; star.textContent = m.pick ? '★' : '☆'; star.title = 'Use in a post';
  star.onclick = async () => { await W.togglePick(d, m.name); refresh(); };
  const show = document.createElement('button'); show.textContent = '↗'; show.title = 'Show in folder'; show.onclick = () => W.reveal(d, m.name);
  const del = document.createElement('button'); del.textContent = '✕'; del.title = 'Move to Trash'; del.onclick = async () => { await W.deleteMedia(d, m.name); refresh(); };
  bar.append(star, show, del); card.append(el, bar);
  return card;
}

async function showAllShots() {
  const box = $('allShots'); const groups = await W.allMedia();
  box.innerHTML = groups.length ? '' : '<p class="empty">No screenshots yet. Press Screenshot in 30s, or they are taken automatically while you work.</p>';
  for (const g of groups) {
    const h = document.createElement('h3'); h.className = 'shotDay'; h.textContent = `${nice(g.day)}${g.day === today() ? ' · Today' : ''} · ${g.items.length}`;
    const grid = document.createElement('div'); grid.className = 'grid';
    for (const m of g.items) grid.append(shotCard(g.day, m, showAllShots));
    box.append(h, grid);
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
  if (b.dataset.view === 'screenshots') showAllShots();
});
W.onShowView(view => { const b = document.querySelector(`nav [data-view="${view}"]`); if (b) b.click(); });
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
$('shootScreen').onclick = async e => {
  const b = e.target, label = 'Screenshot in 30s'; b.disabled = true;
  let left = 30; b.textContent = `Screenshot in ${left}s…`;
  const tick = setInterval(() => { b.textContent = `Screenshot in ${Math.max(--left, 0)}s…`; }, 1000);
  const n = await W.captureScreenLater(30);
  clearInterval(tick);
  b.textContent = n ? `Saved${n > 1 ? ` (${n} displays)` : ''} ✓` : 'Failed: check Screen Recording';
  setTimeout(() => { b.textContent = label; b.disabled = false; }, 4000);
  if (tab === 'shots') { day = today(); load(); }
  if ($('screenshots').classList.contains('on')) showAllShots();
};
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

// ---------- Posts ----------
let post = null, ptab = 'preview';
const splitFront = t => { const m = t.match(/^---\n([\s\S]*?)\n---\n\n?/); return m ? [m[0], t.slice(m[0].length)] : ['', t]; };
function seoCheck(body) {
  const st = window._style || {};
  const title = (body.match(/^## (.+)$/m) || [])[1] || '';
  const desc = (body.match(/^Description:\s*(.+)$/mi) || [])[1] || '';
  const words = body.replace(/^(Tags|Description|Slug):.*$/gmi, '').split(/\s+/).filter(Boolean).length;
  const heads = (body.match(/^### /gm) || []).length;
  const kws = (st.keywords || []).filter(k => body.toLowerCase().includes(k.toLowerCase()));
  const items = [
    [title && title.length <= 60, `Title ${title.length} characters${title.length > 60 ? ' (keep under 60)' : ''}`],
    [desc && desc.length <= 155, desc ? `Description ${desc.length} characters` : 'No description line'],
    [heads >= 2, `${heads} subheadings`],
    [words >= 250, `${words} words`],
    [/^Slug:/mi.test(body), /^Slug:/mi.test(body) ? 'Slug set' : 'No slug'],
  ];
  if ((st.keywords || []).length) items.push([kws.length > 0, `${kws.length} of ${st.keywords.length} keywords used`]);
  $('seoList').innerHTML = items.map(([ok, t]) => `<li class="${ok ? 'ok' : 'bad'}">${ok ? '✓' : '•'} ${esc(t)}</li>`).join('');
}
function showPost(text) {
  const body = splitFront(text)[1];
  $('pText').value = body;
  $('pPreview').innerHTML = md(body.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1'));
  seoCheck(body);
}
async function loadPosts(select) {
  const list = await W.posts();
  const box = $('postList'); box.innerHTML = '';
  if (!list.length) box.innerHTML = '<p class="empty">No posts yet. Pick a period and press Write the post.</p>';
  for (const p of list) {
    const b = document.createElement('button');
    b.innerHTML = `${esc(p.title)}<small>${esc(p.day)}</small>`;
    b.dataset.name = p.name;
    b.className = p.name === (select || post) ? 'on' : '';
    b.onclick = () => openPost(p.name);
    box.append(b);
  }
  if (select) openPost(select);
}
async function openPost(name) {
  if (post && post !== name && ptab === 'edit') await savePost();
  post = name;
  [...$('postList').children].forEach(b => b.classList.toggle('on', b.dataset.name === name));
  $('postEdit').classList.remove('off');
  showPost(await W.readPost(name));
}
async function savePost() {
  if (!post) return;
  const [head] = splitFront(await W.readPost(post));
  await W.savePost(post, head + $('pText').value);
  showPost(head + $('pText').value);
}
function busy(on, msg) { ['pNew', 'pSend', 'pSeo'].forEach(id => $(id).disabled = on); $('pMsg').textContent = msg || ''; }
document.querySelectorAll('[data-ptab]').forEach(b => b.onclick = async () => {
  if (ptab === 'edit') await savePost();
  ptab = b.dataset.ptab;
  document.querySelectorAll('[data-ptab]').forEach(x => x.classList.toggle('on', x === b));
  $('pText').hidden = ptab !== 'edit'; $('pPreview').hidden = ptab === 'edit';
});
$('pText').addEventListener('change', savePost);
$('pNew').onclick = async () => {
  busy(true, 'Gathering everything from that period and writing the post… (up to a minute)');
  const r = await W.makePost($('pFrom').value, $('pUntil').value);
  busy(false, r.ok ? 'Written. Read it, ask for changes below, then copy it.' : 'Could not write it: ' + r.error);
  if (r.ok) loadPosts(r.name);
};
$('pSend').onclick = async () => {
  const ask = $('pAsk').value.trim(); if (!ask || !post) return;
  await savePost(); busy(true, 'Claude is changing it…');
  const r = await W.revisePost(post, ask, false);
  busy(false, r.ok ? 'Changed.' : 'Could not change it: ' + r.error);
  if (r.ok) { $('pAsk').value = ''; showPost(await W.readPost(post)); loadPosts(); }
};
$('pAsk').addEventListener('keydown', e => { if (e.key === 'Enter') $('pSend').click(); });
$('pSeo').onclick = async () => {
  if (!post) return; await savePost(); busy(true, 'Optimizing for Google and AI search…');
  const r = await W.revisePost(post, '', true);
  busy(false, r.ok ? 'Optimized. The checks above show where it stands.' : 'Could not optimize it: ' + r.error);
  if (r.ok) showPost(await W.readPost(post));
};
$('pCopyMd').onclick = async () => { await navigator.clipboard.writeText($('pText').value); $('pMsg').textContent = 'Markdown copied.'; };
$('pCopyHtml').onclick = async () => {
  const body = $('pText').value.replace(/^(Tags|Description|Slug|Hours with activity):.*$/gmi, '').trim();
  const html = md(body).replace(/<h2>/g, '<h1>').replace(/<\/h2>/g, '</h1>').replace(/<h3>/g, '<h2>').replace(/<\/h3>/g, '</h2>');
  await navigator.clipboard.write([new ClipboardItem({ 'text/html': new Blob([html], { type: 'text/html' }), 'text/plain': new Blob([body], { type: 'text/plain' }) })]);
  $('pMsg').textContent = 'Copied for the website: paste it into your page editor. The description, tags and slug lines stay in Markdown.';
};
$('pSync').onclick = async () => { busy(true, 'Syncing with your other computers…'); const r = await W.syncVault(); busy(false, r.ok ? 'Synced.' : 'Sync failed: ' + r.error); loadPosts(); };
(() => { const d = new Date(); $('pUntil').value = d.toLocaleDateString('sv'); d.setDate(d.getDate() - 6); $('pFrom').value = d.toLocaleDateString('sv'); })();
W.getStyle().then(st => { window._style = st; });
loadPosts();

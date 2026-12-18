// Background Watcher: the eye in the menu bar (Mac) or tray (Windows).
// Click it to open the window. The watcher itself is worklog.py, run every hour by launchd / Task Scheduler.
const { app, BrowserWindow, Tray, Menu, nativeImage, ipcMain, shell, desktopCapturer, powerMonitor, Notification, screen, globalShortcut } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { execFile, spawn } = require('child_process');

const HERE = path.resolve(__dirname, '..');            // the Background Watcher folder
const SCRIPT = path.join(HERE, 'worklog.py');
const CONFIG = path.join(HERE, 'worklog.json');
const OUT = path.join(os.homedir(), 'WorkLog');
const MAC = process.platform === 'darwin';
const PLIST = path.join(os.homedir(), 'Library/LaunchAgents/com.petreluca.worklog.plist');
const KEY_FILE = path.join(os.homedir(), '.worklog-anthropic-key');

let tray, win;
const SHOTS = path.join(OUT, 'shots');
const WINDOWS_HELPER = path.join(__dirname, 'windows-helper');

function run(cmd, args) {
  return new Promise(resolve => execFile(cmd, args, { windowsHide: true }, (err, stdout, stderr) =>
    resolve({ ok: !err, stdout: String(stdout || ''), stderr: String(stderr || '') })));
}

function python() {
  if (MAC) return '/usr/bin/python3';
  return 'python';
}

function readJSON(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

function readLines(file) {
  try { return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { return []; }
}

// ---------- state ----------

async function isActive() {
  if (MAC) return (await run('/bin/launchctl', ['print', `gui/${process.getuid()}/com.petreluca.worklog`])).ok;
  const r = await run('schtasks', ['/Query', '/TN', 'WorkLog', '/FO', 'CSV', '/NH']);
  return r.ok && !/Disabled/i.test(r.stdout);
}

function lastRun() {
  let last = 0;
  try {
    for (const f of fs.readdirSync(OUT)) if (f.startsWith('.state-')) last = Math.max(last, (readJSON(path.join(OUT, f), {}).last_run || 0));
  } catch {}
  return last ? last * 1000 : null;
}

async function hasKey() {
  if (fs.existsSync(KEY_FILE)) return true;
  if (MAC) return (await run('/usr/bin/security', ['find-generic-password', '-s', 'worklog-anthropic'])).ok;
  return !!process.env.ANTHROPIC_API_KEY;
}

function days() {
  const map = {};
  try {
    for (const f of fs.readdirSync(OUT)) {
      const m = f.match(/^(\d{4}-\d{2}-\d{2})-(.+?)(-draft)?\.md$/);
      if (!m) continue;
      const d = (map[m[1]] ||= { day: m[1], logs: [], drafts: [] });
      (m[3] ? d.drafts : d.logs).push(f);
    }
  } catch {}
  return Object.values(map).sort((a, b) => b.day.localeCompare(a.day));
}

function projects(config) {
  const seen = new Map();
  try {
    for (const f of fs.readdirSync(OUT)) if (f.endsWith('.jsonl') && /^\d{4}-/.test(f))
      for (const r of readLines(path.join(OUT, f))) for (const p of r.projects || [])
        seen.set(p.project, { name: p.project, path: p.path, last: r.time });
  } catch {}
  for (const name of Object.keys(config.projects || {})) if (!seen.has(name)) seen.set(name, { name, path: '', last: '' });
  const levels = Object.fromEntries(Object.entries(config.projects || {}).map(([k, v]) => [k.toLowerCase(), v]));
  return [...seen.values()].map(p => ({ ...p, level: levels[p.name.toLowerCase()] || 'names' }))
    .sort((a, b) => (b.last || '').localeCompare(a.last || '') || a.name.localeCompare(b.name));
}

async function state() {
  const config = readJSON(CONFIG, {});
  return {
    active: await isActive(),
    lastRun: lastRun(),
    ai: config.ai !== false,
    model: config.model || 'claude-sonnet-5-5',
    hasKey: await hasKey(),
    days: days(),
    projects: projects(config),
    spending: readLines(path.join(OUT, 'spending.jsonl')).reverse(),
    platform: process.platform,
  };
}

function saveConfig(change) {
  const config = readJSON(CONFIG, {});
  change(config);
  fs.writeFileSync(CONFIG, JSON.stringify(config, null, 2) + '\n');
}

// ---------- window and tray ----------

function icon(on) {
  const name = MAC ? (on ? 'eyeTemplate.png' : 'eye-offTemplate.png') : (on ? 'eye-win.png' : 'eye-off-win.png');
  const image = nativeImage.createFromPath(path.join(__dirname, 'icons', name));
  if (MAC) image.setTemplateImage(true);
  return image;
}

async function refreshTray() {
  const on = await isActive();
  const last = lastRun();
  const fresh = last && Date.now() - last < 2 * 3600 * 1000;
  tray.setImage(icon(on && fresh));
  tray.setToolTip(on ? 'Background Watcher: watching' : 'Background Watcher: paused');
}

function createWindow() {
  win = new BrowserWindow({
    width: 980, height: 680, minWidth: 760, minHeight: 520, show: false,
    title: 'Background Watcher', backgroundColor: '#0b0b0c',
    titleBarStyle: MAC ? 'hiddenInset' : 'default',
    icon: path.join(__dirname, 'icons', 'app.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  });
  win.loadFile(path.join(__dirname, 'index.html'));
  win.on('close', e => { if (!app.isQuitting) { e.preventDefault(); win.hide(); if (MAC) app.dock.hide(); } });
}

// ---------- the "Watching" overlay ----------
// While the app runs, every display gets a red border and a "Watching" label in the bottom-left corner.
// It lets every click through, never takes focus, and is left out of screenshots and clips.
let overlays = [];
const OVERLAY_KEYS = MAC
  ? { on: 'Control+Alt+Command+W', off: 'Control+Alt+Command+H', ocr: 'Control+Alt+Command+O', onText: '⌃⌥⌘W', offText: '⌃⌥⌘H', ocrText: '⌃⌥⌘O' }
  : { on: 'Control+Alt+Shift+W', off: 'Control+Alt+Shift+H', ocr: 'Control+Alt+Shift+O', onText: 'Ctrl+Alt+Shift+W', offText: 'Ctrl+Alt+Shift+H', ocrText: 'Ctrl+Alt+Shift+O' };
const overlayOn = () => readJSON(CONFIG, {}).overlay !== false;

function setOverlay(on) {
  saveConfig(c => { c.overlay = !!on; });
  drawOverlays();
}

function overlayShortcuts() {
  globalShortcut.register(OVERLAY_KEYS.on, () => setOverlay(true));
  globalShortcut.register(OVERLAY_KEYS.off, () => setOverlay(false));
  globalShortcut.register(OVERLAY_KEYS.ocr, ocrScreen);
}

// ---------- screen OCR ----------
// The OCR shortcut photographs the display under the mouse, has Claude read it (ocr.js),
// and shows the text in a card in that display's overlay, bottom left.
let ocrBusy = false;
let lastOcr = null;                                      // { displayId, msg }: shown again if the overlays are redrawn

function showOcr(displayId, msg) {
  lastOcr = { displayId, msg };
  const o = overlays.find(o => !o.isDestroyed() && o.displayId === displayId);
  if (o) { o.webContents.send('ocr', msg); return; }
  if (msg.state === 'busy' || !Notification.isSupported()) return;
  // The overlay is hidden: fall back to a notification.
  new Notification({ title: msg.state === 'error' ? 'Screen OCR failed' : 'Screen OCR', body: msg.text.slice(0, 240) }).show();
}

async function ocrScreen() {
  if (ocrBusy) return;
  ocrBusy = true;
  const d = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  try {
    showOcr(d.id, { state: 'busy', text: 'Reading the screen…' });
    const w = Math.round(d.size.width * d.scaleFactor), h = Math.round(d.size.height * d.scaleFactor);
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: w, height: h } });
    const src = sources.find(s => s.display_id === String(d.id)) || (sources.length === 1 && sources[0]);
    if (!src || src.thumbnail.isEmpty()) throw new Error(MAC
      ? 'No screenshot. Allow Background Watcher under System Settings › Privacy & Security › Screen Recording.'
      : 'Could not take a screenshot.');
    let img = src.thumbnail;
    const long = Math.max(img.getSize().width, img.getSize().height);
    if (long > 2560) img = img.resize({ [img.getSize().width >= img.getSize().height ? 'width' : 'height']: 2560, quality: 'best' });
    const text = await require('./ocr').ocr(img.toJPEG(85));
    showOcr(d.id, { state: 'done', text, at: new Date().toTimeString().slice(0, 5) });
  } catch (e) {
    showOcr(d.id, { state: 'error', text: e.message });
  } finally {
    ocrBusy = false;
  }
}
app.on('will-quit', () => globalShortcut.unregisterAll());

function drawOverlays() {
  overlays.forEach(o => { if (!o.isDestroyed()) o.destroy(); });
  overlays = [];
  if (!overlayOn()) return;
  overlays = screen.getAllDisplays().map(d => {
    const o = new BrowserWindow({
      ...d.bounds, frame: false, transparent: true, resizable: false, movable: false, focusable: false,
      skipTaskbar: true, hasShadow: false, show: false, enableLargerThanScreen: true,
      webPreferences: { preload: path.join(__dirname, 'overlay-preload.js'), contextIsolation: true, nodeIntegration: false },
    });
    o.displayId = d.id;
    o.setIgnoreMouseEvents(true);
    o.setContentProtection(true);
    o.setAlwaysOnTop(true, 'screen-saver');
    o.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    o.setBounds(d.bounds);
    o.loadFile(path.join(__dirname, 'overlay.html'), { query: { on: OVERLAY_KEYS.onText, off: OVERLAY_KEYS.offText, ocr: OVERLAY_KEYS.ocrText } });
    o.once('ready-to-show', () => o.showInactive());
    o.webContents.once('did-finish-load', () => {
      if (lastOcr && lastOcr.displayId === d.id && lastOcr.msg.state !== 'busy') o.webContents.send('ocr', lastOcr.msg);
    });
    return o;
  });
}

function showWindow() {
  if (!win) createWindow();
  if (MAC) app.dock.show();
  win.show();
  win.focus();
  win.webContents.send('refresh');
}

app.whenReady().then(() => {
  if (MAC) app.dock.hide();
  tray = new Tray(icon(true));
  tray.on('click', showWindow);
  tray.on('right-click', () => tray.popUpContextMenu(Menu.buildFromTemplate([
    { label: 'Open Background Watcher', click: showWindow },
    { label: 'Check now', click: () => runNow(true) },
    { label: 'Update to the newest version', click: () => updateApp(true) },
    { type: 'separator' },
    { label: 'Quit the eye (the watcher keeps running)', click: () => { app.isQuitting = true; app.quit(); } },
  ])));
  createWindow();
  drawOverlays();
  overlayShortcuts();
  screen.on('display-added', drawOverlays);
  screen.on('display-removed', drawOverlays);
  screen.on('display-metrics-changed', drawOverlays);
  refreshTray();
  setInterval(refreshTray, 60 * 1000);
  setTimeout(autoTick, 30 * 1000);
  setInterval(autoTick, 20 * 1000);
});

app.on('window-all-closed', e => e.preventDefault());
app.on('activate', showWindow);
if (!app.requestSingleInstanceLock()) app.quit(); else app.on('second-instance', showWindow);

function runNow(notify = false) {
  // Runs the watcher once. From the tray menu it says how it went in a notification, since no window is open.
  return new Promise(resolve => {
    let err = '';
    const child = spawn(python(), [SCRIPT], { windowsHide: true });
    child.stderr.on('data', d => { err += d; });
    const done = ok => {
      refreshTray();
      if (notify && Notification.isSupported()) {
        const last = err.trim().split('\n').pop() || '';
        new Notification({
          title: ok ? 'Background Watcher: checked' : 'Background Watcher: the check failed',
          body: ok ? 'Today\'s log is updated. Open the window to see it.' : (last || 'Python could not be started.').slice(0, 180),
        }).show();
      }
      resolve(ok);
    };
    child.on('close', code => done(code === 0));
    child.on('error', () => done(false));
  });
}

// ---------- update ----------
// Gets the newest version from GitHub (PetreLuca05/malaga) and restarts the app.
// Your own settings in worklog.json are kept. A folder that was copied rather than cloned is
// connected to the repo the first time.
const REPO = 'https://github.com/PetreLuca05/malaga.git';

async function updateApp(notify = false) {
  const git = (...a) => run('git', ['-C', HERE, ...a]);
  const say = (title, body) => { if (notify && Notification.isSupported()) new Notification({ title, body }).show(); };
  if (!(await git('--version')).ok) { say('Update failed', 'Git is not installed.'); return { ok: false, text: 'Git is not installed' }; }
  if (!fs.existsSync(path.join(HERE, '.git'))) {
    await git('init', '-q', '-b', 'main');
    await git('remote', 'add', 'origin', REPO);
    const f = await git('fetch', '-q', 'origin', 'main');
    if (!f.ok) { say('Update failed', f.stderr.trim().slice(0, 180)); return { ok: false, text: 'Could not reach GitHub' }; }
    const keepConf = fs.existsSync(CONFIG) ? fs.readFileSync(CONFIG) : null;
    await git('reset', '-q', '--hard', 'origin/main');  // the files become the repo's newest version
    if (keepConf) fs.writeFileSync(CONFIG, keepConf);    // your settings stay yours
    say('Background Watcher updated', 'Connected to GitHub. Restarting with the newest version.');
    setTimeout(() => { app.relaunch(); app.isQuitting = true; app.exit(0); }, 1200);
    return { ok: true, text: 'Updated, restarting…' };
  }
  const before = (await git('rev-parse', 'HEAD')).stdout.trim();
  const keep = fs.existsSync(CONFIG) ? fs.readFileSync(CONFIG) : null;
  await git('checkout', '--', 'worklog.json');
  await git('remote', 'set-url', 'origin', REPO);      // older copies pointed at background-watcher
  const pull = await git('pull', '-q', '--ff-only', 'origin', 'main');
  if (keep) fs.writeFileSync(CONFIG, keep);             // your project levels and settings stay yours
  if (!pull.ok) { say('Update failed', pull.stderr.trim().slice(0, 180)); return { ok: false, text: 'Update failed: ' + pull.stderr.trim().split('\n').pop() }; }
  const after = (await git('rev-parse', 'HEAD')).stdout.trim();
  if (before === after) { say('Background Watcher', 'Already the newest version.'); return { ok: true, text: 'Already up to date' }; }
  const changed = (await git('diff', '--name-only', before, after)).stdout;
  if (!MAC && changed.includes('app/package.json')) await run(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['install', '--prefix', __dirname, '--silent']);
  say('Background Watcher updated', 'Restarting with the newest version.');
  setTimeout(() => { app.relaunch(); app.isQuitting = true; app.exit(0); }, 1200);
  return { ok: true, text: 'Updated, restarting…' };
}
ipcMain.handle('update', () => updateApp(false));

// ---------- blog posts (kept in the Projects Vault, so every computer sees them) ----------
const VAULT_SCRIPT = path.join(HERE, 'vault.py');
function vaultDir() {
  const v = readJSON(CONFIG, {}).vault || path.join('~', 'Documents', 'Projects Vault');
  return v.startsWith('~') ? path.join(os.homedir(), v.slice(1)) : v;
}
const BLOG = () => path.join(vaultDir(), '_Blog');
const postFile = name => path.join(BLOG(), path.basename(String(name)));
function py(args) {
  return new Promise(resolve => {
    let out = '', err = '';
    const child = spawn(python(), args, { windowsHide: true });
    child.stdout.on('data', d => out += d);
    child.stderr.on('data', d => err += d);
    child.on('close', code => resolve({ ok: code === 0, out: out.trim(), error: (err.trim().split('\n').pop() || '') }));
    child.on('error', e => resolve({ ok: false, out: '', error: String(e) }));
  });
}
ipcMain.handle('posts', () => {
  let files = [];
  try { files = fs.readdirSync(BLOG()).filter(f => f.endsWith('.md')).sort().reverse(); } catch {}
  return files.map(f => {
    const t = fs.readFileSync(postFile(f), 'utf8');
    const m = t.match(/^title: (.*)$/m);
    let title = f; try { title = m ? JSON.parse(m[1]) : f; } catch {}
    return { name: f, title, day: f.slice(0, 10) };
  });
});
ipcMain.handle('read-post', (_e, name) => { try { return fs.readFileSync(postFile(name), 'utf8'); } catch { return ''; } });
ipcMain.handle('save-post', (_e, name, text) => { fs.writeFileSync(postFile(name), String(text)); return true; });
ipcMain.handle('make-post', async (_e, from, until) => {
  if (![from, until].every(d => /^\d{4}-\d{2}-\d{2}$/.test(d))) return { ok: false, error: 'Pick both dates.' };
  await py([VAULT_SCRIPT, 'sync']);
  const r = await py([SCRIPT, 'post', from, until]);
  if (r.ok) py([VAULT_SCRIPT, 'sync']);
  return { ok: r.ok, name: r.ok ? path.basename(r.out.split('\n').pop()) : '', error: r.error };
});
ipcMain.handle('revise-post', async (_e, name, ask, seo) => {
  const r = await py(seo ? [SCRIPT, 'seo', postFile(name)] : [SCRIPT, 'revise', postFile(name), String(ask || '')]);
  if (r.ok) py([VAULT_SCRIPT, 'sync']);
  return r;
});
ipcMain.handle('sync-vault', () => py([VAULT_SCRIPT, 'sync']));

// ---------- writing settings and backfill ----------
const STYLE_DEFAULTS = {
  language: 'English', voice: 'first person, warm and plain, never boastful', audience: 'potential clients and other developers',
  length_words: 350, title: 'catchy', answer_first: true, sections: ['What I did', 'Under the hood'], keywords: [],
  faq: false, tags: true, meta_description: true, slug: true, extra: '',
};
ipcMain.handle('get-style', () => ({ ...STYLE_DEFAULTS, ...(readJSON(CONFIG, {}).style || {}) }));
ipcMain.handle('set-style', (_e, style) => {
  if (style === null) { saveConfig(c => { delete c.style; }); return { ...STYLE_DEFAULTS }; }
  const clean = {};
  for (const k of Object.keys(STYLE_DEFAULTS)) if (k in style) clean[k] = style[k];
  saveConfig(c => { c.style = { ...(c.style || {}), ...clean }; });
  return true;
});
let backfilling = false;
ipcMain.handle('backfill', (e, { from, until, ai, max }) => new Promise(resolve => {
  if (backfilling || !/^\d{4}-\d{2}-\d{2}$/.test(from)) return resolve(false);
  backfilling = true;
  const args = [SCRIPT, 'backfill', from];
  if (/^\d{4}-\d{2}-\d{2}$/.test(until || '')) args.push(until);
  if (ai) args.push('--ai', '--max', String(Math.max(1, Math.min(500, parseInt(max, 10) || 30))));
  const child = spawn(python(), args, { windowsHide: true });
  const send = d => String(d).split('\n').filter(Boolean).forEach(l => e.sender.send('backfill-progress', l));
  child.stdout.on('data', send);
  child.stderr.on('data', send);
  child.on('close', code => { backfilling = false; resolve(code === 0); });
  child.on('error', err => { backfilling = false; send(String(err)); resolve(false); });
}));

// ---------- automatic shots and clips ----------
// Every 20 seconds, while you are at the computer and the watcher is on, it looks at the front-most
// window that shows your code or your work (an editor, a terminal, the Claude app, a preview of your
// project in a browser). When that window has changed since it was last captured, it takes a picture
// (at most one per window every couple of minutes) and now and then a short clip of it.
// Settings in worklog.json under "screenshots": auto, min_gap_seconds, clip_every_minutes, clip_seconds.

const lastLook = {};   // source id -> small bitmap from the last look
const lastShot = {};   // source id -> time of the last picture
let lastClip = 0, ticking = false;

function changed(id, bmp) {
  const prev = lastLook[id];
  lastLook[id] = bmp;
  if (!prev || prev.length !== bmp.length) return true;
  let diff = 0;
  for (let i = 0; i < bmp.length; i += 4) diff += Math.abs(bmp[i] - prev[i]) + Math.abs(bmp[i + 1] - prev[i + 1]) + Math.abs(bmp[i + 2] - prev[i + 2]);
  return diff / (bmp.length / 4) / 3 > 2.5;   // average change per pixel, 0-255
}

async function frontWanted(conf) {
  const small = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 120, height: 75 } });
  if (MAC && fs.existsSync(WINDOWS_HELPER)) {
    let list = [];
    try { list = JSON.parse((await run(WINDOWS_HELPER, [])).stdout); } catch {}
    for (const w of list) {                      // listed front to back
      if (!wanted(w.app, w.title, conf)) continue;
      const src = small.find(s => s.id.startsWith(`window:${w.id}:`));
      return src ? { src, cg: w } : null;
    }
    return null;
  }
  for (const src of small) {
    if (wanted(src.name.split(' - ').pop(), src.name, conf)) return { src };
  }
  return null;
}

async function autoTick() {
  if (ticking) return;
  ticking = true;
  try {
    const conf = Object.assign({ auto: true, min_gap_seconds: 120, clip_every_minutes: 10, clip_seconds: 8 }, shotSettings());
    if (conf.on === false || conf.auto === false) return;
    if (powerMonitor.getSystemIdleTime() > 120 || powerMonitor.getSystemIdleState(120) === 'locked') return;
    if (!(await isActive())) return;
    const hit = await frontWanted(conf);
    if (!hit || hit.src.thumbnail.isEmpty()) return;
    const id = hit.src.id;
    if (!changed(id, hit.src.thumbnail.toBitmap())) return;
    const now = Date.now();
    if (now - lastClip > conf.clip_every_minutes * 60000 && win && !win.isDestroyed()) {
      lastClip = now; lastShot[id] = now;
      win.webContents.send('auto-clip', { id, seconds: conf.clip_seconds, name: safe(hit.cg ? hit.cg.app : hit.src.name) });
      return;
    }
    if (now - (lastShot[id] || 0) < conf.min_gap_seconds * 1000) return;
    lastShot[id] = now;
    const stamp = new Date().toTimeString().slice(0, 8).replace(/:/g, '');
    const label = hit.cg ? `${safe(hit.cg.app)} - ${safe(hit.cg.title)}` : safe(hit.src.name);
    const file = path.join(dayFolder(), `${stamp} ${label}.jpg`);
    if (hit.cg) {
      await run('/usr/sbin/screencapture', ['-x', '-o', '-t', 'jpg', '-l', String(hit.cg.id), file]);
    } else {
      const big = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 2560, height: 1600 } });
      const s = big.find(x => x.id === id);
      if (s && !s.thumbnail.isEmpty()) fs.writeFileSync(file, s.thumbnail.toJPEG(85));
    }
  } catch {} finally { ticking = false; }
}

// ---------- screenshots ----------
// Every few minutes while you are at the computer and the watcher is on, it takes a picture of each
// code editor window, and of browser windows whose title shows your own work (localhost, a project name).
// Nothing else on screen is captured. Pictures go to ~/WorkLog/shots/<day>/.

let lastCapture = 0;

// Always counted as your code or your work, on top of what worklog.json lists.
const CODE_APPS = ['Code', 'Visual Studio Code', 'Cursor', 'Xcode', 'Simulator', 'Android Studio', 'Unity', 'Blender',
  'Terminal', 'iTerm2', 'Warp', 'Windows Terminal', 'PowerShell', 'Command Prompt', 'Claude', 'GitHub Desktop', 'Unreal Editor'];
const WORK_TITLES = ['localhost', '127.0.0.1', 'Lucra', 'TapLedger', 'Deadground', 'Docvex', 'Rezi', 'Magia', 'Claude Code',
  'claude.ai/code', 'Artifact', 'Projects hub', 'Background Watcher', 'PetreLuca05', 'GitHub', 'Supabase', 'Cloudflare'];

function shotSettings() {
  const c = Object.assign({ every_minutes: 15, apps: [], browsers: [], browser_titles: [] }, readJSON(CONFIG, {}).screenshots || {});
  const uniq = a => [...new Set(a)];
  c.apps = uniq([...c.apps, ...CODE_APPS]);
  c.browsers = uniq(c.browsers.filter(b => !CODE_APPS.includes(b)));
  c.browser_titles = uniq([...c.browser_titles, ...WORK_TITLES]);
  return c;
}

function dayFolder(date = new Date()) {
  const dir = path.join(SHOTS, date.toLocaleDateString('sv'));
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function wanted(appName, title, conf) {
  const t = (title || '').toLowerCase();
  if (conf.apps.some(a => a.toLowerCase() === appName.toLowerCase())) return true;
  if (conf.browsers.some(b => b.toLowerCase() === appName.toLowerCase()))
    return conf.browser_titles.some(w => t.includes(w.toLowerCase()));
  return false;
}

const safe = s => s.replace(/[^\w\- .]+/g, '').trim().slice(0, 60) || 'window';

async function captureNow() {
  const conf = shotSettings();
  const dir = dayFolder();
  const stamp = new Date().toTimeString().slice(0, 5).replace(':', '');
  let saved = 0;
  if (MAC && fs.existsSync(WINDOWS_HELPER)) {
    const r = await run(WINDOWS_HELPER, []);
    let list = [];
    try { list = JSON.parse(r.stdout); } catch {}
    for (const w of list.filter(w => wanted(w.app, w.title, conf)).slice(0, 4)) {
      const file = path.join(dir, `${stamp} ${safe(w.app)} - ${safe(w.title)}.jpg`);
      if ((await run('/usr/sbin/screencapture', ['-x', '-o', '-t', 'jpg', '-l', String(w.id), file])).ok && fs.existsSync(file)) saved++;
    }
  } else {
    const sources = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 2560, height: 1600 } });
    for (const src of sources) {
      const appName = src.name.split(' - ').pop();
      if (!wanted(appName, src.name, conf) || src.thumbnail.isEmpty()) continue;
      fs.writeFileSync(path.join(dir, `${stamp} ${safe(src.name)}.jpg`), src.thumbnail.toJPEG(85));
      if (++saved >= 4) break;
    }
  }
  return saved;
}

async function captureIfDue() {
  const conf = shotSettings();
  if (conf.on === false || Date.now() - lastCapture < conf.every_minutes * 60 * 1000) return;
  if (powerMonitor.getSystemIdleTime() > 180 || powerMonitor.getSystemIdleState(180) === 'locked') return;
  if (!(await isActive())) return;
  lastCapture = Date.now();
  try { await captureNow(); } catch {}
}

function media(day) {
  const dir = path.join(SHOTS, day);
  const picks = readJSON(path.join(dir, 'picks.json'), []);
  let files = [];
  try { files = fs.readdirSync(dir).filter(f => /\.(jpe?g|png|webm|mov|mp4)$/i.test(f)).sort(); } catch {}
  return files.map(f => ({ name: f, url: 'file://' + path.join(dir, f), video: /\.(webm|mov|mp4)$/i.test(f), pick: picks.includes(f) }));
}

// ---------- what the window can ask ----------

ipcMain.handle('state', () => state());
ipcMain.handle('read', (_e, file) => {
  const full = path.join(OUT, path.basename(file));
  try { return fs.readFileSync(full, 'utf8'); } catch { return ''; }
});
ipcMain.handle('run-now', () => runNow());
ipcMain.handle('draft', (_e, day) => new Promise(resolve => {
  const child = spawn(python(), [SCRIPT, 'draft', day], { windowsHide: true });
  let out = '', err = '';
  child.stdout.on('data', d => out += d);
  child.stderr.on('data', d => err += d);
  child.on('close', code => resolve({ ok: code === 0, error: err.trim() }));
  child.on('error', e => resolve({ ok: false, error: String(e) }));
}));
ipcMain.handle('set-active', async (_e, on) => {
  if (MAC) await run('/bin/launchctl', on ? ['bootstrap', `gui/${process.getuid()}`, PLIST] : ['bootout', `gui/${process.getuid()}`, PLIST]);
  else await run('schtasks', ['/Change', '/TN', 'WorkLog', on ? '/ENABLE' : '/DISABLE']);
  await refreshTray();
  return isActive();
});
ipcMain.handle('set-ai', (_e, on) => { saveConfig(c => { c.ai = !!on; }); return true; });
ipcMain.handle('set-level', (_e, name, level) => {
  if (!['off', 'names', 'code'].includes(level)) return false;
  saveConfig(c => {
    c.projects ||= {};
    for (const k of Object.keys(c.projects)) if (k.toLowerCase() === name.toLowerCase()) delete c.projects[k];
    c.projects[name] = level;
  });
  return true;
});
ipcMain.handle('set-key', async (_e, key) => {
  key = String(key || '').trim();
  if (!key) return { ok: false, error: 'Paste a key first.' };
  if (MAC) {
    const r = await run('/usr/bin/security', ['add-generic-password', '-U', '-s', 'worklog-anthropic', '-a', 'worklog', '-w', key]);
    return { ok: r.ok, error: r.stderr.trim() };
  }
  fs.writeFileSync(KEY_FILE, key, { mode: 0o600 });
  return { ok: true };
});
ipcMain.handle('remove-key', async () => {
  try { fs.unlinkSync(KEY_FILE); } catch {}
  if (MAC) await run('/usr/bin/security', ['delete-generic-password', '-s', 'worklog-anthropic']);
  return true;
});
ipcMain.handle('open-folder', () => shell.openPath(OUT));
ipcMain.handle('media', (_e, day) => media(day));
ipcMain.handle('all-media', () => {
  let days = [];
  try { days = fs.readdirSync(SHOTS).filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort().reverse(); } catch {}
  return days.map(day => ({ day, items: media(day).reverse() })).filter(d => d.items.length);
});
ipcMain.handle('capture-now', () => captureNow());
ipcMain.handle('capture-screen-later', (_e, seconds = 30) => new Promise(r => setTimeout(async () => {
  let files = [];
  try { files = await captureScreen(); } catch {}
  shotNotice(files);
  r(files.length);
}, seconds * 1000)));

function shotNotice(files) {
  if (!Notification.isSupported()) return;
  const n = new Notification(files.length
    ? { title: 'Screenshot taken', body: files.length > 1 ? `Saved ${files.length} displays. Click to see them.` : 'Saved to Screenshots. Click to see it.', icon: nativeImage.createFromPath(files[0]).resize({ width: 256 }), silent: false }
    : { title: 'Screenshot failed', body: 'Allow Background Watcher under System Settings › Privacy & Security › Screen Recording.' });
  n.on('click', () => {
    showWindow();
    if (!files.length) return;
    const go = () => win.webContents.send('show-view', 'screenshots');
    win.webContents.isLoading() ? win.webContents.once('did-finish-load', go) : go();
  });
  n.show();
}

// The whole screen: one picture per display, into today's screenshots folder.
async function captureScreen() {
  const dir = dayFolder();
  const stamp = new Date().toTimeString().slice(0, 8).replace(/:/g, '');
  const displays = screen.getAllDisplays();
  const files = displays.map((_d, i) => path.join(dir, `${stamp} Full screen${displays.length > 1 ? ' ' + (i + 1) : ''}.jpg`));
  if (MAC) {
    await run('/usr/sbin/screencapture', ['-x', '-t', 'jpg', ...files]);
    return files.filter(f => fs.existsSync(f));
  }
  const big = displays.reduce((m, d) => Math.max(m, d.size.width * d.scaleFactor, d.size.height * d.scaleFactor), 0);
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: big, height: big } });
  const saved = [];
  sources.forEach((src, i) => { if (!src.thumbnail.isEmpty() && files[i]) { fs.writeFileSync(files[i], src.thumbnail.toJPEG(90)); saved.push(files[i]); } });
  return saved;
}
ipcMain.handle('toggle-pick', (_e, day, name) => {
  const file = path.join(SHOTS, day, 'picks.json');
  let picks = readJSON(file, []);
  picks = picks.includes(name) ? picks.filter(p => p !== name) : [...picks, name];
  fs.writeFileSync(file, JSON.stringify(picks, null, 1));
  return picks.includes(name);
});
ipcMain.handle('delete-media', (_e, day, name) => {
  try { shell.trashItem(path.join(SHOTS, day, path.basename(name))); } catch {}
  return true;
});
ipcMain.handle('reveal-media', (_e, day, name) => shell.showItemInFolder(path.join(SHOTS, day, path.basename(name))));
// Windows that can be filmed, for the Record clip button.
ipcMain.handle('sources', async () => {
  const sources = await desktopCapturer.getSources({ types: ['window', 'screen'], thumbnailSize: { width: 320, height: 200 } });
  return sources.map(s => ({ id: s.id, name: s.name, thumb: s.thumbnail.toDataURL() }));
});
ipcMain.handle('save-clip', (_e, bytes, name) => {
  const file = path.join(dayFolder(), `${new Date().toTimeString().slice(0, 8).replace(/:/g, '')} clip${name ? ' - ' + safe(name) : ''}.webm`);
  fs.writeFileSync(file, Buffer.from(bytes));
  return path.basename(file);
});

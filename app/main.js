// Malaga: runs in the background with a purple icon in the menu bar (Mac) or tray (Windows).
//   - overlay: a red "Watching" frame on every display (clicks go through it, screenshots leave it out)
//   - global shortcuts: show overlay, hide overlay, read the screen
//   - screen OCR: photographs a display, has Claude read it (ocr.js), and shows the text
//   - a window (click the icon) with all of the above, the setup, and an Update button
// Started with --hidden (at login) it stays in the menu bar; started any other way it opens the window.
const { app, BrowserWindow, Tray, Menu, nativeImage, desktopCapturer, Notification, screen, globalShortcut,
  clipboard, ipcMain, shell, systemPreferences } = require('electron');
const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');
const ocrApi = require('./ocr');

const MAC = process.platform === 'darwin';
const HERE = path.resolve(__dirname, '..');
const REPO = 'https://github.com/PetreLuca05/malaga.git';
const KEYS = MAC
  ? { on: 'Control+Alt+Command+W', off: 'Control+Alt+Command+H', ocr: 'Control+Alt+Command+O', onText: '⌃⌥⌘W', offText: '⌃⌥⌘H', ocrText: '⌃⌥⌘O' }
  : { on: 'Control+Alt+Shift+W', off: 'Control+Alt+Shift+H', ocr: 'Control+Alt+Shift+O', onText: 'Ctrl+Alt+Shift+W', offText: 'Ctrl+Alt+Shift+H', ocrText: 'Ctrl+Alt+Shift+O' };

let tray, win;
let overlays = [];
let ocrBusy = false;
let lastOcr = null;                                      // { displayId, msg }: shown again if the overlays are redrawn
let updating = false;
let updateNote = '';
const shortcutsOk = {};                                  // accelerator -> registered? (false when another app holds it)

function run(cmd, args) {
  return new Promise(resolve => execFile(cmd, args, { windowsHide: true }, (err, stdout, stderr) =>
    resolve({ ok: !err, stdout: String(stdout || ''), stderr: String(stderr || '') })));
}

// ---------- settings and OCR history, kept in the app's own data folder ----------
const dataFile = name => path.join(app.getPath('userData'), name);
function readJSON(name, fallback) { try { return JSON.parse(fs.readFileSync(dataFile(name), 'utf8')); } catch { return fallback; } }
function writeJSON(name, value) {
  fs.mkdirSync(app.getPath('userData'), { recursive: true });
  fs.writeFileSync(dataFile(name), JSON.stringify(value, null, 2) + '\n');
}
const overlayOn = () => readJSON('settings.json', {}).overlay !== false;
const history = () => readJSON('ocr-history.json', []);

function setOverlay(on) {
  writeJSON('settings.json', { ...readJSON('settings.json', {}), overlay: !!on });
  drawOverlays();
  changed();
}

// Tells the tray and the window that something changed.
function changed() {
  refreshTray();
  if (win && !win.isDestroyed()) win.webContents.send('changed');
}

// ---------- tray ----------
function icon(on) {
  // Purple when the overlay is on, gray when it is hidden. On a Mac, tray.png has a tray@2x.png for sharp screens.
  const name = MAC ? (on ? 'tray.png' : 'tray-off.png') : (on ? 'tray-win.png' : 'tray-off-win.png');
  return nativeImage.createFromPath(path.join(__dirname, 'icons', name));
}

function refreshTray() {
  if (!tray) return;
  const on = overlayOn();
  tray.setImage(icon(on));
  tray.setToolTip(on ? 'Malaga: overlay on' : 'Malaga: overlay hidden');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open Malaga', click: showWindow },
    { type: 'separator' },
    { label: 'Show overlay', type: 'checkbox', checked: on, accelerator: KEYS.on, click: () => setOverlay(!on) },
    { label: 'Read screen (OCR)', accelerator: KEYS.ocr, click: () => ocrScreen() },
    { label: 'Copy last screen text', enabled: !!history().length, click: () => clipboard.writeText(history()[0].text) },
    { type: 'separator' },
    { label: updating ? 'Updating…' : 'Update to the newest version', enabled: !updating, click: updateApp },
    { label: 'Quit Malaga', click: () => app.quit() },
  ]));
}

// ---------- window ----------
function showWindow() {
  if (!win || win.isDestroyed()) {
    win = new BrowserWindow({
      width: 860, height: 640, minWidth: 680, minHeight: 500, show: false,
      title: 'Malaga', backgroundColor: '#0f0d15',
      titleBarStyle: MAC ? 'hiddenInset' : 'default',
      icon: path.join(__dirname, 'icons', 'app.png'),
      webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
    });
    win.loadFile(path.join(__dirname, 'index.html'));
    win.once('ready-to-show', () => win.show());
    win.on('closed', () => { win = null; if (MAC) app.dock.hide(); });
  } else {
    win.show();
  }
  if (MAC) app.dock.show();
  win.focus();
}

// ---------- overlay ----------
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
    o.loadFile(path.join(__dirname, 'overlay.html'), { query: { on: KEYS.onText, off: KEYS.offText, ocr: KEYS.ocrText } });
    o.once('ready-to-show', () => o.showInactive());
    o.webContents.once('did-finish-load', () => {
      if (lastOcr && lastOcr.displayId === d.id && lastOcr.msg.state !== 'busy') o.webContents.send('ocr', lastOcr.msg);
    });
    return o;
  });
}

// ---------- screen OCR ----------
function showOcr(displayId, msg, fromWindow) {
  lastOcr = { displayId, msg };
  if (msg.state === 'done') writeJSON('ocr-history.json', [{ text: msg.text, at: new Date().toISOString() }, ...history()].slice(0, 30));
  changed();
  const o = overlays.find(o => !o.isDestroyed() && o.displayId === displayId);
  if (o) { o.webContents.send('ocr', msg); return; }
  if (fromWindow || msg.state === 'busy' || !Notification.isSupported()) return;
  // The overlay is hidden and the window is not in front: fall back to a notification.
  new Notification({ title: msg.state === 'error' ? 'Screen OCR failed' : 'Screen OCR', body: msg.text.slice(0, 240) }).show();
}

// Reads the display under the mouse. From the window's button, the window steps aside first so it is
// not in the picture, then comes back with the result.
async function ocrScreen(fromWindow = false) {
  if (ocrBusy) return;
  ocrBusy = true;
  const d = fromWindow && win ? screen.getDisplayMatching(win.getBounds()) : screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  try {
    showOcr(d.id, { state: 'busy', text: 'Reading the screen…' }, fromWindow);
    if (fromWindow && win) { win.hide(); await new Promise(r => setTimeout(r, 350)); }
    const w = Math.round(d.size.width * d.scaleFactor), h = Math.round(d.size.height * d.scaleFactor);
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: w, height: h } });
    if (fromWindow && win) win.showInactive();
    const src = sources.find(s => s.display_id === String(d.id)) || (sources.length === 1 && sources[0]);
    if (!src || src.thumbnail.isEmpty()) throw new Error(MAC
      ? 'No screenshot. Allow Malaga under System Settings › Privacy & Security › Screen Recording.'
      : 'Could not take a screenshot.');
    let img = src.thumbnail;
    const { width, height } = img.getSize();
    if (Math.max(width, height) > 2560) img = img.resize({ [width >= height ? 'width' : 'height']: 2560, quality: 'best' });
    const text = await ocrApi.ocr(img.toJPEG(85));
    showOcr(d.id, { state: 'done', text, at: new Date().toTimeString().slice(0, 5) }, fromWindow);
  } catch (e) {
    if (fromWindow && win && !win.isVisible()) win.showInactive();
    showOcr(d.id, { state: 'error', text: e.message }, fromWindow);
  } finally {
    ocrBusy = false;
    changed();
  }
}

// ---------- update ----------
// Gets the newest version from GitHub (PetreLuca05/malaga) into this folder and restarts the app.
// A folder that was copied rather than cloned is connected to the repo the first time.
function say(title, body) {
  updateNote = body;
  if (Notification.isSupported() && !(win && win.isVisible())) new Notification({ title, body }).show();
}

function restart() {
  say('Malaga updated', 'Updated. Restarting with the newest version…');
  setTimeout(() => { app.relaunch(); app.exit(0); }, 1200);
}

async function updateApp() {
  if (updating) return;
  updating = true;
  updateNote = 'Getting the newest version…';
  changed();
  const git = (...a) => run('git', ['-C', HERE, ...a]);
  const lastLine = r => r.stderr.trim().split('\n').pop().slice(0, 180);
  try {
    if (!(await git('--version')).ok) return say('Update failed', 'Git is not installed.');
    if (!fs.existsSync(path.join(HERE, '.git'))) {
      await git('init', '-q', '-b', 'main');
      await git('remote', 'add', 'origin', REPO);
      const f = await git('fetch', '-q', 'origin', 'main');
      if (!f.ok) return say('Update failed', 'Could not reach GitHub. ' + lastLine(f));
      await git('reset', '-q', '--hard', 'origin/main');
      return restart();
    }
    await git('remote', 'set-url', 'origin', REPO);
    const before = (await git('rev-parse', 'HEAD')).stdout.trim();
    const pull = await git('pull', '-q', '--ff-only', 'origin', 'main');
    if (!pull.ok) return say('Update failed', 'Update failed: ' + lastLine(pull));
    const after = (await git('rev-parse', 'HEAD')).stdout.trim();
    if (before === after) return say('Malaga', 'Already the newest version.');
    const files = (await git('diff', '--name-only', before, after)).stdout;
    if (!MAC && files.includes('app/package.json')) await run('npm.cmd', ['install', '--prefix', __dirname, '--silent']);
    restart();
  } finally {
    updating = false;
    changed();
  }
}

async function version() {
  const r = await run('git', ['-C', HERE, 'log', '-1', '--format=%h · %cd', '--date=format:%e %b %Y']);
  return r.ok ? r.stdout.trim() : '';
}

// ---------- what the window can ask ----------
ipcMain.handle('state', async () => ({
  platform: process.platform,
  overlay: overlayOn(),
  busy: ocrBusy,
  last: lastOcr ? lastOcr.msg : null,
  history: history(),
  keys: { on: KEYS.onText, off: KEYS.offText, ocr: KEYS.ocrText },
  shortcuts: { on: shortcutsOk[KEYS.on], off: shortcutsOk[KEYS.off], ocr: shortcutsOk[KEYS.ocr] },
  keySource: ocrApi.keySource(),
  screenAccess: MAC ? systemPreferences.getMediaAccessStatus('screen') : 'granted',
  updating, updateNote,
  version: await version(),
}));
ipcMain.handle('set-overlay', (_e, on) => setOverlay(on));
ipcMain.handle('ocr', () => ocrScreen(true));
ipcMain.handle('copy', (_e, text) => clipboard.writeText(String(text)));
ipcMain.handle('clear-history', () => { writeJSON('ocr-history.json', []); changed(); });
ipcMain.handle('save-key', (_e, key) => {
  key = String(key || '').trim();
  if (key && !/^sk-ant-\S+$/.test(key)) return { ok: false, error: 'That does not look like an Anthropic key (it starts with sk-ant-).' };
  ocrApi.saveKey(key);
  changed();
  return { ok: true };
});
ipcMain.handle('open-screen-settings', () => shell.openExternal(MAC
  ? 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture'
  : 'ms-settings:privacy'));
ipcMain.handle('update', () => updateApp());

// ---------- start ----------
if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', showWindow);

app.whenReady().then(() => {
  if (MAC) app.dock.hide();
  tray = new Tray(icon(overlayOn()));
  if (!MAC) tray.on('click', showWindow);               // on a Mac a click opens the menu, which has Open Malaga
  refreshTray();
  drawOverlays();
  for (const [acc, fn] of [[KEYS.on, () => setOverlay(true)], [KEYS.off, () => setOverlay(false)], [KEYS.ocr, () => ocrScreen()]])
    shortcutsOk[acc] = globalShortcut.register(acc, fn);
  screen.on('display-added', drawOverlays);
  screen.on('display-removed', drawOverlays);
  screen.on('display-metrics-changed', drawOverlays);
  if (!process.argv.includes('--hidden')) showWindow();
});

app.on('activate', showWindow);
app.on('window-all-closed', e => e.preventDefault());   // closing the window keeps it running in the menu bar
app.on('will-quit', () => globalShortcut.unregisterAll());

const $ = id => document.getElementById(id);
let state = null;

function when(iso) {
  const d = new Date(iso), today = new Date().toDateString() === d.toDateString();
  return (today ? 'Today' : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })) + ' ' +
    d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}

function flash(button, text) {
  const old = button.textContent;
  button.textContent = text;
  setTimeout(() => { button.textContent = old; }, 1200);
}

async function render() {
  state = await window.malaga.state();
  document.body.classList.toggle('mac', state.platform === 'darwin');
  $('version').textContent = state.version ? `Version ${state.version}` : '';

  // header: update
  $('update').disabled = state.updating;
  $('update').textContent = state.updating ? 'Updating…' : 'Update';
  $('updateNote').textContent = state.updateNote;

  // overlay
  $('overlay').checked = state.overlay;

  // shortcuts
  document.querySelectorAll('[data-key]').forEach(k => { k.textContent = state.keys[k.dataset.key]; });
  let taken = false;
  document.querySelectorAll('[data-ok]').forEach(i => {
    const ok = state.shortcuts[i.dataset.ok];
    i.className = ok ? 'ok' : 'bad';
    i.textContent = ok ? '✓' : '✕';
    i.title = ok ? 'Ready' : 'Another app holds this shortcut';
    if (!ok) taken = true;
  });
  $('keysTaken').hidden = !taken;

  // latest result
  const last = state.busy ? { state: 'busy', text: 'Reading the screen…' } : state.last;
  $('read').disabled = state.busy;
  $('read').textContent = state.busy ? 'Reading…' : 'Read screen';
  $('result').className = 'result ' + (last ? last.state : 'empty');
  $('resultTitle').textContent = !last ? 'Nothing read yet' : last.state === 'busy' ? 'Reading' : last.state === 'error' ? 'Could not read the screen' : `Read at ${last.at}`;
  $('resultText').textContent = last ? last.text : '';
  $('copy').hidden = !last || last.state !== 'done';

  // history
  const list = $('history');
  $('clear').hidden = !state.history.length;
  if (!state.history.length) list.innerHTML = '<p class="muted">Text you read appears here, newest first.</p>';
  else {
    list.replaceChildren(...state.history.map(h => {
      const row = document.createElement('div');
      row.className = 'item';
      row.title = 'Click to copy';
      row.append(Object.assign(document.createElement('time'), { textContent: when(h.at) }),
        Object.assign(document.createElement('span'), { textContent: h.text.replace(/\s+/g, ' ') }),
        Object.assign(document.createElement('em'), { textContent: 'Copy' }));
      row.onclick = async () => { await window.malaga.copy(h.text); row.querySelector('em').textContent = 'Copied'; setTimeout(() => { row.querySelector('em').textContent = 'Copy'; }, 1200); };
      return row;
    }));
  }

  // setup
  const screenOk = state.screenAccess === 'granted';
  $('screenDot').className = screenOk ? 'ok' : 'bad';
  $('screenText').textContent = screenOk ? 'Allowed. Malaga can take the screenshots it reads.' :
    'Not allowed yet. Turn Malaga on under Privacy & Security › Screen Recording, then reopen it.';
  $('screenFix').hidden = screenOk;
  $('keyDot').className = state.keySource ? 'ok' : 'bad';
  $('keyText').textContent = state.keySource ? `Found in your ${state.keySource}.` : 'None yet. Paste one below; it is saved in the .env file, which is never committed.';
  $('key').placeholder = state.keySource ? 'Paste a new key' : 'sk-ant-…';
}

$('overlay').onchange = e => window.malaga.setOverlay(e.target.checked);
$('read').onclick = () => window.malaga.ocr();
$('copy').onclick = async () => { await window.malaga.copy(state.last.text); flash($('copy'), 'Copied'); };
$('clear').onclick = () => window.malaga.clearHistory();
$('update').onclick = () => window.malaga.update();
$('screenFix').onclick = () => window.malaga.openScreenSettings();
$('saveKey').onclick = async () => {
  const r = await window.malaga.saveKey($('key').value);
  $('keyMsg').textContent = r.ok ? 'Saved.' : r.error;
  if (r.ok) $('key').value = '';
};
$('key').onkeydown = e => { if (e.key === 'Enter') $('saveKey').click(); };

window.malaga.onChanged(render);
window.addEventListener('focus', render);                // e.g. after allowing Screen Recording
render();

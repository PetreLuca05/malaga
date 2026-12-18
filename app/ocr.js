// Screen OCR: sends one screenshot to Claude and gets back the text on it.
// The key comes from the .env file in the Malaga folder (either a bare key or ANTHROPIC_API_KEY=...),
// then the environment, ~/.worklog-anthropic-key, and the macOS keychain (service worklog-anthropic).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const HERE = path.resolve(__dirname, '..');
const MODEL = 'claude-opus-5-5';

const PROMPT = `Transcribe all the readable text in this screenshot.
Keep the reading order and line breaks; keep code exactly as written, with its indentation.
Leave out window chrome such as menu bar clocks, tab strips and dock icons unless they are the only text.
Reply with the text only: no preamble, no commentary, no Markdown fences.
If there is no readable text, reply with: (no text found)`;

function keyFromEnvFile() {
  let text;
  try { text = fs.readFileSync(path.join(HERE, '.env'), 'utf8'); } catch { return ''; }
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const named = line.match(/^(?:export\s+)?ANTHROPIC_API_KEY\s*=\s*(.+)$/);
    if (named) return named[1].trim().replace(/^['"]|['"]$/g, '');
    if (/^sk-ant-\S+$/.test(line)) return line;
  }
  return '';
}

// The key and where it was found: '.env file', 'environment', 'key file', 'Keychain', or '' when there is none.
function findKey() {
  const fromEnvFile = keyFromEnvFile();
  if (fromEnvFile) return { key: fromEnvFile, source: '.env file' };
  if (process.env.ANTHROPIC_API_KEY) return { key: process.env.ANTHROPIC_API_KEY.trim(), source: 'environment' };
  try { return { key: fs.readFileSync(path.join(os.homedir(), '.worklog-anthropic-key'), 'utf8').trim(), source: 'key file' }; } catch {}
  if (process.platform === 'darwin') {
    try { return { key: execFileSync('/usr/bin/security', ['find-generic-password', '-s', 'worklog-anthropic', '-w'], { encoding: 'utf8' }).trim(), source: 'Keychain' }; } catch {}
  }
  return { key: '', source: '' };
}
const apiKey = () => findKey().key;
const keySource = () => findKey().source;

// Puts the key in the .env file (which git never commits), keeping any other lines in it.
function saveKey(key) {
  const file = path.join(HERE, '.env');
  let lines = [];
  try { lines = fs.readFileSync(file, 'utf8').split(/\r?\n/); } catch {}
  lines = lines.filter(l => l.trim() && !/^(?:export\s+)?ANTHROPIC_API_KEY\s*=/.test(l.trim()) && !/^sk-ant-\S+$/.test(l.trim()));
  if (key) lines.push(`ANTHROPIC_API_KEY=${key}`);
  fs.writeFileSync(file, lines.join('\n') + '\n', { mode: 0o600 });
}

// jpeg: a Buffer with JPEG bytes. Resolves to the text; rejects with an Error whose message is fit to show.
async function ocr(jpeg) {
  const key = apiKey();
  if (!key) throw new Error('No Anthropic API key. Put it in the .env file in the malaga folder.');
  let res;
  try {
    res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      signal: AbortSignal.timeout(120000),
      headers: {
        'x-api-key': key,
        'anthropic-version': '2023-06-01',
        'anthropic-beta': 'server-side-fallback-2026-07-01',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: 16000,
        output_config: { effort: 'low' },               // reading text needs little reasoning; low keeps it quick
        fallbacks: 'default',                           // if the model declines, the API retries on a fallback model
        messages: [{ role: 'user', content: [
          { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: jpeg.toString('base64') } },
          { type: 'text', text: PROMPT },
        ] }],
      }),
    });
  } catch (e) {
    throw new Error(e.name === 'TimeoutError' ? 'Claude took too long to answer.' : `Could not reach Claude: ${e.message}`);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data.error?.message || res.statusText;
    if (res.status === 401) throw new Error(`The API key was refused (${msg}).`);
    if (res.status === 429) throw new Error('Rate limited by Anthropic. Try again in a moment.');
    throw new Error(`Claude API error ${res.status}: ${msg}`);
  }
  if (data.stop_reason === 'refusal') throw new Error('Claude declined to read this screen.');
  const text = (data.content || []).filter(b => b.type === 'text').map(b => b.text).join('').trim();
  return data.stop_reason === 'max_tokens' ? text + '\n…(cut off)' : text || '(no text found)';
}

module.exports = { ocr, keySource, saveKey };

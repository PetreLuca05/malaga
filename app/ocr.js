// Screen OCR: sends one screenshot to Claude and gets back the text on it.
// The key comes from the .env file in the Background Watcher folder (either a bare key or ANTHROPIC_API_KEY=...),
// then the same places worklog.py looks: the environment, ~/.worklog-anthropic-key, the macOS keychain.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const HERE = path.resolve(__dirname, '..');
const MODEL = 'claude-opus-5-5';
const PRICE = [4, 20];                                   // US dollars per million tokens, input and output
const SPENDING = path.join(os.homedir(), 'WorkLog', 'spending.jsonl');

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

function apiKey() {
  const fromEnvFile = keyFromEnvFile();
  if (fromEnvFile) return fromEnvFile;
  if (process.env.ANTHROPIC_API_KEY) return process.env.ANTHROPIC_API_KEY.trim();
  try { return fs.readFileSync(path.join(os.homedir(), '.worklog-anthropic-key'), 'utf8').trim(); } catch {}
  if (process.platform === 'darwin') {
    try { return execFileSync('/usr/bin/security', ['find-generic-password', '-s', 'worklog-anthropic', '-w'], { encoding: 'utf8' }).trim(); } catch {}
  }
  return '';
}

function logSpending(model, usage = {}) {
  const tokensIn = (usage.input_tokens || 0) + (usage.cache_creation_input_tokens || 0) + (usage.cache_read_input_tokens || 0);
  const tokensOut = usage.output_tokens || 0;
  const line = {
    time: new Date().toLocaleString('sv').replace(' ', 'T'), day: new Date().toLocaleDateString('sv'), computer: os.hostname().split('.')[0],
    model, input_tokens: tokensIn, output_tokens: tokensOut, cost_usd: +(tokensIn * PRICE[0] / 1e6 + tokensOut * PRICE[1] / 1e6).toFixed(5), what: 'ocr',
  };
  try { fs.mkdirSync(path.dirname(SPENDING), { recursive: true }); fs.appendFileSync(SPENDING, JSON.stringify(line) + '\n'); } catch {}
}

// jpeg: a Buffer with JPEG bytes. Resolves to the text; rejects with an Error whose message is fit to show.
async function ocr(jpeg) {
  const key = apiKey();
  if (!key) throw new Error('No Anthropic API key. Put it in the .env file in the Background Watcher folder.');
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
  logSpending(data.model || MODEL, data.usage);
  if (data.stop_reason === 'refusal') throw new Error('Claude declined to read this screen.');
  const text = (data.content || []).filter(b => b.type === 'text').map(b => b.text).join('').trim();
  return data.stop_reason === 'max_tokens' ? text + '\n…(cut off)' : text || '(no text found)';
}

module.exports = { ocr };

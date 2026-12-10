'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');

const PORT = Number(process.env.PORT || 8790);
const OPENCODE_BASE = (process.env.OPENCODE_BASE_URL || 'http://127.0.0.1:28894').replace(/\/$/, '');
const SYMBOLS = ['NVDA', 'NFLX', 'BTC-USD', 'DOGE-USD', 'AMD'];
const CUSTOM_FILE = path.join(__dirname, 'custom-symbols.json');
const pct = n => (n >= 0 ? '+' : '') + Number(n || 0).toFixed(2) + '%';
const NAMES = {
  NVDA: 'NVIDIA', NFLX: 'Netflix', AMD: 'AMD',
  'BTC-USD': 'Bitcoin', 'DOGE-USD': 'Dogecoin',
};
let customList = [];
try {
  const custom = JSON.parse(fs.readFileSync(CUSTOM_FILE, 'utf8'));
  customList = custom;
  for (const item of custom) {
    if (item.symbol && !SYMBOLS.includes(item.symbol)) {
      SYMBOLS.push(item.symbol);
      if (item.description) NAMES[item.symbol] = item.description;
    }
  }
} catch (_) {}

const finnhubSymbol = sym => (sym.endsWith('-USD') ? `BINANCE:${sym.slice(0, -4)}USDT` : sym);
const TO_APP = Object.fromEntries(SYMBOLS.map(s => [finnhubSymbol(s), s]));

function loadEnv(file) {
  const out = {};
  if (!fs.existsSync(file)) return out;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[m[1]] = v;
  }
  return out;
}
const env = { ...process.env, ...loadEnv(path.join(__dirname, '.env')) };
const FINNHUB_KEY = (env.FINNHUB_API_KEY || '').replace(/^tu_clave.*$/, '');

let password = process.env.OPENCODE_PASSWORD || '';
try {
  const f = path.join(os.homedir(), '.config', 'opencode', 'service.json');
  if (!password && fs.existsSync(f)) password = JSON.parse(fs.readFileSync(f, 'utf8')).password || '';
} catch (_) {}
const auth = () => 'Basic ' + Buffer.from('opencode:' + password).toString('base64');
const MODEL_FILE = path.join(__dirname, 'model.json');
const STATE_FILE = path.join(__dirname, 'state.json');

function saveState() {
  try {
    fs.writeFileSync(STATE_FILE, JSON.stringify({
      human: state.human, reasons: state.reasons, auto: state.auto,
    }, null, 2));
  } catch (_) {}
}
function loadState() {
  try {
    const j = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    if (j.human && typeof j.human.cash === 'number') state.human = j.human;
    if (Array.isArray(j.reasons)) state.reasons = j.reasons;
    state.auto = j.auto === true;
  } catch (_) {}
}
const DEFAULT_MODELS = [
  { providerID: 'opencode-go', id: 'claude-haiku-5-5', variant: 'low', label: 'Claude Haiku' },
  { providerID: 'opencode-go', id: 'glm-5.3-flash', variant: 'low', label: 'GLM 5.3' },
  { providerID: 'opencode-go', id: 'hy4-flash', variant: 'none', label: 'HY4' },
  { providerID: 'opencode-go', id: 'deepseek-v4.1-flash', variant: 'low', label: 'DeepSeek 4.1' },
  { providerID: 'opencode-go', id: 'qwen3.8-flash', variant: 'low', label: 'Qwen 3.8' },
];
function currentModel() {
  try {
    const j = JSON.parse(fs.readFileSync(MODEL_FILE, 'utf8'));
    if (j && j.providerID && j.id) return j;
  } catch (_) {}
  return DEFAULT_MODELS[0];
}
function saveModel(model) {
  const clean = {
    providerID: String(model.providerID || 'opencode-go'), id: String(model.id || ''),
    variant: String(model.variant || 'low'), label: String(model.label || model.id || 'IA'),
  };
  fs.writeFileSync(MODEL_FILE, JSON.stringify(clean, null, 2));
  return clean;
}

let nextId = 1;
function newManager(name, model) {
  return {
    id: nextId++, name: String(name || `Inversor ${nextId - 1}`).slice(0, 20),
    model: model || currentModel(),
    cash: 10000, positions: {}, history: [], decisions: [], thinking: false, timer: null,
  };
}

const state = {
  human: { cash: 10000, positions: {}, history: [], decisions: [] },
  managers: [],
  auto: false,
  prices: {},
  rooms: {},
  reasons: [],
  lastFetch: 0,
  fetching: false,
  errors: [],
};

function keyFor(req) {
  const h = req.headers['x-finnhub-key'];
  const k = (typeof h === 'string' ? h : (Array.isArray(h) ? h[0] : '')) ||
    (req.url && new URL(req.url, 'http://localhost').searchParams.get('key')) || '';
  return k.trim() || FINNHUB_KEY;
}

function equity(m) {
  let total = m.cash;
  for (const [sym, pos] of Object.entries(m.positions)) {
    const p = state.prices[sym];
    if (p) total += pos.shares * p.price;
  }
  return total;
}

function snapshot() {
  const m = state.managers[0];
  const eq = m ? equity(m) : 10000;
  return {
    cash: m ? m.cash : 10000, equity: eq, profit: eq - 10000, profitPct: ((eq - 10000) / 10000) * 100,
    positions: m ? m.positions : {}, prices: state.prices, history: m ? m.history : [],
    decisions: m ? m.decisions.slice(-40).reverse() : [],
    managers: state.managers.map(x => ({
      id: x.id, name: x.name, model: x.model,
      equity: equity(x), profitPct: ((equity(x) - 10000) / 10000) * 100,
      decisions: x.decisions.length,
    })),
    reasons: state.reasons.slice(-10),
    rooms: Object.values(state.rooms),
    customSymbols: customList.map(x => x.symbol),
    human: {
      cash: state.human.cash, equity: equity(state.human),
      positions: state.human.positions, decisions: state.human.decisions.slice(-20).reverse(),
    },
    auto: state.auto, thinking: state.managers.some(x => x.thinking),
    errors: state.errors.slice(-5), symbols: SYMBOLS,
    model: m ? `${m.model.providerID}/${m.model.id}#${m.model.variant}` : '—',
    selected: m ? m.id : null,
  };
}

async function fetchPrices(key = FINNHUB_KEY) {
  if (state.fetching || Date.now() - state.lastFetch < 60000) return;
  state.fetching = true;
  try {
    const to = Math.floor(Date.now() / 1000);
    const from = to - 60 * 86400;
    for (const sym of SYMBOLS) {
      try {
        const url = `https://finnhub.io/api/v1/quote?symbol=${encodeURIComponent(finnhubSymbol(sym))}&token=${key}`;
        const r = await fetch(url);
        const j = await r.json();
        if (!j || typeof j.c !== 'number') throw new Error(j.error || 'sin cotización');
        const ref = sym === 'IKEA' && j.c <= 0;
        const price = ref ? 100 * (1 + 0.001 * Math.sin(Date.now() / 60000)) : j.c;
        const existing = state.prices[sym];
        const seed = { t: j.t, o: ref ? price : j.o, h: ref ? price : j.h, l: ref ? price : j.l, c: price };
        state.prices[sym] = {
          price, change: ref ? 0 : (j.dp || 0),
          name: NAMES[sym] || sym, currency: 'USD', simulated: ref,
          candles: existing && existing.candles && existing.candles.length ? existing.candles : [seed],
          history: existing && existing.history ? existing.history : [price],
        };
      } catch (e) {
        state.errors.push(`${sym}: ${e.message}`);
      }
    }
    state.lastFetch = Date.now();
  } finally { state.fetching = false; }
}

function applyTrade(m, decision) {
  const sym = String(decision.symbol || '').toUpperCase();
  const action = String(decision.action || 'HOLD').toUpperCase();
  const p = state.prices[sym];
  if (!p || !p.price) return { ok: false, reason: 'símbolo desconocido' };
  const frac = Math.max(0.01, Math.min(1, Number(decision.fraction) || 0.1));
  if (action === 'BUY') {
    const usd = Math.min(m.cash, m.cash * frac);
    if (usd < 1) return { ok: false, reason: 'sin efectivo' };
    const shares = usd / p.price;
    const pos = m.positions[sym] || { shares: 0, avgPrice: 0 };
    pos.avgPrice = (pos.avgPrice * pos.shares + usd) / (pos.shares + shares);
    pos.shares += shares;
    m.positions[sym] = pos;
    m.cash -= usd;
    return { ok: true, detail: `Compró ${shares.toFixed(4)} ${sym} por $${usd.toFixed(2)}` };
  }
  if (action === 'SELL') {
    const pos = m.positions[sym];
    if (!pos || pos.shares <= 0) return { ok: false, reason: 'no tiene esa acción' };
    const shares = pos.shares * frac, usd = shares * p.price;
    const pnl = shares * (p.price - pos.avgPrice);
    pos.shares -= shares; m.cash += usd;
    if (pos.shares < 1e-6) delete m.positions[sym];
    return {
      ok: true, pnl,
      detail: `Vendió ${shares.toFixed(4)} ${sym} por $${usd.toFixed(2)} · P&L ${pnl >= 0 ? '+' : ''}$${pnl.toFixed(2)}`,
    };
  }
  return { ok: true, detail: 'Mantuvo la cartera' };
}

function parseDecision(text) {
  try {
    let s = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```$/, '');
    const a = s.indexOf('{'), b = s.lastIndexOf('}');
    if (a < 0 || b <= a) return null;
    return JSON.parse(s.slice(a, b + 1));
  } catch (_) { return null; }
}

async function decide(m) {
  if (m.thinking) return;
  await fetchPrices();
  m.thinking = true;
  try {
    const mini = Object.entries(state.prices).map(([sym, p]) => ({
      symbol: sym, name: p.name, price: p.price, changePct: +p.change.toFixed(2),
      last7: p.history.slice(-7).map(v => +v.toFixed(2)),
    }));
    const prompt = `Eres ${m.name}, un gestor de inversiones ficticio. Tienes $10.000 iniciales. Decide UNA operación para maximizar el beneficio.
Precios reales: ${JSON.stringify(mini)}
Tu cartera: efectivo=$${m.cash.toFixed(2)}, posiciones=${JSON.stringify(m.positions)}
Reglas: compraventa fraccionaria, usa fraction (0.01 a 0.5). No inventes símbolos.
Consejos del humano (tenlos en cuenta): ${JSON.stringify(state.reasons.slice(-5))}
Responde SOLO JSON: {"action":"BUY|SELL|HOLD","symbol":"AAPL","fraction":0.1,"reason":"frase corta en español"}`;
    const r = await fetch(`${OPENCODE_BASE}/api/experimental/generate/text`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: auth() },
      body: JSON.stringify({ prompt, model: m.model }), signal: AbortSignal.timeout(30000),
    });
    const body = await r.json();
    if (!r.ok) throw new Error(`${r.status} ${JSON.stringify(body).slice(0, 120)}`);
    const decision = parseDecision(body?.data?.text);
    if (!decision) throw new Error('JSON inválido');
    const result = applyTrade(m, decision);
    m.decisions.unshift({ t: Date.now(), who: m.name, ...decision, ...result, equity: equity(m) });
    m.history.push({ t: Date.now(), equity: equity(m) });
    if (m.history.length > 500) m.history.shift();
  } catch (e) { state.errors.push(`${m.name}: ${e.message}`); }
  finally { m.thinking = false; }
}

function scheduleManager(m) {
  if (m.timer) clearTimeout(m.timer);
  const delay = 3000 + Math.floor(Math.random() * 6000);
  m.timer = setTimeout(async () => {
    m.timer = null;
    if (state.auto && state.managers.includes(m)) {
      await decide(m);
      scheduleManager(m);
    }
  }, delay);
}
function startAuto() { for (const m of state.managers) scheduleManager(m); }
function stopAuto() {
  for (const m of state.managers) { if (m.timer) clearTimeout(m.timer); m.timer = null; }
}

const clients = new Set();
let finnhubWs = null;

const pending = new Map();
let flushTimer = null;

function broadcastLive(symbol, price) {
  pending.set(symbol, price); // agrupar: un solo mensaje por símbolo cada 250 ms
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    if (!pending.size) return;
    const msg = `data: ${JSON.stringify({ prices: Object.fromEntries(pending), t: Date.now() })}\n\n`;
    pending.clear();
    for (const res of clients) {
      try { res.write(msg); } catch (_) { clients.delete(res); }
    }
  }, 250);
}

function connectFinnhub() {
  if (!FINNHUB_KEY) return;
  try {
    const ws = new WebSocket(`wss://ws.finnhub.io?token=${FINNHUB_KEY}`);
    finnhubWs = ws;
    ws.onopen = () => {
      for (const sym of SYMBOLS) {
        ws.send(JSON.stringify({ type: 'subscribe', symbol: finnhubSymbol(sym) }));
      }
      console.log('Finnhub WebSocket conectado (precios en vivo)');
    };
    ws.onmessage = ev => {
      try {
        const d = JSON.parse(ev.data);
        if (d.type === 'trade' && d.data) {
          for (const t of d.data) {
            const sym = TO_APP[t.s] || t.s;
            const p = state.prices[sym];
            if (!p) continue;
            const prev = p.price;
            p.price = t.p;
            p.change = prev ? ((t.p - prev) / prev) * 100 : 0;
            const bucket = Math.floor(Date.now() / 3000) * 3; // velas de 3 s, en segundos
            const last = p.candles && p.candles[p.candles.length - 1];
            if (!last || !last.t || Math.floor(last.t) < bucket) {
              p.candles = (p.candles || []).concat([{ t: bucket, o: t.p, h: t.p, l: t.p, c: t.p }]).slice(-80);
              p.history = (p.history || []).concat([t.p]).slice(-80);
            } else {
              last.c = t.p;
              last.h = Math.max(last.h, t.p);
              last.l = Math.min(last.l, t.p);
              p.history[p.history.length - 1] = t.p;
            }
            broadcastLive(sym, t.p);
          }
        }
      } catch (_) {}
    };
    ws.onclose = () => { finnhubWs = null; setTimeout(connectFinnhub, 15000); };
    ws.onerror = () => {};
  } catch (e) { state.errors.push('Finnhub: ' + e.message); }
}

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const json = (code, obj) => {
    const b = JSON.stringify(obj);
    res.writeHead(code, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
    res.end(b);
  };
  try {
    if (req.method === 'GET' && url.pathname === '/api/stream') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache',
        'Access-Control-Allow-Origin': '*', Connection: 'keep-alive',
      });
      clients.add(res);
      const k = keyFor(req);
      res.write(`data: ${JSON.stringify({ hello: true, live: !!k })}\n\n`);
      req.on('close', () => clients.delete(res));

      // Si el cliente manda su propia clave, abre su propio websocket con Finnhub.
      if (k && k !== FINNHUB_KEY) {
        try {
          const ws = new WebSocket(`wss://ws.finnhub.io?token=${k}`);
          ws.onopen = () => {
            for (const sym of SYMBOLS) ws.send(JSON.stringify({ type: 'subscribe', symbol: finnhubSymbol(sym) }));
          };
          ws.onmessage = ev => {
            try {
              const d = JSON.parse(ev.data);
              if (d.type === 'trade' && d.data) {
                const prices = {};
                for (const t of d.data) {
                  const sym = TO_APP[t.s] || t.s;
                  if (state.prices[sym]) prices[sym] = t.p;
                }
                if (Object.keys(prices).length) res.write(`data: ${JSON.stringify({ prices, t: Date.now() })}\n\n`);
              }
            } catch (_) {}
          };
          req.on('close', () => ws.close());
        } catch (_) {}
      }
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/remove_symbol') {
      let body = ''; for await (const c of req) body += c;
      let args = {}; try { args = JSON.parse(body || '{}'); } catch (_) {}
      const sym = String(args.symbol || '').toUpperCase().trim();
      const i = SYMBOLS.indexOf(sym);
      if (i >= 0) SYMBOLS.splice(i, 1);
      delete NAMES[sym];
      delete TO_APP[finnhubSymbol(sym)];
      delete state.prices[sym];
      customList = customList.filter(x => x.symbol !== sym);
      fs.writeFileSync(CUSTOM_FILE, JSON.stringify(customList, null, 2));
      return json(200, { ok: true, removed: sym });
    }
    if (req.method === 'POST' && url.pathname === '/api/room/create') {
      let body = ''; for await (const c of req) body += c;
      let args = {}; try { args = JSON.parse(body || '{}'); } catch (_) {}
      const code = Math.random().toString(36).slice(2, 6).toUpperCase();
      const room = {
        code, players: [{ name: String(args.name || 'Invitado').slice(0, 20) }],
        key: String(args.key || ''), cash: 10000, positions: {}, decisions: [], history: [], t: Date.now(),
      };
      state.rooms[code] = room;
      return json(200, { ok: true, room });
    }
    if (req.method === 'POST' && url.pathname === '/api/room/join') {
      let body = ''; for await (const c of req) body += c;
      let args = {}; try { args = JSON.parse(body || '{}'); } catch (_) {}
      const code = String(args.code || '').toUpperCase().trim();
      const room = state.rooms[code];
      if (!room) return json(404, { error: 'sala no encontrada' });
      room.players.push({ name: String(args.name || 'Invitado').slice(0, 20) });
      return json(200, { ok: true, room });
    }
    if (req.method === 'GET' && url.pathname === '/api/room') {
      const code = (url.searchParams.get('code') || '').toUpperCase();
      return json(200, { room: state.rooms[code] || null });
    }
    if (req.method === 'GET' && url.pathname === '/api/search') {
      const q = (url.searchParams.get('q') || '').trim();
      if (q.length < 2) return json(200, { result: [] });
      const r = await fetch(`https://finnhub.io/api/v1/search?q=${encodeURIComponent(q)}&token=${keyFor(req)}`);
      const j = await r.json();
      return json(200, { result: (j.result || []).slice(0, 12) });
    }
    if (req.method === 'POST' && url.pathname === '/api/add_symbol') {
      let body = ''; for await (const c of req) body += c;
      let args = {}; try { args = JSON.parse(body || '{}'); } catch (_) {}
      const sym = String(args.symbol || '').toUpperCase().trim();
      if (!/^[A-Z0-9.\-]{1,15}$/.test(sym)) return json(400, { error: 'símbolo inválido' });
      if (!SYMBOLS.includes(sym)) {
        SYMBOLS.push(sym);
        NAMES[sym] = String(args.description || sym);
        TO_APP[finnhubSymbol(sym)] = sym;
        const custom = [];
        try { custom.push(...JSON.parse(fs.readFileSync(CUSTOM_FILE, 'utf8'))); } catch (_) {}
        custom.push({ symbol: sym, description: NAMES[sym] });
        fs.writeFileSync(CUSTOM_FILE, JSON.stringify(custom, null, 2));
      }
      state.lastFetch = 0;
      await fetchPrices(keyFor(req));
      return json(200, { ok: true, symbol: sym, price: state.prices[sym] || null });
    }
    if (req.method === 'GET' && url.pathname === '/api/state') {
      await fetchPrices(keyFor(req));
      const s = snapshot();
      const roomCode = (url.searchParams.get('room') || '').toUpperCase();
      const room = state.rooms[roomCode];
      if (room) {
        s.human = {
          cash: room.cash, equity: equity(room),
          positions: room.positions, decisions: room.decisions.slice().reverse(),
        };
        s.room = { code: room.code, players: room.players, keySet: !!room.key };
      }
      const id = Number(url.searchParams.get('manager'));
      const m = state.managers.find(x => x.id === id);
      if (m && m !== state.managers[0]) {
        s.equity = equity(m); s.cash = m.cash; s.profit = equity(m) - 10000;
        s.profitPct = ((equity(m) - 10000) / 10000) * 100;
        s.positions = m.positions; s.history = m.history;
        s.decisions = m.decisions.slice(-40).reverse(); s.selected = m.id;
      }
      return json(200, s);
    }
    if (req.method === 'GET' && url.pathname === '/api/model') return json(200, { model: currentModel(), available: DEFAULT_MODELS });
    if (req.method === 'POST' && url.pathname === '/api/model') {
      let body = ''; for await (const c of req) body += c;
      try { return json(200, { model: saveModel(JSON.parse(body || '{}')) }); }
      catch (e) { return json(400, { error: e.message }); }
    }
    if (req.method === 'GET' && url.pathname === '/api/news') {
      await fetchPrices(keyFor(req));
      const list = Object.entries(state.prices).sort((a, b) => b[1].change - a[1].change);
      const top = list[0], bottom = list[list.length - 1];
      return json(200, {
        headline: `📢 ${top[0]} lidera las subidas hoy (${pct(top[1].change)}), mientras ${bottom[0]} cae ${pct(bottom[1].change)}. ${Object.keys(state.prices).length} activos seguidos en tiempo real.`,
        top: top[0], bottom: bottom[0],
      });
    }
    if (req.method === 'GET' && url.pathname === '/api/reason') return json(200, { reasons: state.reasons });
    if (req.method === 'POST' && url.pathname === '/api/reason') {
      let body = ''; for await (const c of req) body += c;
      let args = {}; try { args = JSON.parse(body || '{}'); } catch (_) {}
      const reason = { t: Date.now(), symbol: String(args.symbol || '').toUpperCase().slice(0, 10), text: String(args.text || '').slice(0, 300) };
      if (!reason.text) return json(400, { error: 'falta text' });
      state.reasons.push(reason);
      saveState();
      return json(200, { ok: true, reason });
    }
    if (req.method === 'POST' && url.pathname === '/api/human/reset') {
      state.human = { cash: 10000, positions: {}, history: [], decisions: [] };
      saveState();
      return json(200, { ok: true, human: snapshot().human });
    }
    if (req.method === 'POST' && url.pathname === '/api/human/trade') {
      let body = ''; for await (const c of req) body += c;
      let args = {}; try { args = JSON.parse(body || '{}'); } catch (_) {}
      const room = state.rooms[String(args.code || '').toUpperCase()];
      const account = room || state.human;
      const decision = {
        action: String(args.action || '').toUpperCase(),
        symbol: String(args.symbol || '').toUpperCase(),
        fraction: Number(args.fraction) || 0.1,
      };
      if (args.usd !== undefined && args.usd !== null) {
        const usd = Math.max(0, Number(args.usd) || 0);
        if (decision.action === 'BUY') {
          decision.fraction = account.cash > 0 ? usd / account.cash : 0;
        } else {
          const pos = account.positions[decision.symbol];
          const price = state.prices[decision.symbol] && state.prices[decision.symbol].price;
          const value = pos && price ? pos.shares * price : 0;
          decision.fraction = value > 0 ? Math.min(1, usd / value) : 0;
        }
      }
      const who = args.who || (room ? 'Sala ' + room.code : 'Tú');
      const result = applyTrade(account, decision);
      account.decisions.unshift({ t: Date.now(), who, ...decision, ...result, equity: equity(account) });
      account.history.push({ t: Date.now(), equity: equity(account) });
      saveState();
      return json(200, { ok: result.ok, result, human: {
        cash: account.cash, equity: equity(account), positions: account.positions,
        decisions: account.decisions.slice(-20).reverse(),
      } });
    }
    if (req.method === 'POST' && url.pathname === '/api/join') {
      let body = ''; for await (const c of req) body += c;
      let args = {}; try { args = JSON.parse(body || '{}'); } catch (_) {}
      const m = newManager(args.name, args.model || currentModel());
      state.managers.push(m);
      if (state.auto) scheduleManager(m);
      return json(200, { ok: true, manager: { id: m.id, name: m.name, model: m.model } });
    }
    if (req.method === 'POST' && url.pathname === '/api/decide') {
      for (const m of state.managers) await decide(m);
      return json(200, snapshot());
    }
    if (req.method === 'POST' && url.pathname === '/api/auto') {
      let body = ''; for await (const c of req) body += c;
      try { state.auto = JSON.parse(body || '{}').auto === true; } catch (_) {}
      state.auto ? startAuto() : stopAuto();
      saveState();
      return json(200, { auto: state.auto });
    }
    if (req.method === 'POST' && url.pathname === '/api/reset') {
      stopAuto();
      state.managers = [];
      state.human = { cash: 10000, positions: {}, history: [], decisions: [] };
      nextId = 1; state.errors = []; state.reasons = []; state.rooms = {};
      customList = [];
      for (const f of [STATE_FILE, CUSTOM_FILE, MODEL_FILE]) {
        try { if (fs.existsSync(f)) fs.unlinkSync(f); } catch (_) {}
      }
      return json(200, snapshot());
    }
    if (url.pathname.startsWith('/api/')) return json(404, { error: 'no encontrado' });

    const safe = url.pathname === '/' ? '/index.html' : url.pathname;
    const file = path.join(__dirname, 'public', path.normalize(safe).replace(/^([/\\])+/, ''));
    if (!file.startsWith(path.join(__dirname, 'public'))) return json(403, { error: 'prohibido' });
    if (fs.existsSync(file) && fs.statSync(file).isFile()) {
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
      return res.end(fs.readFileSync(file));
    }
    return json(404, { error: 'no encontrado' });
  } catch (e) { return json(500, { error: e.message }); }
});

loadState();

server.listen(PORT, '0.0.0.0', () => {
  console.log(`AI Invest Sim en http://127.0.0.1:${PORT}`);
  console.log(FINNHUB_KEY ? 'Finnhub: clave encontrada' : 'Finnhub: sin clave (pon FINNHUB_API_KEY en .env)');
  fetchPrices();
  connectFinnhub();
});

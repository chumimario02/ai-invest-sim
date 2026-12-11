const $ = id => document.getElementById(id);
const storedKey = () => localStorage.getItem('finnhubKey') || '';
function apiFetch(url, opts = {}) {
  const headers = new Headers(opts.headers || {});
  const k = storedKey();
  if (k) headers.set('X-Finnhub-Key', k);
  return window.fetch(url, { ...opts, headers });
}
const fmt = n => '$' + Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const pct = n => (n >= 0 ? '+' : '') + Number(n || 0).toFixed(2) + '%';
const cls = n => (n >= 0 ? 'up' : 'down');
const initials = s => String(s || 'IA').replace(/[^A-Z0-9]/gi, '').slice(0, 3).toUpperCase();
const color = s => { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) % 360; return `hsl(${h} 55% 45%)`; };
const DOMAIN = {
  NVDA: 'nvidia.com', NFLX: 'netflix.com', AMD: 'amd.com',
  'BTC-USD': 'bitcoin.org', 'DOGE-USD': 'dogecoin.com',
};
const SPECIAL = {
  AMD: 'https://cdn.iconscout.com/icon/free/png-256/free-amd-icon-svg-download-png-283608.png?f=webp&w=256',
};
const logo = sym => SPECIAL[sym]
  ? `<img class="logo" src="${SPECIAL[sym]}" alt="">`
  : (DOMAIN[sym]
    ? `<img class="logo" src="https://www.google.com/s2/favicons?domain=${DOMAIN[sym]}&sz=64" alt="">`
    : '');

let lastDecisionTime = null;
let firstRender = true;
let selectedManager = null;
let roomCode = sessionStorage.getItem('roomCode') || '';
let lobbyTimer = null;
let currentState = null;
let viewSymbol = 'AAPL';
let reasonSymbol = 'AAPL';
let modelsCache = null;
let mode = null;
let renderQueued = false;

function toast(title, body, kind = 'HUMAN') {
  const el = document.createElement('div');
  el.className = 'toast ' + kind;
  el.innerHTML = `<div class="tt">${title}</div><div class="tb">${body}</div>`;
  $('toasts').appendChild(el);
  setTimeout(() => el.remove(), 6500);
}

// Solo velas: nada de líneas.
function candles(cs, w = 108, h = 30, count = 12) {
  if (!cs || cs.length < 1) return '';
  const last = cs.slice(-count);
  const lo = Math.min(...last.map(c => c.l));
  const hi = Math.max(...last.map(c => c.h));
  const span = hi - lo || 1;
  const pad = h * 0.2;
  const inner = h - 2 * pad;
  const y = v => pad + (1 - (v - lo) / span) * inner;
  const step = w / last.length;
  const big = h > 100;
  const bw = Math.min(big ? 44 : 14, Math.max(big ? 5 : 3, step * 0.5));
  const minBody = big ? 5 : 2;
  const grid = [0, 0.5, 1].map(g =>
    `<line x1="0" y1="${pad + inner * g}" x2="${w}" y2="${pad + inner * g}" stroke="#1a1a1a" stroke-width="1"/>`).join('');
  const bars = last.map((c, i) => {
    const col = c.c >= c.o ? '#26a69a' : '#ef5350';
    const x = i * step + step / 2;
    const top = y(Math.max(c.o, c.c));
    const bot = y(Math.min(c.o, c.c));
    return `<line x1="${x}" y1="${y(c.h)}" x2="${x}" y2="${y(c.l)}" stroke="${col}" stroke-width="1"/>` +
      `<rect x="${x - bw / 2}" y="${top}" width="${bw}" height="${Math.max(minBody, bot - top)}" fill="${col}"/>`;
  }).join('');
  const label = `<text x="4" y="12" fill="#666" font-size="10" font-family="monospace">${last[last.length - 1].c.toFixed(2)}</text>`;
  return `<svg width="100%" height="${h}" viewBox="0 0 ${w} ${h}" preserveAspectRatio="xMidYMid meet">${grid}${bars}${label}</svg>`;
}

function renderBig(s) {
  const p = (s.prices || {})[viewSymbol];
  if (!p) return;
  $('big-sym').textContent = viewSymbol;
  $('big-price').textContent = fmt(p.price);
  $('bigchart').innerHTML = candles(p.candles, 1400, 320, 25);
}

function renderDrawerCompanies(s) {
  const el = $('companies');
  if (!el) return;
  el.innerHTML = Object.entries(s.prices || {}).map(([sym, p]) => {
    const custom = (s.customSymbols || []).includes(sym);
    return `<div class="ditem ${sym === viewSymbol ? 'active' : ''}" data-sym="${sym}">
      <span>${logo(sym)} ${sym} <small>${(p.name || '').slice(0, 22)}</small></span>
      <span>${fmt(p.price)} ${custom ? `<b class="rm" data-rm="${sym}">✕</b>` : ''}</span>
    </div>`;
  }).join('');
  el.querySelectorAll('.ditem').forEach(n => {
    n.onclick = async e => {
      const rm = e.target.closest('.rm');
      if (rm) {
        e.stopPropagation();
        await apiFetch('/api/remove_symbol', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ symbol: rm.dataset.rm }),
        });
        await refresh();
        return;
      }
      viewSymbol = n.dataset.sym;
      reasonSymbol = viewSymbol;
      $('reason-sym').textContent = 'razón para ' + viewSymbol;
      renderBig(currentState);
      renderDrawerCompanies(currentState);
    };
  });
}

async function loadModels() {
  const j = await (await apiFetch('/api/model')).json();
  modelsCache = j;
  const el = $('models');
  el.innerHTML = (j.available || []).map(m => {
    const id = `${m.providerID}/${m.id}#${m.variant}`;
    const now = `${j.model.providerID}/${j.model.id}#${j.model.variant}`;
    return `<div class="ditem ${id === now ? 'active' : ''}" data-model='${JSON.stringify(m)}'>
      <span>${m.label}</span><small>${m.id}</small>
    </div>`;
  }).join('');
  el.querySelectorAll('.ditem').forEach(n => {
    n.onclick = async () => {
      const m = JSON.parse(n.dataset.model);
      await apiFetch('/api/model', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(m) });
      await loadModels();
      await refresh();
    };
  });
}

function renderHuman(s) {
  const box = $('trade');
  if (!box) return;
  box.hidden = mode !== 'human';
  if (mode !== 'human' || !s.human) return;
  $('human-cash').textContent = 'efectivo ' + fmt(s.human.cash);
  const pos = Object.entries(s.human.positions || {});
  $('human-pos').textContent = pos.length
    ? pos.map(([sym, p]) => {
        const cur = s.prices[sym] && s.prices[sym].price;
        const pnl = cur ? (cur - p.avgPrice) * p.shares : 0;
        return `${sym}: ${p.shares.toFixed(4)} @ ${fmt(p.avgPrice)} · latente ${pnl >= 0 ? '+' : ''}${fmt(pnl)}`;
      }).join('   ·   ')
    : 'sin posiciones';
}

async function humanTrade(action) {
  if ($('buy').disabled) return;
  $('buy').disabled = true; $('sell').disabled = true;
  const value = Number($('amount').value) || 0;
  const usd = $('unit').value === 'usd';
  const body = { action, symbol: viewSymbol };
  if (roomCode) {
    body.code = roomCode;
    body.who = $('mp-name').value.trim() || sessionStorage.getItem('mpName') || 'Jugador';
  }
  if (usd) body.usd = value;
  else body.fraction = value;
  const j = await (await apiFetch('/api/human/trade', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })).json();
  if (j.ok === false) toast('operación rechazada', j.result?.reason || 'revisa el importe', 'SELL');
  await refresh();
  $('buy').disabled = false; $('sell').disabled = false;
}

function renderMarket(s) {
  const sel = s.decisions && s.decisions[0] && s.decisions[0].symbol;
  $('selected').textContent = sel || '—';
  $('market').innerHTML =
    `<div class="market-head"><span>activo</span><span>último</span><span>var.</span><span>velas 1d</span></div>` +
    Object.entries(s.prices || {}).map(([sym, p]) => `
      <div class="row ${sym === sel ? 'sel' : ''}">
        <div class="asset"><span class="tick">${logo(sym) || initials(sym)}</span><span><b>${sym}</b>${sym === sel ? '<em class="badge">elegida</em>' : ''}<br><small>${p.simulated ? 'referencia simulada' : (p.name || sym)}</small></span></div>
        <div class="num">${fmt(p.price)}</div>
        <div class="num ${cls(p.change)}">${p.change >= 0 ? '▲' : '▼'} ${pct(p.change)}</div>
        <div class="candles">${candles(p.candles)}</div>
      </div>`).join('') || '<div class="empty">cargando…</div>';
}

function renderManagers(s) {
  const list = s.managers || [];
  $('managers').innerHTML = list.length ? list.map(m => `
    <div class="card ${m.id === (selectedManager || s.selected) ? 'active' : ''}" data-id="${m.id}">
      <div><div class="nm">${m.name}</div><div class="md">${m.model.label || m.model.id}</div></div>
      <div class="val">${fmt(m.equity)}</div>
      <div class="pct ${cls(m.profitPct)}">${pct(m.profitPct)}</div>
    </div>`).join('') : '<div class="empty">ningún inversor · usa join desde el MCP</div>';
  document.querySelectorAll('.card[data-id]').forEach(el => {
    el.onclick = () => { selectedManager = Number(el.dataset.id); refresh(); };
  });
}

function speech(d) {
  const a = d.action === 'BUY' ? `compré ${d.symbol || ''}` : d.action === 'SELL' ? `vendí ${d.symbol || ''}` : 'mantuve la cartera';
  return `${a}. ${d.reason || ''}${d.detail ? ' (' + d.detail + ')' : ''}`;
}

function renderChat(s) {
  const reasons = (s.reasons || []).map(r => `
    <div class="msg HUMAN"><div class="who"><b>tú</b> · ${r.symbol || 'general'} · ${new Date(r.t).toLocaleTimeString()}</div><div class="txt">${r.text}</div></div>`).join('');
  const msgs = (s.decisions || []).map(d => `
    <div class="msg ${d.action}"><div class="who"><b>${d.who || 'ia'}</b> · ${new Date(d.t).toLocaleTimeString()}</div><div class="txt">${speech(d)}</div></div>`).join('');
  $('ai-chat').innerHTML = reasons + msgs || '<div class="empty">la IA aún no ha hablado</div>';
}

function renderStats(s) {
  const src = mode === 'human' && s.human ? s.human : s;
  const profitPct = mode === 'human' && s.human ? ((s.human.equity - 10000) / 10000) * 100 : s.profitPct;
  $('equity').textContent = fmt(src.equity);
  $('profit').textContent = pct(profitPct);
  $('profit').className = cls(profitPct);
  $('cash').textContent = fmt(src.cash);
  $('liquidate').textContent = fmt(src.equity);
  const p = $('liquidate-pct');
  p.textContent = `${profitPct >= 0 ? '+' : ''}${fmt((src.equity - 10000))} si cierras todo`;
  p.className = cls(profitPct);
}

function render(s) {
  const d = s.decisions && s.decisions[0];
  if (d && d.t !== lastDecisionTime) {
    if (!firstRender && lastDecisionTime !== null) toast(d.action + ' ' + (d.symbol || ''), d.detail || d.reason || '', d.action);
    lastDecisionTime = d.t;
  }
  firstRender = false;

  renderStats(s);
  const a = $('auto');
  a.textContent = 'auto: ' + (s.auto ? 'on' : 'off');
  a.className = s.auto ? 'on' : '';
  if (s.prices && !s.prices[viewSymbol]) {
    viewSymbol = Object.keys(s.prices)[0] || viewSymbol;
    reasonSymbol = viewSymbol;
    if ($('reason-sym')) $('reason-sym').textContent = 'razón para ' + viewSymbol;
  }
  renderManagers(s);
  renderHuman(s);
  renderBig(s);
  renderDrawerCompanies(s);
  renderMarket(s);
  renderChat(s);
}

async function refresh() {
  try {
    let q = '';
    if (selectedManager) q += '?manager=' + selectedManager;
    if (roomCode) q += (q ? '&' : '?') + 'room=' + encodeURIComponent(roomCode);
    const r = await apiFetch('/api/state' + q);
    currentState = await r.json();
    render(currentState);
  } catch (e) { console.error(e); }
}

async function post(url, body) {
  await apiFetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
  await refresh();
}

function toggleDrawer(open) {
  $('drawer').classList.toggle('open', open);
  $('scrim').classList.toggle('open', open);
}
$('menu').onclick = () => toggleDrawer(true);
$('close').onclick = () => toggleDrawer(false);
$('scrim').onclick = () => toggleDrawer(false);
$('reason-send').onclick = async () => {
  const text = $('reason-text').value.trim();
  if (!text) return;
  await apiFetch('/api/reason', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ symbol: reasonSymbol, text }),
  });
  $('reason-text').value = '';
  await refresh();
};

async function runSearch() {
  const q = $('search').value.trim();
  if (q.length < 2) return;
  const j = await (await apiFetch('/api/search?q=' + encodeURIComponent(q))).json();
  const box = $('search-results');
  box.innerHTML = (j.result || []).map(r => `
    <div class="ditem" data-sym="${r.symbol}" data-desc="${r.description || ''}">
      <span><b>${r.symbol}</b> <small>${(r.description || '').slice(0, 24)}</small></span>
      <span>+</span>
    </div>`).join('') || '<div class="empty">sin resultados</div>';
  box.querySelectorAll('.ditem').forEach(n => {
    n.onclick = async () => {
      await apiFetch('/api/add_symbol', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ symbol: n.dataset.sym, description: n.dataset.desc }),
      });
      $('search').value = '';
      box.innerHTML = '';
      await refresh();
      toast('empresa añadida', n.dataset.sym + ' ya está en el mercado', 'HUMAN');
    };
  });
}
$('search-btn').onclick = runSearch;
$('search').addEventListener('keydown', e => { if (e.key === 'Enter') runSearch(); });

$('news').onclick = async () => {
  const j = await (await apiFetch('/api/news')).json();
  toast('mercado', j.headline, 'HUMAN');
};
$('auto').onclick = () => post('/api/auto', { auto: !(currentState && currentState.auto) });
$('reset').onclick = async () => {
  roomCode = '';
  sessionStorage.removeItem('roomCode');
  await post('/api/reset');
};

document.querySelectorAll('.tab').forEach(btn => {
  btn.onclick = () => {
    document.querySelectorAll('.tab').forEach(b => b.classList.remove('active'));
    document.querySelectorAll('main section').forEach(s => s.classList.remove('active'));
    btn.classList.add('active');
    $('tab-' + btn.dataset.tab).classList.add('active');
  };
});

const key = storedKey();
const stream = new EventSource('/api/stream' + (key ? '?key=' + encodeURIComponent(key) : ''));
stream.onmessage = e => {
  let d; try { d = JSON.parse(e.data); } catch (_) { return; }
  if (d.hello) {
    const l = $('live');
    l.textContent = d.live ? '● en vivo' : '○ sin datos';
    l.className = 'live' + (d.live ? ' on' : '');
    return;
  }
  if (d.prices && currentState && currentState.prices) {
    for (const [sym, price] of Object.entries(d.prices)) {
      const p = currentState.prices[sym];
      if (p) { p.price = price; p.change = 0; }
    }
    if (!renderQueued) {
      renderQueued = true;
      setTimeout(() => {
        renderQueued = false;
        if (mode === 'human' && currentState.human) {
          let eq = currentState.human.cash;
          for (const [sym, pos] of Object.entries(currentState.human.positions)) {
            const p = currentState.prices[sym];
            if (p) eq += pos.shares * p.price;
          }
          currentState.human.equity = eq;
        }
        renderStats(currentState);
        renderHuman(currentState);
        renderMarket(currentState);
        renderBig(currentState);
      }, 300);
    }
  }
};

let pendingAction = null;
function askKey(fn) {
  pendingAction = fn;
  $('ask-key').value = storedKey();
  $('key-ask').hidden = false;
}
function closeAsk() {
  $('key-ask').hidden = true;
  pendingAction = null;
}
$('ask-ok').onclick = () => {
  const v = $('ask-key').value.trim();
  if (v) localStorage.setItem('finnhubKey', v);
  else localStorage.removeItem('finnhubKey');
  if ($('finnhub-key')) $('finnhub-key').value = v;
  const fn = pendingAction;
  closeAsk();
  if (fn) fn();
};
$('ask-cancel').onclick = closeAsk;

function renderLobby(room) {
  if (!room) return;
  $('mp-menu').hidden = true;
  $('lobby-screen').hidden = false;
  $('lobby-code').textContent = room.code;
  $('lobby-players').innerHTML = room.players.map(p => `<div>${p.name}</div>`).join('');
}
async function showLobby(code) {
  const j = await (await apiFetch('/api/room?code=' + encodeURIComponent(code))).json();
  renderLobby(j.room);
  if (lobbyTimer) clearInterval(lobbyTimer);
  lobbyTimer = setInterval(async () => {
    try {
      const r = await (await apiFetch('/api/room?code=' + encodeURIComponent(code))).json();
      if (r.room) renderLobby(r.room);
    } catch (_) {}
  }, 2000);
}

function doEnter(kind) {
  mode = kind;
  $('intro').classList.add('hidden');
  if (kind === 'human') {
    document.querySelectorAll('.tab').forEach(t => {
      if (t.dataset.tab !== 'market') t.style.display = 'none';
    });
    $('auto').style.display = 'none';
  } else {
    $('auto').style.display = '';
  }
  $('reset').style.display = '';
  post('/api/auto', { auto: kind === 'ai' });
}
$('enter-mp').onclick = () => {
  $('intro').classList.add('hidden');
  $('mp-menu').hidden = false;
};
$('mp-back').onclick = () => {
  if (lobbyTimer) { clearInterval(lobbyTimer); lobbyTimer = null; }
  $('mp-menu').hidden = true;
  $('lobby-screen').hidden = true;
  $('intro').classList.remove('hidden');
};
async function createRoom() {
  const name = $('mp-name').value.trim() || 'Invitado';
  const j = await (await apiFetch('/api/room/create', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, key: storedKey() }),
  })).json();
  roomCode = j.room.code;
  sessionStorage.setItem('roomCode', roomCode);
  sessionStorage.setItem('mpName', name);
  $('mp-code').value = j.room.code;
  $('mp-info').textContent = 'Sala creada. Comparte el código con tus amigos.';
  showLobby(j.room.code);
  await refresh();
};
$('mp-join').onclick = async () => {
  const name = $('mp-name').value.trim() || 'Invitado';
  const code = $('mp-code').value.trim().toUpperCase();
  const r = await apiFetch('/api/room/join', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, code }),
  });
  const j = await r.json();
  if (j.ok) {
    roomCode = j.room.code;
    sessionStorage.setItem('roomCode', roomCode);
    sessionStorage.setItem('mpName', name);
    if (j.room.key) {
      localStorage.setItem('finnhubKey', j.room.key);
      if ($('finnhub-key')) $('finnhub-key').value = j.room.key;
    }
  }
  $('mp-info').textContent = j.ok ? `Unido a ${j.room.code} · plata compartida` : (j.error || 'no se pudo unir');
  if (j.ok) showLobby(j.room.code);
  await refresh();
};

$('lobby-start').onclick = () => {
  if (lobbyTimer) { clearInterval(lobbyTimer); lobbyTimer = null; }
  $('lobby-screen').hidden = true;
  doEnter('human');
};
$('lobby-exit').onclick = () => {
  if (lobbyTimer) { clearInterval(lobbyTimer); lobbyTimer = null; }
  roomCode = '';
  sessionStorage.removeItem('roomCode');
  $('lobby-screen').hidden = true;
  $('intro').classList.remove('hidden');
};
$('mp-create').onclick = () => storedKey() ? createRoom() : askKey(createRoom);
$('enter-ai').onclick = () => storedKey() ? doEnter('ai') : askKey(() => doEnter('ai'));
$('enter-human').onclick = () => storedKey() ? doEnter('human') : askKey(() => doEnter('human'));
$('buy').onclick = () => humanTrade('BUY');
$('sell').onclick = () => humanTrade('SELL');

const keyField = $('finnhub-key');
if (keyField) {
  keyField.value = storedKey();
  keyField.addEventListener('change', () => {
    const v = keyField.value.trim();
    if (v) localStorage.setItem('finnhubKey', v);
    else localStorage.removeItem('finnhubKey');
    toast('clave guardada', v ? 'se usa solo en este navegador' : 'se usa la clave del servidor', 'HUMAN');
  });
}

loadModels();
$('reason-sym').textContent = 'razón para ' + reasonSymbol;
document.addEventListener('keydown', e => {
  if (e.key === 'F11' && window.pywebview && window.pywebview.api) {
    e.preventDefault();
    window.pywebview.api.toggle_fullscreen();
  }
});

refresh();
setInterval(refresh, 15000);

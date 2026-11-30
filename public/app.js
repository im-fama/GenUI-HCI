/* =====================================================================
   GreenBus – Adaptive INSTRUCTION styles driven by facial emotion + eye gaze
   ---------------------------------------------------------------------
   Each task has two phases:
   1. INSTRUCT  The task is explained in one of 5 generated instruction styles
                (summary, step-by-step, worked example, visual/graph, walkthrough).
                Sensing -> policy -> switch style on the SAME screen:
                  negative emotion 2.5s  -> switch style
                  neutral 10s            -> switch style (system decides)
                  happy                  -> suggest keeping
                  gaze mostly off text   -> switch style
                User keeps a style, or style 5/5 becomes final -> "Start task".
   2. TASK      User books the ticket on a fixed booking UI (so only the
                instruction style varies). Result is checked for correctness.
   ===================================================================== */

const MODEL_URL = 'https://cdn.jsdelivr.net/npm/@vladmandic/face-api/model/';
const NEUTRAL_LIMIT = 10;     // seconds of neutral before the system acts
const NEGATIVE_LIMIT = 2.5;   // seconds of negative affect before switching
const GAZE_WINDOW = 8;        // seconds of gaze samples to judge attention
const GAZE_MIN_ON = 0.3;      // < 30% of gaze on the instructions -> switch
const MAX_STYLES = 5;

/* ---------------- fixed booking UI design ---------------- */
const THEME = { bg:'#f4f7f2', surface:'#ffffff', text:'#1d2a1f', muted:'#6b7a6d', accent:'#73d700', ink:'#0f2d00', border:'#dfe7da' };

const pick = a => a[Math.floor(Math.random() * a.length)];
const shuffle = a => { a = [...a]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

/* ---------------- Booking domain ---------------- */
const CITIES = ['Lahore', 'Islamabad', 'Karachi', 'Multan', 'Peshawar', 'Faisalabad'];
const STEPS = [
  { id: 'search', title: 'Where are you going?', sub: 'Pick your route and travel date.',
    fields: [
      { key: 'from', label: 'From', type: 'select', options: ['', ...CITIES] },
      { key: 'to', label: 'To', type: 'select', options: ['', ...CITIES] },
      { key: 'date', label: 'Travel date', type: 'date' },
      { key: 'pax', label: 'Passengers', type: 'select', options: ['1', '2', '3', '4'] },
    ] },
  { id: 'trip', title: 'Choose your departure', sub: 'Available buses for your route.',
    fields: [{ key: 'trip', label: 'Departure', type: 'trip' }] },
  { id: 'seat', title: 'Pick a seat', sub: 'Grey seats are already taken. A and D are window seats.',
    fields: [{ key: 'seat', label: 'Seat', type: 'seat' }] },
  { id: 'passenger', title: 'Passenger details', sub: 'Your ticket is sent to this email.',
    fields: [
      { key: 'name', label: 'Full name', type: 'text', placeholder: 'e.g. Ali Khan' },
      { key: 'email', label: 'Email', type: 'email', placeholder: 'you@example.com' },
      { key: 'phone', label: 'Phone', type: 'tel', placeholder: '03xx xxxxxxx' },
    ] },
  { id: 'payment', title: 'Payment', sub: 'Last step – confirm and pay.',
    fields: [
      { key: 'method', label: 'Payment method', type: 'select', options: ['', 'Card', 'JazzCash', 'EasyPaisa', 'Cash at terminal'] },
      { key: 'card', label: 'Card / account number', type: 'text', placeholder: '1234 5678 9012 3456' },
    ] },
  { id: 'done', title: 'Done', sub: '', fields: [] },
];
const TRIPS = [
  { id: 'T1', dep: '07:30', arr: '12:10', mins: 280, price: 2450 },
  { id: 'T2', dep: '10:15', arr: '15:20', mins: 305, price: 1990 },
  { id: 'T3', dep: '14:00', arr: '18:45', mins: 285, price: 2200 },
  { id: 'T4', dep: '22:30', arr: '03:30', mins: 300, price: 2100 },
];
const dur = m => `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
const TAKEN = new Set(['1A', '2C', '3B', '4D', '5A', '5B', '7C', '8A', '9D', '2A', '3D']);
const dateIn = d => new Date(Date.now() + d * 864e5).toISOString().slice(0, 10);
const prettyDate = s => new Date(s + 'T00:00').toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });

/* ---------------- Study tasks ---------------- */
const TASKS = [
  { title: 'Task 1', from: 'Lahore', to: 'Islamabad', date: dateIn(1), pax: '1', tripRule: 'fastest', seatRule: 'window', pay: 'Card' },
  { title: 'Task 2', from: 'Karachi', to: 'Multan', date: dateIn(3), pax: '2', tripRule: 'cheapest', seatRule: 'aisle', pay: 'JazzCash' },
];
const goalTrip = t => t.tripRule === 'fastest'
  ? TRIPS.reduce((a, b) => (b.mins < a.mins ? b : a))
  : TRIPS.reduce((a, b) => (b.price < a.price ? b : a));
const seatOk = (rule, s) => !!s && (rule === 'window' ? /[AD]$/.test(s) : /[BC]$/.test(s));
const seatText = r => r === 'window' ? 'a window seat (column A or D)' : 'an aisle seat (column B or C)';

/* ---------------- Instruction styles (the generative space) ---------------- */
const STYLES = ['summary', 'steps', 'example', 'visual', 'walkthrough'];
const STYLE_NAME = {
  summary: '📝 Quick summary', steps: '🔢 Step-by-step', example: '🧾 Worked example',
  visual: '📊 Visual flow & graph', walkthrough: '▶️ Animated walkthrough',
};

/* ---------------- Global state ---------------- */
const S = {
  phase: 'instruct', task: 0, step: 0,
  values: {},
  order: [], shown: 1, idx: 0,          // style order for this task, how many generated, which one is visible
  locked: false, lockReason: null, suggestKeep: false, slide: 0,
  emotion: 'neutral', scores: {}, simulated: null,
  neutralSec: 0, negativeSec: 0, happySec: 0,
  gazeOn: false, gazeSamples: [], gazeZones: {},
  instrStart: 0, taskStart: 0, stepStart: 0, reopen: 0, switches: 0,
  log: [], results: [],
};
const $ = s => document.querySelector(s);
const app = $('#app');
const T = () => TASKS[S.task];
const cur = () => S.specs[S.idx];
const style = () => cur()?.name;

function applyTheme() {
  const r = document.documentElement.style;
  r.setProperty('--bg', THEME.bg); r.setProperty('--surface', THEME.surface); r.setProperty('--text', THEME.text);
  r.setProperty('--muted', THEME.muted); r.setProperty('--accent', THEME.accent); r.setProperty('--accent-ink', THEME.ink);
  r.setProperty('--border', THEME.border); r.setProperty('--fs', 1); r.setProperty('--gap', '16px'); r.setProperty('--radius', '12px');
}

/* =====================================================================
   PHASE 1 – INSTRUCTION RENDERERS
   ===================================================================== */
function instrSummary(t) {
  const g = goalTrip(t);
  return `<p class="lead">Book <b>${t.pax} ticket${t.pax > 1 ? 's' : ''}</b> from <b>${t.from}</b> to <b>${t.to}</b> on
    <b>${prettyDate(t.date)}</b>. Take the <b>${t.tripRule}</b> bus, choose <b>${seatText(t.seatRule)}</b>,
    fill in your details and pay with <b>${t.pay}</b>.</p>
    <div class="chips">
      <span class="chip">📍 ${t.from} → ${t.to}</span><span class="chip">📅 ${prettyDate(t.date)}</span>
      <span class="chip">👤 ${t.pax} passenger${t.pax > 1 ? 's' : ''}</span><span class="chip">🚌 ${t.tripRule} bus</span>
      <span class="chip">💺 ${t.seatRule} seat</span><span class="chip">💳 ${t.pay}</span>
    </div>
    <p class="muted small">Tip: the ${t.tripRule} bus is the one with the ${t.tripRule === 'fastest' ? 'shortest travel time' : 'lowest price'} – compare them on the trip screen.</p>`;
}
function instrSteps(t) {
  const items = [
    ['Search', `Set <b>From = ${t.from}</b>, <b>To = ${t.to}</b>, date <b>${prettyDate(t.date)}</b>, passengers <b>${t.pax}</b>. Press <b>Continue</b>.`],
    ['Trip', `Compare the buses and pick the <b>${t.tripRule}</b> one (${t.tripRule === 'fastest' ? 'shortest duration' : 'lowest price'}). Press <b>Continue</b>.`],
    ['Seat', `Pick ${seatText(t.seatRule)}. Grey seats are taken. Press <b>Continue</b>.`],
    ['Passenger', 'Type your <b>name</b>, <b>email</b> and <b>phone</b>. Press <b>Continue</b>.'],
    ['Payment', `Choose <b>${t.pay}</b>, type any number, then press <b>Pay</b>.`],
  ];
  return `<ol class="steps-list">${items.map(([h, b], i) =>
    `<li><span class="num">${i + 1}</span><div><b>${h} screen</b><br>${b}</div></li>`).join('')}</ol>`;
}
function miniSeat(t) {
  const ex = t.seatRule === 'window' ? '6A' : '6B';
  let h = '<div class="mini-bus">';
  for (let r = 4; r <= 7; r++) ['A', 'B', '', 'C', 'D'].forEach(c => {
    if (!c) { h += '<span></span>'; return; }
    const id = r + c; h += `<i class="${TAKEN.has(id) ? 'tk' : ''} ${id === ex ? 'ok' : ''}">${id}</i>`;
  });
  return h + '</div>';
}
function instrExample(t) {
  const g = goalTrip(t);
  return `<p>Here is what a <b>correct booking</b> looks like. Copy these choices:</p>
  <div class="ex-grid">
    <div class="ex"><div class="ex-h">1 · Search</div>
      <div class="mock-field"><small>From</small>${t.from}</div><div class="mock-field"><small>To</small>${t.to}</div>
      <div class="mock-field"><small>Date</small>${t.date}</div><div class="mock-field"><small>Passengers</small>${t.pax}</div></div>
    <div class="ex"><div class="ex-h">2 · Trip</div>
      ${TRIPS.map(x => `<div class="mock-trip ${x.id === g.id ? 'ok' : ''}">${x.dep} · ${dur(x.mins)} · Rs ${x.price}${x.id === g.id ? ' ✔' : ''}</div>`).join('')}
      <small class="muted">✔ = ${t.tripRule}</small></div>
    <div class="ex"><div class="ex-h">3 · Seat</div>${miniSeat(t)}<small class="muted">green = good ${t.seatRule} seat</small></div>
    <div class="ex"><div class="ex-h">4 · Passenger</div>
      <div class="mock-field"><small>Name</small>Ali Khan</div><div class="mock-field"><small>Email</small>ali@mail.com</div>
      <div class="mock-field"><small>Phone</small>0300 1234567</div></div>
    <div class="ex"><div class="ex-h">5 · Payment</div>
      <div class="mock-field"><small>Method</small>${t.pay}</div><div class="mock-field"><small>Number</small>1234 5678</div>
      <div class="mock-btn">Pay Rs ${g.price * t.pax}</div></div>
  </div>`;
}
function instrVisual(t) {
  const g = goalTrip(t), key = t.tripRule === 'fastest' ? 'mins' : 'price';
  const max = Math.max(...TRIPS.map(x => x[key]));
  const nodes = [['🔍', 'Search', `${t.from}→${t.to}`], ['🚌', 'Trip', t.tripRule], ['💺', 'Seat', t.seatRule], ['👤', 'Details', 'you'], ['💳', 'Pay', t.pay]];
  const flow = `<svg viewBox="0 0 760 120" class="flow" role="img" aria-label="Booking flow">
    <defs><marker id="ar" markerWidth="10" markerHeight="10" refX="8" refY="5" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="${THEME.muted}"/></marker></defs>
    ${nodes.map(([ic, h, v], i) => {
      const x = 10 + i * 152;
      return `<rect x="${x}" y="15" width="128" height="90" rx="14" fill="${THEME.surface}" stroke="${THEME.accent}" stroke-width="2"/>
        <text x="${x + 64}" y="45" text-anchor="middle" font-size="22">${ic}</text>
        <text x="${x + 64}" y="72" text-anchor="middle" font-size="15" font-weight="700" fill="${THEME.text}">${i + 1}. ${h}</text>
        <text x="${x + 64}" y="93" text-anchor="middle" font-size="13" fill="${THEME.muted}">${v}</text>
        ${i < 4 ? `<line x1="${x + 130}" y1="60" x2="${x + 150}" y2="60" stroke="${THEME.muted}" stroke-width="2" marker-end="url(#ar)"/>` : ''}`;
    }).join('')}</svg>`;
  const bars = TRIPS.map((x, i) => {
    const w = Math.round(x[key] / max * 420), ok = x.id === g.id;
    return `<text x="0" y="${28 + i * 34}" font-size="14" fill="${THEME.text}">${x.dep}</text>
      <rect x="60" y="${14 + i * 34}" width="${w}" height="20" rx="4" fill="${ok ? THEME.accent : '#cfd8cb'}"/>
      <text x="${68 + w}" y="${29 + i * 34}" font-size="13" fill="${THEME.text}" font-weight="${ok ? 700 : 400}">${key === 'mins' ? dur(x.mins) : 'Rs ' + x.price}${ok ? '  ← pick this' : ''}</text>`;
  }).join('');
  return `<p>The booking has <b>5 screens</b>:</p>${flow}
    <p style="margin-top:18px">Which bus? Compare <b>${key === 'mins' ? 'travel time' : 'price'}</b> – ${t.tripRule === 'fastest' ? 'shortest' : 'lowest'} bar wins:</p>
    <svg viewBox="0 0 640 150" class="chart">${bars}</svg>
    <p class="muted small">Then pick ${seatText(t.seatRule)} for ${t.pax} passenger${t.pax > 1 ? 's' : ''} on ${prettyDate(t.date)}.</p>`;
}
function slides(t) {
  const g = goalTrip(t);
  return [
    ['🔍', 'Search', `Choose <b>${t.from}</b> → <b>${t.to}</b>, date <b>${prettyDate(t.date)}</b>, <b>${t.pax}</b> passenger${t.pax > 1 ? 's' : ''}.`],
    ['🚌', 'Pick the bus', `Find the <b>${t.tripRule}</b> bus. Hint: it leaves at <b>${g.dep}</b>.`],
    ['💺', 'Pick a seat', `Click ${seatText(t.seatRule)} that isn't grey.`],
    ['👤', 'Your details', 'Fill in your name, email and phone.'],
    ['💳', 'Pay', `Select <b>${t.pay}</b>, type any number and press <b>Pay</b>. Done!`],
  ];
}
function instrWalk(t) {
  const sl = slides(t), i = S.slide % sl.length, [ic, h, b] = sl[i];
  return `<div class="walk">
    <div class="walk-ic">${ic}</div><div class="walk-step">Step ${i + 1} of ${sl.length}</div>
    <h3>${h}</h3><p>${b}</p>
    <div class="walk-dots">${sl.map((_, j) => `<i class="${j === i ? 'on' : ''}"></i>`).join('')}</div>
    <div class="walk-nav"><button class="dbtn" data-w="-1">◀</button><button class="dbtn" data-w="1">▶</button></div>
    <div class="walk-bar"><div id="walkFill"></div></div></div>`;
}
const RENDER_STYLE = { summary: instrSummary, steps: instrSteps, example: instrExample, visual: instrVisual, walkthrough: instrWalk };

/* =====================================================================
   GENERATIVE UI – render a Claude-generated JSON spec
   ===================================================================== */
const PALETTES = {
  fresh:   THEME,
  calm:    { bg:'#eef4fb', surface:'#ffffff', text:'#15243a', muted:'#5e7290', accent:'#3d8bfd', ink:'#ffffff', border:'#d6e2f2' },
  warm:    { bg:'#fff6ee', surface:'#ffffff', text:'#3b2416', muted:'#8a6a55', accent:'#ff7a1a', ink:'#2a1200', border:'#f1dccb' },
  dark:    { bg:'#111614', surface:'#1b2320', text:'#e8f1ea', muted:'#93a597', accent:'#73d700', ink:'#0f2d00', border:'#2c3832' },
  contrast:{ bg:'#ffffff', surface:'#ffffff', text:'#000000', muted:'#222222', accent:'#ffd400', ink:'#000000', border:'#000000' },
  playful: { bg:'#fdf2ff', surface:'#ffffff', text:'#2d1640', muted:'#7a5a8c', accent:'#c03cff', ink:'#ffffff', border:'#ecd5f7' },
};
const FONT = { normal: 1, large: 1.15, xlarge: 1.3 };
const GAP = { compact: 10, comfy: 16, airy: 26 };
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const md = s => esc(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');   // allow **bold** only

function applyPalette(name, theme) {
  const p = PALETTES[name] || THEME, r = document.documentElement.style;
  r.setProperty('--bg', p.bg); r.setProperty('--surface', p.surface); r.setProperty('--text', p.text);
  r.setProperty('--muted', p.muted); r.setProperty('--accent', p.accent); r.setProperty('--accent-ink', p.ink); r.setProperty('--border', p.border);
  r.setProperty('--fs', FONT[theme?.fontScale] || 1); r.setProperty('--gap', (GAP[theme?.density] || 16) + 'px');
}
function comp(c, t) {
  const items = c.items || [], title = c.title ? `<h3 class="c-title">${md(c.title)}</h3>` : '';
  switch (c.type) {
    case 'heading': return `<h2 class="c-heading">${md(c.title || c.body)}</h2>`;
    case 'text': return `${title}<p class="c-text">${md(c.body)}</p>`;
    case 'callout': return `<div class="c-callout ${c.tone}">${title}<p>${md(c.body)}</p></div>`;
    case 'tip': return `<div class="c-tip">💡 ${md(c.body || c.title)}</div>`;
    case 'chips': return `${title}<div class="chips">${items.map(i => `<span class="chip">${md(i.label)}${i.detail ? ': ' + md(i.detail) : ''}</span>`).join('')}</div>`;
    case 'steps': return `${title}<ol class="steps-list">${items.map((i, n) => `<li><span class="num">${n + 1}</span><div><b>${md(i.label)}</b><br>${md(i.detail)}</div></li>`).join('')}</ol>`;
    case 'checklist': return `${title}<ul class="c-check">${items.map(i => `<li><label><input type="checkbox"> ${md(i.label)}</label>${i.detail ? `<small>${md(i.detail)}</small>` : ''}</li>`).join('')}</ul>`;
    case 'flow': return `${title}<div class="c-flow">${items.map((i, n) => `<div class="node"><b>${md(i.label)}</b><small>${md(i.detail)}</small></div>${n < items.length - 1 ? '<span class="arrow">→</span>' : ''}`).join('')}</div>`;
    case 'example': return `<div class="c-example">${title}${items.map(i => `<div class="mock-field"><small>${md(i.label)}</small>${md(i.detail)}</div>`).join('')}</div>`;
    case 'faq': return `${title}${items.map(i => `<details class="c-faq"><summary>${md(i.label)}</summary><p>${md(i.detail)}</p></details>`).join('')}`;
    case 'trip_chart': return `${title}${tripChart(t, /price/i.test(c.body) ? 'price' : 'mins')}`;
    case 'seat_hint': return `${title}<div style="max-width:220px">${miniSeat(t)}</div><small class="muted">${md(c.body)}</small>`;
    default: return '';
  }
}
function tripChart(t, key) {
  const g = goalTrip(t), max = Math.max(...TRIPS.map(x => x[key]));
  const bars = TRIPS.map((x, i) => {
    const w = Math.round(x[key] / max * 380), ok = x.id === g.id;
    return `<text x="0" y="${28 + i * 34}" font-size="14" fill="currentColor">${x.dep}</text>
      <rect x="60" y="${14 + i * 34}" width="${w}" height="20" rx="4" fill="${ok ? 'var(--accent)' : '#c9d1c6'}"/>
      <text x="${68 + w}" y="${29 + i * 34}" font-size="13" fill="currentColor" font-weight="${ok ? 700 : 400}">${key === 'mins' ? dur(x.mins) : 'Rs ' + x.price}${ok ? ' ← pick' : ''}</text>`;
  }).join('');
  return `<svg viewBox="0 0 620 150" class="chart">${bars}</svg>`;
}
function renderSpec(spec, t) {
  const layout = spec.theme?.layout || 'single';
  return `<div class="gen gen-${layout}">${spec.components.map(c =>
    `<section class="gen-c ${['heading'].includes(c.type) ? 'full' : ''}">${comp(c, t)}</section>`).join('')}</div>`;
}
function renderEntry(e) {
  if (!e) return '';
  if (e.source === 'ai') return renderSpec(e.spec, T());
  return `<div class="card instr">${RENDER_STYLE[e.key](T())}</div>`;
}

/* context sent to Claude: task + real data + live user signals + history of rejected designs */
function buildContext(trigger) {
  const t = T(), sc = Object.fromEntries(Object.entries(S.scores).map(([k, v]) => [k, +v.toFixed(2)]));
  const s = S.gazeSamples, gazePct = s.length ? Math.round(s.filter(Boolean).length / s.length * 100) : null;
  return {
    task: { from: t.from, to: t.to, date: prettyDate(t.date), dateISO: t.date, passengers: +t.pax,
      busRule: `take the ${t.tripRule} bus (${t.tripRule === 'fastest' ? 'shortest duration' : 'lowest price'})`,
      seatRule: seatText(t.seatRule), payment: t.pay },
    appData: {
      screens: ['1 Search (From, To, Travel date, Passengers)', '2 Trip (list of buses with times, duration, price)', '3 Seat (seat map, grey = taken, columns A-D)', '4 Passenger (name, email, phone)', '5 Payment (method, number, Pay button)'],
      buses: TRIPS.map(x => ({ departs: x.dep, arrives: x.arr, duration: dur(x.mins), pricePerPerson: x.price })),
    },
    userSignals: {
      trigger,
      currentEmotion: S.emotion, emotionClass: affectClass(S.emotion), emotionScores: sc,
      gazeOnInstructionsPercent: S.gazeOn ? gazePct : 'eye tracking off',
      secondsOnPreviousDesign: cur() ? +((performance.now() - (cur().shownAt || 0)) / 1000).toFixed(1) : 0,
    },
    previousDesigns: S.specs.map(e => ({
      name: e.name, palette: e.spec?.theme?.palette, layout: e.spec?.theme?.layout,
      components: e.spec ? e.spec.components.map(c => c.type) : [e.key], replacedBecause: e.outcome || null,
      emotionsWhileShown: e.emotions || {},
    })),
    designNumber: S.specs.length + 1, maxDesigns: MAX_STYLES,
  };
}
async function generateEntry(trigger) {
  try {
    if (!S.aiAvailable) throw new Error('AI offline');
    const r = await fetch('/api/generate-ui', { method: 'POST', signal: AbortSignal.timeout(25000), headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(buildContext(trigger)) });
    const j = await r.json();
    if (!r.ok || !j.spec?.components?.length) throw new Error(j.error || 'bad spec');
    logEvent('ui_generated', { source: 'ai', style: j.spec.styleName, ms: j.ms, rationale: j.spec.rationale, palette: j.spec.theme.palette });
    return { source: 'ai', name: j.spec.styleName, spec: j.spec, rationale: j.spec.rationale };
  } catch (err) {
    // fallback: next unused offline template
    const used = new Set(S.specs.map(e => e.key)), key = S.templOrder.find(k => !used.has(k)) || pick(STYLES);
    logEvent('ui_generated', { source: 'template', style: STYLE_NAME[key], error: err.message });
    if (S.aiAvailable) toast('⚠️ AI generation failed – using a template (' + err.message + ')');
    return { source: 'template', key, name: STYLE_NAME[key], spec: null, rationale: '' };
  }
}
async function addGenerated(trigger, cls = null) {
  S.generating = true; S.genReason = trigger; render(false);
  // use the design pre-generated in the background if it was made for this same signal
  const pre = S.pre; S.pre = null;
  const e = (pre && cls && pre.cls === cls) ? await pre.p : await generateEntry(trigger);
  e.shownAt = performance.now(); e.emotions = {};
  S.specs.push(e); S.idx = S.specs.length - 1; S.shown = S.specs.length;
  S.generating = false; resetTimers();
  if (S.shown >= MAX_STYLES) {
    S.locked = true; S.lockReason = 'limit';
    logEvent('style_limit_reached', { style: style() });
    toast(`🔒 Design ${MAX_STYLES} of ${MAX_STYLES} (${style()}) is final – read it, then start the task`);
  }
  render();
}

function renderInstruct() {
  const st = style(), t = T();
  const bar = S.locked
    ? `<div class="design-bar locked"><span>🔒 Final instruction style: <b>${st}</b> –
        ${S.lockReason === 'user' ? 'you chose it' : `style ${MAX_STYLES} of ${MAX_STYLES} reached`}. Read it, then start the task.</span></div>`
    : `<div class="design-bar">
        <span>Instruction style <b>${S.idx + 1}</b> of ${MAX_STYLES}: <b>${st}</b></span>
        <span class="dgroup">
          <button class="dbtn" data-d="prev" ${S.idx === 0 ? 'disabled' : ''}>◀ Previous</button>
          <button class="dbtn" data-d="next">${S.idx < S.shown - 1 ? 'Next ▶' : '🔄 Try another style'}</button>
          <button class="dbtn keep ${S.suggestKeep ? 'glow' : ''}" data-d="keep">👍 This style helps – keep it</button>
        </span>
        <div class="dtimer"><span id="designTimer"></span><div class="dtrack"><div id="designTimerFill"></div></div></div>
      </div>`;
  return `<div class="task-banner"><b>${t.title} of ${TASKS.length}</b> · First, learn how to do the task</div>${bar}
    ${S.generating ? `<div class="card instr gen-loading" data-zone="instr"><div class="spinner"></div>
        <b>🤖 AI is generating a new interface for you…</b><br><span class="muted small">${esc(S.genReason || '')}</span></div>`
      : `${cur()?.rationale ? `<div class="rationale">🤖 <b>Why this design:</b> ${esc(cur().rationale)}</div>` : ''}
         <div class="instr-wrap" data-zone="instr">${renderEntry(cur())}</div>`}
    <div class="cta-row">${S.locked
      ? `<span></span><button class="btn-primary big" data-act="starttask" data-zone="cta">Start ${t.title} →</button>`
      : `<span class="muted small">Keep a style that helps you. After ${MAX_STYLES} styles, the last one is used.</span>`}</div>`;
}

/* =====================================================================
   PHASE 2 – BOOKING (fixed UI)
   ===================================================================== */
function widget(f) {
  const v = S.values[f.key] ?? '';
  if (f.type === 'select')
    return `<select data-key="${f.key}">${f.options.map(o => `<option value="${o}" ${v === o ? 'selected' : ''}>${o || '— choose —'}</option>`).join('')}</select>`;
  if (f.type === 'trip')
    return TRIPS.map(t => `<button class="tile trip ${v === t.id ? 'sel' : ''}" data-set="trip" data-val="${t.id}">
        <div><div class="big">${t.dep} → ${t.arr}</div><div class="small">${dur(t.mins)} · direct</div></div>
        <div class="price">Rs ${t.price * +(S.values.pax || 1)}</div></button>`).join('');
  if (f.type === 'seat') {
    let h = '<div class="bus">';
    for (let row = 1; row <= 10; row++) ['A', 'B', '', 'C', 'D'].forEach(c => {
      if (!c) { h += '<span></span>'; return; }
      const id = row + c, taken = TAKEN.has(id);
      h += `<button class="seat ${taken ? 'taken' : ''} ${v === id ? 'sel' : ''}" ${taken ? 'disabled' : ''} data-set="seat" data-val="${id}">${id}</button>`;
    });
    return h + '</div>';
  }
  return `<input type="${f.type}" data-key="${f.key}" value="${v}" placeholder="${f.placeholder || ''}">`;
}
function price() { const t = TRIPS.find(t => t.id === S.values.trip); return t ? t.price * +(S.values.pax || 1) : 0; }
function renderBooking() {
  const step = STEPS[S.step];
  if (step.id === 'done') return renderDone();
  const f = step.fields;
  const fields = f.map(x => `<div class="field" data-zone="field"><label>${x.label}</label>${widget(x)}</div>`).join('');
  const label = S.step === STEPS.length - 2 ? `Pay Rs ${price()}` : 'Continue';
  return `<div class="task-banner row"><span><b>${T().title}</b> · following <i>${style()}</i></span>
      <button class="dbtn light" data-act="reopen">📖 ${S.showInstr ? 'Hide' : 'Show'} instructions</button></div>
    ${S.showInstr ? `<div class="card instr drawer">${renderEntry(cur())}</div>` : ''}
    <h2 class="step-title">${step.title}</h2><p class="step-sub">${step.sub}</p>
    <div class="card">${f.length >= 4 ? `<div class="grid-2">${fields}</div>` : fields}
      <div class="cta-row" data-zone="cta">${S.step > 0 ? '<button class="btn-ghost" data-act="back">Back</button>' : '<span></span>'}
        <button class="btn-primary" data-act="next" data-zone="cta">${label}</button></div></div>`;
}
function renderDone() {
  const t = T(), v = S.values, g = goalTrip(t);
  const checks = [
    ['Route', v.from === t.from && v.to === t.to, `${v.from} → ${v.to}`],
    ['Date', v.date === t.date, v.date],
    ['Passengers', v.pax === t.pax, v.pax],
    [`${t.tripRule} bus`, v.trip === g.id, (TRIPS.find(x => x.id === v.trip) || {}).dep],
    [`${t.seatRule} seat`, seatOk(t.seatRule, v.seat), v.seat],
    ['Payment', v.method === t.pay, v.method],
  ];
  const score = checks.filter(c => c[1]).length;
  const secs = +((performance.now() - S.taskStart) / 1000).toFixed(1);
  const instrSecs = +((S.taskStart - S.instrStart) / 1000).toFixed(1);
  if (!S.resultLogged) {
    S.resultLogged = true;
    const r = { task: S.task + 1, style: style(), styleChosenBy: S.lockReason, stylesSeen: S.shown, switches: S.switches,
      instructionSeconds: instrSecs, taskSeconds: secs, correct: score, of: checks.length, instructionReopens: S.reopen,
      styleOrder: S.specs.map(s => s.name + '(' + s.source + ')').join(' > ') };
    S.results.push(r); logEvent('task_complete', r);
  }
  const more = S.task < TASKS.length - 1;
  return `<h2 class="step-title">${t.title} complete 🎉</h2>
    <p class="step-sub">Instructions: <b>${style()}</b> (${S.lockReason === 'user' ? 'chosen by you' : 'style 5 of 5'}) · read for ${instrSecs}s · task took ${secs}s</p>
    <div class="ticket"><div class="score">${score} / ${checks.length} correct</div><dl>
      ${checks.map(([n, ok, val]) => `<dt>${ok ? '✅' : '❌'} ${n}</dt><dd>${val || '—'}</dd>`).join('')}
    </dl></div>
    <div class="cta-row"><span></span>${more
      ? `<button class="btn-primary big" data-act="nexttask">Continue to ${TASKS[S.task + 1].title} →</button>`
      : '<b>✅ All tasks done – thank you! Export the log from the panel.</b>'}</div>`;
}

/* =====================================================================
   RENDER + EVENTS
   ===================================================================== */
function render(animate = true) {
  if (S.phase === 'instruct' && cur()?.spec) applyPalette(cur().spec.theme.palette, cur().spec.theme); else applyTheme();
  const labels = ['instructions', ...STEPS.slice(0, -1).map(s => s.id)];
  const curStep = S.phase === 'instruct' ? 0 : S.step + 1;
  $('#progress').innerHTML = labels.map((l, i) => `<li class="${i === curStep ? 'on' : ''}">${i === 0 ? '📖' : i + '.'} ${l}</li>`).join('');
  $('#genomeView').textContent = `AI: ${S.aiAvailable ? 'on' : 'offline (templates)'}\nphase: ${S.phase}\ndesign: ${style() || '…'}\nsource: ${cur()?.source || '-'}\nseen: ${S.shown}/${MAX_STYLES}\nlocked: ${S.locked ? S.lockReason : 'no'}${cur()?.spec ? '\ntheme: ' + JSON.stringify(cur().spec.theme) : ''}`;
  app.innerHTML = S.phase === 'instruct' ? renderInstruct() : renderBooking();
  wire();
  if (animate) { app.classList.remove('morph'); void app.offsetWidth; app.classList.add('morph'); }
}
function wire() {
  app.querySelectorAll('[data-key]').forEach(el => {
    el.addEventListener('input', () => { S.values[el.dataset.key] = el.value; });
    el.addEventListener('change', () => { S.values[el.dataset.key] = el.value; if (el.dataset.key === 'pax') render(false); });
  });
  app.querySelectorAll('[data-set]').forEach(el => el.addEventListener('click', () => { S.values[el.dataset.set] = el.dataset.val; render(false); }));
  app.querySelectorAll('[data-act]').forEach(el => el.addEventListener('click', () => act(el.dataset.act)));
  app.querySelectorAll('[data-d]').forEach(el => el.addEventListener('click', () => styleAction(el.dataset.d)));
  app.querySelectorAll('[data-w]').forEach(el => el.addEventListener('click', () => { S.slide = (S.slide + 5 + +el.dataset.w) % 5; S.slideT = 0; render(false); }));
}
function styleAction(d) {
  if (d === 'keep') {
    S.locked = true; S.lockReason = 'user'; S.suggestKeep = false;
    logEvent('style_kept', { style: style(), stylesSeen: S.shown });
    toast(`👍 ${style()} kept – press "Start ${T().title}" when ready`); render(false);
  } else if (d === 'prev') { S.idx--; logEvent('style_prev', { style: style() }); resetTimers(); render(); }
  else if (d === 'next') {
    if (S.idx < S.shown - 1) { S.idx++; logEvent('style_next', { style: style() }); resetTimers(); render(); }
    else switchStyle('You asked for another style', 'user');
  }
}
function validate(step) {
  if (step.id === 'search' && S.values.from && S.values.from === S.values.to) return 'From and To must be different.';
  const missing = step.fields.filter(f => !S.values[f.key]);
  return missing.length ? `Please fill: ${missing.map(f => f.label).join(', ')}` : null;
}
function act(a) {
  const step = STEPS[S.step];
  if (a === 'starttask') {
    S.phase = 'booking'; S.taskStart = performance.now(); S.showInstr = false;
    logEvent('instructions_done', { style: style(), seconds: +((S.taskStart - S.instrStart) / 1000).toFixed(1) });
    goStep(0);
  } else if (a === 'next') {
    const err = validate(step); if (err) { toast(err); logEvent('validation_error', { step: step.id, err }); return; }
    logEvent('step_complete', { step: step.id, seconds: +((performance.now() - S.stepStart) / 1000).toFixed(1) });
    goStep(S.step + 1);
  } else if (a === 'back') goStep(S.step - 1);
  else if (a === 'reopen') { S.showInstr = !S.showInstr; if (S.showInstr) { S.reopen++; logEvent('instructions_reopened', { step: step.id }); } render(false); }
  else if (a === 'nexttask') startTask(S.task + 1);
}
function goStep(n) {
  S.step = Math.max(0, Math.min(STEPS.length - 1, n)); S.stepStart = performance.now();
  logEvent('step_enter', { step: STEPS[S.step].id });
  render();
}

/* =====================================================================
   ADAPTATION POLICY (instruction phase only)
   ===================================================================== */
function resetTimers() { S.pre = null; resetTimers2(); }
function resetTimers2() { S.neutralSec = 0; S.negativeSec = 0; S.happySec = 0; S.suggestKeep = false; S.gazeSamples = []; S.slide = 0; S.slideT = 0; }
function switchStyle(reason, by = 'system', cls = null) {
  if (S.locked || S.generating || S.shown >= MAX_STYLES) return;
  const last = S.specs[S.specs.length - 1]; if (last) last.outcome = reason;
  S.switches++;
  logEvent('style_switch', { reason, by, from: style(), n: S.shown + 1 });
  toast(`🤖 ${reason} → generating a new interface…`);
  addGenerated(reason, cls);
}

const NEGATIVE = ['angry', 'sad', 'disgusted', 'fearful'];
const POSITIVE = ['happy', 'surprised'];
const affectClass = e => NEGATIVE.includes(e) ? 'negative' : POSITIVE.includes(e) ? 'positive' : 'neutral';

const TICK = 0.25;
setInterval(() => {
  if (!S.running || S.phase !== 'instruct') return;
  // walkthrough slides auto-advance every 4s
  if (cur()?.key === 'walkthrough') {
    S.slideT = (S.slideT || 0) + TICK;
    const f = $('#walkFill'); if (f) f.style.width = Math.min(100, S.slideT / 4 * 100) + '%';
    if (S.slideT >= 4) { S.slideT = 0; S.slide = (S.slide + 1) % 5; render(false); }
  }
  if (S.generating || !cur()) return;
  cur().emotions[S.emotion] = +((cur().emotions[S.emotion] || 0) + TICK).toFixed(2);   // emotion time per design (sent to Claude)
  if (S.locked) { $('#neutralTimer').textContent = 'locked'; return; }

  const cls = affectClass(S.emotion);
  if (cls === 'neutral') { S.neutralSec += TICK; S.negativeSec = 0; S.happySec = 0; }
  else if (cls === 'negative') { S.negativeSec += TICK; S.neutralSec = 0; S.happySec = 0; }
  else { S.happySec += TICK; S.neutralSec = 0; S.negativeSec = 0; }

  // PRE-GENERATE in the background before the timer ends, so the switch feels instant
  const negMsg = `You look "${S.emotion}" – trying a different explanation`, neuMsg = '10s neutral – trying another explanation style';
  if (S.shown < MAX_STYLES) {
    if (cls === 'negative' && S.negativeSec >= 0.5 && S.pre?.cls !== 'negative') S.pre = { cls: 'negative', p: generateEntry(negMsg) };
    else if (cls === 'neutral' && S.neutralSec >= NEUTRAL_LIMIT - 6 && !S.pre) S.pre = { cls: 'neutral', p: generateEntry(neuMsg) };
  }
  if (S.negativeSec >= NEGATIVE_LIMIT) return switchStyle(negMsg, 'system', 'negative');
  if (S.neutralSec >= NEUTRAL_LIMIT) return switchStyle(neuMsg, 'system', 'neutral');
  if (S.happySec >= 2 && !S.suggestKeep) {
    S.suggestKeep = true; logEvent('happy_with_style', { style: style() });
    toast('😊 This style seems to work for you – press "Keep it"'); render(false);
  }
  // gaze rule: eyes mostly away from the instructions
  if (S.gazeOn && S.gazeSamples.length >= GAZE_WINDOW * 25) {
    const on = S.gazeSamples.filter(Boolean).length / S.gazeSamples.length;
    S.gazeSamples = [];
    logEvent('gaze_attention', { style: style(), onInstructions: +on.toFixed(2) });
    if (on < GAZE_MIN_ON) return switchStyle(`Your eyes were on the instructions only ${Math.round(on * 100)}% of the time`);
  }

  $('#neutralTimer').textContent = S.neutralSec.toFixed(1) + 's / ' + NEUTRAL_LIMIT + 's';
  updateTimer(cls);
}, TICK * 1000);

function updateTimer(cls) {
  const txt = $('#designTimer'), fill = $('#designTimerFill');
  if (!txt || !fill) return;
  let frac, label;
  if (cls === 'negative') { frac = S.negativeSec / NEGATIVE_LIMIT; label = `😠 You look unhappy – new style in ${(NEGATIVE_LIMIT - S.negativeSec).toFixed(1)}s`; fill.className = 'neg'; }
  else if (cls === 'positive') { frac = 0; label = '😊 Paused – you seem to like this style'; fill.className = 'pos'; }
  else { frac = S.neutralSec / NEUTRAL_LIMIT; label = `⏱ Next style in ${Math.ceil(NEUTRAL_LIMIT - S.neutralSec)}s (neutral expression)`; fill.className = ''; }
  txt.textContent = label; fill.style.width = Math.min(100, frac * 100) + '%';
  if (S.gazeOn) {
    const s = S.gazeSamples, on = s.length ? Math.round(s.filter(Boolean).length / s.length * 100) : 0;
    $('#gazeCta').textContent = `${on}% on text`;
  }
}

/* =====================================================================
   SENSING – face expression + eye gaze
   ===================================================================== */
async function startCamera() {
  $('#introStatus').textContent = 'Loading face models…';
  const stream = await navigator.mediaDevices.getUserMedia({ video: { width: 640, height: 480 } });
  const v = $('#cam'); v.srcObject = stream; await v.play();
  await faceapi.nets.tinyFaceDetector.loadFromUri(MODEL_URL);
  await faceapi.nets.faceExpressionNet.loadFromUri(MODEL_URL);
  const opts = new faceapi.TinyFaceDetectorOptions({ inputSize: 224, scoreThreshold: 0.5 });
  const loop = async () => {
    if (!S.simulated) {
      const r = await faceapi.detectSingleFace(v, opts).withFaceExpressions().catch(() => null);
      if (r) setEmotion(r.expressions); else $('#emoLabel').textContent = 'no face';
    }
    setTimeout(loop, 250);
  };
  loop();
}
function setEmotion(expr) {
  for (const [k, p] of Object.entries(expr)) S.scores[k] = (S.scores[k] ?? p) * 0.6 + p * 0.4;   // smoothing
  const [top] = Object.entries(S.scores).sort((a, b) => b[1] - a[1]);
  const prev = S.emotion; S.emotion = top[0];
  if (prev !== S.emotion) logEvent('emotion', { emotion: S.emotion, p: +top[1].toFixed(2), phase: S.phase, style: style() });
  $('#emoLabel').textContent = `${S.emotion} (${affectClass(S.emotion)})`;
  $('#emoBars').innerHTML = Object.entries(S.scores).map(([k, p]) =>
    `<div class="bar"><span>${k}</span><div style="width:${Math.round(p * 150)}px"></div></div>`).join('');
}

async function startGaze() {
  if (typeof webgazer === 'undefined') { toast('WebGazer failed to load – gaze disabled'); return; }
  if (S.gazeStarted) return calibrate();
  S.gazeStarted = true;
  toast('Starting eye tracker… (allow camera if asked)');
  webgazer.params.showVideoPreview = false;
  await webgazer.setRegression('ridge').setGazeListener(d => {
    if (!d) return;
    const zone = document.elementFromPoint(d.x, d.y)?.closest('[data-zone]')?.dataset.zone || 'other';
    S.gazeZones[zone] = (S.gazeZones[zone] || 0) + 1;
    if (S.phase === 'instruct' && !S.calibrating) S.gazeSamples.push(zone === 'instr');
  }).saveDataAcrossSessions(false).begin();
  webgazer.showVideoPreview(false).showPredictionPoints(true).showFaceOverlay(false).showFaceFeedbackBox(false);
  S.gazeOn = true;
  await calibrate();
}
/* Smooth-pursuit calibration: the user follows a moving dot with their eyes */
function calibrate() {
  S.calibrating = true;
  return new Promise(res => {
    const c = $('#calib'); c.classList.remove('hidden');
    const W = innerWidth, H = innerHeight, m = 60;
    const P = [[.5, .5], [0, 0], [.5, 0], [1, 0], [1, .5], [.5, .5], [0, .5], [0, 1], [.5, 1], [1, 1], [0, 0], [1, 1], [.5, .5]]
      .map(([x, y]) => [m + x * (W - 2 * m), m + y * (H - 2 * m)]);
    const d = document.createElement('div'); d.className = 'calib-dot moving'; c.appendChild(d);
    const SEG = 1400, HOLD = 500;
    let seg = 0, t0 = null, count = 3;
    const msg = c.querySelector('.calib-msg');
    msg.innerHTML = 'Keep your head still and <b>follow the dot with your eyes</b>. Starting in 3…';
    const cd = setInterval(() => {
      if (--count > 0) { msg.innerHTML = `Follow the dot with your eyes. Starting in ${count}…`; return; }
      clearInterval(cd); msg.innerHTML = 'Follow the dot 👀 <span id="calibLeft"></span>'; requestAnimationFrame(frame);
    }, 1000);
    d.style.left = P[0][0] + 'px'; d.style.top = P[0][1] + 'px';
    function frame(now) {
      if (t0 === null) t0 = now;
      const el = now - t0, [ax, ay] = P[seg], [bx, by] = P[seg + 1];
      const k = Math.min(1, Math.max(0, (el - HOLD) / SEG));
      const e = k < .5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
      const x = ax + (bx - ax) * e, y = ay + (by - ay) * e;
      d.style.left = x + 'px'; d.style.top = y + 'px';
      if (el > 250) try { webgazer.recordScreenPosition(x, y, 'click'); } catch (_) {}
      $('#calibLeft') && ($('#calibLeft').textContent = `(${Math.round(seg / (P.length - 1) * 100)}%)`);
      if (el >= HOLD + SEG) { seg++; t0 = now; }
      if (seg < P.length - 1) requestAnimationFrame(frame);
      else {
        d.remove(); c.classList.add('hidden'); S.calibrating = false; resetTimers();
        logEvent('gaze_calibrated'); toast('✅ Eye tracking calibrated – red dot shows where you look'); res();
      }
    }
  });
}

/* =====================================================================
   LOGGING (for the study report)
   ===================================================================== */
function logEvent(type, data = {}) {
  const e = { task: S.task + 1, t: +((performance.now() - (S.instrStart || 0)) / 1000).toFixed(2), type, ...data };
  S.log.push(e);
  const line = document.createElement('div');
  line.textContent = `T${e.task} ${e.t}s ${type} ${data.reason || data.emotion || data.style || data.step || ''}`;
  $('#log').prepend(line);
}
function download(name, text, mime) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: mime })); a.download = name; a.click();
}
const csv = rows => rows.map(r => r.map(x => `"${String(x ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
$('#exportLog').onclick = () => download('session-log.json', JSON.stringify({ results: S.results, log: S.log, gazeZones: S.gazeZones }, null, 2), 'application/json');
$('#exportCsv').onclick = () => {
  // summary per task (one row each) – easiest for analysis
  const cols = ['task', 'style', 'styleChosenBy', 'stylesSeen', 'switches', 'instructionSeconds', 'taskSeconds', 'correct', 'of', 'instructionReopens', 'styleOrder'];
  download('results.csv', csv([cols, ...S.results.map(r => cols.map(c => r[c]))]), 'text/csv');
  const lc = ['task', 't', 'type', 'step', 'style', 'emotion', 'reason', 'by', 'from', 'to', 'seconds'];
  download('events.csv', csv([lc, ...S.log.map(e => lc.map(c => e[c]))]), 'text/csv');
};

/* ---------------- UI helpers & boot ---------------- */
let toastT;
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), 3500); }

document.querySelectorAll('[data-sim]').forEach(b => b.onclick = () => {
  const e = b.dataset.sim;
  if (e === 'off') { S.simulated = null; toast('Using camera emotion'); return; }
  S.simulated = e; const ex = { neutral: 0, happy: 0, sad: 0, angry: 0, fearful: 0, disgusted: 0, surprised: 0 }; ex[e] = 1;
  S.scores = {}; setEmotion(ex);
});
$('#calibBtn').onclick = () => startGaze().catch(e => toast('Eye tracker error: ' + e.message));
$('#panelToggle').onclick = () => $('#panelBody').classList.toggle('hidden');

fetch('/api/health').then(r => r.json()).then(j => { S.aiAvailable = !!j.ai; }).catch(() => { S.aiAvailable = false; });
function begin() {
  $('#intro').classList.add('hidden');
  S.running = true;
  logEvent('session_start');
  startTask(0);
}
function startTask(n) {
  S.task = n; S.phase = 'instruct';
  S.templOrder = shuffle(STYLES);       // offline fallback order (counterbalanced)
  S.specs = []; S.shown = 0; S.idx = 0; S.switches = 0; S.reopen = 0;
  S.locked = false; S.lockReason = null; S.resultLogged = false;
  S.values = { pax: '1', date: '' };     // user must fill everything themselves
  S.instrStart = performance.now(); resetTimers();
  logEvent('task_start');
  addGenerated('first design for this task (no signals yet)');
}
$('#startCam').onclick = async () => {
  try {
    await startCamera();
    begin();
    if ($('#useGaze').checked) startGaze().catch(e => { console.error(e); toast('Eye tracker error: ' + e.message); });
  } catch (err) {
    console.error(err);
    $('#introStatus').textContent = 'Camera/model error: ' + err.message + ' – run via a local server (see README) or use simulate.';
  }
};
$('#startSim').onclick = () => { S.simulated = 'neutral'; setEmotion({ neutral: 1 }); begin(); };

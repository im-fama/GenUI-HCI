// Automated SYSTEM TEST of the deployed GenUI pipeline (not participant data).
// For each run: simulated emotion/gaze signals -> real call to the deployed /api/generate-ui
// (Gemini) -> design shown -> next trigger ... until "kept" or design 5 -> scripted booking
// -> scored with the same rules as the app. Writes tests/system_test_results.csv
//
// Usage: node tests/system-test.mjs [baseUrl]
import fs from 'node:fs';

const BASE = process.argv[2] || 'https://gen-ui-hci.vercel.app';
const MAX = 5;

// ---- same data/rules as public/app.js ----
const TRIPS = [
  { id: 'T1', dep: '07:30', arr: '12:10', mins: 280, price: 2450 },
  { id: 'T2', dep: '10:15', arr: '15:20', mins: 305, price: 1990 },
  { id: 'T3', dep: '14:00', arr: '18:45', mins: 285, price: 2200 },
  { id: 'T4', dep: '22:30', arr: '03:30', mins: 300, price: 2100 },
];
const dur = m => `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
const dateIn = d => new Date(Date.now() + d * 864e5).toISOString().slice(0, 10);
const TASKS = [
  { from: 'Lahore', to: 'Islamabad', date: dateIn(1), pax: '1', tripRule: 'fastest', seatRule: 'window', pay: 'Card' },
  { from: 'Karachi', to: 'Multan', date: dateIn(3), pax: '2', tripRule: 'cheapest', seatRule: 'aisle', pay: 'JazzCash' },
];
const goalTrip = t => t.tripRule === 'fastest' ? TRIPS.reduce((a, b) => b.mins < a.mins ? b : a) : TRIPS.reduce((a, b) => b.price < a.price ? b : a);
const seatOk = (r, s) => !!s && (r === 'window' ? /[AD]$/.test(s) : /[BC]$/.test(s));
const seatText = r => r === 'window' ? 'a window seat (column A or D)' : 'an aisle seat (column B or C)';

// ---- 5 scripted scenarios: signal sequence that triggers each regeneration ----
// each trigger = what the adaptation policy would fire on; 'keep' = user keeps the current design
const SCENARIOS = [
  { name: 'Neutral user, keeps design 2', task: 0, emotions: ['neutral', 'happy'], triggers: ['10s neutral – trying another explanation style', 'keep'],
    booking: { seat: '6A', tripPick: 'goal', method: 'Card' } },
  { name: 'Frustrated user, keeps design 3', task: 0, emotions: ['angry', 'sad', 'happy'], triggers: ['You look "angry" – trying a different explanation', 'You look "sad" – trying a different explanation', 'keep'],
    booking: { seat: '6D', tripPick: 'goal', method: 'Card' } },
  { name: 'Disengaged user, reaches 5-design limit', task: 0, emotions: ['neutral', 'neutral', 'neutral', 'neutral', 'neutral'],
    triggers: ['10s neutral – trying another explanation style', 'Your eyes were on the instructions only 22% of the time', '10s neutral – trying another explanation style', 'You asked for another style'],
    booking: { seat: '6B', tripPick: 'goal', method: 'Card' } },   // wrong seat type on purpose
  { name: 'Happy user, keeps design 1', task: 1, emotions: ['happy'], triggers: ['keep'],
    booking: { seat: '6B', tripPick: 'goal', method: 'JazzCash' } },
  { name: 'Low-attention user, keeps design 3', task: 1, emotions: ['neutral', 'disgusted', 'happy'],
    triggers: ['Your eyes were on the instructions only 18% of the time', 'You look "disgusted" – trying a different explanation', 'keep'],
    booking: { seat: '6C', tripPick: 'T3', method: 'JazzCash' } },  // wrong bus on purpose
];

function ctx(t, trigger, emotion, prev, n) {
  const cls = ['angry', 'sad', 'disgusted', 'fearful'].includes(emotion) ? 'negative' : ['happy', 'surprised'].includes(emotion) ? 'positive' : 'neutral';
  return {
    task: { from: t.from, to: t.to, date: t.date, dateISO: t.date, passengers: +t.pax,
      busRule: `take the ${t.tripRule} bus (${t.tripRule === 'fastest' ? 'shortest duration' : 'lowest price'})`, seatRule: seatText(t.seatRule), payment: t.pay },
    appData: {
      screens: ['1 Search', '2 Trip', '3 Seat (A-D, grey = taken)', '4 Passenger', '5 Payment'],
      buses: TRIPS.map(x => ({ departs: x.dep, arrives: x.arr, duration: dur(x.mins), pricePerPerson: x.price })),
    },
    userSignals: { trigger, currentEmotion: emotion, emotionClass: cls, emotionScores: { [emotion]: 0.82 },
      gazeOnInstructionsPercent: /eyes/.test(trigger) ? +trigger.match(/(\d+)%/)[1] : 55, secondsOnPreviousDesign: n ? 10 : 0 },
    previousDesigns: prev, designNumber: n + 1, maxDesigns: MAX,
  };
}
async function gen(c) {
  const t0 = Date.now();
  const r = await fetch(`${BASE}/api/generate-ui`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(c) });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error || r.status);
  return { spec: j.spec, ms: Date.now() - t0 };
}

const rows = [];
for (const [i, sc] of SCENARIOS.entries()) {
  const t = TASKS[sc.task], prev = [], names = [], times = [];
  let trigger = 'first design for this task (no signals yet)', lockReason = 'limit', last;
  console.log(`\nRun ${i + 1}: ${sc.name}`);
  for (let n = 0; n < MAX; n++) {
    const emotion = sc.emotions[Math.min(n, sc.emotions.length - 1)];
    const { spec, ms } = await gen(ctx(t, trigger, emotion, prev, n));
    last = spec; names.push(spec.styleName); times.push(ms);
    console.log(`  design ${n + 1}: "${spec.styleName}" palette=${spec.theme.palette} layout=${spec.theme.layout} (${ms} ms)\n    rationale: ${spec.rationale}`);
    const next = sc.triggers[n];
    if (!next || n === MAX - 1) { lockReason = 'limit'; break; }
    if (next === 'keep') { lockReason = 'user'; break; }
    prev.push({ name: spec.styleName, palette: spec.theme.palette, layout: spec.theme.layout, components: spec.components.map(c => c.type), replacedBecause: next, emotionsWhileShown: { [emotion]: 10 } });
    trigger = next;
  }
  // scripted booking, scored with the app's rules
  const g = goalTrip(t), b = sc.booking;
  const v = { from: t.from, to: t.to, date: t.date, pax: t.pax, trip: b.tripPick === 'goal' ? g.id : b.tripPick, seat: b.seat, method: b.method };
  const checks = [v.from === t.from && v.to === t.to, v.date === t.date, v.pax === t.pax, v.trip === g.id, seatOk(t.seatRule, v.seat), v.method === t.pay];
  rows.push({
    data_source: 'AUTOMATED SYSTEM TEST (simulated emotions, scripted booking, real AI generation)',
    run: i + 1, scenario: sc.name, task: sc.task + 1, simulatedEmotions: sc.emotions.join('>'),
    designsGenerated: names.length, finalDesign: last.styleName, styleChosenBy: lockReason,
    finalPalette: last.theme.palette, finalLayout: last.theme.layout, finalComponents: last.components.map(c => c.type).join('|'),
    avgGenerationMs: Math.round(times.reduce((a, b) => a + b, 0) / times.length), maxGenerationMs: Math.max(...times),
    correct: checks.filter(Boolean).length, of: checks.length, designOrder: names.join(' > '), finalRationale: last.rationale,
  });
}
const cols = Object.keys(rows[0]);
const csv = [cols, ...rows.map(r => cols.map(c => r[c]))].map(r => r.map(x => `"${String(x).replace(/"/g, '""')}"`).join(',')).join('\n');
fs.writeFileSync(new URL('./system_test_results.csv', import.meta.url), csv);
console.log('\nWrote tests/system_test_results.csv');

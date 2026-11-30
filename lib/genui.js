// Shared GenUI logic – used by server.js (local) and api/*.js (Vercel)
const PROVIDER = (process.env.PROVIDER || (process.env.GEMINI_API_KEY ? 'gemini' : 'ollama')).toLowerCase();
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-3.8-flash';
const OLLAMA_MODEL = process.env.OLLAMA_MODEL || 'llama3.2';
const OLLAMA_URL = process.env.OLLAMA_URL || 'http://localhost:11434';

/* ---------- UI spec schema: the vocabulary the LLM composes screens from ---------- */
const COMPONENT_TYPES = ['heading', 'text', 'callout', 'chips', 'steps', 'checklist', 'flow', 'trip_chart', 'seat_hint', 'example', 'faq', 'tip'];
const PALETTES = ['fresh', 'calm', 'warm', 'dark', 'contrast', 'playful'];
const SPEC_SCHEMA = {
  type: 'object',
  required: ['styleName', 'rationale', 'theme', 'components'],
  properties: {
    styleName: { type: 'string' },
    rationale: { type: 'string' },
    theme: {
      type: 'object', required: ['palette', 'fontScale', 'density', 'layout'],
      properties: {
        palette: { type: 'string', enum: PALETTES },
        fontScale: { type: 'string', enum: ['normal', 'large', 'xlarge'] },
        density: { type: 'string', enum: ['compact', 'comfy', 'airy'] },
        layout: { type: 'string', enum: ['single', 'two-column', 'cards'] },
      },
    },
    components: {
      type: 'array',
      items: {
        type: 'object', required: ['type', 'title', 'body', 'tone', 'items'],
        properties: {
          type: { type: 'string', enum: COMPONENT_TYPES },
          title: { type: 'string' }, body: { type: 'string' },
          tone: { type: 'string', enum: ['neutral', 'info', 'success', 'warning'] },
          items: { type: 'array', items: { type: 'object', required: ['label', 'detail'],
            properties: { label: { type: 'string' }, detail: { type: 'string' } } } },
        },
      },
    },
  },
};

const SYSTEM = `You are the generative-UI engine of an HCI research prototype for a bus-ticket booking app.
Before the user does a booking task, you design the INSTRUCTION SCREEN that teaches them how to do it.
You receive the task, the real app data, and live signals about the user: facial emotion (webcam model),
eye-gaze attention on the instructions, and which earlier designs were replaced and why.

Return ONLY a JSON object: {styleName, rationale, theme:{palette,fontScale,density,layout}, components:[{type,title,body,tone,items:[{label,detail}]}]}
Allowed component types and how they use fields:
- heading (title) · text (title?, body) · callout (title, body, tone) · tip (body)
- chips (items[].label = key fact, detail optional) · steps (items[].label = step name, detail = what to do)
- checklist (items[].label) · flow (items[].label = node, detail = short value) · faq (items[].label = question, detail = answer)
- example (title, items[].label = field name, detail = value to enter)
- trip_chart (body = "duration" or "price": app draws the REAL bus chart) · seat_hint (body = caption: app draws the seat map)
Unused fields = "" or []. palette: ${PALETTES.join('|')}. fontScale: normal|large|xlarge. density: compact|comfy|airy. layout: single|two-column|cards.

Rules:
- Every fact must match the task and data (cities, date, passengers, bus rule, seat rule, payment). Never invent buses or prices.
- Make it clearly DIFFERENT from previous designs (structure, components, palette) – they did not work.
- Adapt to signals:
  * negative emotion (angry/sad/disgusted/fearful) → frustrated/confused: simplify, fewer words, calm palette, larger text, reassuring tip, visuals over text.
  * long neutral → disengaged: more engaging and scannable (visuals, chips, warm/playful palette, short steps).
  * low gaze on instructions → put key facts first, big and visual, cut paragraphs.
  * happy → keep qualities they liked.
- 3 to 7 components, body under 40 words, plain English.
- rationale = one sentence explaining how the design responds to the signals.`;

const userPrompt = ctx => 'Generate the next instruction interface.\n\nCONTEXT (JSON):\n' + JSON.stringify(ctx, null, 2);

// try models in order: if one is busy (503), rate-limited (429) or retired (404), use the next
// fast models first; the last model that worked is tried first next time ("sticky")
let GEMINI_MODELS = [...new Set([process.env.GEMINI_MODEL, 'gemini-flash-lite-latest', 'gemini-flash-latest', 'gemini-3.1-flash-lite', 'gemini-3.8-flash', 'gemini-3.5-flash'].filter(Boolean))];
const MODEL_TIMEOUT_MS = 12000;
async function viaGemini(ctx) {
  let lastErr;
  for (const model of GEMINI_MODELS) {
    try {
      const out = await geminiOnce(ctx, model);
      console.log(`  (model: ${model})`);
      GEMINI_MODELS = [model, ...GEMINI_MODELS.filter(m => m !== model)];   // sticky
      return out;
    } catch (e) { lastErr = e; console.log(`  ${model} failed: ${e.message.slice(0, 90)} → trying next`); }
  }
  throw lastErr;
}
async function geminiOnce(ctx, model) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
  const r = await fetch(url, {
    method: 'POST', signal: AbortSignal.timeout(MODEL_TIMEOUT_MS),
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: SYSTEM }] },
      contents: [{ role: 'user', parts: [{ text: userPrompt(ctx) }] }],
      generationConfig: { responseMimeType: 'application/json', responseSchema: SPEC_SCHEMA, temperature: 0.9 },
    }),
  });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error?.message || `Gemini HTTP ${r.status}`);
  return j.candidates?.[0]?.content?.parts?.map(p => p.text).join('') || '';
}
async function viaOllama(ctx) {
  const r = await fetch(`${OLLAMA_URL}/api/chat`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: OLLAMA_MODEL, stream: false, format: SPEC_SCHEMA, options: { temperature: 0.9 },
      messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: userPrompt(ctx) }],
    }),
  });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error || `Ollama HTTP ${r.status}`);
  return j.message?.content || '';
}

/* free models are less strict → clean up whatever comes back */
function sanitize(raw) {
  const s = JSON.parse(raw.replace(/^```(json)?|```$/g, '').trim());
  const pick = (v, list, d) => (list.includes(v) ? v : d);
  const th = s.theme || {};
  return {
    styleName: String(s.styleName || 'Generated design'),
    rationale: String(s.rationale || ''),
    theme: {
      palette: pick(th.palette, PALETTES, 'fresh'),
      fontScale: pick(th.fontScale, ['normal', 'large', 'xlarge'], 'normal'),
      density: pick(th.density, ['compact', 'comfy', 'airy'], 'comfy'),
      layout: pick(th.layout, ['single', 'two-column', 'cards'], 'single'),
    },
    components: (Array.isArray(s.components) ? s.components : [])
      .filter(c => c && COMPONENT_TYPES.includes(c.type)).slice(0, 8)
      .map(c => ({
        type: c.type, title: String(c.title || ''), body: String(c.body || ''),
        tone: pick(c.tone, ['neutral', 'info', 'success', 'warning'], 'neutral'),
        items: (Array.isArray(c.items) ? c.items : []).map(i => ({ label: String(i?.label ?? i ?? ''), detail: String(i?.detail ?? '') })),
      })),
  };
}
async function generateUI(ctx) {
  const raw = PROVIDER === 'gemini' ? await viaGemini(ctx) : await viaOllama(ctx);
  const spec = sanitize(raw);
  if (!spec.components.length) throw new Error('model returned no usable components');
  return spec;
}
async function aiAvailable() {
  if (PROVIDER === 'gemini') return !!process.env.GEMINI_API_KEY;
  try { return (await fetch(`${OLLAMA_URL}/api/tags`)).ok; } catch { return false; }
}

export { generateUI, aiAvailable, PROVIDER, GEMINI_MODELS };

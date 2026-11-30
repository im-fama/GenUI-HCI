// GreenBus GenUI server – 100% free LLM providers, no npm packages needed.
// - serves the static app (index.html, app.js, style.css)
// - POST /api/generate-ui : an LLM GENERATES a new instruction interface (JSON UI spec)
//   from the user's emotion, gaze and history.
//
// Providers (choose with env PROVIDER):
//   gemini (default) – Google Gemini free tier. Free key: https://aistudio.google.com/apikey
//                      env GEMINI_API_KEY, optional GEMINI_MODEL (default gemini-2.5-flash)
//   ollama           – local model on your laptop, fully offline. https://ollama.com
//                      optional OLLAMA_MODEL (default llama3.2), OLLAMA_URL
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 8000;
import { generateUI, aiAvailable, PROVIDER, GEMINI_MODELS } from './lib/genui.js';
const OLLAMA_MODEL = process.env.OLLAMA_MODEL || 'llama3.2';

/* ---------- tiny HTTP server ---------- */
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.md': 'text/plain' };

http.createServer(async (req, res) => {
  try {
    if (req.method === 'POST' && req.url === '/api/generate-ui') {
      let body = '';
      for await (const chunk of req) body += chunk;
      const t0 = Date.now();
      const spec = await generateUI(JSON.parse(body));
      console.log(`generated "${spec.styleName}" in ${Date.now() - t0} ms`);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ spec, ms: Date.now() - t0 }));
    }
    if (req.url === '/api/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ai: await aiAvailable(), provider: PROVIDER }));
    }
    const rel = decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, '') || 'index.html';
    const file = path.join(here, rel);
    if (!file.startsWith(here) || rel.startsWith('node_modules') || rel === 'dev-server.js') { res.writeHead(403); return res.end(); }
    const data = await fs.readFile(file);
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  } catch (err) {
    console.error(err.message);
    res.writeHead(err.code === 'ENOENT' ? 404 : 500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: err.message }));
  }
}).listen(PORT, async () => {
  console.log(`GreenBus GenUI running → http://localhost:${PORT}`);
  const ok = await aiAvailable();
  console.log(`Provider: ${PROVIDER} (${PROVIDER === 'gemini' ? GEMINI_MODELS[0] : OLLAMA_MODEL}) → ${ok ? 'AI generation ON' : 'not available – app will use offline template styles'}`);
});

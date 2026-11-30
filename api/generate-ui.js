// Vercel serverless function: POST /api/generate-ui
import { generateUI } from '../lib/genui.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  try {
    const ctx = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
    const t0 = Date.now();
    const spec = await generateUI(ctx);
    res.status(200).json({ spec, ms: Date.now() - t0 });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

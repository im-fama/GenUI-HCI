// Vercel serverless function: GET /api/health
import { aiAvailable, PROVIDER } from '../lib/genui.js';

export default async function handler(req, res) {
  res.status(200).json({ ai: await aiAvailable(), provider: PROVIDER });
}

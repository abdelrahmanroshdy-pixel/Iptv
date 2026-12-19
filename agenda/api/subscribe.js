// GET  /api/subscribe            -> { key } the public VAPID key the phone needs
// POST /api/subscribe {sub}      -> save a push subscription
import { sql } from './_db.js';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'GET') return res.json({ key: process.env.VAPID_PUBLIC_KEY || '' });
  if (req.method !== 'POST') return res.status(405).json({ error: 'method' });
  const sub = req.body && req.body.sub;
  if (!sub || typeof sub.endpoint !== 'string' || !/^https?:\/\//.test(sub.endpoint) || !sub.keys) {
    return res.status(400).json({ error: 'subscription' });
  }
  try {
    await sql`insert into push_subs (endpoint, sub) values (${sub.endpoint}, ${JSON.stringify(sub)}::jsonb)
              on conflict (endpoint) do update set sub = excluded.sub`;
    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
}

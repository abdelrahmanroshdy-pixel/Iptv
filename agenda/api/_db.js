// Small shared helpers for the API functions. Files starting with "_" are not endpoints.
import { neon } from '@neondatabase/serverless';
import webpush from 'web-push';

export const sql = neon(process.env.DATABASE_URL);

export const PEOPLE = ['يوسف', 'محمد', 'إبراهيم']; // short names, same as in app.js

// "2500" -> "٢٬٥٠٠ ج"
const nf = new Intl.NumberFormat('ar-EG', { maximumFractionDigits: 0 });
export const num = (n) => nf.format(Number(n) || 0);
export const money = (n) => num(n) + ' ج';

// Current day/hour in Cairo, whatever the server time zone or daylight saving is.
export function cairoNow() {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', hour12: false, weekday: 'short',
    }).formatToParts(new Date()).map((x) => [x.type, x.value])
  );
  return { day: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) % 24, weekday: p.weekday };
}

// The cron endpoints need ?key=CRON_SECRET or "Authorization: Bearer CRON_SECRET".
export function authorized(req) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const auth = req.headers.authorization || '';
  return req.query.key === secret || auth === `Bearer ${secret}`;
}

// Send one notification to every saved phone. Dead subscriptions (404/410) are removed.
export async function pushToAll(payload) {
  webpush.setVapidDetails(
    process.env.VAPID_SUBJECT || 'mailto:admin@example.com',
    process.env.VAPID_PUBLIC_KEY,
    process.env.VAPID_PRIVATE_KEY
  );
  const subs = await sql`select endpoint, sub from push_subs`;
  let sent = 0, removed = 0, failed = 0;
  await Promise.all(subs.map(async (row) => {
    try {
      await webpush.sendNotification(row.sub, JSON.stringify(payload), { TTL: 6 * 3600 });
      sent++;
    } catch (err) {
      if (err.statusCode === 404 || err.statusCode === 410) {
        await sql`delete from push_subs where endpoint = ${row.endpoint}`;
        removed++;
      } else {
        failed++;
        console.error('push failed', err.statusCode, err.body || err.message);
      }
    }
  }));
  return { subscribers: subs.length, sent, removed, failed };
}

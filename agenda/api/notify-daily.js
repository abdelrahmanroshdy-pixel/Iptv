// Daily summary push. Called by cron-job.org at 12:00 Africa/Cairo, Saturday–Thursday.
// /api/notify-daily?key=CRON_SECRET          (add &force=1 to skip the day/hour check when testing)
import { sql, money, cairoNow, authorized, pushToAll } from './_db.js';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (!authorized(req)) return res.status(401).json({ error: 'key' });

  const now = cairoNow();
  const force = req.query.force === '1';
  if (!force && (now.weekday === 'Fri' || now.hour !== 12)) {
    return res.json({ skipped: true, reason: 'not 12:00 on a working day in Cairo', cairo: now });
  }
  const day = /^\d{4}-\d{2}-\d{2}$/.test(req.query.day || '') && force ? req.query.day : now.day;
  const monthStart = day.slice(0, 8) + '01';

  const [t] = await sql`
    select
      coalesce(sum(amount) filter (where day = ${day}::date and kind = 'mnt'), 0)::int as d_mnt,
      coalesce(sum(amount) filter (where day = ${day}::date and kind = 'est'), 0)::int as d_est,
      coalesce(sum(amount) filter (where day = ${day}::date and kind = 'exp'), 0)::int as d_exp,
      coalesce(sum(amount) filter (where kind = 'mnt'), 0)::int as m_mnt,
      coalesce(sum(amount) filter (where kind = 'est'), 0)::int as m_est,
      coalesce(sum(amount) filter (where kind = 'exp' and deduct_from = 'mnt'), 0)::int as m_exp_mnt,
      coalesce(sum(amount) filter (where kind = 'exp' and deduct_from = 'est'), 0)::int as m_exp_est
    from entries
    where not deleted and day >= ${monthStart}::date and day < (${monthStart}::date + interval '1 month')`;

  const body =
    `تحصيل صيانة: ${money(t.d_mnt)} · تحصيل مقايسة: ${money(t.d_est)} · مصروف: ${money(t.d_exp)}\n` +
    `الشهر: صيانات ${money(t.m_mnt - t.m_exp_mnt)} · مقايسات ${money(t.m_est - t.m_exp_est)}`;

  const result = await pushToAll({ title: 'ملخص النهارده — الخليل', body, url: `/?day=${day}`, tag: 'daily-' + day });
  res.json({ day, body, ...result });
}

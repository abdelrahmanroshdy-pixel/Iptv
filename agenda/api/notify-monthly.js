// Monthly report push. Called by cron-job.org at 09:00 Africa/Cairo on day 1.
// /api/notify-monthly?key=CRON_SECRET        (add &force=1 to skip the day/hour check when testing)
import { sql, PEOPLE, num, money, cairoNow, authorized, pushToAll } from './_db.js';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (!authorized(req)) return res.status(401).json({ error: 'key' });

  const now = cairoNow();
  const force = req.query.force === '1';
  if (!force && (now.day.slice(8) !== '01' || now.hour !== 9)) {
    return res.json({ skipped: true, reason: 'not 09:00 on day 1 in Cairo', cairo: now });
  }

  // The month that just ended (or ?month=YYYY-MM when forcing a test).
  let [y, m] = now.day.split('-').map(Number);
  m -= 1; if (m === 0) { m = 12; y -= 1; }
  let month = `${y}-${String(m).padStart(2, '0')}`;
  if (force && /^\d{4}-\d{2}$/.test(req.query.month || '')) month = req.query.month;
  const from = month + '-01';

  const rows = await sql`
    select person,
      count(distinct day) filter (where kind = 'att')::int as days,
      coalesce(sum(amount) filter (where kind in ('mnt', 'est')), 0)::int as collected
    from entries
    where not deleted and day >= ${from}::date and day < (${from}::date + interval '1 month')
    group by person`;
  const [t] = await sql`
    select
      coalesce(sum(amount) filter (where kind = 'mnt'), 0)::int as mnt,
      coalesce(sum(amount) filter (where kind = 'est'), 0)::int as est,
      coalesce(sum(amount) filter (where kind = 'exp'), 0)::int as exp,
      coalesce(sum(amount) filter (where kind = 'exp' and deduct_from = 'mnt'), 0)::int as exp_mnt,
      coalesce(sum(amount) filter (where kind = 'exp' and deduct_from = 'est'), 0)::int as exp_est
    from entries
    where not deleted and day >= ${from}::date and day < (${from}::date + interval '1 month')`;

  const by = Object.fromEntries(rows.map((r) => [r.person, r]));
  const att = PEOPLE.map((p) => `${p} ${num(by[p]?.days || 0)}`).join(' · ');
  const col = PEOPLE.map((p) => `${p} ${money(by[p]?.collected || 0)}`).join(' · ');
  const body =
    `الحضور (أيام): ${att}\n` +
    `التحصيل: ${col}\n` +
    `صافي الصيانات ${money(t.mnt - t.exp_mnt)} · صافي المقايسات ${money(t.est - t.exp_est)} · المصروف ${money(t.exp)}`;

  const monthName = new Intl.DateTimeFormat('ar-EG', { month: 'long', timeZone: 'UTC' }).format(new Date(from + 'T12:00:00Z'));
  const result = await pushToAll({ title: `تقرير شهر ${monthName} — الخليل`, body, url: `/?report=${month}`, tag: 'monthly-' + month });
  res.json({ month, body, ...result });
}

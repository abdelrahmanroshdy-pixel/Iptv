// GET  /api/entries?month=2026-12           -> all rows of that month (deleted ones too)
// GET  /api/entries?summary=year&year=2026  -> money sums per month, computed in SQL
// POST /api/entries { changes: [...] }      -> upsert by id, only when updated_at is newer
import { sql } from './_db.js';

const COLS = `id, to_char(day, 'YYYY-MM-DD') as day, kind, title, amount, person, deduct_from, att_time, deleted,
  to_char(updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as updated_at`;

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  try {
    if (req.method === 'GET') return res.json(await get(req.query));
    if (req.method === 'POST') return res.json(await post(req.body));
    res.status(405).json({ error: 'method' });
  } catch (err) {
    console.error(err);
    res.status(err.status || 500).json({ error: err.message });
  }
}

function bad(msg) { const e = new Error(msg); e.status = 400; return e; }

async function get(q) {
  if (q.summary === 'year') {
    if (!/^\d{4}$/.test(q.year || '')) throw bad('year');
    const from = `${q.year}-01-01`, to = `${Number(q.year) + 1}-01-01`;
    const rows = await sql`
      select to_char(day, 'YYYY-MM') as month,
        coalesce(sum(amount) filter (where kind = 'mnt'), 0)::int as mnt,
        coalesce(sum(amount) filter (where kind = 'est'), 0)::int as est,
        coalesce(sum(amount) filter (where kind = 'exp' and deduct_from = 'mnt'), 0)::int as exp_mnt,
        coalesce(sum(amount) filter (where kind = 'exp' and deduct_from = 'est'), 0)::int as exp_est
      from entries
      where not deleted and kind <> 'att' and day >= ${from}::date and day < ${to}::date
      group by 1 order by 1`;
    return { year: q.year, months: rows };
  }
  if (!/^\d{4}-\d{2}$/.test(q.month || '')) throw bad('month');
  const from = `${q.month}-01`;
  const rows = await sql.query(
    `select ${COLS} from entries where day >= $1::date and day < ($1::date + interval '1 month') order by updated_at`,
    [from]
  );
  return { month: q.month, entries: rows };
}

const KINDS = ['att', 'mnt', 'est', 'exp'];

function clean(c) {
  if (!c || typeof c.id !== 'string' || !c.id || c.id.length > 80) throw bad('id');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(c.day || '')) throw bad('day');
  if (!KINDS.includes(c.kind)) throw bad('kind');
  if (isNaN(Date.parse(c.updated_at))) throw bad('updated_at');
  const amount = c.amount == null ? null : Math.round(Number(c.amount));
  if (amount != null && !Number.isFinite(amount)) throw bad('amount');
  return {
    id: c.id, day: c.day, kind: c.kind,
    title: c.title == null ? null : String(c.title).slice(0, 200),
    amount,
    person: c.person == null ? null : String(c.person).slice(0, 40),
    deduct_from: c.kind === 'exp' && (c.deduct_from === 'mnt' || c.deduct_from === 'est') ? c.deduct_from : null,
    att_time: c.att_time == null ? null : String(c.att_time).slice(0, 5),
    deleted: !!c.deleted,
    updated_at: new Date(c.updated_at).toISOString(),
  };
}

async function post(body) {
  const changes = (body && body.changes) || [];
  if (!Array.isArray(changes) || changes.length > 500) throw bad('changes');
  if (!changes.length) return { ok: true, saved: 0 };
  const rows = changes.map(clean);
  // One round trip: turn the JSON array into rows, upsert, last write wins by updated_at.
  const saved = await sql`
    insert into entries (id, day, kind, title, amount, person, deduct_from, att_time, deleted, updated_at)
    select id, day, kind, title, amount, person, deduct_from, att_time, deleted, updated_at
    from jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) as x(
      id text, day date, kind text, title text, amount int, person text,
      deduct_from text, att_time text, deleted boolean, updated_at timestamptz)
    on conflict (id) do update set
      day = excluded.day, kind = excluded.kind, title = excluded.title, amount = excluded.amount,
      person = excluded.person, deduct_from = excluded.deduct_from, att_time = excluded.att_time,
      deleted = excluded.deleted, updated_at = excluded.updated_at
    where entries.updated_at < excluded.updated_at
    returning id`;
  return { ok: true, saved: saved.length };
}

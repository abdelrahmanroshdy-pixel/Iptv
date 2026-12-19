-- أجندة الخليل — run this once in the Neon SQL editor.

create table if not exists entries (
  id          text primary key,          -- client uuid
  day         date not null,             -- the agenda day
  kind        text not null check (kind in ('att','mnt','est','exp')),
  title       text,                      -- building name, or what the money was spent on
  amount      integer,                   -- whole pounds; null for attendance
  person      text,                      -- who collected / spent / attended
  deduct_from text check (deduct_from in ('mnt','est')),  -- expenses only
  att_time    text,                      -- 'HH:MM' for attendance
  deleted     boolean not null default false,
  updated_at  timestamptz not null default now()
);
create index if not exists entries_day_idx on entries (day);

create table if not exists push_subs (
  endpoint   text primary key,
  sub        jsonb not null,
  created_at timestamptz not null default now()
);

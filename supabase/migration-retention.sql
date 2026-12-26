-- Retention Tracker — subscription availments imported from the Gears
-- "Sales Module Report" export (one row per payment / enrollment line).
--
-- Notes on the source data (see lib/retention.js for the parsing):
--   * The export has NO branch column — branch is chosen at import time
--     (the "Import Manila" / "Import Malabon" buttons).
--   * Member name + service + duration are embedded in the Membership/Class
--     text, e.g. "GYM ACCESS - 1 month -  Member: Waren Dela Cruz".
--   * November dates come through corrupted (the day is stored as the year:
--     2001 = Nov 1 ... 2029 = Nov 29); lib/retention.js decodes them and tags
--     date_flag = 'nov-decoded'. A few truly unreadable rows get 'undecodable'.
--   * Installments arrive as several partial-payment rows for one enrollment;
--     they are stored raw here (is_installment = true) and collapsed to one
--     subscription at compute time.
--
-- Additive migration — safe to run once in the Supabase SQL Editor.

create table if not exists availments (
  id              bigserial primary key,
  branch          text not null check (branch in ('Manila','Malabon')),
  member          text not null,
  member_norm     text not null,
  service         text not null,
  plan_raw        text not null,
  duration_months integer not null default 1,
  is_installment  boolean not null default false,
  amount          numeric not null default 0,
  txn_date        date,
  date_flag       text not null default 'ok',
  dedup_key       text not null unique,
  import_batch    text,
  source          text not null default 'gears-availments',
  created_by      text,
  created_at      timestamptz not null default now()
);

create index if not exists availments_branch_date_idx on availments (branch, txn_date);
create index if not exists availments_member_idx on availments (member_norm);
create index if not exists availments_service_idx on availments (service);

select count(*) as availments_rows from availments;

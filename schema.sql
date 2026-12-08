-- Botkraft Self-Service: einmal im Supabase "SQL Editor" ausfuehren.

create table if not exists bk_bots (
  id           text primary key,
  owner_email  text not null,
  status       text not null default 'pending',   -- pending, trial, active, paused, deleted
  config       jsonb not null default '{}'::jsonb,
  origins      text[] not null default '{}',
  created_at   timestamptz not null default now(),
  verified_at  timestamptz,
  trial_ends   timestamptz
);
create index if not exists bk_bots_owner on bk_bots (owner_email);

create table if not exists bk_leads (
  id          bigserial primary key,
  bot_id      text not null references bk_bots(id) on delete cascade,
  data        jsonb not null,
  created_at  timestamptz not null default now()
);
create index if not exists bk_leads_bot on bk_leads (bot_id, created_at desc);

-- Zugriff nur fuer den Server (service_role). Niemand sonst darf lesen oder schreiben.
alter table bk_bots  enable row level security;
alter table bk_leads enable row level security;

-- Nur der Server-Schluessel (service_role) bekommt Zugriff
grant all on table bk_bots, bk_leads to service_role;
grant usage, select on sequence bk_leads_id_seq to service_role;
revoke all on table bk_bots, bk_leads from anon, authenticated;

-- Kaufen mit Stripe (Dezember 2026)
alter table bk_bots add column if not exists plan text;
alter table bk_bots add column if not exists stripe_customer text;
alter table bk_bots add column if not exists stripe_subscription text;

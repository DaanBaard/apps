-- Database van To-doThuis (Supabase / Postgres).
-- Alles staat in een eigen schema dat niet via de Supabase-API bereikbaar is:
-- alleen de edge function (index.ts) komt erbij.
-- De pincode staat hier bewust niet in, zet die apart:
--   update todothuis.config set pin_hash = extensions.crypt('<pincode>', extensions.gen_salt('bf', 10));

create schema if not exists todothuis;
revoke all on schema todothuis from public;

create table todothuis.config (
  id boolean primary key default true check (id),
  pin_hash text,
  vapid jsonb -- sleutelpaar voor pushmeldingen, maakt de edge function zelf aan
);
insert into todothuis.config default values;

create table todothuis.people (
  id smallint primary key,
  name text not null unique
);
insert into todothuis.people values (1, 'Daan'), (2, 'Mascha');

create table todothuis.sessions (
  token_hash text primary key,
  person_id smallint references todothuis.people,
  created_at timestamptz not null default now(),
  last_seen timestamptz not null default now()
);

create table todothuis.failed_logins (
  at timestamptz not null default now()
);

create table todothuis.tasks (
  id uuid primary key,
  title text not null check (length(title) between 1 and 300),
  created_by smallint not null references todothuis.people,
  assigned_to smallint references todothuis.people,
  created_at timestamptz not null default now(),
  done_by smallint references todothuis.people,
  done_at timestamptz,
  check ((done_by is null) = (done_at is null))
);

create table todothuis.push_subscriptions (
  endpoint text primary key,
  p256dh text not null,
  auth text not null,
  token_hash text not null references todothuis.sessions on delete cascade
);
create index on todothuis.push_subscriptions (token_hash);

alter table todothuis.config enable row level security;
alter table todothuis.people enable row level security;
alter table todothuis.sessions enable row level security;
alter table todothuis.failed_logins enable row level security;
alter table todothuis.tasks enable row level security;
alter table todothuis.push_subscriptions enable row level security;

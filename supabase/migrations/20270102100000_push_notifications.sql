-- Firebase push notifications (separate from in-app "Farriin Dir").
-- Tokens are only readable/writable by edge functions (service role).
create table if not exists public.push_device_tokens (
  id uuid primary key default gen_random_uuid(),
  token text not null unique,
  platform text not null default 'android' check (platform in ('android','ios','web')),
  user_id uuid references auth.users(id) on delete set null,
  last_seen_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists push_device_tokens_last_seen_idx
  on public.push_device_tokens (last_seen_at desc);

create table if not exists public.push_notification_history (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  message text not null,
  mode text not null check (mode in ('test','all')),
  sent_by uuid references auth.users(id) on delete set null,
  success_count integer not null default 0,
  failure_count integer not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists push_notification_history_created_idx
  on public.push_notification_history (created_at desc);

alter table public.push_device_tokens enable row level security;
alter table public.push_notification_history enable row level security;
-- No anon/authenticated policies: locked down. Edge functions use service role.
revoke all on public.push_device_tokens from anon, authenticated;
revoke all on public.push_notification_history from anon, authenticated;
grant all on public.push_device_tokens to service_role;
grant all on public.push_notification_history to service_role;

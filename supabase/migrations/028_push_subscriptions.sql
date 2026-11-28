-- Web Push for notifications (approved 28 Nov 2026, option "Web Push").
-- One row per browser or installed app that a signed-in user has allowed to receive alerts.
-- The server writes and reads this table with the service role. RLS is on with no policies, so anon and
-- signed-in client keys cannot read it. The unique endpoint is the only index; an index on user_email needs its own approval.

create table if not exists public.push_subscriptions (
  id bigserial primary key,
  user_email text not null,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  user_agent text,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now()
);

alter table public.push_subscriptions enable row level security;

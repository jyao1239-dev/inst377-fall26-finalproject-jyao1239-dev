--SQL Editor for Breathe & Go.
create table if not exists public.saved_plans (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null,
  activity text not null check (activity in ('Walk', 'Run', 'Bike', 'Outdoor time')),
  location_name text not null check (char_length(location_name) between 1 and 120),
  latitude double precision not null check (latitude between -90 and 90),
  longitude double precision not null check (longitude between -180 and 180),
  timezone text not null check (char_length(timezone) between 1 and 64),
  starts_at timestamptz not null,
  weather_snapshot jsonb not null check (jsonb_typeof(weather_snapshot) = 'object'),
  created_at timestamptz not null default now()
);

create index if not exists saved_plans_owner_starts_idx
  on public.saved_plans (owner_id, starts_at);

alter table public.saved_plans enable row level security;
revoke all on table public.saved_plans from public, anon, authenticated;
grant select, insert, delete on table public.saved_plans to service_role;

create table if not exists public.faceit_player_rating_cache (
    steamid64 text primary key check (steamid64 ~ '^[0-9]{17}$'),
    faceit_player_id text,
    faceit_elo integer,
    faceit_level smallint check (faceit_level between 1 and 10),
    profile_fetched_at timestamptz,
    rating numeric(5, 3),
    rating_rounds integer not null default 0,
    match_ids_hash text not null default '',
    rating_computed_at timestamptz
);

create table if not exists public.faceit_match_stats_cache (
    match_id text primary key,
    stats jsonb not null,
    fetched_at timestamptz not null default now()
);

alter table public.faceit_player_rating_cache enable row level security;
alter table public.faceit_match_stats_cache enable row level security;

revoke all on table public.faceit_player_rating_cache from anon, authenticated;
revoke all on table public.faceit_match_stats_cache from anon, authenticated;
grant all on table public.faceit_player_rating_cache to service_role;
grant all on table public.faceit_match_stats_cache to service_role;

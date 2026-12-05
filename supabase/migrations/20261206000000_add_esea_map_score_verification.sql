alter table public.matches
    add column if not exists team_map_score_verified boolean not null default false;

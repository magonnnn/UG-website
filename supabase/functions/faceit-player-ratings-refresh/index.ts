import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import {
  databaseRequest,
  loadWebsiteRatings,
} from "../_shared/faceitWebsiteRatings.ts";

const PAGE_SIZE = 1000;
const TEAM_BATCH_SIZE = 100;

type DirectoryPlayer = {
  steamid64: string | null;
  team_history: unknown;
  current_team: { id?: number | string } | null;
};

type SiteMatch = {
  id: string | number;
  faceit_match_id: string;
  team_1_id: number | string | null;
  team_2_id: number | string | null;
};

function playerTeamIds(player: DirectoryPlayer): number[] {
  const history = Array.isArray(player.team_history) ? player.team_history : [];
  const rawIds = [
    ...history,
    player.current_team?.id,
  ];

  return [...new Set(rawIds.map(Number).filter(Number.isSafeInteger))];
}

async function loadRows<T>(table: string, params: URLSearchParams): Promise<T[]> {
  const rows: T[] = [];

  for (let offset = 0; ; offset += PAGE_SIZE) {
    params.set("limit", String(PAGE_SIZE));
    params.set("offset", String(offset));
    const page = await databaseRequest<T[]>(`${table}?${params}`);
    rows.push(...page);
    if (page.length < PAGE_SIZE) return rows;
  }
}

async function loadRatingPlayers(): Promise<Array<{
  steamid64: string;
  siteMatchIds: string[];
}>> {
  const playersQuery = new URLSearchParams({
    select: "steamid64,team_history,current_team:teams!players_current_team_fkey(id)",
    steamid64: "not.is.null",
    order: "steamid64.asc",
  });
  const directoryPlayers = await loadRows<DirectoryPlayer>("players", playersQuery);
  const players = directoryPlayers.filter(
    (player): player is DirectoryPlayer & { steamid64: string } =>
      typeof player.steamid64 === "string" && /^\d{17}$/.test(player.steamid64),
  );
  const teamIds = [...new Set(players.flatMap(playerTeamIds))];
  const matchesByTeamId = new Map<number, SiteMatch[]>();

  for (let index = 0; index < teamIds.length; index += TEAM_BATCH_SIZE) {
    const batch = teamIds.slice(index, index + TEAM_BATCH_SIZE);
    const teamFilter = `in.(${batch.join(",")})`;

    for (const teamColumn of ["team_1_id", "team_2_id"]) {
      const matchesQuery = new URLSearchParams({
        select: "id,faceit_match_id,team_1_id,team_2_id",
        [teamColumn]: teamFilter,
        finished: "eq.true",
        cancelled: "eq.false",
        faceit_match_id: "not.is.null",
        order: "id.asc",
      });
      const matches = await loadRows<SiteMatch>("matches", matchesQuery);

      for (const match of matches) {
        for (const teamId of [match.team_1_id, match.team_2_id]) {
          const parsedTeamId = Number(teamId);
          if (!Number.isSafeInteger(parsedTeamId)) continue;
          const teamMatches = matchesByTeamId.get(parsedTeamId) ?? [];
          teamMatches.push(match);
          matchesByTeamId.set(parsedTeamId, teamMatches);
        }
      }
    }
  }

  const playersBySteamId = new Map<string, Set<string>>();
  for (const player of players) {
    const matchIds = playersBySteamId.get(player.steamid64) ?? new Set<string>();
    for (const teamId of playerTeamIds(player)) {
      for (const match of matchesByTeamId.get(teamId) ?? []) {
        if (/^[a-zA-Z0-9_-]{1,128}$/.test(match.faceit_match_id)) {
          matchIds.add(match.faceit_match_id);
        }
      }
    }
    playersBySteamId.set(player.steamid64, matchIds);
  }

  return [...playersBySteamId].map(([steamid64, matchIds]) => ({
    steamid64,
    siteMatchIds: [...matchIds],
  }));
}

async function loadRateLimitUntil(): Promise<string | null> {
  const query = new URLSearchParams({
    select: "rate_limited_until",
    singleton: "eq.true",
  });
  const [state] = await databaseRequest<Array<{ rate_limited_until: string | null }>>(
    `faceit_player_ratings_refresh_state?${query}`,
  );
  return state?.rate_limited_until ?? null;
}

async function storeRateLimit(retryAfterMs: number): Promise<void> {
  const until = new Date(Date.now() + retryAfterMs).toISOString();
  await databaseRequest<void>(
    "faceit_player_ratings_refresh_state?singleton=eq.true",
    {
      method: "PATCH",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify({ rate_limited_until: until }),
    },
    true,
  );
}

function authorized(req: Request): boolean {
  const refreshSecret = Deno.env.get("FACEIT_RATINGS_REFRESH_SECRET");
  return Boolean(
    refreshSecret &&
      req.headers.get("x-faceit-ratings-refresh-secret") === refreshSecret,
  );
}

serve(async (req) => {
  if (req.method !== "POST") {
    return Response.json({ error: "Method not allowed" }, { status: 405 });
  }

  if (!authorized(req)) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const apiKey = Deno.env.get("FACEIT_API_KEY");
  if (!apiKey) {
    console.error("FACEIT_API_KEY secret is not configured");
    return Response.json({ error: "Refresh is not configured" }, { status: 500 });
  }

  try {
    const claimed = await databaseRequest<boolean>(
      "rpc/claim_faceit_player_ratings_refresh",
      { method: "POST", body: "{}" },
    );
    if (!claimed) {
      return Response.json({ skipped: "refresh already running" });
    }

    try {
      const rateLimitUntil = await loadRateLimitUntil();
      if (rateLimitUntil && Date.parse(rateLimitUntil) > Date.now()) {
        return Response.json({
          skipped: "FACEIT rate limit cooldown",
          retryAt: rateLimitUntil,
        });
      }

      const players = await loadRatingPlayers();
      if (players.length === 0) {
        return Response.json({ complete: true, playerCount: 0 });
      }

      const result = await loadWebsiteRatings(players, apiKey);
      if (result.retryAfterMs && result.retryAfterMs > 0) {
        await storeRateLimit(result.retryAfterMs);
      }

      return Response.json({
        complete: result.complete,
        failedCount: result.failedCount,
        pendingMatchCount: result.pendingMatchCount,
        playerCount: players.length,
      });
    } finally {
      await databaseRequest<void>("rpc/release_faceit_player_ratings_refresh", {
        method: "POST",
        body: "{}",
      }, true);
    }
  } catch (error) {
    console.error("FACEIT player ratings scheduled refresh failed:", error);
    return Response.json(
      { error: "Unable to refresh cached FACEIT player ratings" },
      { status: 500 },
    );
  }
});

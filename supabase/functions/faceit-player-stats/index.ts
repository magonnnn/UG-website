import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import { calculateHltvStyleEstimate } from "../_shared/hltvStyleEstimate.ts";
import { FaceitApiError, faceitRequest } from "../_shared/faceitApi.ts";
import { databaseRequest } from "../_shared/faceitWebsiteRatings.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const GAME = "cs2";
const MATCH_LIMIT = 10;
const STATS_CONCURRENCY = 2;
const SITE_MATCH_ID_LIMIT = 100;

type FaceitProfile = {
  player_id: string;
  [key: string]: unknown;
};

type MatchHistory = {
  items?: Array<{ match_id?: string; started_at?: number | string }>;
};

type PlayerMatchStats = {
  player_id?: string;
  player_stats?: Record<string, string>;
};

type MatchStatsResponse = {
  rounds?: Array<{
    round_stats?: Record<string, string>;
    teams?: Array<{
      team_id?: string;
      team_stats?: Record<string, string>;
      players?: PlayerMatchStats[];
    }>;
  }>;
};

type CachedPlayer = {
  faceit_player_id: string | null;
  faceit_elo?: number | null;
  faceit_level?: number | null;
};

type CachedMatch = {
  match_id: string;
  stats: MatchStatsResponse;
};

function numericStat(stats: Record<string, string>, name: string): number {
  const value = Number(stats[name]);
  return Number.isFinite(value) ? value : 0;
}

function getRoundCount(round: NonNullable<MatchStatsResponse["rounds"]>[number]): number {
  const reportedRounds = Number(round.round_stats?.Rounds);
  if (Number.isFinite(reportedRounds) && reportedRounds > 0) return reportedRounds;

  return (round.teams ?? []).reduce(
    (total, team) => total + (Number(team.team_stats?.["Final Score"]) || 0),
    0,
  );
}

function getPlayerMatchStats(
  matchId: string,
  response: MatchStatsResponse,
  playerId: string,
) {
  const playerRounds = (response.rounds ?? []).flatMap((round) =>
    (round.teams ?? []).flatMap((team, teamIndex) => {
      const player = (team.players ?? []).find(
        (entry) => entry.player_id === playerId,
      );
      return player?.player_stats
        ? [{
          player,
          teamId: team.team_id ?? null,
          teamIndex,
          rounds: getRoundCount(round),
        }]
        : [];
    })
  );
  if (playerRounds.length === 0) return null;

  const totals = { kills: 0, deaths: 0, assists: 0, headshots: 0 };
  let rounds = 0;
  let damage = 0;
  let damageRounds = 0;
  const firstPlayerRound = playerRounds[0];
  const won = numericStat(firstPlayerRound.player.player_stats ?? {}, "Result") === 1;

  for (const playerRound of playerRounds) {
    const stats = playerRound.player.player_stats ?? {};
    totals.kills += numericStat(stats, "Kills");
    totals.deaths += numericStat(stats, "Deaths");
    totals.assists += numericStat(stats, "Assists");
    totals.headshots += numericStat(stats, "Headshots");
    rounds += playerRound.rounds;

    const adr = Number(stats.ADR);
    if (Number.isFinite(adr) && playerRound.rounds > 0) {
      damage += adr * playerRound.rounds;
      damageRounds += playerRound.rounds;
    }
  }

  const adr = damageRounds > 0 ? damage / damageRounds : null;
  return {
    matchId,
    startedAt: null,
    teamId: firstPlayerRound.teamId,
    teamIndex: firstPlayerRound.teamIndex,
    ...totals,
    won,
    rounds,
    maps: playerRounds.length,
    adr,
    ratingEstimate: calculateHltvStyleEstimate({ ...totals, rounds, adr }),
  };
}

async function loadCachedMatchStats(
  matchIds: string[],
): Promise<Map<string, MatchStatsResponse>> {
  const cachedMatches = new Map<string, MatchStatsResponse>();
  for (let index = 0; index < matchIds.length; index += 100) {
    const batch = matchIds.slice(index, index + 100);
    const matchQuery = new URLSearchParams({
      select: "match_id,stats",
      match_id: `in.(${batch.map((matchId) => `"${matchId}"`).join(",")})`,
    });
    const rows = await databaseRequest<CachedMatch[]>(
      `faceit_match_stats_cache?${matchQuery}`,
    );
    rows.forEach((row) => cachedMatches.set(row.match_id, row.stats));
  }
  return cachedMatches;
}

async function cacheMatchStats(rows: CachedMatch[]): Promise<void> {
  if (rows.length === 0) return;

  const query = new URLSearchParams({ on_conflict: "match_id" });
  await databaseRequest<void>(`faceit_match_stats_cache?${query}`, {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify(rows),
  }, true);
}

async function loadCachedWebsiteMatchStats(
  steamid64: string,
  matchIds: string[],
): Promise<{ matchStats: ReturnType<typeof getPlayerMatchStats>[]; pendingMatchCount: number }> {
  const playerQuery = new URLSearchParams({
    select: "faceit_player_id,faceit_elo,faceit_level",
    steamid64: `eq.${steamid64}`,
  });
  const [player] = await databaseRequest<CachedPlayer[]>(
    `faceit_player_rating_cache?${playerQuery}`,
  );
  if (!player?.faceit_player_id) {
    return { matchStats: [], pendingMatchCount: matchIds.length };
  }

  const cachedMatches = await loadCachedMatchStats(matchIds);

  const matchStats = matchIds
    .map((matchId) => {
      const stats = cachedMatches.get(matchId);
      return stats
        ? getPlayerMatchStats(matchId, stats, player.faceit_player_id)
        : null;
    })
    .filter((stats) => stats !== null);

  return {
    matchStats,
    pendingMatchCount: matchIds.filter((matchId) => !cachedMatches.has(matchId)).length,
  };
}

function isFaceitMatchId(value: unknown): value is string {
  return typeof value === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(value);
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return Response.json(
      { error: "Method not allowed" },
      { status: 405, headers: corsHeaders },
    );
  }

  try {
    const body: unknown = await req.json();
    const steamid64 =
      typeof body === "object" && body !== null && "steamid64" in body
        ? body.steamid64
        : null;
    const requestedSiteMatchIds =
      typeof body === "object" && body !== null && "siteMatchIds" in body
        ? body.siteMatchIds
        : undefined;
    const cachedWebsiteMatchStats =
      typeof body === "object" && body !== null &&
      "action" in body && body.action === "cached-website-match-stats";

    if (typeof steamid64 !== "string" || !/^\d{17}$/.test(steamid64)) {
      return Response.json(
        { error: "A valid SteamID64 is required" },
        { status: 400, headers: corsHeaders },
      );
    }

    let siteMatchIds: string[] | null = null;
    if (requestedSiteMatchIds !== undefined) {
      if (
        !Array.isArray(requestedSiteMatchIds) ||
        !requestedSiteMatchIds.every(isFaceitMatchId)
      ) {
        return Response.json(
          { error: "Site match IDs must be a list of valid FACEIT match IDs" },
          { status: 400, headers: corsHeaders },
        );
      }
      siteMatchIds = [...new Set(requestedSiteMatchIds)];
      if (siteMatchIds.length > SITE_MATCH_ID_LIMIT) {
        return Response.json(
          { error: `No more than ${SITE_MATCH_ID_LIMIT} site match IDs can be requested at once` },
          { status: 400, headers: corsHeaders },
        );
      }
    }

    if (cachedWebsiteMatchStats) {
      if (siteMatchIds === null) {
        return Response.json(
          { error: "Site match IDs are required for cached website stats" },
          { status: 400, headers: corsHeaders },
        );
      }

      const result = await loadCachedWebsiteMatchStats(steamid64, siteMatchIds);
      return Response.json(result, { headers: corsHeaders });
    }

    const apiKey = Deno.env.get("FACEIT_API_KEY");
    if (!apiKey) {
      throw new Error("FACEIT_API_KEY secret is not configured");
    }

    const cachedPlayerQuery = new URLSearchParams({
      select: "faceit_player_id,faceit_elo,faceit_level",
      steamid64: `eq.${steamid64}`,
    });
    const [cachedPlayer] = await databaseRequest<CachedPlayer[]>(
      `faceit_player_rating_cache?${cachedPlayerQuery}`,
    );
    const profile = cachedPlayer?.faceit_player_id
      ? {
        player_id: cachedPlayer.faceit_player_id,
        faceit_url: `https://www.faceit.com/{lang}/players/${cachedPlayer.faceit_player_id}`,
        games: {
          [GAME]: {
            faceit_elo: cachedPlayer.faceit_elo,
            skill_level: cachedPlayer.faceit_level,
          },
        },
      }
      : await faceitRequest<FaceitProfile>(
        `/players?game_player_id=${encodeURIComponent(steamid64)}&game=${GAME}`,
        apiKey,
      );
    if (typeof profile.player_id !== "string" || !profile.player_id) {
      throw new Error("FACEIT player profile did not include a player ID");
    }

    const matches = siteMatchIds === null
      ? (await faceitRequest<MatchHistory>(
        `/players/${encodeURIComponent(profile.player_id)}/history?game=${GAME}&offset=0&limit=${MATCH_LIMIT}`,
        apiKey,
      )).items ?? []
      : siteMatchIds.map((match_id) => ({ match_id }));
    const cachedMatchStats = await loadCachedMatchStats([
      ...new Set(matches.map(({ match_id }) => match_id).filter(
        (matchId): matchId is string => Boolean(matchId),
      )),
    ]);
    const matchStatsToCache: CachedMatch[] = [];
    const totals = {
      kills: 0,
      deaths: 0,
      assists: 0,
      headshots: 0,
      wins: 0,
      rounds: 0,
      damage: 0,
      damageRounds: 0,
    };
    const matchHistory: Array<{
      matchId: string;
      startedAt: number | string | null;
      teamId: string | null;
      teamIndex: number;
      kills: number;
      deaths: number;
      assists: number;
      headshots: number;
      won: boolean;
      rounds: number;
      maps: number;
      adr: number | null;
      ratingEstimate: number | null;
    }> = [];
    let completedMatches = 0;
    let failedMatches = 0;

    for (let index = 0; index < matches.length; index += STATS_CONCURRENCY) {
      const batch = matches.slice(index, index + STATS_CONCURRENCY);
      const batchStats = await Promise.all(
        batch.map(async ({ match_id, started_at }) => {
          if (!match_id) {
            failedMatches += 1;
            return null;
          }

          let response = cachedMatchStats.get(match_id);
          if (response === undefined) {
            try {
              response = await faceitRequest<MatchStatsResponse>(
                `/matches/${encodeURIComponent(match_id)}/stats`,
                apiKey,
              );
            } catch (error) {
              if (error instanceof FaceitApiError && error.status === 404) {
                response = {};
              } else {
                failedMatches += 1;
                console.error(
                  `Unable to retrieve stats for FACEIT match ${match_id}:`,
                  error,
                );
                if (error instanceof FaceitApiError && error.status === 429) {
                  throw error;
                }
                return null;
              }
            }
            cachedMatchStats.set(match_id, response);
            matchStatsToCache.push({ match_id, stats: response });
          }

          const matchStats = getPlayerMatchStats(
            match_id,
            response,
            profile.player_id,
          );
          if (!matchStats) {
            failedMatches += 1;
            return null;
          }

          return { ...matchStats, startedAt: started_at ?? null };
        }),
      );

      for (const match of batchStats) {
        if (!match) continue;

        totals.kills += match.kills;
        totals.deaths += match.deaths;
        totals.assists += match.assists;
        totals.headshots += match.headshots;
        totals.wins += match.won ? 1 : 0;
        totals.rounds += match.rounds;
        totals.damage += (match.adr ?? 0) * match.rounds;
        totals.damageRounds += match.adr != null ? match.rounds : 0;
        completedMatches += 1;
        matchHistory.push(match);
      }
    }

    await cacheMatchStats(matchStatsToCache);

    if (siteMatchIds !== null) {
      return Response.json(
        { profile, matchStats: matchHistory, failedMatches },
        { headers: corsHeaders },
      );
    }

    const ratio = (value: number, denominator: number) =>
      denominator > 0 ? value / denominator : 0;

    return Response.json(
      {
        profile,
        recentStats: {
          matches: completedMatches,
          failedMatches,
          averageKills: ratio(totals.kills, completedMatches),
          averageDeaths: ratio(totals.deaths, completedMatches),
          averageAssists: ratio(totals.assists, completedMatches),
          killDeathRatio: ratio(totals.kills, totals.deaths),
          headshotPercentage: ratio(totals.headshots * 100, totals.kills),
          winPercentage: ratio(totals.wins * 100, completedMatches),
          rounds: totals.rounds,
          killsPerRound: ratio(totals.kills, totals.rounds),
          deathsPerRound: ratio(totals.deaths, totals.rounds),
          adr: totals.damageRounds > 0
            ? totals.damage / totals.damageRounds
            : null,
          ratingEstimate: calculateHltvStyleEstimate({
            kills: totals.kills,
            deaths: totals.deaths,
            assists: totals.assists,
            rounds: totals.rounds,
            adr: totals.damageRounds > 0
              ? totals.damage / totals.damageRounds
              : null,
          }),
          matchHistory,
        },
      },
      { headers: corsHeaders },
    );
  } catch (error) {
    console.error("FACEIT player stats function error:", error);
    if (error instanceof FaceitApiError && error.status === 429) {
      return Response.json(
        { error: "FACEIT API rate limit reached" },
        {
          status: 429,
          headers: {
            ...corsHeaders,
            "Retry-After": String(Math.ceil((error.retryAfterMs ?? 5000) / 1000)),
          },
        },
      );
    }
    return Response.json(
      { error: "Unable to retrieve FACEIT player stats" },
      { status: 500, headers: corsHeaders },
    );
  }
});

import { calculateHltvStyleEstimate } from "./hltvStyleEstimate.ts";
import { FaceitApiError, faceitRequest } from "./faceitApi.ts";

const PROFILE_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const RATING_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const DATABASE_BATCH_SIZE = 100;
const MATCH_FETCH_BATCH_SIZE = 200;
const MATCH_FETCH_CONCURRENCY = 2;
const PROFILE_FETCH_CONCURRENCY = 2;

type RequestedPlayer = {
  steamid64: string;
  siteMatchIds: string[];
};

type FaceitProfile = {
  player_id: string;
  games?: Record<string, {
    faceit_elo?: number;
    skill_level?: number;
  }>;
};

type FaceitMatchStats = {
  rounds?: Array<{
    round_stats?: Record<string, string>;
    teams?: Array<{
      team_stats?: Record<string, string>;
      players?: Array<{
        player_id?: string;
        player_stats?: Record<string, string>;
      }>;
    }>;
  }>;
};

type PlayerRatingCache = {
  steamid64: string;
  faceit_player_id: string | null;
  faceit_elo: number | null;
  faceit_level: number | null;
  profile_fetched_at: string | null;
  rating: number | null;
  rating_rounds: number;
  match_ids_hash: string;
  rating_computed_at: string | null;
};

type RatingResult = {
  steamid64: string;
  rating: number | null;
  faceitElo: number | null;
  faceitLevel: number | null;
};

type ProfileState = {
  faceitPlayerId: string | null;
  faceitElo: number | null;
  faceitLevel: number | null;
  fetchedAt: string | null;
  failed: boolean;
};

export class WebsiteRatingsError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "WebsiteRatingsError";
    this.status = status;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isValidMatchId(value: unknown): value is string {
  return typeof value === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(value);
}

function parseProfileLevel(profile: FaceitProfile): number | null {
  const level = Number(profile.games?.cs2?.skill_level);
  return Number.isInteger(level) && level >= 1 && level <= 10 ? level : null;
}

function parseProfileElo(profile: FaceitProfile): number | null {
  const elo = Number(profile.games?.cs2?.faceit_elo);
  return Number.isFinite(elo) ? elo : null;
}

function numericStat(stats: Record<string, string>, name: string): number {
  const value = Number(stats[name]);
  return Number.isFinite(value) ? value : 0;
}

function getRoundCount(round: NonNullable<FaceitMatchStats["rounds"]>[number]): number {
  const reportedRounds = Number(round.round_stats?.Rounds);
  if (Number.isFinite(reportedRounds) && reportedRounds > 0) return reportedRounds;

  return (round.teams ?? []).reduce(
    (total, team) => total + (Number(team.team_stats?.["Final Score"]) || 0),
    0,
  );
}

function getMatchRating(
  match: FaceitMatchStats,
  playerId: string,
): { rating: number; rounds: number } | null {
  const totals = { kills: 0, deaths: 0, assists: 0 };
  let rounds = 0;
  let damage = 0;
  let damageRounds = 0;

  for (const round of match.rounds ?? []) {
    const roundCount = getRoundCount(round);
    const player = (round.teams ?? [])
      .flatMap((team) => team.players ?? [])
      .find((entry) => entry.player_id === playerId);
    if (!player?.player_stats) continue;

    totals.kills += numericStat(player.player_stats, "Kills");
    totals.deaths += numericStat(player.player_stats, "Deaths");
    totals.assists += numericStat(player.player_stats, "Assists");
    rounds += roundCount;

    const adr = Number(player.player_stats.ADR);
    if (Number.isFinite(adr) && roundCount > 0) {
      damage += adr * roundCount;
      damageRounds += roundCount;
    }
  }

  if (rounds <= 0) return null;

  const rating = calculateHltvStyleEstimate({
    ...totals,
    rounds,
    adr: damageRounds > 0 ? damage / damageRounds : null,
  });

  return rating == null ? null : { rating, rounds };
}

function chunks<T>(values: T[], size: number): T[][] {
  const result: T[][] = [];
  for (let index = 0; index < values.length; index += size) {
    result.push(values.slice(index, index + size));
  }
  return result;
}

export async function databaseRequest<T>(
  path: string,
  init: RequestInit = {},
  allowEmptyResponse = false,
): Promise<T> {
  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error("Supabase service credentials are not configured");
  }

  const response = await fetch(`${supabaseUrl}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: serviceRoleKey,
      Authorization: `Bearer ${serviceRoleKey}`,
      "Content-Type": "application/json",
      ...init.headers,
    },
  });

  if (!response.ok) {
    throw new Error(`Supabase cache request failed with status ${response.status}`);
  }

  if (response.status === 204) return undefined as T;
  const responseBody = await response.text();
  if (!responseBody && allowEmptyResponse) return undefined as T;
  if (!responseBody) {
    throw new Error(`Supabase cache request returned an empty response for ${path}`);
  }
  return JSON.parse(responseBody) as T;
}

function inFilter(values: string[]): string {
  return `in.(${values.map((value) => `"${value}"`).join(",")})`;
}

async function loadPlayerCache(
  steamid64s: string[],
): Promise<Map<string, PlayerRatingCache>> {
  const rows = new Map<string, PlayerRatingCache>();

  for (const steamidBatch of chunks(steamid64s, DATABASE_BATCH_SIZE)) {
    const query = new URLSearchParams({
      select: "steamid64,faceit_player_id,faceit_elo,faceit_level,profile_fetched_at,rating,rating_rounds,match_ids_hash,rating_computed_at",
      steamid64: inFilter(steamidBatch),
    });
    const batch = await databaseRequest<PlayerRatingCache[]>(
      `faceit_player_rating_cache?${query}`,
    );
    batch.forEach((row) => rows.set(row.steamid64, row));
  }

  return rows;
}

async function loadMatchCache(
  matchIds: string[],
): Promise<Map<string, FaceitMatchStats>> {
  const matches = new Map<string, FaceitMatchStats>();

  for (const matchIdBatch of chunks(matchIds, DATABASE_BATCH_SIZE)) {
    const query = new URLSearchParams({
      select: "match_id,stats",
      match_id: inFilter(matchIdBatch),
    });
    const batch = await databaseRequest<Array<{
      match_id: string;
      stats: FaceitMatchStats;
    }>>(`faceit_match_stats_cache?${query}`);
    batch.forEach((row) => matches.set(row.match_id, row.stats));
  }

  return matches;
}

async function upsertRows(table: string, conflictColumn: string, rows: unknown[]): Promise<void> {
  if (rows.length === 0) return;

  for (const rowBatch of chunks(rows, 25)) {
    const query = new URLSearchParams({ on_conflict: conflictColumn });
    await databaseRequest<void>(`${table}?${query}`, {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify(rowBatch),
    }, true);
  }
}

async function mapConcurrent<T>(
  values: T[],
  concurrency: number,
  callback: (value: T) => Promise<void>,
): Promise<void> {
  let nextIndex = 0;
  await Promise.all(Array.from(
    { length: Math.min(concurrency, values.length) },
    async () => {
      while (nextIndex < values.length) {
        const index = nextIndex;
        nextIndex += 1;
        await callback(values[index]);
      }
    },
  ));
}

async function hashMatchIds(matchIds: string[]): Promise<string> {
  const data = new TextEncoder().encode([...matchIds].sort().join("\n"));
  const digest = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function isRecent(timestamp: string | null | undefined, ttlMs: number): boolean {
  if (!timestamp) return false;
  const parsed = Date.parse(timestamp);
  return Number.isFinite(parsed) && Date.now() - parsed < ttlMs;
}

function getRetryAfterMs(error: unknown): number | null {
  return error instanceof FaceitApiError ? error.retryAfterMs : null;
}

export async function loadWebsiteRatings(
  input: unknown,
  apiKey: string,
): Promise<{
  ratings: RatingResult[];
  complete: boolean;
  failedCount: number;
  pendingMatchCount: number;
  retryAfterMs: number | null;
}> {
  if (!Array.isArray(input) || input.length === 0 || input.length > 250) {
    throw new WebsiteRatingsError("A list of 1 to 250 players is required", 400);
  }

  const playersBySteamId = new Map<string, RequestedPlayer>();
  for (const item of input) {
    if (!isRecord(item) || typeof item.steamid64 !== "string" ||
      !/^\d{17}$/.test(item.steamid64) || !Array.isArray(item.siteMatchIds) ||
      !item.siteMatchIds.every(isValidMatchId)) {
      throw new WebsiteRatingsError("Invalid player rating request", 400);
    }

    const existing = playersBySteamId.get(item.steamid64);
    playersBySteamId.set(item.steamid64, {
      steamid64: item.steamid64,
      siteMatchIds: [...new Set([
        ...(existing?.siteMatchIds ?? []),
        ...item.siteMatchIds,
      ])],
    });
  }

  const players = [...playersBySteamId.values()];
  if (players.some((player) => player.siteMatchIds.length > 5000)) {
    throw new WebsiteRatingsError("A player has too many site matches", 413);
  }

  const allMatchIds = [...new Set(players.flatMap((player) => player.siteMatchIds))];
  if (allMatchIds.length > 5000) {
    throw new WebsiteRatingsError("Too many site matches in one request", 413);
  }

  const playerCache = await loadPlayerCache(players.map((player) => player.steamid64));
  const matchHashes = new Map<string, string>();
  await Promise.all(players.map(async (player) => {
    matchHashes.set(player.steamid64, await hashMatchIds(player.siteMatchIds));
  }));

  const results = new Map<string, RatingResult>();
  const playersToRefresh: RequestedPlayer[] = [];

  players.forEach((player) => {
    const cache = playerCache.get(player.steamid64);
    const matchesHash = matchHashes.get(player.steamid64) ?? "";
    if (cache?.match_ids_hash === matchesHash &&
      isRecent(cache.rating_computed_at, RATING_CACHE_TTL_MS)) {
      results.set(player.steamid64, {
        steamid64: player.steamid64,
        rating: cache.rating == null ? null : Number(cache.rating),
        faceitElo: cache.faceit_elo,
        faceitLevel: cache.faceit_level,
      });
    } else {
      playersToRefresh.push(player);
    }
  });

  if (playersToRefresh.length === 0) {
    return {
      ratings: players.map((player) => results.get(player.steamid64)!),
      complete: true,
      failedCount: 0,
      pendingMatchCount: 0,
      retryAfterMs: null,
    };
  }

  const profiles = new Map<string, ProfileState>();
  const playerCacheUpdates: PlayerRatingCache[] = [];
  let failedCount = 0;
  let rateLimitUntil = 0;
  let retryAfterMs: number | null = null;
  const now = new Date().toISOString();

  await mapConcurrent(playersToRefresh, PROFILE_FETCH_CONCURRENCY, async (player) => {
    const cached = playerCache.get(player.steamid64);
    if (rateLimitUntil > Date.now()) {
      profiles.set(player.steamid64, {
        faceitPlayerId: cached?.faceit_player_id ?? null,
        faceitElo: cached?.faceit_elo ?? null,
        faceitLevel: cached?.faceit_level ?? null,
        fetchedAt: cached?.profile_fetched_at ?? null,
        failed: true,
      });
      if (!cached?.faceit_player_id) failedCount += 1;
      retryAfterMs = Math.max(retryAfterMs ?? 0, rateLimitUntil - Date.now()) || null;
      return;
    }

    if (cached?.faceit_player_id &&
      isRecent(cached.profile_fetched_at, PROFILE_CACHE_TTL_MS)) {
      profiles.set(player.steamid64, {
        faceitPlayerId: cached.faceit_player_id,
        faceitElo: cached.faceit_elo,
        faceitLevel: cached.faceit_level,
        fetchedAt: cached.profile_fetched_at,
        failed: false,
      });
      return;
    }
    if (cached && !cached.faceit_player_id &&
      isRecent(cached.profile_fetched_at, PROFILE_CACHE_TTL_MS)) {
      profiles.set(player.steamid64, {
        faceitPlayerId: null,
        faceitElo: cached.faceit_elo,
        faceitLevel: cached.faceit_level,
        fetchedAt: cached.profile_fetched_at,
        failed: false,
      });
      return;
    }

    try {
      const profile = await faceitRequest<FaceitProfile>(
        `/players?game_player_id=${encodeURIComponent(player.steamid64)}&game=cs2`,
        apiKey,
      );
      if (typeof profile.player_id !== "string" || !profile.player_id) {
        throw new Error("FACEIT player profile did not include a player ID");
      }

      const profileState: ProfileState = {
        faceitPlayerId: profile.player_id,
        faceitElo: parseProfileElo(profile),
        faceitLevel: parseProfileLevel(profile),
        fetchedAt: now,
        failed: false,
      };
      profiles.set(player.steamid64, profileState);
      playerCacheUpdates.push({
        steamid64: player.steamid64,
        faceit_player_id: profileState.faceitPlayerId,
        faceit_elo: profileState.faceitElo,
        faceit_level: profileState.faceitLevel,
        profile_fetched_at: now,
        rating: cached?.rating ?? null,
        rating_rounds: cached?.rating_rounds ?? 0,
        match_ids_hash: cached?.match_ids_hash ?? "",
        rating_computed_at: cached?.rating_computed_at ?? null,
      });
    } catch (error) {
      if (error instanceof FaceitApiError && error.status === 404) {
        const profileState: ProfileState = {
          faceitPlayerId: null,
          faceitElo: null,
          faceitLevel: null,
          fetchedAt: now,
          failed: false,
        };
        profiles.set(player.steamid64, profileState);
        playerCacheUpdates.push({
          steamid64: player.steamid64,
          faceit_player_id: null,
          faceit_elo: null,
          faceit_level: null,
          profile_fetched_at: now,
          rating: null,
          rating_rounds: 0,
          match_ids_hash: matchHashes.get(player.steamid64) ?? "",
          rating_computed_at: now,
        });
        return;
      }

      console.error(`FACEIT profile lookup failed for ${player.steamid64}:`, error);
      if (!cached?.faceit_player_id) failedCount += 1;
      retryAfterMs = Math.max(retryAfterMs ?? 0, getRetryAfterMs(error) ?? 0) || null;
      if (error instanceof FaceitApiError && error.status === 429) {
        rateLimitUntil = Math.max(
          rateLimitUntil,
          Date.now() + (error.retryAfterMs ?? 5000),
        );
      }
      profiles.set(player.steamid64, {
        faceitPlayerId: cached?.faceit_player_id ?? null,
        faceitElo: cached?.faceit_elo ?? null,
        faceitLevel: cached?.faceit_level ?? null,
        fetchedAt: cached?.profile_fetched_at ?? null,
        failed: true,
      });
    }
  });

  await upsertRows("faceit_player_rating_cache", "steamid64", playerCacheUpdates);

  const playersWithPendingMatches = playersToRefresh.filter((player) =>
    player.siteMatchIds.length > 0 &&
    profiles.get(player.steamid64)?.faceitPlayerId
  );
  const pendingMatchIds = [...new Set(
    playersWithPendingMatches.flatMap((player) => player.siteMatchIds),
  )];

  if (playerCacheUpdates.length > 0 && pendingMatchIds.length > 0) {
    playersToRefresh.forEach((player) => {
      if (results.has(player.steamid64)) return;
      const cached = playerCache.get(player.steamid64);
      const profile = profiles.get(player.steamid64);
      results.set(player.steamid64, {
        steamid64: player.steamid64,
        rating: cached?.rating == null ? null : Number(cached.rating),
        faceitElo: profile?.faceitElo ?? cached?.faceit_elo ?? null,
        faceitLevel: profile?.faceitLevel ?? cached?.faceit_level ?? null,
      });
    });

    return {
      ratings: players.map((player) => results.get(player.steamid64) ?? {
        steamid64: player.steamid64,
        rating: null,
        faceitElo: null,
        faceitLevel: null,
      }),
      complete: false,
      failedCount,
      pendingMatchCount: pendingMatchIds.length,
      retryAfterMs,
    };
  }

  const activePlayers = playersToRefresh.filter((player) =>
    profiles.get(player.steamid64)?.faceitPlayerId
  );
  const activeMatchIds = [...new Set(
    activePlayers.flatMap((player) => player.siteMatchIds),
  )];
  const matchCache = await loadMatchCache(activeMatchIds);
  const uncachedMatchIds = activeMatchIds.filter((matchId) => !matchCache.has(matchId));
  const matchIdsToFetch = rateLimitUntil > Date.now()
    ? []
    : uncachedMatchIds.slice(0, MATCH_FETCH_BATCH_SIZE);
  let failedMatchCount = 0;

  await mapConcurrent(matchIdsToFetch, MATCH_FETCH_CONCURRENCY, async (matchId) => {
    if (rateLimitUntil > Date.now()) {
      failedMatchCount += 1;
      retryAfterMs = Math.max(retryAfterMs ?? 0, rateLimitUntil - Date.now()) || null;
      return;
    }

    try {
      const stats = await faceitRequest<FaceitMatchStats>(
        `/matches/${encodeURIComponent(matchId)}/stats`,
        apiKey,
      );
      matchCache.set(matchId, stats);
    } catch (error) {
      if (error instanceof FaceitApiError && error.status === 404) {
        matchCache.set(matchId, {});
        return;
      }

      failedMatchCount += 1;
      retryAfterMs = Math.max(retryAfterMs ?? 0, getRetryAfterMs(error) ?? 0) || null;
      if (error instanceof FaceitApiError && error.status === 429) {
        rateLimitUntil = Math.max(
          rateLimitUntil,
          Date.now() + (error.retryAfterMs ?? 5000),
        );
      }
      console.error(`FACEIT match stats lookup failed for ${matchId}:`, error);
    }
  });

  const fetchedMatchRows = matchIdsToFetch
    .filter((matchId) => matchCache.has(matchId))
    .map((matchId) => ({
      match_id: matchId,
      stats: matchCache.get(matchId),
    }));
  await upsertRows("faceit_match_stats_cache", "match_id", fetchedMatchRows);

  const deferredMatchIds = uncachedMatchIds.filter((matchId) => !matchCache.has(matchId));
  const deferredMatchIdSet = new Set(deferredMatchIds);
  const deferredPlayers = new Set<string>();
  if (deferredMatchIds.length > 0) {
    playersToRefresh.forEach((player) => {
      if (player.siteMatchIds.some((matchId) => deferredMatchIdSet.has(matchId))) {
        deferredPlayers.add(player.steamid64);
      }
    });
  }

  for (const player of playersToRefresh) {
    const cache = playerCache.get(player.steamid64);
    const profile = profiles.get(player.steamid64);
    if (!profile?.faceitPlayerId) {
      if (!profile?.failed) {
        results.set(player.steamid64, {
          steamid64: player.steamid64,
          rating: null,
          faceitElo: profile?.faceitElo ?? null,
          faceitLevel: profile?.faceitLevel ?? null,
        });
      } else {
        results.set(player.steamid64, {
          steamid64: player.steamid64,
          rating: cache?.rating == null ? null : Number(cache.rating),
          faceitElo: cache?.faceit_elo ?? null,
          faceitLevel: cache?.faceit_level ?? null,
        });
      }
      continue;
    }

    let ratingTotal = 0;
    let ratingRounds = 0;
    let hasMissingMatchStats = false;
    for (const matchId of player.siteMatchIds) {
      const match = matchCache.get(matchId);
      if (!match) {
        hasMissingMatchStats = true;
        continue;
      }
      const matchRating = getMatchRating(match, profile.faceitPlayerId);
      if (matchRating) {
        ratingTotal += matchRating.rating * matchRating.rounds;
        ratingRounds += matchRating.rounds;
      }
    }

    const hasDeferredMatches = deferredPlayers.has(player.steamid64);
    if (hasMissingMatchStats || hasDeferredMatches) {
      if (hasMissingMatchStats && !hasDeferredMatches) failedCount += 1;
      results.set(player.steamid64, {
        steamid64: player.steamid64,
        rating: cache?.rating == null ? null : Number(cache.rating),
        faceitElo: profile.faceitElo,
        faceitLevel: profile.faceitLevel,
      });
      continue;
    }

    const rating = ratingRounds > 0 ? ratingTotal / ratingRounds : null;
    const row: PlayerRatingCache = {
      steamid64: player.steamid64,
      faceit_player_id: profile.faceitPlayerId,
      faceit_elo: profile.faceitElo,
      faceit_level: profile.faceitLevel,
      profile_fetched_at: profile.fetchedAt ?? now,
      rating,
      rating_rounds: ratingRounds,
      match_ids_hash: matchHashes.get(player.steamid64) ?? "",
      rating_computed_at: now,
    };
    playerCacheUpdates.push(row);
    results.set(player.steamid64, {
      steamid64: player.steamid64,
      rating,
      faceitElo: profile.faceitElo,
      faceitLevel: profile.faceitLevel,
    });
  }

  await upsertRows("faceit_player_rating_cache", "steamid64", playerCacheUpdates);

  return {
    ratings: players.map((player) => results.get(player.steamid64) ?? {
      steamid64: player.steamid64,
      rating: null,
      faceitElo: null,
      faceitLevel: null,
    }),
    complete: deferredMatchIds.length === 0 && failedMatchCount === 0 && failedCount === 0,
    failedCount: failedCount + failedMatchCount,
    pendingMatchCount: deferredMatchIds.length,
    retryAfterMs,
  };
}

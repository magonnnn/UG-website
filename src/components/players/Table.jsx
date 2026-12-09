import Row from "./Row.jsx";
import { useState, useEffect } from "react";
import { supabase } from "../../lib/supabaseClient";
import { Link } from "react-router-dom";
import CoachBadge from "../CoachBadge";
import filterIcon from "../../assets/filter.svg";
import Pagination from "../Pagination";

const PAGE_SIZE = 25;
const faceitLevelIcons = import.meta.glob("../../assets/faceit-*lvl.png", {
    eager: true,
    import: "default",
});

const Table = () => {
    const [error, setError] = useState("");
    const [ratingError, setRatingError] = useState("");
    const [loading, setLoading] = useState(true);
    const [ratingLoading, setRatingLoading] = useState(false);
    const [teams, setTeams] = useState([]);
    const [players, setPlayers] = useState([]);
    const [searchQuery, setSearchQuery] = useState("");
    const [selectedTeam, setSelectedTeam] = useState("");
    const [currentPage, setCurrentPage] = useState(1);

    useEffect(() => {
        let active = true;

        async function fetchDirectory() {
            setLoading(true);
            setError("");
            setRatingError("");

            try {
                const [teamsResult, playersResult] = await Promise.all([
                    supabase
                        .from("teams")
                        .select("id, name"),
                    supabase
                        .from("players")
                        .select(`
                            id,
                            name,
                            steamid64,
                            team_history,
                            coach_teams:teams!teams_coach_id_fkey(id),
                            current_team:teams!players_current_team_fkey(
                                id,
                                name,
                                logo
                            )
                        `),
                ]);

                if (!active) return;

                if (teamsResult.error) {
                    console.error("Error loading teams for player filters:", teamsResult.error.message);
                }
                if (playersResult.error) {
                    console.error("Error loading players:", playersResult.error.message);
                }

                if (teamsResult.error || playersResult.error) {
                    setError(
                        [teamsResult.error?.message, playersResult.error?.message]
                            .filter(Boolean)
                            .join("; "),
                    );
                    return;
                }

                const directoryPlayers = playersResult.data ?? [];
                setTeams(teamsResult.data ?? []);
                setPlayers(directoryPlayers.map((player) => ({
                    ...player,
                    rating: null,
                    faceitElo: null,
                    faceitLevel: null,
                })));
                setLoading(false);

                const steamid64s = [...new Set(directoryPlayers
                    .map((player) => player.steamid64)
                    .filter((steamid64) => typeof steamid64 === "string" &&
                        /^\d{17}$/.test(steamid64)))];
                if (steamid64s.length === 0) return;

                setRatingLoading(true);
                try {
                    const { data: cacheRows, error: cacheError } = await supabase
                        .from("faceit_player_rating_cache")
                        .select("steamid64, rating, faceit_elo, faceit_level")
                        .in("steamid64", steamid64s);

                    if (cacheError) throw cacheError;
                    if (!active) return;

                    const ratingsBySteamId = new Map((cacheRows ?? []).map((row) => [
                        row.steamid64,
                        {
                            rating: row.rating == null ? null : Number(row.rating),
                            faceitElo: row.faceit_elo,
                            faceitLevel: row.faceit_level,
                        },
                    ]));
                    setPlayers((currentPlayers) => currentPlayers.map((player) => ({
                        ...player,
                        ...(ratingsBySteamId.get(player.steamid64) ?? {}),
                    })));
                    if (ratingsBySteamId.size < steamid64s.length) {
                        setRatingError("Dane FACEIT są jeszcze w trakcie pierwszego odświeżenia.");
                    }
                } catch (ratingLoadError) {
                    if (!active) return;
                    console.error("Error loading cached player ratings:", ratingLoadError);
                    setRatingError("Nie udało się załadować zapisanych statystyk FACEIT.");
                } finally {
                    if (active) setRatingLoading(false);
                }
            } catch (loadError) {
                if (!active) return;
                console.error("Error loading player directory ratings:", loadError);
                setError("Nie udało się załadować rankingu graczy.");
            } finally {
                if (active) {
                    setLoading(false);
                    setRatingLoading(false);
                }
            }
        }

        void fetchDirectory();

        return () => {
            active = false;
        };
    }, []);

    const filteredPlayers = players
        .filter((player) => {
            const matchesName = player.name?.toLocaleLowerCase("pl-PL")
                .includes(searchQuery.trim().toLocaleLowerCase("pl-PL"));
            const matchesTeam = !selectedTeam ||
                String(player.current_team?.id ?? "") === selectedTeam;

            return matchesName && matchesTeam;
        })
        .sort((first, second) => {
            const firstRating = first.rating == null
                ? null
                : Number(first.rating.toFixed(2));
            const secondRating = second.rating == null
                ? null
                : Number(second.rating.toFixed(2));

            if (firstRating == null && secondRating != null) return 1;
            if (firstRating != null && secondRating == null) return -1;

            const ratingDifference = (secondRating ?? 0) - (firstRating ?? 0);
            if (ratingDifference !== 0) return ratingDifference;
            if (first.faceitElo == null && second.faceitElo != null) return 1;
            if (first.faceitElo != null && second.faceitElo == null) return -1;

            return (Number(second.faceitElo) - Number(first.faceitElo)) ||
                (first.name ?? "").localeCompare(second.name ?? "", "pl-PL");
        });
    const featuredPlayers = filteredPlayers
        .filter((player) => player.rating != null)
        .slice(0, 3);
    const pageCount = Math.ceil(filteredPlayers.length / PAGE_SIZE);
    const pagePlayers = filteredPlayers.slice(
        (currentPage - 1) * PAGE_SIZE,
        currentPage * PAGE_SIZE,
    );

    return (
        <section className="min-w-0">
            <div className="mb-5 flex flex-col justify-between gap-3 sm:flex-row sm:items-end">
                <div className="grid w-full gap-3 sm:max-w-md sm:grid-cols-2">
                    <div className="flex min-w-0 flex-col gap-1">
                        <label htmlFor="search" className="flex items-center gap-1.5 text-xs font-medium text-gray-400">
                            <img src={filterIcon} alt="" aria-hidden="true" className="h-3.5 w-3.5 invert opacity-60" />
                            Wyszukaj gracza
                        </label>
                        <input
                            type="text"
                            id="search"
                            value={searchQuery}
                            onChange={(event) => {
                                setSearchQuery(event.target.value);
                                setCurrentPage(1);
                            }}
                            placeholder="Nazwa gracza"
                            className="w-full min-w-0 border p-2.5 text-sm"
                        />
                    </div>
                    <div className="flex min-w-0 flex-col gap-1">
                        <label htmlFor="team-select" className="text-xs font-medium text-gray-400">Drużyna</label>
                        <select
                            className="w-full min-w-0 border p-2.5 text-sm"
                            id="team-select"
                            value={selectedTeam}
                            onChange={(event) => {
                                setSelectedTeam(event.target.value);
                                setCurrentPage(1);
                            }}
                        >
                            <option value="">Wszystkie drużyny</option>
                            {teams.map((team) => (
                                <option key={team.id} value={team.id}>
                                    {team.name}
                                </option>
                            ))}
                        </select>
                    </div>
                </div>
            </div>

            {ratingLoading && (
                <p role="status" className="mb-3 text-sm text-gray-400">
                    Ładowanie zapisanych ratingów i ELO FACEIT...
                </p>
            )}

            {ratingError && (
                <p role="status" className="mb-3 text-sm text-amber-300">{ratingError}</p>
            )}

            {!loading && !ratingLoading && !error && featuredPlayers.length > 0 && (
                <section className="mb-6">
                    <div className="grid min-w-0 gap-3 xl:grid-cols-2 2xl:grid-cols-3 2xl:items-end">
                        {featuredPlayers.map((player, index) => {
                            const rank = index + 1;
                            const team = player.current_team;
                            const teamLogoUrl = team?.logo
                                ? supabase.storage.from("logos").getPublicUrl(team.logo).data.publicUrl
                                : null;
                            const faceitLevelIcon = player.faceitLevel
                                ? faceitLevelIcons[`../../assets/faceit-${player.faceitLevel}lvl.png`]
                                : null;
                            const cardTone = [
                                "border-amber-300/30 bg-gradient-to-br from-amber-400/[0.12] via-bg to-bg shadow-[0_8px_28px_rgb(251_191_36/8%)]",
                                "border-slate-300/25 bg-gradient-to-br from-slate-300/[0.09] via-bg to-bg",
                                "border-orange-400/25 bg-gradient-to-br from-orange-400/[0.09] via-bg to-bg",
                            ][index];
                            const badgeTone = [
                                "border-amber-300/40 bg-gradient-to-br from-amber-300/25 to-amber-600/10 text-amber-200",
                                "border-slate-300/40 bg-gradient-to-br from-slate-200/20 to-slate-500/10 text-slate-200",
                                "border-orange-400/40 bg-gradient-to-br from-orange-300/20 to-orange-700/10 text-orange-200",
                            ][index];
                            const podiumOrder = featuredPlayers.length === 3
                                ? [
                                    "xl:col-span-2 xl:order-1 2xl:col-span-1 2xl:order-2 2xl:-translate-y-2",
                                    "xl:order-2 2xl:order-1",
                                    "xl:order-3",
                                ][index]
                                : "";

                            return (
                                <Link
                                    key={player.id}
                                    to="/player"
                                    state={{ id: player.id }}
                                    aria-label={`${rank}. miejsce: ${player.name}, rating ${player.rating.toFixed(2)}`}
                                    className={`group relative isolate flex min-h-60 min-w-0 flex-col justify-between overflow-hidden rounded-sm border p-4 transition duration-200 hover:-translate-y-1 hover:border-white/30 sm:p-5 ${cardTone
                                        } ${podiumOrder}`}
                                >
                                    {teamLogoUrl && (
                                        <img
                                            src={teamLogoUrl}
                                            alt=""
                                            aria-hidden="true"
                                            className="pointer-events-none absolute -right-4 -top-3 z-0 h-44 w-44 object-contain opacity-[0.12] transition-opacity group-hover:opacity-[0.18]"
                                        />
                                    )}
                                    <span
                                        aria-hidden="true"
                                        className="pointer-events-none absolute inset-0 z-0 bg-gradient-to-r from-bg via-bg/75 to-transparent"
                                    />
                                    <div className="relative z-10">
                                        <div className="flex items-start justify-between gap-3">
                                            <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full border text-sm font-extrabold tabular-nums ${badgeTone}`}>
                                                {rank}
                                            </span>
                                        </div>
                                        <h3 className={`mt-4 break-words font-bold text-white ${rank === 1 ? "text-2xl" : "text-xl"}`}>
                                            {player.name}
                                        </h3>
                                        <div className="mt-2 flex min-w-0 items-center gap-2 text-xs text-gray-400">
                                            {teamLogoUrl ? (
                                                <img
                                                    src={teamLogoUrl}
                                                    alt={team?.name ?? "Logo drużyny"}
                                                    className="h-6 w-6 shrink-0 object-contain"
                                                />
                                            ) : (
                                                <span className="h-6 w-6 shrink-0 rounded-full bg-white/[0.06]" />
                                            )}
                                            <span className="min-w-0 truncate">
                                                {team?.name ?? (player.coach_teams?.length ? "Coach" : "Bez drużyny")}
                                            </span>
                                            {player.coach_teams?.length > 0 && <CoachBadge />}
                                        </div>
                                    </div>
                                    <dl className="relative z-10 mt-6 grid grid-cols-2 gap-2">
                                        <div className="min-w-0 pt-2">
                                            <dt className="text-[9px] font-semibold uppercase tracking-wider text-gray-500">
                                                Rating
                                            </dt>
                                            <dd className="mt-1 truncate text-lg font-bold tabular-nums text-white">
                                                {player.rating.toFixed(2)}
                                            </dd>
                                        </div>
                                        <div className="min-w-0 pt-2">
                                            <dt className="text-[9px] font-semibold uppercase tracking-wider text-gray-500">
                                                FACEIT ELO
                                            </dt>
                                            <dd className="mt-1 truncate text-lg font-bold tabular-nums text-white">
                                                {player.faceitElo ?? "-"}
                                            </dd>
                                        </div>
                                    </dl>
                                </Link>
                            );
                        })}
                    </div>
                </section>
            )}

            <div className="overflow-x-auto">
                <table className="w-full min-w-[640px] border-collapse bg-bg text-left">
                    <thead>
                        <tr className="border-b border-white/10 text-[11px] font-semibold uppercase tracking-wider text-gray-500">
                            <th className="px-3 py-3 text-right font-semibold">#</th>
                            <th className="px-3 py-3 font-semibold">Gracz</th>
                            <th className="px-3 py-3 text-right font-semibold">Rating</th>
                            <th className="px-3 py-3 text-right font-semibold">FACEIT</th>
                            <th className="px-3 py-3 text-right font-semibold">Drużyna</th>
                        </tr>
                    </thead>
                    <tbody>
                        {loading && (
                            <tr>
                                <td colSpan="5" className="px-3 py-8 text-center text-sm text-gray-400">
                                    Ładowanie graczy i ratingów...
                                </td>
                            </tr>
                        )}

                        {error && (
                            <tr>
                                <td colSpan="5" className="px-3 py-8 text-center text-sm text-red-300">
                                    Błąd ładowania graczy: {error}
                                </td>
                            </tr>
                        )}

                        {!loading && !error && filteredPlayers.length === 0 && (
                            <tr>
                                <td colSpan="5" className="px-3 py-8 text-center text-sm text-gray-400">
                                    {players.length === 0 ? "Nie znaleziono graczy." : "Brak graczy pasujących do wyszukiwania."}
                                </td>
                            </tr>
                        )}

                        {!loading &&
                            !error &&
                            pagePlayers.map((player, index) => (
                                <Row
                                    key={player.id}
                                    id={player.id}
                                    rank={(currentPage - 1) * PAGE_SIZE + index + 1}
                                    name={player.name}
                                    team={player.current_team?.name ?? (player.coach_teams?.length ? "Coach" : null)}
                                    isCoach={Boolean(player.coach_teams?.length)}
                                    rating={player.rating}
                                    faceitElo={player.faceitElo}
                                    faceitLevel={player.faceitLevel}
                                />
                            ))}
                    </tbody>
                </table>
            </div>
            {!loading && !error && (
                <Pagination
                    currentPage={currentPage}
                    pageCount={pageCount}
                    itemCount={pagePlayers.length}
                    onPageChange={setCurrentPage}
                />
            )}
        </section>
    );
};

export default Table;

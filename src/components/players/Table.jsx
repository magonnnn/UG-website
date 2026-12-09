import Row from "./Row.jsx";
import { useState, useEffect } from "react";
import { supabase } from "../../lib/supabaseClient";
import filterIcon from "../../assets/filter.svg";
import Pagination from "../Pagination";

const PAGE_SIZE = 25;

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
                                name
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

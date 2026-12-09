import { useEffect, useState } from "react";
import { supabase } from "../lib/supabaseClient"
import { Link } from "react-router-dom";
import rankingIcon from "../assets/ranking.svg";
import matchIcon from "../assets/match.svg";
import { getMatchTeamScore } from "../lib/matchScore";
import clockIcon from "../assets/clock.svg";
import awardsIcon from "../assets/awards.svg";

const RightBar = () => {
    const [teams, setTeams] = useState([]);
    const [matches, setMatches] = useState([]);
    const [matchesLoading, setMatchesLoading] = useState(true);
    const [matchesError, setMatchesError] = useState("");
    const [topPolls, setTopPolls] = useState([]);
    const [pollsLoading, setPollsLoading] = useState(true);
    const [pollsError, setPollsError] = useState("");

    useEffect(() => {
        const loadTopTeams = async () => {
            const { data, error } = await supabase
                .from("teams")
                .select(`
                    *
                `)
                .order("points", { ascending: false })
                .limit(5);

            if (error) {
                console.error("Error loading transfers:", error.message);
                return;
            }

            setTeams(data ?? []);
        };

        loadTopTeams();
    }, []);

    useEffect(() => {
        let active = true;

        const loadTopPolls = async () => {
            const [pollsResult, resultsResult] = await Promise.all([
                supabase
                    .from("polls")
                    .select("id, title, created_at")
                    .order("created_at", { ascending: false }),
                supabase.rpc("get_poll_results"),
            ]);

            if (!active) return;
            if (pollsResult.error || resultsResult.error) {
                const error = pollsResult.error ?? resultsResult.error;
                console.error("Error loading top polls:", error.message);
                setPollsError("Nie udało się załadować ankiet.");
                setPollsLoading(false);
                return;
            }

            const resultsByPoll = new Map();
            (resultsResult.data ?? []).forEach((row) => {
                const options = resultsByPoll.get(String(row.poll_id)) ?? [];
                options.push({
                    id: row.option_id,
                    name: row.option_name,
                    votes: Number(row.vote_count) || 0,
                    totalVotes: Number(row.total_votes) || 0,
                });
                resultsByPoll.set(String(row.poll_id), options);
            });

            const rankedPolls = (pollsResult.data ?? [])
                .map((poll) => {
                    const options = resultsByPoll.get(String(poll.id)) ?? [];
                    options.sort((first, second) =>
                        second.votes - first.votes || Number(first.id) - Number(second.id)
                    );
                    return {
                        ...poll,
                        totalVotes: options[0]?.totalVotes ?? 0,
                        winner: options[0]?.totalVotes > 0 ? options[0] : null,
                    };
                })
                .sort((first, second) =>
                    second.totalVotes - first.totalVotes ||
                    new Date(second.created_at).getTime() - new Date(first.created_at).getTime()
                )
                .slice(0, 5);

            setTopPolls(rankedPolls);
            setPollsLoading(false);
        };

        void loadTopPolls();
        window.addEventListener("polls-updated", loadTopPolls);
        return () => {
            active = false;
            window.removeEventListener("polls-updated", loadTopPolls);
        };
    }, []);

    useEffect(() => {
        let active = true;
        let refreshInProgress = false;
        let syncInterval;

        const queryTodayMatches = async () => {
            const today = new Date();
            today.setHours(0, 0, 0, 0);

            const tomorrow = new Date(today);
            tomorrow.setDate(tomorrow.getDate() + 1);

            const { data, error } = await supabase
                .from("matches")
                .select(`
                    id,
                    time,
                    team_2_name,
                    team_2_logo_url,
                    faceit_match_id,
                    team_1_score,
                    team_2_score,
                    team_1_map_score,
                    team_2_map_score,
                    finished,
                    cancelled,
                    league:tournaments!matches_league_fkey(
                        name
                    ),
                    team_1:teams!matches_team_1_id_fkey(
                        id,
                        name,
                        logo,
                        faceit_id
                    ),
                    team_2:teams!matches_team_2_id_fkey(
                        id,
                        name,
                        logo,
                        faceit_id
                    )
                    `)
                .gte("time", today.toISOString())
                .lt("time", tomorrow.toISOString())
                .eq("cancelled", false)
                .eq("finished", true)
                .not("team_1_score", "is", null)
                .not("team_2_score", "is", null)
                .order("time", { ascending: true });

            if (!active) return null;

            if (error) {
                console.error("Error loading matches:", error.message);
                setMatchesError("Nie udało się załadować meczów.");
                setMatchesLoading(false);
                return null;
            }

            setMatches(
                (data ?? []).filter(
                    (match) =>
                        match.finished &&
                        !match.cancelled &&
                        match.team_1_score != null &&
                        match.team_2_score != null
                )
            );
            setMatchesLoading(false);
            return data ?? [];
        }


        const refreshMatches = async () => {
            if (!active || refreshInProgress || document.hidden) return;

            refreshInProgress = true;

            try {
                await queryTodayMatches();
                if (!active) return;

                const { data: faceitTeams, error: teamsError } = await supabase
                    .from("teams")
                    .select("id, name, faceit_id")
                    .not("faceit_id", "is", null);

                if (teamsError) {
                    console.error(
                        "Error loading teams for ESEA match sync:",
                        teamsError.message
                    );
                    return;
                }

                await Promise.all(
                    (faceitTeams ?? [])
                        .filter((team) => team.faceit_id)
                        .map(async (team) => {
                            try {
                                const { data: syncData, error: syncError } =
                                    await supabase.functions.invoke(
                                        "faceit-team-league",
                                        {
                                            body: {
                                                action: "sync-fixtures",
                                                faceitId: team.faceit_id,
                                                teamId: String(team.id),
                                            },
                                        }
                                    );

                                if (syncError || syncData?.error) {
                                    console.error(
                                        `ESEA rightbar match sync failed for ${team.name}:`,
                                        syncError ?? syncData.error
                                    );
                                }
                            } catch (syncError) {
                                console.error(
                                    `ESEA rightbar match sync failed for ${team.name}:`,
                                    syncError
                                );
                            }
                        })
                );

                if (active) {
                    await queryTodayMatches();
                }
            } finally {
                refreshInProgress = false;
            }
        };


        void refreshMatches();
        syncInterval = window.setInterval(() => {
            void refreshMatches();
        }, 15 * 1000);

        return () => {
            active = false;
            if (syncInterval) window.clearInterval(syncInterval);
        };
    }, []);

    const getLogoUrl = (logo) => {
        if (!logo) return null;

        return supabase.storage
            .from("logos")
            .getPublicUrl(logo)
            .data.publicUrl;
    };



    return (
        <aside className="min-w-0 space-y-4 p-3 sm:p-4">
            <section className="overflow-hidden border border-white/10 bg-bg">
                <h2 className="flex items-center gap-2 border-b border-white/10 px-4 py-3 text-xs font-bold uppercase tracking-wider text-gray-300">
                    <img src={rankingIcon} alt="" aria-hidden="true" className="h-4 w-4 invert opacity-60" />
                    <Link to="/ranking" className="text-gray-400 transition-colors hover:text-white">
                        Ranking Podziemia
                    </Link>
                </h2>
                <div className="grid gap-2 p-2">
                    {teams.length === 0 ? (
                        <p className="px-4 py-4 text-sm text-gray-400">Brak drużyn w rankingu.</p>
                    ) : (
                        teams.map((team, index) => (
                            <Link
                                to="/team"
                                state={{ id: team.id }}
                                key={team.id}
                                className="flex min-w-0 items-center gap-3 border border-white/[0.07] bg-white/[0.025] px-3 py-3 transition-colors hover:border-white/[0.14] hover:bg-white/[0.05]"
                            >
                                <span className="w-4 shrink-0 text-xs font-bold text-gray-500">{index + 1}</span>
                                {team.logo ? (
                                    <img src={getLogoUrl(team.logo)} alt="" className="h-7 w-7 shrink-0 object-contain" />
                                ) : (
                                    <span className="h-7 w-7 shrink-0 rounded-full bg-white/[0.06]" />
                                )}
                                <span className="min-w-0 flex-1 truncate text-sm font-medium text-white">{team.name}</span>
                                <span className="shrink-0 text-xs text-gray-500">{team.points ?? 0} pkt</span>
                            </Link>
                        ))
                    )}
                </div>
            </section>

            <section className="overflow-hidden border border-white/10 bg-bg">
                <h2 className="flex items-center gap-2 border-b border-white/10 px-4 py-3 text-xs font-bold uppercase tracking-wider text-gray-300">
                    <img src={matchIcon} alt="" aria-hidden="true" className="h-4 w-4 invert opacity-60" />
                    <Link to="/matches" className="text-gray-400 transition-colors hover:text-white">
                        Wyniki dzisiejszych meczów
                    </Link>
                </h2>
                {matchesLoading ? (
                    <p className="px-4 py-4 text-sm text-gray-400">Ładowanie meczów...</p>
                ) : matchesError ? (
                    <p className="px-4 py-4 text-sm text-red-300">{matchesError}</p>
                ) : matches.length === 0 ? (
                    <p className="px-4 py-4 text-sm text-gray-400">Brak dzisiejszych meczów.</p>
                ) : (
                    <div className="grid gap-2 p-2">
                        {matches.map((match) => {
                            const team1Name = match.team_1?.name ?? "Drużyna 1";
                            const team2Name =
                                match.team_2?.name ?? match.team_2_name ?? "Drużyna 2";
                            const leagueName =
                                match.league?.name ?? (match.faceit_match_id ? "ESEA" : "Mecz");

                            return (
                                <Link
                                    to="/match"
                                    state={{ id: match.id }}
                                    key={match.id}
                                    className="group min-w-0 border border-white/[0.07] bg-white/[0.025] px-3 py-3 transition-colors hover:border-white/[0.14] hover:bg-white/[0.05]"
                                    aria-label={`${team1Name} versus ${team2Name}, ${match.time ? new Date(match.time).toLocaleTimeString("pl-PL", { hour: "2-digit", minute: "2-digit" }) : "godzina nieznana"}, ${leagueName}`}
                                >
                                    <div className="flex min-w-0 items-center justify-between gap-3">
                                        <div className="flex min-w-0 flex-1 flex-col gap-1 text-sm text-white">
                                            {[match.team_1, match.team_2].map((team, index) => {
                                                const name = index === 0 ? team1Name : team2Name;
                                                const score = index === 0
                                                    ? getMatchTeamScore(match, 0)
                                                    : getMatchTeamScore(match, 1);
                                                const logoUrl = getLogoUrl(team?.logo) ??
                                                    (index === 1 ? match.team_2_logo_url : null);

                                                return (
                                                    <div
                                                        key={team?.id ?? name}
                                                        className="flex min-w-0 items-center gap-2"
                                                    >
                                                        {logoUrl ? (
                                                            <img
                                                                src={logoUrl}
                                                                alt=""
                                                                aria-hidden="true"
                                                                className="h-5 w-5 shrink-0 object-contain"
                                                            />
                                                        ) : (
                                                            <span
                                                                className="h-5 w-5 shrink-0 rounded-full bg-white/[0.06]"
                                                                aria-hidden="true"
                                                            />
                                                        )}
                                                        <span className="min-w-0 flex-1 truncate font-medium">
                                                            {name}
                                                        </span>
                                                        <span className="shrink-0 font-semibold tabular-nums text-gray-300">
                                                            {score === "-" ? "" : score}
                                                        </span>
                                                    </div>
                                                );
                                            })}
                                        </div>
                                        <div className="flex min-w-0 shrink-0 flex-col items-end gap-2 border-l border-white/[0.08] pl-3">
                                            <time className="flex items-center gap-1.5 text-xs font-medium tabular-nums text-gray-300">
                                                <img
                                                    src={clockIcon}
                                                    alt=""
                                                    aria-hidden="true"
                                                    className="h-3 w-3 invert opacity-50"
                                                />
                                                {match.time
                                                    ? new Date(match.time).toLocaleTimeString("pl-PL", {
                                                        hour: "2-digit",
                                                        minute: "2-digit",
                                                    })
                                                    : "-"}
                                            </time>
                                            <span
                                                className="max-w-24 truncate text-xs text-gray-500"
                                                title={leagueName}
                                            >
                                                {leagueName}
                                            </span>
                                        </div>
                                    </div>
                                </Link>
                            );
                        })}
                    </div>
                )}
            </section>
            <section className="overflow-hidden border border-white/10 bg-bg">
                <h2 className="flex items-center gap-2 border-b border-white/10 px-4 py-3 text-xs font-bold uppercase tracking-wider text-gray-300">
                    <img src={awardsIcon} alt="" aria-hidden="true" className="h-4 w-4 invert opacity-60" />
                    <Link to="/awards" className="text-gray-400 transition-colors hover:text-white">
                        UG Awards 2026
                    </Link>
                </h2>
                {pollsLoading ? (
                    <p className="px-4 py-4 text-sm text-gray-400">Ładowanie ankiet...</p>
                ) : pollsError ? (
                    <p role="status" className="px-4 py-4 text-sm text-red-300">{pollsError}</p>
                ) : topPolls.length === 0 ? (
                    <p className="px-4 py-4 text-sm text-gray-400">Brak ankiet.</p>
                ) : (
                    <ol className="grid gap-2 p-2">
                        {topPolls.map((poll, index) => {
                            const percentage = poll.totalVotes > 0 && poll.winner
                                ? (poll.winner.votes / poll.totalVotes) * 100
                                : 0;

                            return (
                                <li key={poll.id}>
                                    <Link
                                        to="/awards"
                                        className="block border border-white/[0.07] bg-white/[0.025] px-3 py-3 transition-colors hover:border-white/[0.14] hover:bg-white/[0.05]"
                                    >
                                        <span className="flex items-start gap-2">
                                            <span className="w-4 shrink-0 text-xs font-bold text-gray-500">
                                                {index + 1}
                                            </span>
                                            <span className="min-w-0 flex-1">
                                                <span className="block break-words text-sm font-medium text-white">
                                                    {poll.title}
                                                </span>
                                                {poll.winner ? (
                                                    <>
                                                        <span className="mt-1 flex items-center justify-between gap-2 text-xs text-gray-400">
                                                            <span className="min-w-0 truncate">{poll.winner.name}</span>
                                                            <span className="shrink-0 tabular-nums">{percentage.toFixed(1)}%</span>
                                                        </span>
                                                        <span
                                                            role="progressbar"
                                                            aria-label={`${poll.winner.name}: ${percentage.toFixed(1)}% głosów`}
                                                            aria-valuemin={0}
                                                            aria-valuemax={100}
                                                            aria-valuenow={Math.round(percentage)}
                                                            className="mt-2 block h-1 w-full overflow-hidden rounded-full bg-white/10"
                                                        >
                                                            <span
                                                                aria-hidden="true"
                                                                className="block h-full rounded-full bg-gradient-to-r from-primary to-[#8f1b25]"
                                                                style={{ width: `${percentage}%` }}
                                                            />
                                                        </span>
                                                    </>
                                                ) : (
                                                    <span className="mt-1 block text-xs text-gray-400">Brak głosów</span>
                                                )}
                                                <span className="mt-1 block text-[11px] text-gray-500">
                                                    {poll.totalVotes} {poll.totalVotes === 1 ? "głos" : "głosów"}
                                                </span>
                                            </span>
                                        </span>
                                    </Link>
                                </li>
                            );
                        })}
                    </ol>
                )}
            </section>
        </aside>
    )
}

export default RightBar;
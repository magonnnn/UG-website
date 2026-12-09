import Row from "./Row.jsx"
import { useState, useEffect, useRef } from 'react';
import { supabase } from "../../lib/supabaseClient";
import { Link } from "react-router-dom";
import filterIcon from "../../assets/filter.svg";
import Pagination from "../Pagination";

const PAGE_SIZE = 25;

const Table = () => {

    const [teams, setTeams] = useState([]);
    const [eseaRecords, setEseaRecords] = useState({});
    const [error, setError] = useState("");
    const [loading, setLoading] = useState(true);
    const [filterInput, setFilterInput] = useState("")
    const [currentPage, setCurrentPage] = useState(1);
    const requestedEseaTeamIds = useRef(new Set());
    const isMounted = useRef(false);

    useEffect(() => {
        isMounted.current = true;
        return () => {
            isMounted.current = false;
        };
    }, []);

    useEffect(() => {
        async function fetchTeams() {
            const { data, error } = await supabase
                .from("teams")
                .select("*, coach:players!teams_coach_id_fkey(id, name)")
                .order("points", { ascending: false });

            if (error) {
                setError(error.message);
            } else {
                setTeams(data ?? []);
            }

            setLoading(false);
        }

        fetchTeams();
    }, []);

    useEffect(() => {
        const teamsToFetch = teams
            .filter((team) =>
                team.name?.toLowerCase().includes((filterInput ?? "").toLowerCase())
            )
            .slice(0, 3)
            .filter((team) =>
                team.faceit_id && !requestedEseaTeamIds.current.has(String(team.id))
            );

        if (teamsToFetch.length === 0) return;

        teamsToFetch.forEach((team) => {
            requestedEseaTeamIds.current.add(String(team.id));
        });
        setEseaRecords((current) => ({
            ...current,
            ...Object.fromEntries(teamsToFetch.map((team) => [
                String(team.id),
                { status: "loading" },
            ])),
        }));

        async function fetchEseaRecords() {
            const records = await Promise.all(teamsToFetch.map(async (team) => {
                try {
                    const { data, error } = await supabase.functions.invoke(
                        "faceit-team-league",
                        { body: { action: "profile", faceitId: team.faceit_id } }
                    );

                    if (error) throw error;
                    if (data?.error) throw new Error(data.error);

                    const standing = data?.payload?.season_standing;
                    if (!standing || (standing.wins == null && standing.losses == null)) {
                        return [String(team.id), { status: "unavailable" }];
                    }

                    return [String(team.id), {
                        status: "available",
                        wins: standing.wins ?? "-",
                        losses: standing.losses ?? "-",
                    }];
                } catch (eseaError) {
                    console.error(`Error loading ESEA record for ${team.name}:`, eseaError);
                    return [String(team.id), { status: "error" }];
                }
            }));

            if (!isMounted.current) return;
            setEseaRecords((current) => ({
                ...current,
                ...Object.fromEntries(records),
            }));
        }

        void fetchEseaRecords();
    }, [teams, filterInput]);

    const updateDisplay = (value) => {
        setFilterInput(value);
        setCurrentPage(1);
    }
    const filteredTeams = teams.filter((team) =>
        team.name?.toLowerCase().includes((filterInput ?? "").toLowerCase())
    );
    const featuredTeams = filteredTeams.slice(0, 3);
    const pageCount = Math.ceil(filteredTeams.length / PAGE_SIZE);
    const pageTeams = filteredTeams.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);

    return (
        <section className="min-w-0">
            <div className="mb-5 flex flex-col justify-between gap-3 sm:flex-row sm:items-end">
                <form className="flex w-full flex-col gap-1 sm:max-w-xs">
                    <label htmlFor="search" className="flex items-center gap-1.5 text-xs font-medium text-gray-400">
                        <img src={filterIcon} alt="" aria-hidden="true" className="h-3.5 w-3.5 invert opacity-60" />
                        Wyszukaj drużynę
                    </label>
                    <input
                        type="text"
                        id="search"
                        onChange={(event) => updateDisplay(event.target.value)}
                        placeholder="Nazwa drużyny"
                        className="w-full min-w-0 border p-2.5 text-sm sm:max-w-xs"
                    />
                </form>
            </div>
            {!loading && !error && featuredTeams.length > 0 && (
                <section className="mb-6">
                    <div className="grid min-w-0 gap-3 xl:grid-cols-2 2xl:grid-cols-3 2xl:items-end">
                        {featuredTeams.map((team, index) => {
                            const rank = index + 1;
                            const teamLogoUrl = team.logo
                                ? supabase.storage.from("logos").getPublicUrl(team.logo).data.publicUrl
                                : null;
                            const eseaRecord = eseaRecords[String(team.id)];
                            const eseaRecordText = eseaRecord?.status === "available"
                                ? `${eseaRecord.wins}-${eseaRecord.losses}`
                                : eseaRecord?.status === "loading" || (!eseaRecord && team.faceit_id)
                                    ? "Ładowanie..."
                                    : "Brak danych";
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
                            const podiumOrder = featuredTeams.length === 3
                                ? [
                                    "xl:col-span-2 xl:order-1 2xl:col-span-1 2xl:order-2 2xl:-translate-y-2",
                                    "xl:order-2 2xl:order-1",
                                    "xl:order-3",
                                ][index]
                                : "";

                            return (
                                <Link
                                    key={team.id}
                                    to="/team"
                                    state={{ id: team.id }}
                                    aria-label={`${rank}. miejsce: ${team.name}, ${team.points ?? 0} punktów`}
                                    className={`group relative isolate flex min-h-60 min-w-0 flex-col justify-between overflow-hidden rounded-sm border p-4 transition duration-200 hover:-translate-y-1 hover:border-white/30 sm:p-5 ${cardTone} ${podiumOrder}`}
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
                                        <div className="mt-4 flex min-w-0 items-center gap-3">
                                            {teamLogoUrl ? (
                                                <img
                                                    src={teamLogoUrl}
                                                    alt={`${team.name} logo`}
                                                    className="h-12 w-12 shrink-0 object-contain"
                                                />
                                            ) : (
                                                <span className="h-12 w-12 shrink-0 rounded-full bg-white/[0.06]" />
                                            )}
                                            <h3 className={`min-w-0 break-words font-bold text-white ${rank === 1 ? "text-2xl" : "text-xl"}`}>
                                                {team.name}
                                            </h3>
                                        </div>
                                    </div>
                                    <dl className="relative z-10 mt-6 grid grid-cols-2 gap-3">
                                        <div className="min-w-0 pt-2">
                                            <dt className="text-[9px] font-semibold uppercase tracking-wider text-gray-500">
                                                Punkty
                                            </dt>
                                            <dd className="mt-1 truncate text-lg font-bold tabular-nums text-white">
                                                {team.points ?? 0}
                                            </dd>
                                        </div>
                                        <div className="min-w-0 pt-2">
                                            <dt className="text-[9px] font-semibold uppercase tracking-wider text-gray-500">
                                                Bilans ESEA
                                            </dt>
                                            <dd className="mt-1 truncate text-lg font-bold tabular-nums text-white">
                                                {eseaRecordText}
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
                <table className="w-full min-w-[320px] border-collapse text-left sm:min-w-[480px] bg-bg border border-white/10">
                    <thead>
                        <tr className="border-b border-white/10 text-[11px] font-semibold uppercase tracking-wider text-gray-500">
                            <th className="w-12 px-3 py-3 font-semibold">#</th>
                            <th className="w-14 px-2 py-3 font-semibold" aria-label="Logo" />
                            <th className="px-3 py-3 font-semibold">Drużyna</th>
                            <th className="w-24 px-3 py-3 text-right font-semibold">Punkty</th>
                            <th className="hidden px-3 py-3 font-semibold sm:table-cell">Skład</th>
                        </tr>
                    </thead>
                    <tbody>
                        {loading && (<tr>
                            <td colSpan="5" className="px-3 py-8 text-center text-sm text-gray-400">Ładowanie drużyn...</td>
                        </tr>
                        )}
                        {error && (<tr>
                            <td colSpan="5" className="px-3 py-8 text-center text-sm text-red-300">Błąd ładowania drużyn: {error}</td>
                        </tr>
                        )}

                        {!loading && !error && teams.length === 0 && (
                            <tr>
                                <td colSpan="5" className="px-3 py-8 text-center text-sm text-gray-400">Nie znaleziono drużyn.</td>
                            </tr>
                        )}

                        {!loading && !error && pageTeams
                            .map((team, i) => (
                                <Row
                                    key={team.id}
                                    id={team.id}
                                    ite={(currentPage - 1) * PAGE_SIZE + i}
                                    team={team.name}
                                    points={team.points}
                                    roster={team.roster}
                                    coach={team.coach}
                                    logo={
                                        team.logo
                                            ? supabase.storage
                                                .from("logos")
                                                .getPublicUrl(team.logo).data.publicUrl
                                            : null
                                    }
                                />
                            ))}
                    </tbody>
                </table>
            </div>
            {!loading && !error && (
                <Pagination
                    currentPage={currentPage}
                    pageCount={pageCount}
                    itemCount={pageTeams.length}
                    onPageChange={setCurrentPage}
                />
            )}
        </section>
    )
}

export default Table;
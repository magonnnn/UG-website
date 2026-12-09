import { useCallback, useEffect, useState } from "react";
import { supabase } from "../lib/supabaseClient";

const podiumStyles = [
    "border-amber-300/40 bg-gradient-to-br from-amber-300/25 to-amber-600/10 text-amber-200",
    "border-slate-300/40 bg-gradient-to-br from-slate-200/20 to-slate-500/10 text-slate-200",
    "border-orange-400/40 bg-gradient-to-br from-orange-300/20 to-orange-700/10 text-orange-200",
];

const Awards = () => {
    const [polls, setPolls] = useState([]);
    const [myVotes, setMyVotes] = useState({});
    const [selectedOptions, setSelectedOptions] = useState({});
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");
    const [votingPollId, setVotingPollId] = useState(null);

    const loadPolls = useCallback(async () => {
        setLoading(true);
        setError("");

        const [pollsResult, resultsResult, sessionResult] = await Promise.all([
            supabase
                .from("polls")
                .select("id, created_at, title, description, is_closed, poll_options(id, name)")
                .order("created_at", { ascending: false }),
            supabase.rpc("get_poll_results"),
            supabase.auth.getSession(),
        ]);

        if (pollsResult.error) {
            console.error("Error loading polls:", pollsResult.error.message);
            setError("Nie udało się załadować ankiet.");
            setLoading(false);
            return false;
        }
        if (resultsResult.error) {
            console.error("Error loading poll results:", resultsResult.error.message);
            setError("Nie udało się załadować wyników ankiet.");
            setLoading(false);
            return false;
        }
        if (sessionResult.error) {
            console.error("Error checking poll voter session:", sessionResult.error.message);
            setError("Nie udało się sprawdzić sesji użytkownika.");
            setLoading(false);
            return false;
        }

        const voterId = sessionResult.data.session?.user.id;
        let votes = [];
        if (voterId) {
            const votesResult = await supabase
                .from("poll_votes")
                .select("poll_id, option_id")
                .eq("user_id", voterId);

            if (votesResult.error) {
                console.error("Error loading current user's poll votes:", votesResult.error.message);
                setError("Nie udało się sprawdzić oddanych głosów.");
                setLoading(false);
                return false;
            }
            votes = votesResult.data ?? [];
        }

        const resultsByPoll = new Map();
        (resultsResult.data ?? []).forEach((row) => {
            const options = resultsByPoll.get(String(row.poll_id)) ?? [];
            options.push({
                id: row.option_id,
                name: row.option_name,
                votes: Number(row.vote_count) || 0,
            });
            resultsByPoll.set(String(row.poll_id), options);
        });

        setPolls((pollsResult.data ?? []).map((poll) => {
            const results = resultsByPoll.get(String(poll.id)) ?? [];
            const voteCounts = new Map(results.map((option) => [String(option.id), option.votes]));

            return {
                ...poll,
                totalVotes: Number(resultsResult.data?.find(
                    (row) => String(row.poll_id) === String(poll.id)
                )?.total_votes) || 0,
                options: (poll.poll_options ?? [])
                    .map((option) => ({
                        ...option,
                        votes: voteCounts.get(String(option.id)) ?? 0,
                    }))
                    .sort((first, second) =>
                        second.votes - first.votes || Number(first.id) - Number(second.id)
                    ),
            };
        }));
        setMyVotes(Object.fromEntries(
            votes.map((vote) => [String(vote.poll_id), vote.option_id])
        ));
        setLoading(false);
        return true;
    }, []);

    useEffect(() => {
        void Promise.resolve().then(loadPolls);
    }, [loadPolls]);

    const login = async () => {
        const { error: loginError } = await supabase.auth.signInWithOAuth({
            provider: "discord",
            options: {
                redirectTo: `${window.location.origin}${import.meta.env.BASE_URL}`,
            },
        });

        if (loginError) {
            console.error("Error signing in to vote:", loginError.message);
            setNotice("Nie udało się rozpocząć logowania przez Discord.");
        }
    };

    const vote = async (poll) => {
        const optionId = selectedOptions[String(poll.id)];
        if (!optionId) {
            setNotice("Najpierw wybierz odpowiedź.");
            return;
        }

        setVotingPollId(String(poll.id));
        setNotice("");

        const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
        if (sessionError) {
            console.error("Error checking voter session:", sessionError.message);
            setNotice("Nie udało się sprawdzić sesji użytkownika.");
            setVotingPollId(null);
            return;
        }
        if (!sessionData.session?.user) {
            setNotice("Zaloguj się przez Discord, aby zagłosować.");
            setVotingPollId(null);
            return;
        }

        const { error: voteError } = await supabase.rpc("cast_poll_vote", {
            p_poll_id: poll.id,
            p_option_id: optionId,
        });

        if (voteError) {
            console.error("Error submitting poll vote:", voteError.message);
            setNotice(voteError.message.includes("already voted")
                ? "Oddano już głos w tej ankiecie."
                : voteError.message.includes("closed")
                    ? "Ta ankieta jest już zamknięta."
                    : "Nie udało się zapisać głosu. Spróbuj ponownie.");
        } else {
            setNotice("Twój głos został zapisany.");
            window.dispatchEvent(new Event("polls-updated"));
            await loadPolls();
        }
        setVotingPollId(null);
    };

    return (
        <section className="min-w-0">

            {notice && (
                <p role="status" aria-live="polite" className="mb-4 text-sm text-amber-300">
                    {notice}
                    {notice.includes("Zaloguj się") && (
                        <button
                            type="button"
                            onClick={login}
                            className="ml-2 font-semibold text-white underline underline-offset-2"
                        >
                            Zaloguj przez Discord
                        </button>
                    )}
                </p>
            )}

            {loading ? (
                <p className="py-8 text-center text-sm text-gray-400">Ładowanie ankiet...</p>
            ) : error ? (
                <p role="status" className="border border-red-400/20 p-4 text-sm text-red-300">
                    {error}
                </p>
            ) : polls.length === 0 ? (
                <p className="border border-white/10 p-4 text-sm text-gray-400">
                    Nie ma jeszcze żadnych ankiet.
                </p>
            ) : (
                <div className="grid min-w-0 grid-cols-1 gap-4 md:grid-cols-2">
                    {polls.map((poll) => {
                        const votedOptionId = myVotes[String(poll.id)];
                        const hasVoted = votedOptionId != null;
                        const selectedOptionId = selectedOptions[String(poll.id)];

                        return (
                            <article
                                key={poll.id}
                                className="min-w-0 border border-white/10 bg-bg p-4 sm:p-5"
                            >
                                <div className="flex items-start justify-between gap-3">
                                    <h2 className="break-words text-lg font-bold text-white">
                                        {poll.title}
                                    </h2>
                                    <span className={`shrink-0 rounded px-2 py-1 text-[10px] font-bold uppercase tracking-wider ${poll.is_closed
                                        ? "bg-white/10 text-gray-400"
                                        : "bg-emerald-500/10 text-emerald-300"
                                        }`}>
                                        {poll.is_closed ? "Zamknięta" : "Otwarta"}
                                    </span>
                                </div>
                                {poll.description && (
                                    <p className="mt-2 whitespace-pre-wrap text-sm text-gray-400">
                                        {poll.description}
                                    </p>
                                )}
                                <p className="mt-3 text-xs text-gray-500">
                                    {poll.totalVotes} {poll.totalVotes === 1 ? "głos" : "głosów"}
                                </p>

                                <ol className="mt-3 space-y-2">
                                    {poll.options.map((option, index) => {
                                        const percentage = poll.totalVotes > 0
                                            ? (option.votes / poll.totalVotes) * 100
                                            : 0;
                                        const isSelected = String(selectedOptionId) === String(option.id);
                                        const isVotedOption = String(votedOptionId) === String(option.id);

                                        return (
                                            <li key={option.id}>
                                                <button
                                                    type="button"
                                                    disabled={poll.is_closed || hasVoted}
                                                    aria-pressed={isSelected || isVotedOption}
                                                    onClick={() => setSelectedOptions((current) => ({
                                                        ...current,
                                                        [String(poll.id)]: option.id,
                                                    }))}
                                                    className={`flex w-full flex-col gap-2 border px-3 py-3 text-left text-sm transition-colors ${isSelected || isVotedOption
                                                        ? "border-red-400/50 text-white"
                                                        : "border-white/10 text-gray-300"
                                                        } ${poll.is_closed || hasVoted
                                                            ? "cursor-default"
                                                            : "hover:border-white/30 hover:text-white"
                                                        }`}
                                                >
                                                    <span className="flex min-w-0 items-start justify-between gap-3">
                                                        <span className="flex min-w-0 items-start gap-2">
                                                            <span
                                                                title={`${index + 1}. miejsce`}
                                                                className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border text-xs font-bold tabular-nums ${podiumStyles[index] ?? "border-white/10 bg-white/[0.04] text-gray-500"
                                                                    }`}
                                                            >
                                                                {index + 1}
                                                            </span>
                                                            <span className="min-w-0 break-words">
                                                                {option.name}
                                                                {isVotedOption && (
                                                                    <span className="ml-2 text-xs text-emerald-300">Twój głos</span>
                                                                )}
                                                            </span>
                                                        </span>
                                                        <span className="shrink-0 tabular-nums text-xs text-gray-400">
                                                            {option.votes} · {percentage.toFixed(1)}%
                                                        </span>
                                                    </span>
                                                    <span
                                                        role="progressbar"
                                                        aria-label={`${option.name}: ${percentage.toFixed(1)}% głosów`}
                                                        aria-valuemin={0}
                                                        aria-valuemax={100}
                                                        aria-valuenow={Math.round(percentage)}
                                                        className="block h-1.5 w-full overflow-hidden rounded-full bg-white/10"
                                                    >
                                                        <span
                                                            aria-hidden="true"
                                                            className="block h-full rounded-full bg-gradient-to-r from-primary to-[#8f1b25] transition-[width] duration-500"
                                                            style={{ width: `${percentage}%` }}
                                                        />
                                                    </span>
                                                </button>
                                            </li>
                                        );
                                    })}
                                </ol>

                                {!poll.is_closed && !hasVoted && (
                                    <button
                                        type="button"
                                        onClick={() => vote(poll)}
                                        disabled={votingPollId === String(poll.id)}
                                        className="mt-4 rounded bg-primary px-4 py-2 text-sm font-semibold text-white transition-colors hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
                                    >
                                        {votingPollId === String(poll.id) ? "Zapisywanie..." : "Głosuj"}
                                    </button>
                                )}
                            </article>
                        );
                    })}
                </div>
            )}
        </section>
    );
};

export default Awards;
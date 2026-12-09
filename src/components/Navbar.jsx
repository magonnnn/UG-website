import { useEffect, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { supabase } from "../lib/supabaseClient";
import logo from "../assets/logo.png";
import menuIcon from "../assets/menu.svg";

const getUserName = (user) => {
    return (
        user?.user_metadata?.full_name ||
        user?.user_metadata?.name ||
        user?.user_metadata?.username ||
        user?.email ||
        "Zalogowany użytkownik"
    );
};

const getUserAvatar = (user) => (
    user?.user_metadata?.avatar_url ||
    user?.user_metadata?.picture ||
    null
);

const saveUserProfile = async (user) => {
    if (!user) return;

    const profile = {
        id: user.id,
        name: getUserName(user),
        email: user.email ?? null,
        avatar_url: getUserAvatar(user),
        last_login_at: new Date().toISOString(),
    };

    const { error } = await supabase
        .from("users")
        .upsert(profile, {
            onConflict: "id",
        });

    if (error) {
        console.error("Error saving user profile:", error.message);
    }
};

const getUserProfile = async (user) => {
    if (!user) return null;

    const { data, error } = await supabase
        .from("users")
        .select("id, name, email, avatar_url, role")
        .eq("id", user.id)
        .single();

    if (error) {
        console.error("Error getting user profile:", error.message);
        return null;
    }

    return data;
};

const Navbar = () => {
    const location = useLocation();
    const [user, setUser] = useState(null);
    const [profile, setProfile] = useState(null);
    const [authReady, setAuthReady] = useState(false);
    const [menuOpen, setMenuOpen] = useState(false);
    const [rozgrywkiOpen, setRozgrywkiOpen] = useState(false);
    const [rankingiOpen, setRankingiOpen] = useState(false);

    const navItems = [
        { to: "/", label: "Start" },
        { to: "/contact", label: "Kontakt" },
        { to: "/partners", label: "Partnerzy" },
        { to: "/announcements", label: "Ogłoszenia" },
        { to: "/transfers", label: "Transfery" },
        { to: "/awards", label: "UG Awards 2026" }
    ];

    const rankingiItems = [
        { to: "/players", label: "Gracze" },
        { to: "/ranking", label: "Ranking UG" },
    ];

    const rozgrywkiItems = [
        { to: "/results", label: "Wyniki" },
        { to: "/matches", label: "Mecze" },
        { to: "/tournaments", label: "Turnieje" },
    ];

    const labelsByPath = [
        ["/", "Start"],
        ["/players", "Gracze"],
        ["/ranking", "Ranking UG"],
        ["/results", "Wyniki"],
        ["/matches", "Mecze"],
        ["/tournaments", "Turnieje"],
        ["/contact", "Kontakt"],
        ["/partners", "Partnerzy"],
        ["/announcements", "Ogłoszenia"],
        ["/transfers", "Transfery"],
        ["/awards", "UG Awards 2026"],
    ];
    const activeLabel = labelsByPath.find(([to]) =>
        to === "/" ? location.pathname === "/" : location.pathname.startsWith(to)
    )?.[1];

    const getNavItemClassName = (to, label, mobile = false) => {
        const baseClass = mobile
            ? "w-full rounded px-5 py-2 text-md font-semibold transition-colors"
            : "shrink-0 rounded px-5 py-2 text-md font-semibold transition-colors";

        if (to === "/awards") {
            return `${baseClass} border border-amber-300/30 bg-gradient-to-r from-amber-400/15 via-yellow-400/10 to-amber-500/10 text-amber-200 shadow-[0_0_16px_rgb(251_191_36/8%)] hover:border-amber-200/50 hover:from-amber-300/25 hover:to-yellow-400/20 hover:text-amber-100 ${
                activeLabel === label ? "ring-1 ring-amber-200/20" : ""
            }`;
        }

        return `${baseClass} ${
            activeLabel === label
                ? "bg-white/10 text-white"
                : "text-gray-300 hover:bg-white/5 hover:text-white"
        }`;
    };

    useEffect(() => {
        let mounted = true;

        const initializeAuth = async () => {
            const {
                data: { session },
                error,
            } = await supabase.auth.getSession();

            if (error) {
                console.error("Error getting session:", error.message);
            }

            if (!mounted) return;

            const currentUser = session?.user ?? null;

            setUser(currentUser);
            setAuthReady(true);

            if (currentUser) {
                await saveUserProfile(currentUser);

                const currentProfile = await getUserProfile(currentUser);

                if (mounted) {
                    setProfile(currentProfile);
                }
            }
        };

        initializeAuth();

        const {
            data: { subscription },
        } = supabase.auth.onAuthStateChange((event, session) => {
            if (!mounted) return;

            const currentUser = session?.user ?? null;

            setUser(currentUser);

            if (!currentUser) {
                setProfile(null);
            }

            setAuthReady(true);

            if (event === "SIGNED_IN" && currentUser) {
                setTimeout(async () => {
                    if (!mounted) return;

                    await saveUserProfile(currentUser);

                    const currentProfile =
                        await getUserProfile(currentUser);

                    if (mounted) {
                        setProfile(currentProfile);
                    }
                }, 0);
            }
        });

        return () => {
            mounted = false;
            subscription.unsubscribe();
        };
    }, []);


    const login = async () => {
        const { error } = await supabase.auth.signInWithOAuth({
            provider: "discord",
            options: {
                redirectTo: `${window.location.origin}${import.meta.env.BASE_URL}`,
            },
        });

        if (error) {
            console.error("Error logging in:", error.message);
        }
    };


    const logout = async () => {
        const { error } = await supabase.auth.signOut();

        if (error) {
            console.error("Error logging out:", error.message);
        }
    };

    return (
        <nav className="w-full py-3 text-white sm:py-4">
            <div className="mx-auto max-w-[1600px] px-4">
                <div className="flex items-center justify-between gap-4">
                    <div className="flex min-w-0 items-center">
                        <Link to="/" className="flex shrink-0 items-center gap-2">
                            <img src={logo} alt="" className="h-9 w-9 invert object-contain sm:h-10 sm:w-10" />
                            <span className="text-sm font-black tracking-wide sm:text-base">
                                PODZIEMIE
                            </span>
                        </Link>
                    </div>
                    <div className="hidden items-center gap-1 xl:flex">
                        {navItems.slice(0, 1).map(({ to, label }) => (
                            <Link
                                key={to}
                                to={to}
                                onClick={() => setMenuOpen(false)}
                                className={`${activeLabel === label ? "bg-white/10" : ""} shrink-0 rounded px-5 py-2 text-md font-semibold text-gray-300 transition-colors hover:bg-white/5 hover:text-white`}
                            >
                                {label}
                            </Link>
                        ))}
                        <div className="group relative">
                            <button
                                type="button"
                                className={`flex shrink-0 items-center gap-1 rounded px-5 py-2 text-md font-semibold transition-colors hover:bg-white/5 hover:text-white ${rankingiItems.some(({ label }) => activeLabel === label)
                                    ? "bg-white/10 text-white"
                                    : "text-gray-300"
                                    }`}
                                aria-haspopup="menu"
                            >
                                Rankingi
                                <svg
                                    viewBox="0 0 20 20"
                                    fill="currentColor"
                                    aria-hidden="true"
                                    className="h-4 w-4 transition-transform group-hover:rotate-180 group-focus-within:rotate-180"
                                >
                                    <path
                                        fillRule="evenodd"
                                        d="M5.22 7.22a.75.75 0 0 1 1.06 0L10 10.94l3.72-3.72a.75.75 0 1 1 1.06 1.06l-4.25 4.25a.75.75 0 0 1-1.06 0L5.22 8.28a.75.75 0 0 1 0-1.06Z"
                                        clipRule="evenodd"
                                    />
                                </svg>
                            </button>
                            <div
                                role="menu"
                                className="invisible absolute left-0 top-full z-50 min-w-44 pt-2 opacity-0 transition-all group-hover:visible group-hover:opacity-100 group-focus-within:visible group-focus-within:opacity-100"
                            >
                                <div className="grid gap-1 rounded-md border border-white/10 bg-[#171717] p-2 shadow-xl">
                                    {rankingiItems.map(({ to, label }) => (
                                        <Link
                                            key={to}
                                            to={to}
                                            role="menuitem"
                                            onClick={() => setMenuOpen(false)}
                                            className={`rounded px-4 py-2 text-sm font-semibold transition-colors ${activeLabel === label
                                                ? "bg-white/10 text-white"
                                                : "text-gray-300 hover:bg-white/5 hover:text-white"
                                                }`}
                                        >
                                            {label}
                                        </Link>
                                    ))}
                                </div>
                            </div>
                        </div>
                        <div className="group relative">
                            <button
                                type="button"
                                className={`flex shrink-0 items-center gap-1 rounded px-5 py-2 text-md font-semibold transition-colors hover:bg-white/5 hover:text-white ${rozgrywkiItems.some(({ label }) => activeLabel === label)
                                    ? "bg-white/10 text-white"
                                    : "text-gray-300"
                                    }`}
                                aria-haspopup="menu"
                            >
                                Rozgrywki
                                <svg
                                    viewBox="0 0 20 20"
                                    fill="currentColor"
                                    aria-hidden="true"
                                    className="h-4 w-4 transition-transform group-hover:rotate-180 group-focus-within:rotate-180"
                                >
                                    <path
                                        fillRule="evenodd"
                                        d="M5.22 7.22a.75.75 0 0 1 1.06 0L10 10.94l3.72-3.72a.75.75 0 1 1 1.06 1.06l-4.25 4.25a.75.75 0 0 1-1.06 0L5.22 8.28a.75.75 0 0 1 0-1.06Z"
                                        clipRule="evenodd"
                                    />
                                </svg>
                            </button>
                            <div
                                role="menu"
                                className="invisible absolute left-0 top-full z-50 min-w-44 pt-2 opacity-0 transition-all group-hover:visible group-hover:opacity-100 group-focus-within:visible group-focus-within:opacity-100"
                            >
                                <div className="grid gap-1 rounded-md border border-white/10 bg-[#171717] p-2 shadow-xl">
                                    {rozgrywkiItems.map(({ to, label }) => (
                                        <Link
                                            key={to}
                                            to={to}
                                            role="menuitem"
                                            onClick={() => {
                                                setMenuOpen(false);
                                            }}
                                            className={`rounded px-4 py-2 text-sm font-semibold transition-colors ${activeLabel === label
                                                ? "bg-white/10 text-white"
                                                : "text-gray-300 hover:bg-white/5 hover:text-white"
                                                }`}
                                        >
                                            {label}
                                        </Link>
                                    ))}
                                </div>
                            </div>
                        </div>
                        {navItems.slice(1).map(({ to, label }) => (
                            <Link
                                key={to}
                                to={to}
                                onClick={() => setMenuOpen(false)}
                                className={getNavItemClassName(to, label)}
                            >
                                {label}
                            </Link>
                        ))}
                    </div>
                    <div className="ml-auto hidden items-center justify-end gap-4 xl:flex">
                        {profile?.role === "admin" && (
                            <div>
                                <div className="rounded-full bg-green-600"></div>
                                <Link
                                    to="/admin-panel"
                                    className="inline-block shrink-0 rounded-md border border-white/10 bg-white/5 px-3 py-2 text-center text-sm font-bold text-white transition-colors hover:bg-white/10 sm:px-4"
                                >
                                    Panel Admina
                                </Link>
                            </div>
                        )}

                        <button
                            type="button"
                            className="shrink-0 rounded-md bg-red-700 px-3 py-2 text-sm font-bold text-white transition-colors hover:cursor-pointer hover:bg-red-600 disabled:cursor-not-allowed disabled:opacity-50 sm:px-4"
                            onClick={user ? logout : login}
                            disabled={!authReady}
                        >
                            {!authReady
                                ? "Sprawdzanie..."
                                : user
                                    ? "Wyloguj się"
                                    : "Zaloguj się"}
                        </button>
                    </div>
                    <button
                        type="button"
                        aria-label={menuOpen ? "Zamknij menu" : "Otwórz menu"}
                        aria-expanded={menuOpen}
                        aria-controls="mobile-navigation"
                        onClick={() => setMenuOpen((open) => !open)}
                        className="flex h-10 w-10 shrink-0 items-center justify-center rounded border border-white/10 transition-colors hover:bg-white/5 xl:hidden"
                    >
                        <img src={menuIcon} alt="" aria-hidden="true" className="h-5 w-5 invert" />
                    </button>
                </div>
                {menuOpen && (
                    <div id="mobile-navigation" className="mt-3 grid gap-1 border-t border-white/10 pt-3 xl:hidden">
                        <div className="grid gap-1">
                            {navItems.slice(0, 1).map(({ to, label }) => (
                                <Link
                                    key={to}
                                    to={to}
                                    onClick={() => setMenuOpen(false)}
                                    className={`w-full rounded px-5 py-2 text-md font-semibold transition-colors ${activeLabel === label
                                        ? "bg-white/10 text-white"
                                        : "text-gray-300 hover:bg-white/5 hover:text-white"
                                        }`}
                                >
                                    {label}
                                </Link>
                            ))}
                            <button
                                type="button"
                                aria-expanded={rankingiOpen}
                                onClick={() => setRankingiOpen((open) => !open)}
                                className={`flex w-full items-center justify-between rounded px-5 py-2 text-left text-md font-semibold transition-colors hover:bg-white/5 hover:text-white ${rankingiItems.some(({ label }) => activeLabel === label)
                                    ? "bg-white/10 text-white"
                                    : "text-gray-300"
                                    }`}
                            >
                                Rankingi
                                <svg
                                    viewBox="0 0 20 20"
                                    fill="currentColor"
                                    aria-hidden="true"
                                    className={`h-4 w-4 transition-transform ${rankingiOpen ? "rotate-180" : ""}`}
                                >
                                    <path
                                        fillRule="evenodd"
                                        d="M5.22 7.22a.75.75 0 0 1 1.06 0L10 10.94l3.72-3.72a.75.75 0 1 1 1.06 1.06l-4.25 4.25a.75.75 0 0 1-1.06 0L5.22 8.28a.75.75 0 0 1 0-1.06Z"
                                        clipRule="evenodd"
                                    />
                                </svg>
                            </button>
                            {rankingiOpen && (
                                <div className="ml-3 grid gap-1 border-l border-white/10 pl-2">
                                    {rankingiItems.map(({ to, label }) => (
                                        <Link
                                            key={to}
                                            to={to}
                                            onClick={() => {
                                                setMenuOpen(false);
                                                setRankingiOpen(false);
                                            }}
                                            className={`rounded px-5 py-2 text-md font-semibold transition-colors ${activeLabel === label
                                                ? "bg-white/10 text-white"
                                                : "text-gray-300 hover:bg-white/5 hover:text-white"
                                                }`}
                                        >
                                            {label}
                                        </Link>
                                    ))}
                                </div>
                            )}
                            <button
                                type="button"
                                aria-expanded={rozgrywkiOpen}
                                onClick={() => setRozgrywkiOpen((open) => !open)}
                                className="flex w-full items-center justify-between rounded px-5 py-2 text-left text-md font-semibold text-gray-300 transition-colors hover:bg-white/5 hover:text-white"
                            >
                                Rozgrywki
                                <svg
                                    viewBox="0 0 20 20"
                                    fill="currentColor"
                                    aria-hidden="true"
                                    className={`h-4 w-4 transition-transform ${rozgrywkiOpen ? "rotate-180" : ""}`}
                                >
                                    <path
                                        fillRule="evenodd"
                                        d="M5.22 7.22a.75.75 0 0 1 1.06 0L10 10.94l3.72-3.72a.75.75 0 1 1 1.06 1.06l-4.25 4.25a.75.75 0 0 1-1.06 0L5.22 8.28a.75.75 0 0 1 0-1.06Z"
                                        clipRule="evenodd"
                                    />
                                </svg>
                            </button>
                            {rozgrywkiOpen && (
                                <div className="ml-3 grid gap-1 border-l border-white/10 pl-2">
                                    {rozgrywkiItems.map(({ to, label }) => (
                                        <Link
                                            key={to}
                                            to={to}
                                            onClick={() => {
                                                setMenuOpen(false);
                                                setRozgrywkiOpen(false);
                                            }}
                                            className={`rounded px-5 py-2 text-md font-semibold transition-colors ${activeLabel === label
                                                ? "bg-white/10 text-white"
                                                : "text-gray-300 hover:bg-white/5 hover:text-white"
                                                }`}
                                        >
                                            {label}
                                        </Link>
                                    ))}
                                </div>
                            )}
                            {navItems.slice(1).map(({ to, label }) => (
                                <Link
                                    key={to}
                                    to={to}
                                    onClick={() => setMenuOpen(false)}
                                    className={getNavItemClassName(to, label, true)}
                                >
                                    {label}
                                </Link>
                            ))}
                        </div>
                        <div className="mt-2 flex flex-col gap-2 border-t border-white/10 pt-3">
                            {profile?.role === "admin" && (
                                <Link
                                    to="/admin-panel"
                                    onClick={() => setMenuOpen(false)}
                                    className="rounded-md border border-white/10 bg-white/5 px-3 py-2 text-center text-sm font-bold text-white transition-colors hover:bg-white/10"
                                >
                                    Panel Admina
                                </Link>
                            )}
                            <button
                                type="button"
                                className="rounded-md bg-red-700 px-3 py-2 text-sm font-bold text-white transition-colors hover:bg-red-600 disabled:cursor-not-allowed disabled:opacity-50"
                                onClick={() => {
                                    setMenuOpen(false);
                                    void (user ? logout() : login());
                                }}
                                disabled={!authReady}
                            >
                                {!authReady
                                    ? "Sprawdzanie..."
                                    : user
                                        ? "Wyloguj się"
                                        : "Zaloguj się"}
                            </button>
                        </div>
                    </div>
                )}
            </div>
        </nav>
    );
};

export default Navbar;
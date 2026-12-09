import { useNavigate } from "react-router-dom";
import CoachBadge from "../CoachBadge";

const faceitLevelIcons = import.meta.glob("../../assets/faceit-*lvl.png", {
    eager: true,
    import: "default",
});

const Row = ({ id, rank, name, team, isCoach, rating, faceitElo, faceitLevel }) => {
    const navigate = useNavigate();
    const faceitLevelIcon = faceitLevel
        ? faceitLevelIcons[`../../assets/faceit-${faceitLevel}lvl.png`]
        : null;

    return (
        <tr
            onClick={() => navigate("/player", { state: { id } })}
            className="cursor-pointer border-b border-white/5 text-sm text-gray-300 transition-colors hover:bg-white/[0.03]"
        >
            <td className="px-3 py-3 text-right tabular-nums text-gray-500">{rank}</td>
            <td className="break-words px-3 py-3 text-start font-semibold text-white">
                <span className="flex flex-col items-start gap-0.5">
                    <span>{name}</span>
                    {isCoach && <CoachBadge />}
                </span>
            </td>
            <td
                className="px-3 py-3 text-right tabular-nums text-white"
                title="Szacunkowy rating obliczony z meczów rozegranych na stronie"
            >
                {rating == null ? "-" : rating.toFixed(2)}
            </td>
            <td className="px-3 py-3 text-right">
                {faceitElo == null ? (
                    <span className="text-gray-500">-</span>
                ) : (
                    <span className="inline-flex items-center justify-end gap-2 whitespace-nowrap text-gray-300">
                        {faceitLevelIcon && (
                            <img
                                src={faceitLevelIcon}
                                alt={`FACEIT level ${faceitLevel}`}
                                className="h-6 w-6 object-contain"
                            />
                        )}
                        <span className="tabular-nums">{faceitElo} ELO</span>
                    </span>
                )}
            </td>
            <td className="px-3 py-3 text-right text-gray-400">
                {team ?? "Bez drużyny"}
            </td>
        </tr>
    );
};

export default Row;

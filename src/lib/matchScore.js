export const getMatchTeamScore = (match, teamIndex) => {
    const score = teamIndex === 0 ? match.team_1_score : match.team_2_score;
    const mapScore = teamIndex === 0
        ? match.team_1_map_score
        : match.team_2_map_score;
    const hasMapScores = match.team_1_map_score != null &&
        match.team_2_map_score != null;

    if (match.faceit_match_id && hasMapScores) {
        return match.finished ? mapScore : `${score ?? "-"}(${mapScore})`;
    }

    return score ?? "-";
};

export const formatMatchScore = (match) =>
    `${getMatchTeamScore(match, 0)} - ${getMatchTeamScore(match, 1)}`;

export const getMatchResultScores = (match, teamIndex) => {
    if (match.faceit_match_id &&
        match.finished &&
        match.team_1_map_score != null &&
        match.team_2_map_score != null) {
        return teamIndex === 0
            ? [match.team_1_map_score, match.team_2_map_score]
            : [match.team_2_map_score, match.team_1_map_score];
    }

    return teamIndex === 0
        ? [match.team_1_score, match.team_2_score]
        : [match.team_2_score, match.team_1_score];
};

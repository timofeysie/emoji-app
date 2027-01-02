import { colorToHex, rankPlayers, type BoardView } from "./boardView";
import { PlayerAvatarPreview } from "./PlayerProfileEditor";

/** Live scores over the board, with the current player's row highlighted. */
export function Leaderboard({ view, currentId }: { view: BoardView; currentId: string | null }) {
  return (
    <aside
      className="game-leaderboard"
      aria-labelledby="game-leaderboard-title"
      data-testid="landgrab-live-leaderboard"
    >
      <header className="game-leaderboard-header">
        <h2 id="game-leaderboard-title">Leaderboard</h2>
        <span>Score</span>
      </header>
      <ol className="game-leaderboard-list">
        {rankPlayers(view).map(({ player, score }, index) => {
          const isCurrent = player.id === currentId;
          return (
            <li
              key={player.id}
              className={[
                "game-leaderboard-row",
                isCurrent ? "game-leaderboard-row-current" : "",
                !player.alive ? "game-leaderboard-row-respawning" : "",
              ].filter(Boolean).join(" ")}
              aria-current={isCurrent ? "true" : undefined}
            >
              <span className="game-leaderboard-rank" aria-hidden="true">
                {index + 1}
              </span>
              <span className="game-leaderboard-icon">
                <PlayerAvatarPreview avatar={player.avatar} seedColor={colorToHex(player.color)} size={24} />
              </span>
              <span className="game-leaderboard-name">{player.label}</span>
              <span className="game-leaderboard-score" aria-label={`${score} points`}>
                {score.toLocaleString()}
              </span>
            </li>
          );
        })}
      </ol>
    </aside>
  );
}

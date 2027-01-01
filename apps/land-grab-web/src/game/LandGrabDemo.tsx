import { useEffect, useState } from "react";
import {
  cloneProfile,
  DEFAULT_BOT_PROFILE,
  DEFAULT_BOT_TYPE,
  DEFAULT_GAME_RULES,
  PLAYER_COLORS,
  TICK_MS,
  type AvatarGrid,
  type BotProfile,
  type BotType,
  type GameRules,
  type PlayerConfig,
  type ReplayLog,
} from "@emoji-app/land-grab-core";
import { BotProfilePanel } from "./BotProfilePanel";
import { MatchRecordsPanel } from "./MatchRecordsPanel";
import { saveGameRecord, type LandGrabGameRecord } from "./gameRecord";
import { LandGrabReplay } from "./LandGrabReplay";
import { loadUserProfile, resolveUsername, saveUserProfile } from "./userProfile";
import { PlayerAvatarPreview, PlayerProfileEditor } from "./PlayerProfileEditor";
import { colorToHex, type BoardView } from "./boardView";
import { GameScreen } from "./GameScreen";
import { CELL_SIZE } from "./LandGrabScene";
import { HUMAN_ID, PracticeMatch } from "./practiceMatch";
import { OnlineGame } from "../online/OnlineGame";
import { getGameServerUrl } from "../config";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../components/Dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "../components/AlertDialog";
import { buttonVariants } from "../components/button";
import webPackage from "../../package.json";

/** How many of the final ticks the auto-played, game-over highlight replay covers. */
const INTRO_REPLAY_TICKS = 10;

/** How much faster than `TICK_MS` practice runs. Online play runs at 1×. */
const PRACTICE_SPEED = 2;

/** How many times bigger the practice board is than the player's window, in each dimension. */
const BOARD_SCALE = 3;
const BOARD_MAX_COLS = 180;
const BOARD_MAX_ROWS = 120;

type AppScreen = "home" | "game" | "online" | "replay" | "records" | "profiles";

/**
 * A board several times bigger than the window, so the game plays like a
 * paper.io-style sliding window: the camera follows the player around it.
 */
function practiceBoardSize(): { rowCount: number; colCount: number } {
  const windowCols = Math.ceil(Math.max(1, window.innerWidth) / CELL_SIZE);
  const windowRows = Math.ceil(Math.max(1, window.innerHeight) / CELL_SIZE);
  return {
    colCount: Math.min(BOARD_MAX_COLS, windowCols * BOARD_SCALE),
    rowCount: Math.min(BOARD_MAX_ROWS, windowRows * BOARD_SCALE),
  };
}

const PLAYER_CONFIGS: PlayerConfig[] = [
  { id: HUMAN_ID, label: "Player", color: 0x38bdf8, isBot: false },
  { id: "bot-red", label: "Red Invader", color: 0xf87171, isBot: true, botType: "invader" },
  { id: "bot-yellow", label: "Yellow Rambler", color: 0xfacc15, isBot: true, botType: "rambler" },
  { id: "bot-green", label: "Green Surveyor", color: 0x4ade80, isBot: true, botType: "surveyor" },
];

const HUMAN_AVATAR_COLOR = colorToHex(PLAYER_COLORS[0]);

function makeInitialProfiles(): Record<string, BotProfile> {
  return Object.fromEntries(PLAYER_CONFIGS.map((c) => [c.id, cloneProfile(DEFAULT_BOT_PROFILE)]));
}

function makeInitialAutopilot(): Record<string, boolean> {
  return Object.fromEntries(PLAYER_CONFIGS.map((c) => [c.id, false]));
}

function makeInitialBotTypes(): Record<string, BotType> {
  return Object.fromEntries(PLAYER_CONFIGS.map((c) => [c.id, c.botType ?? DEFAULT_BOT_TYPE]));
}

/** `mm:ss` from a millisecond duration. */
function formatDuration(ms: number): string {
  const totalSeconds = Math.round(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${seconds.toString().padStart(2, "0")}`;
}

/** The app's home page and menus, and offline practice. Online play is in `online/`. */
export function LandGrabDemo() {
  const [screen, setScreen] = useState<AppScreen>("home");
  const [serverUrl] = useState(getGameServerUrl);
  const [showGameReplay, setShowGameReplay] = useState(false);
  const [gameReplayStartIndex, setGameReplayStartIndex] = useState(0);
  const [profiles, setProfiles] = useState<Record<string, BotProfile>>(makeInitialProfiles);
  const [autopilot, setAutopilot] = useState<Record<string, boolean>>(makeInitialAutopilot);
  const [botTypes, setBotTypes] = useState<Record<string, BotType>>(makeInitialBotTypes);
  const [rules, setRules] = useState<GameRules>({ ...DEFAULT_GAME_RULES });
  const [initialUserProfile] = useState(loadUserProfile);
  const [username, setUsername] = useState<string>(initialUserProfile.username);
  const [avatar, setAvatar] = useState<AvatarGrid | null>(initialUserProfile.avatar ?? null);
  const [profileSetupComplete, setProfileSetupComplete] = useState(initialUserProfile.setupComplete === true);

  // The match itself changes in place; `view` is what it last looked like.
  const [match, setMatch] = useState<PracticeMatch | null>(null);
  const [view, setView] = useState<BoardView | null>(null);
  const [matchNumber, setMatchNumber] = useState(0);
  const [gameOver, setGameOver] = useState<LandGrabGameRecord | null>(null);
  // Frozen at game over for the replay viewer. Kept across restarts so the
  // Replay button stays useful — the next finished match overwrites it.
  const [replay, setReplay] = useState<ReplayLog | null>(null);

  const startGame = () => {
    if (!profileSetupComplete) return;
    const nextMatch = new PracticeMatch({
      ...practiceBoardSize(),
      configs: PLAYER_CONFIGS.map((c) => ({
        ...c,
        label: c.id === HUMAN_ID ? resolveUsername(username) : c.label,
        profile: cloneProfile(profiles[c.id] ?? DEFAULT_BOT_PROFILE),
        autopilot: !!autopilot[c.id],
        botType: botTypes[c.id] ?? c.botType,
      })),
      rules,
      avatar,
    });
    setMatch(nextMatch);
    setView(nextMatch.view());
    setMatchNumber((value) => value + 1);
    setGameOver(null);
    setShowGameReplay(false);
    setGameReplayStartIndex(0);
    setScreen("game");
  };

  const handlePracticeTick = () => {
    if (!match || match.finished) return;
    match.step();
    setView(match.view());
    if (!match.finished) return;
    const record = match.record();
    saveGameRecord(record);
    setReplay(match.replay);
    setGameOver(record);
    // As soon as the match ends, auto-play the last few ticks so the
    // deciding move is visible before the stats replace it.
    setGameReplayStartIndex(Math.max(0, match.replay.frames.length - 1 - INTRO_REPLAY_TICKS));
    setShowGameReplay(true);
  };

  const goHome = () => {
    setGameOver(null);
    setShowGameReplay(false);
    setGameReplayStartIndex(0);
    setScreen("home");
  };

  useEffect(() => {
    if (profileSetupComplete) {
      saveUserProfile({ schemaVersion: 1, username, avatar, setupComplete: true });
    }
  }, [username, avatar, profileSetupComplete]);

  const handleProfileChange = (id: string, key: keyof BotProfile, value: number) => {
    setProfiles((prev) => ({ ...prev, [id]: { ...prev[id], [key]: value } }));
  };
  const handleResetProfile = (id: string) => {
    setProfiles((prev) => ({ ...prev, [id]: cloneProfile(DEFAULT_BOT_PROFILE) }));
  };
  const handleResetAll = () => {
    setProfiles(makeInitialProfiles());
    setBotTypes(makeInitialBotTypes());
    setRules({ ...DEFAULT_GAME_RULES });
  };
  const handleCompleteProfileSetup = () => {
    const resolvedUsername = resolveUsername(username);
    setUsername(resolvedUsername);
    saveUserProfile({
      schemaVersion: 1,
      username: resolvedUsername,
      avatar,
      setupComplete: true,
    });
    setProfileSetupComplete(true);
  };
  const winnerName =
    gameOver?.winner.id === HUMAN_ID ? resolveUsername(username) : gameOver?.winner.label;

  return (
    <>
      {screen === "home" && (
        <main className="home-screen">
          <section className="home-card" aria-labelledby="landgrab-title">
            <p className="home-eyebrow">Emoji App Arcade</p>
            <div className="home-title">
              <h1 id="landgrab-title">LandGrab</h1>
              <span className="home-version" aria-label={`Version ${webPackage.version}`}>
                v{webPackage.version}
              </span>
            </div>
            <p className="home-copy">
              Swipe to steer. Close loops to claim the map and cut rival trails to capture them.
            </p>
            <nav className="home-menu" aria-label="Main menu">
              <button type="button" className="home-menu-button home-menu-button-primary" onClick={startGame}>
                Start game
              </button>
              {serverUrl && (
                <button type="button" className="home-menu-button" onClick={() => setScreen("online")}>
                  Play online
                </button>
              )}
              <button
                type="button"
                className="home-menu-button"
                onClick={() => setScreen("replay")}
                disabled={!replay}
                title={replay ? undefined : "Finish a game to unlock replay"}
              >
                Replay
              </button>
              <button type="button" className="home-menu-button" onClick={() => setScreen("records")}>
                Records
              </button>
              <button type="button" className="home-menu-button" onClick={() => setScreen("profiles")}>
                Profiles
              </button>
            </nav>
          </section>
        </main>
      )}

      <Dialog open={!profileSetupComplete} onOpenChange={() => undefined}>
        <DialogContent className="dialog profile-setup-dialog" data-testid="player-profile-setup">
          <DialogHeader>
            <DialogTitle>Set up your profile</DialogTitle>
          </DialogHeader>
          <PlayerProfileEditor
            username={username}
            avatar={avatar}
            seedColor={HUMAN_AVATAR_COLOR}
            onUsernameChange={setUsername}
            onAvatarChange={setAvatar}
          />
          <DialogFooter>
            <button
              type="button"
              onClick={handleCompleteProfileSetup}
              className="min-h-11 w-full rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90 sm:ml-auto sm:w-auto"
            >
              Continue
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {screen === "game" && match && view && (
        <GameScreen
          key={matchNumber}
          view={view}
          playerId={HUMAN_ID}
          onSteer={(direction) => match.steer(direction)}
          timer={{ everyMs: TICK_MS / PRACTICE_SPEED, run: handlePracticeTick }}
        />
      )}

      {screen === "online" && serverUrl && (
        <OnlineGame serverUrl={serverUrl} username={resolveUsername(username)} avatar={avatar} onHome={goHome} />
      )}

      {screen === "replay" && replay && (
        <main className="replay-screen" aria-label="Replay">
          <LandGrabReplay log={replay} onClose={goHome} />
        </main>
      )}

      {(screen === "records" || screen === "profiles") && (
        <main className="menu-screen">
          <header className="menu-screen-header">
            <button
              type="button"
              className="menu-back-button"
              aria-label="Back to main menu"
              onClick={goHome}
            >
              <span aria-hidden>←</span>
            </button>
            <h1>{screen === "records" ? "Records" : "Profiles"}</h1>
          </header>

          <div className="menu-screen-content">
            {screen === "records" && <MatchRecordsPanel />}
            {screen === "profiles" && (
              <BotProfilePanel
                configs={PLAYER_CONFIGS}
                humanId={HUMAN_ID}
                username={username}
                avatar={avatar}
                profiles={profiles}
                autopilot={autopilot}
                botTypes={botTypes}
                rules={rules}
                onUsernameChange={setUsername}
                onAvatarChange={setAvatar}
                onProfileChange={handleProfileChange}
                onAutopilotChange={(id, on) => setAutopilot((prev) => ({ ...prev, [id]: on }))}
                onBotTypeChange={(id, type) => setBotTypes((prev) => ({ ...prev, [id]: type }))}
                onResetProfile={handleResetProfile}
                onResetAll={handleResetAll}
                onRulesChange={(patch) => setRules((prev) => ({ ...prev, ...patch }))}
              />
            )}
          </div>
        </main>
      )}

      {screen === "game" && gameOver && showGameReplay && replay && (
        <section className="replay-overlay" aria-label="Game replay">
          <LandGrabReplay
            log={replay}
            autoPlay
            startIndex={gameReplayStartIndex}
            onEnded={() => setShowGameReplay(false)}
            onClose={() => setShowGameReplay(false)}
          />
        </section>
      )}

      <AlertDialog
        open={screen === "game" && gameOver !== null && !showGameReplay}
        onOpenChange={(open) => !open && goHome()}
      >
        <AlertDialogContent data-testid="landgrab-gameover" className="dialog result-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2">
              {gameOver && (
                <PlayerAvatarPreview
                  avatar={gameOver.winner.id === HUMAN_ID ? avatar : null}
                  seedColor={gameOver.winner.color}
                  size={20}
                />
              )}
              {winnerName} wins
            </AlertDialogTitle>
          </AlertDialogHeader>

          {gameOver && (
            <div className="space-y-3 text-sm text-muted-foreground">
              <dl className="grid grid-cols-2 gap-x-4 gap-y-1">
                <dt>Ticks</dt>
                <dd className="tabular-nums text-foreground">{gameOver.ticks}</dd>
                <dt>Match time</dt>
                <dd className="tabular-nums text-foreground">{formatDuration(gameOver.durationMs)}</dd>
                <dt>Board</dt>
                <dd className="tabular-nums text-foreground">
                  {gameOver.board.cols}×{gameOver.board.rows} · {gameOver.board.totalCells} cells
                </dd>
                <dt>Winner score</dt>
                <dd className="tabular-nums text-foreground">{gameOver.winner.score.toLocaleString()}</dd>
                <dt>Winner cells</dt>
                <dd className="tabular-nums text-foreground">
                  {gameOver.winner.ownedCount} ({Math.round(gameOver.winner.ownedFraction * 100)}%)
                </dd>
                <dt>Winner peak</dt>
                <dd className="tabular-nums text-foreground">
                  {gameOver.winner.peakOwnedCount} ({Math.round(gameOver.winner.peakOwnedFraction * 100)}%)
                </dd>
                <dt>Winner captures</dt>
                <dd className="tabular-nums text-foreground">{gameOver.winner.captures}</dd>
                <dt>Winner sunk</dt>
                <dd className="tabular-nums text-foreground">{gameOver.winner.timesCaptured}×</dd>
                <dt>Winner longest chain</dt>
                <dd className="tabular-nums text-foreground">{gameOver.winner.peakChainLength}</dd>
              </dl>
            </div>
          )}

          <AlertDialogFooter>
            <AlertDialogCancel onClick={goHome}>Home</AlertDialogCancel>
            {replay && (
              <button
                type="button"
                onClick={() => {
                  setGameReplayStartIndex(0);
                  setShowGameReplay(true);
                }}
                className={`${buttonVariants({ variant: "secondary" })} mt-2 sm:mt-0`}
              >
                Watch replay
              </button>
            )}
            <AlertDialogAction onClick={startGame}>Play again</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

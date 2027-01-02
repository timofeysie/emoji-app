import { useEffect, useRef, type PointerEvent, type ReactNode } from "react";
import Phaser from "phaser";
import type { Direction } from "@emoji-app/land-grab-core";
import type { BoardView } from "./boardView";
import { LandGrabScene, type SceneTimer } from "./LandGrabScene";
import { Leaderboard } from "./Leaderboard";

/** Minimum finger travel (CSS px) before a touch drag registers as a steering input — keeps taps and small jitter from turning the boat. */
const TOUCH_DRAG_THRESHOLD = 18;

const KEY_TO_DIRECTION: Record<string, Direction> = {
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
  w: "up",
  s: "down",
  a: "left",
  d: "right",
};

export interface GameScreenProps {
  view: BoardView;
  /** The player this person steers, or `null` when they are only watching. */
  playerId: string | null;
  onSteer: (direction: Direction) => void;
  /** Set for offline practice, which plays its ticks on the scene's clock. */
  timer?: SceneTimer;
  /** Glide the other boats from cell to cell over this long. Without it they jump. */
  slideMs?: number;
  /** Anything else to show over the board. */
  children?: ReactNode;
}

/**
 * The full-screen board, leaderboard and steering, for one match. The board size,
 * `playerId`, timer interval and `slideMs` are fixed when it mounts, so give each match its own `key`.
 */
export function GameScreen({ view, playerId, onSteer, timer, slideMs, children }: GameScreenProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<LandGrabScene | null>(null);
  // Long-lived listeners read the latest props from here.
  const latest = useRef({ view, onSteer, timer });
  latest.current = { view, onSteer, timer };

  useEffect(() => {
    const { view: firstView, timer: firstTimer } = latest.current;
    const scene = new LandGrabScene(
      firstView,
      playerId,
      firstTimer && { everyMs: firstTimer.everyMs, run: () => latest.current.timer?.run() },
      slideMs,
    );
    const game = new Phaser.Game({
      type: Phaser.AUTO,
      width: Math.max(1, window.innerWidth),
      height: Math.max(1, window.innerHeight),
      parent: containerRef.current!,
      backgroundColor: "#0f172a",
    });
    game.scene.add("land-grab", scene, true);
    sceneRef.current = scene;
    return () => {
      sceneRef.current = null;
      game.destroy(true);
    };
  }, [playerId, slideMs]);

  useEffect(() => {
    sceneRef.current?.show(view);
  }, [view]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      // Form controls need their own key handling.
      const target = event.target as HTMLElement | null;
      if (target && ["INPUT", "SELECT", "TEXTAREA", "BUTTON"].includes(target.tagName)) return;
      const direction = KEY_TO_DIRECTION[event.key];
      if (!direction) return;
      event.preventDefault();
      latest.current.onSteer(direction);
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  // In-progress touch drag used to steer on mobile. Re-anchored every time it fires a
  // direction change, so a single unlifted finger can chain turns (e.g. drag down, then
  // right, without leaving the screen) instead of only reading its start-to-now vector.
  const touchDragRef = useRef<{ pointerId: number; x: number; y: number } | null>(null);

  /** touchstart-equivalent: arm steering for this finger. Mouse/pen pointers are left alone so desktop click/drag behavior is unaffected. */
  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== "touch" || touchDragRef.current) return;
    touchDragRef.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  /** Once the finger has traveled past the threshold, turn the boat toward the dominant axis and re-anchor from here. */
  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const drag = touchDragRef.current;
    if (!drag || event.pointerId !== drag.pointerId) return;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    if (Math.hypot(dx, dy) < TOUCH_DRAG_THRESHOLD) return;
    onSteer(Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? "right" : "left") : dy > 0 ? "down" : "up");
    drag.x = event.clientX;
    drag.y = event.clientY;
  };

  const handlePointerEnd = (event: PointerEvent<HTMLDivElement>) => {
    if (touchDragRef.current?.pointerId === event.pointerId) touchDragRef.current = null;
  };

  return (
    <main className="game-screen" aria-label="LandGrab game">
      <div
        ref={containerRef}
        className="game-surface"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerEnd}
        onPointerCancel={handlePointerEnd}
      />
      <Leaderboard view={view} currentId={playerId} />
      {children}
    </main>
  );
}

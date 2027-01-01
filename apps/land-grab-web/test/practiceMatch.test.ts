import { describe, expect, it } from "vitest";
import { createDefaultAvatar, DEFAULT_GAME_RULES } from "@emoji-app/land-grab-core";
import { rankPlayers, type BoardView } from "../src/game/boardView";
import { HUMAN_ID, PracticeMatch } from "../src/game/practiceMatch";

const avatar = createDefaultAvatar("#123456");
const newMatch = (autopilot: boolean) =>
  new PracticeMatch({
    rowCount: 16,
    colCount: 24,
    configs: [
      { id: HUMAN_ID, label: "Ann", color: 1, isBot: false, autopilot },
      { id: "bot-a", label: "A", color: 2, isBot: true },
      { id: "bot-b", label: "B", color: 3, isBot: true, botType: "invader" },
    ],
    rules: DEFAULT_GAME_RULES,
    avatar,
  });

describe("PracticeMatch", () => {
  it("waits for the first turn, then steers the person's boat", () => {
    const match = newMatch(false);
    const you = () => match.view().players[0];
    const start = you().head;
    match.step();
    expect(you().head).toEqual(start);
    match.steer("left");
    match.step();
    expect(you().head).toEqual({ row: start.row, col: start.col - 1 });
    expect(match.view().players.map((player) => player.avatar)).toEqual([avatar, null, null]);
  });

  it("plays to a winner, then stops, with a record and replay", () => {
    // Bots can stall without a winner, so give it a few matches.
    for (let attempt = 0; attempt < 20; attempt++) {
      const match = newMatch(true);
      for (let i = 0; i < 3000 && !match.finished; i++) match.step();
      if (!match.finished) continue;
      const record = match.record();
      const frames = match.replay.frames.length;
      match.step();
      expect(match.replay.frames.length).toBe(frames);
      expect(record.ticks).toBe(frames - 1);
      return;
    }
    throw new Error("No match finished");
  });
});

describe("rankPlayers", () => {
  it("counts trailing captures, and keeps roster order for ties", () => {
    const player = { label: "", color: 0, avatar: null, head: { row: 0, col: 0 }, alive: true };
    const view: BoardView = {
      rowCount: 10,
      colCount: 9,
      grid: [],
      players: [
        { ...player, id: "a", ownedCount: 10 },
        { ...player, id: "b", ownedCount: 10 },
        { ...player, id: "c", ownedCount: 1 },
      ],
      chains: { c: ["a"] },
      headHistory: {},
    };
    expect(rankPlayers(view).map(({ player: { id }, score }) => [id, score])).toEqual([["c", 31], ["a", 10], ["b", 10]]);
  });
});

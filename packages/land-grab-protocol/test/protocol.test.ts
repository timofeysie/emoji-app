import { describe, expect, it } from "vitest";
import { createInitialGameState, stepGame, type PlayerConfig } from "@emoji-app/land-grab-core";
import {
  applyRuns,
  codeToCell,
  defaultGameName,
  encodeRuns,
  gridToCodes,
  MAX_NAME_LENGTH,
  parseClientMessage,
} from "../src/index";

describe("cell runs", () => {
  it("joins equal neighbours and skips unchanged cells", () => {
    expect(encodeRuns([0, 0, 3, 3, 1])).toEqual([[0, 2, 0], [2, 2, 3], [4, 1, 1]]);
    expect(encodeRuns([0, 5, 5, 0, 5], [0, 0, 5, 0, 0])).toEqual([[1, 1, 5], [4, 1, 5]]);
    expect(encodeRuns([1, 2], [1, 2])).toEqual([]);
  });

  it("rebuilds the board on a client that follows every tick", () => {
    const configs = Array.from({ length: 8 }, (_, i): PlayerConfig => ({
      id: `p${i + 1}`, label: `Bot ${i + 1}`, color: i, isBot: true,
      botType: (["invader", "rambler", "surveyor"] as const)[i % 3],
    }));
    let state = createInitialGameState(40, 60, configs);
    const order = state.playerOrder;
    const client: number[] = new Array(40 * 60).fill(0);
    let previous = gridToCodes(state.grid, order);
    applyRuns(client, encodeRuns(previous));

    for (let i = 0; i < 300; i++) {
      state = stepGame(state);
      const codes = gridToCodes(state.grid, order);
      applyRuns(client, encodeRuns(codes, previous));
      previous = codes;
    }

    const expected = state.grid.flat().map((cell) =>
      cell.kind === "neutral" ? cell : { kind: cell.kind, playerId: cell.playerId });
    expect(client.map((code) => codeToCell(code, order))).toEqual(expected);
  });

  it("refuses runs and codes that don't fit", () => {
    expect(() => applyRuns([0, 0], [[1, 2, 1]])).toThrow();
    expect(() => codeToCell(5, ["p1", "p2"])).toThrow();
  });
});

describe("parseClientMessage", () => {
  const join = (over: object) => parseClientMessage(JSON.stringify({ type: "lg.join", name: "Ada", avatar: null, ...over }));

  it("accepts valid messages and trims names", () => {
    expect(join({ name: "  Ada " })).toEqual({ type: "lg.join", name: "Ada", avatar: null });
    expect(join({ avatar: new Array(64).fill("#A0b1c2") })).not.toBeNull();
    expect(parseClientMessage('{"type":"lg.leave"}')).toEqual({ type: "lg.leave" });
  });

  it.each([
    ["not JSON", "{"],
    ["an unknown type", '{"type":"lg.win"}'],
    ["a bad direction", '{"type":"lg.input","seq":1,"tick":0,"direction":"north"}'],
    ["a zero seq", '{"type":"lg.input","seq":0,"tick":0,"direction":"up"}'],
  ])("rejects %s", (_, raw) => expect(parseClientMessage(raw)).toBeNull());

  it("rejects bad names and avatars", () => {
    expect(join({ name: "   " })).toBeNull();
    expect(join({ name: "x".repeat(MAX_NAME_LENGTH + 1) })).toBeNull();
    expect(join({ avatar: new Array(63).fill(null) })).toBeNull();
    expect(join({ avatar: new Array(64).fill("red") })).toBeNull();
  });
});

describe("defaultGameName", () => {
  it("is the local time, zero-padded", () => {
    expect(defaultGameName(new Date(2026, 0, 2, 3, 4))).toBe("2026-01-02-03-04");
  });
});

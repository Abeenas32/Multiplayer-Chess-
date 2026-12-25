import { describe, expect, it } from "vitest";
import { initialState, reducer, remainingMs, visibleLine, type LiveAction, type LiveState } from "../src/game/gameReducer";
import type { GameStateMessage, ServerMessage } from "../src/lib/protocol";

const gameId = "b581e132-9e1c-4012-8ba4-39b6eee30bb1";
const clocks = { whiteMs: 180_000, blackMs: 170_000 };

const full = (uci: string[], extra: Partial<GameStateMessage> = {}): GameStateMessage => ({
  type: "game.state",
  gameId,
  white: { id: "w", username: "white" },
  black: { id: "b", username: "black" },
  timeControl: { initialMs: 180_000, incrementMs: 2_000 },
  rated: true,
  fen: "",
  ply: uci.length,
  turn: uci.length % 2 ? "b" : "w",
  status: "active",
  result: null,
  moves: uci.map((move, ply) => ({ ply, san: "", uci: move })),
  drawOffer: null,
  legalMoves: [],
  clocks,
  startedAt: "2026-12-24T00:00:00.000Z",
  ...extra,
});

const moved = (ply: number, uci: string): ServerMessage => ({ type: "game.move", gameId, ply, uci, san: "", clocks });
const got = (message: ServerMessage, at = 0): LiveAction => ({ type: "message", message, at });
const run = (actions: LiveAction[], from: LiveState = initialState): LiveState => actions.reduce(reducer, from);
const line = (state: LiveState): string[] => visibleLine(state.game!).map((move) => move.uci);

describe("live game sync", () => {
  it("shows our move at once and confirms it when the server echoes it", () => {
    const sent = run([got(full([])), { type: "move", uci: "e2e4" }]);
    expect(line(sent)).toEqual(["e2e4"]);
    expect(sent.game?.pending?.ply).toBe(0);
    const confirmed = reducer(sent, got(moved(0, "e2e4")));
    expect(line(confirmed)).toEqual(["e2e4"]);
    expect(confirmed.game?.pending).toBeNull();
  });

  it("takes a rejected move back", () => {
    const state = run([got(full([])), { type: "move", uci: "e2e4" }, { type: "rejected", resync: false }]);
    expect(line(state)).toEqual([]);
    expect(state.stale).toBe(false);
  });

  it("ignores duplicate moves and asks for a full state after a gap", () => {
    const base = run([got(full(["e2e4"]))]);
    expect(reducer(base, got(moved(0, "e2e4")))).toBe(base);
    const gap = reducer(base, got(moved(2, "g1f3")));
    expect(gap.stale).toBe(true);
    expect(line(gap)).toEqual(["e2e4"]);
  });

  it("keeps an unplayed move across a reconnect, and drops one that got through", () => {
    const offline = run([got(full([])), { type: "move", uci: "e2e4" }, { type: "disconnected" }]);
    expect(offline.joined).toBe(false);
    expect(reducer(offline, got(full([]))).game?.pending?.move.uci).toBe("e2e4");
    const played = reducer(offline, got(full(["e2e4"])));
    expect(played.game?.pending).toBeNull();
    expect(line(played)).toEqual(["e2e4"]);
  });

  it("doesn't mistake our own arrival for the opponent's", () => {
    const status = (value: "connected" | "disconnected"): LiveAction =>
      got({ type: "opponent.status", gameId, status: value });
    const joined = run([{ type: "joining" }, got(full([])), status("connected")]);
    expect(joined.opponentOnline).toBeNull();
    expect(run([status("connected")], joined).opponentOnline).toBe(true);
    expect(run([status("disconnected")], joined).opponentOnline).toBe(false);
  });

  it("ends the game, and ignores other games", () => {
    const result = { result: "1-0", reason: "timeout", winner: "w" } as const;
    const base = run([got(full([]))]);
    expect(reducer(base, got({ type: "game.end", gameId: "other", result, clocks }))).toBe(base);
    const over = reducer(base, got({ type: "game.end", gameId, result, clocks }));
    expect(over.game?.result).toEqual(result);
    expect(reducer(over, { type: "move", uci: "e2e4" })).toBe(over);
  });

  it("runs only the clock of the side to move, and never below zero", () => {
    const sync = { ...clocks, at: 1_000 };
    expect(remainingMs(sync, "w", true, 6_000)).toBe(175_000);
    expect(remainingMs(sync, "b", false, 6_000)).toBe(170_000);
    expect(remainingMs(sync, "w", true, 999_999)).toBe(0);
    expect(remainingMs(sync, "w", true, 0)).toBe(180_000);
  });
});

import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useLiveGame } from "../src/game/useLiveGame";
import type { ClientMessage, ServerMessage } from "../src/lib/protocol";

const fake = vi.hoisted(() => ({
  sent: [] as { type: string }[],
  listener: null as ((message: unknown) => void) | null,
}));

vi.mock("../src/lib/socket", () => ({
  useSocketStatus: () => "open",
  socket: {
    latencyMs: 0,
    acquire: () => () => {},
    send: (message: ClientMessage) => Boolean(fake.sent.push(message)),
    onMessage: (listener: (message: unknown) => void) => {
      fake.listener = listener;
      return () => {};
    },
  },
}));

const state: ServerMessage = {
  type: "game.state",
  gameId: "g",
  white: { id: "w", username: "white" },
  black: { id: "b", username: "black" },
  timeControl: { initialMs: 60_000, incrementMs: 0 },
  rated: true,
  fen: "",
  ply: 0,
  turn: "w",
  status: "active",
  result: null,
  moves: [],
  drawOffer: null,
  legalMoves: [],
  clocks: { whiteMs: 60_000, blackMs: 60_000 },
  startedAt: "2026-12-24T00:00:00.000Z",
};
const joins = () => fake.sent.filter((message) => message.type === "game.join").length;

beforeEach(() => {
  vi.useFakeTimers();
  fake.sent = [];
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("asks to join again until the server answers, then stops", () => {
  renderHook(() => useLiveGame("g", "w"));
  expect(joins()).toBe(1);
  act(() => void vi.advanceTimersByTime(15_000));
  expect(joins()).toBe(3);
  act(() => fake.listener?.(state));
  act(() => void vi.advanceTimersByTime(60_000));
  expect(joins()).toBe(3);
});

it("doesn't keep asking for a game that is gone", () => {
  renderHook(() => useLiveGame("g", "w"));
  act(() => fake.listener?.({ type: "error", code: "game_not_found", message: "" }));
  act(() => void vi.advanceTimersByTime(60_000));
  expect(joins()).toBe(1);
});

import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import { GameRow } from "../src/components/dashboard/GameRow";
import type { GameSummary } from "../src/lib/api";

const game: GameSummary = {
  id: "g",
  whiteId: "me",
  blackId: "you",
  timeControl: { initialMs: 180_000, incrementMs: 2_000 },
  rated: true,
  result: "1-0",
  resultReason: "checkmate",
  pgn: null,
  finalFen: null,
  startedAt: "2026-01-01T00:00:00Z",
  endedAt: null,
};
const show = (extra: Partial<GameSummary>) =>
  render(<GameRow game={{ ...game, ...extra }} userId="me" />, { wrapper: MemoryRouter });

describe("GameRow", () => {
  it("counts full moves", () => {
    show({ moveCount: 7 });
    expect(screen.getByText("4 moves")).toBeTruthy();
  });

  it("still works while the backend is a version behind", () => {
    show({ moves: [{ ply: 1, san: "e4", uci: "e2e4" }] });
    expect(screen.getByText("1 move")).toBeTruthy();
  });
});

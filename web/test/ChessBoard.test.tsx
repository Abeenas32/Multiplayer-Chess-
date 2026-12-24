import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChessBoard } from "../src/components/chess/ChessBoard";
import { settings } from "../src/lib/storage";

const PROMOTING = "7k/P7/8/8/8/8/8/K7 w - - 0 1";
const cell = (name: RegExp) => screen.getByRole("gridcell", { name });

afterEach(() => {
  cleanup();
  settings.set({ ...settings.get(), autoQueen: false });
});

async function pick(name: RegExp) {
  cell(name).focus();
  await userEvent.keyboard("{Enter}");
}

describe("ChessBoard", () => {
  it("asks which piece to promote to", async () => {
    const onMove = vi.fn();
    render(<ChessBoard fen={PROMOTING} movable="w" onMove={onMove} label="board" />);
    await pick(/^a7/);
    await pick(/^a8/);
    expect(onMove).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "rook" }));
    expect(onMove).toHaveBeenCalledWith("a7a8r");
  });

  it("skips the question when set to always queen", async () => {
    settings.set({ ...settings.get(), autoQueen: true });
    const onMove = vi.fn();
    render(<ChessBoard fen={PROMOTING} movable="w" onMove={onMove} label="board" />);
    await pick(/^a7/);
    await pick(/^a8/);
    expect(onMove).toHaveBeenCalledWith("a7a8q");
  });

  it("does nothing when it isn't this player's turn", async () => {
    const onMove = vi.fn();
    render(<ChessBoard fen={PROMOTING} movable="b" onMove={onMove} label="board" />);
    await pick(/^h8/);
    expect(screen.queryByRole("gridcell", { name: /legal move/ })).toBeNull();
  });

  it("announces a king in check", () => {
    render(<ChessBoard fen="R6k/8/8/8/8/8/8/K7 b - - 0 1" label="board" />);
    expect(cell(/^h8, black king, in check/)).toBeTruthy();
  });
});

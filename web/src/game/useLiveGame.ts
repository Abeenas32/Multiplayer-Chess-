import { useCallback, useEffect, useReducer, useState } from "react";
import { useToast } from "../components/ui/toastContext";
import type { ServerMessage } from "../lib/protocol";
import { socket, useSocketStatus } from "../lib/socket";
import { activeGame, clearActiveGame } from "../lib/storage";
import { initialState, reducer } from "./gameReducer";

const REJECTIONS: Record<string, { text: string; resync: boolean }> = {
  illegal_move: { text: "That move isn't legal.", resync: false },
  promotion_required: { text: "Choose a piece to promote to.", resync: false },
  wrong_turn: { text: "It isn't your turn.", resync: true },
  stale_ply: { text: "The board was out of date. It's now up to date.", resync: true },
  ply_mismatch: { text: "The board was out of date. It's now up to date.", resync: true },
  not_in_game: { text: "Rejoining the game.", resync: true },
  game_over: { text: "The game is already over.", resync: true },
  move_failed: { text: "The server couldn't play that move. Try again.", resync: true },
  rate_limit_exceeded: { text: "Too many requests. Wait a second.", resync: false },
  draw_already_pending: { text: "A draw offer is already open.", resync: false },
  draw_not_offered: { text: "That draw offer is no longer open.", resync: true },
};

/** The server allows 10 joins a minute. */
const REJOIN_MS = 7_000;

export type LiveProblem = "gone" | "not_participant" | null;

export function useLiveGame(gameId: string, userId: string) {
  const [state, dispatch] = useReducer(reducer, initialState);
  const [problem, setProblem] = useState<LiveProblem>(null);
  const status = useSocketStatus();
  const toast = useToast();
  const finished = Boolean(state.game?.result);

  useEffect(() => socket.acquire(), []);

  useEffect(() => {
    const handle = (message: ServerMessage): void => {
      if ("gameId" in message && message.gameId !== gameId) return;
      if (message.type !== "error") {
        dispatch({ type: "message", message, at: performance.now() - socket.latencyMs });
        if (message.type === "game.state") activeGame.set({ gameId, userId });
        if (message.type === "game.end") clearActiveGame(gameId);
        return;
      }
      if (message.code === "game_not_found") {
        clearActiveGame(gameId);
        setProblem("gone");
      } else if (message.code === "not_participant") {
        clearActiveGame(gameId);
        setProblem("not_participant");
      } else {
        const known = REJECTIONS[message.code];
        dispatch({ type: "rejected", resync: known?.resync ?? false });
        toast(known?.text ?? message.message);
      }
    };
    return socket.onMessage(handle);
  }, [gameId, userId, toast]);

  // Join on first connect and after every reconnect. A finished game is gone
  // from the server's live state, so there is nothing to rejoin.
  useEffect(() => {
    if (status !== "open") {
      dispatch({ type: "disconnected" });
    } else if (!finished) {
      dispatch({ type: "joining" });
      socket.send({ type: "game.join", gameId });
    }
  }, [status, finished, gameId]);

  // Fell behind: joining again returns the full state.
  useEffect(() => {
    if (!state.stale || status !== "open" || finished) return;
    dispatch({ type: "joining" });
    socket.send({ type: "game.join", gameId });
  }, [state.stale, status, finished, gameId]);

  // The reply can get lost. Ask again rather than leave the player on a loading
  // screen while their clock runs.
  const { joined } = state;
  useEffect(() => {
    if (joined || status !== "open" || finished || problem) return;
    const timer = setInterval(() => socket.send({ type: "game.join", gameId }), REJOIN_MS);
    return () => clearInterval(timer);
  }, [joined, status, finished, problem, gameId]);

  // Send the pending move, and send it again after a reconnect. The server
  // ignores a repeated ply, so a duplicate can never play twice.
  const pending = state.game?.pending ?? null;
  useEffect(() => {
    if (!pending || !joined || status !== "open") return;
    socket.send({ type: "game.move", gameId, move: pending.move.uci, ply: pending.ply });
  }, [pending, joined, status, gameId]);

  const move = useCallback((uci: string) => dispatch({ type: "move", uci }), []);
  const command = useCallback(
    (type: "game.resign" | "game.draw.offer" | "game.draw.accept" | "game.draw.decline") => {
      if (!socket.send({ type, gameId })) toast("You're offline. Try again once you're reconnected.");
      // A decline isn't announced to anyone, so close the offer ourselves.
      else if (type === "game.draw.decline") dispatch({ type: "drawDeclined" });
    },
    [gameId, toast],
  );

  return { ...state, problem, status, move, command };
}

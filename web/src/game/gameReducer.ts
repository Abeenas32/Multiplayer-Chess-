import type {
  GameResult,
  GameStateMessage,
  Player,
  ServerMessage,
  Side,
  TimeControl,
} from "../lib/protocol";
import { play, replay, START_FEN, type PlayedMove } from "./position";

/** Clock values as the server sent them, pinned to a local monotonic instant. */
export interface ClockSync {
  whiteMs: number;
  blackMs: number;
  at: number;
}

export interface LiveGame {
  gameId: string;
  white: Player;
  black: Player;
  timeControl: TimeControl;
  rated: boolean;
  /** Moves the server has confirmed. */
  line: PlayedMove[];
  /** Our move, shown at once but not confirmed yet. */
  pending: { ply: number; move: PlayedMove } | null;
  result: GameResult | null;
  drawOffer: Side | null;
  clocks: ClockSync;
}

export interface LiveState {
  game: LiveGame | null;
  /** Null until the server tells us something about them. */
  opponentOnline: boolean | null;
  /** The server echoes our own arrival without saying whose it is. */
  awaitingOwnEcho: boolean;
  /** The server has us in this game on the current connection. */
  joined: boolean;
  /** We missed something: ask for the full state. */
  stale: boolean;
}

export type LiveAction =
  | { type: "joining" }
  | { type: "disconnected" }
  | { type: "message"; message: ServerMessage; at: number }
  | { type: "move"; uci: string }
  | { type: "drawDeclined" }
  | { type: "rejected"; resync: boolean };

export const initialState: LiveState = {
  game: null,
  opponentOnline: null,
  awaitingOwnEcho: false,
  joined: false,
  stale: false,
};

export const lastFen = (line: readonly PlayedMove[]): string => line.at(-1)?.fen ?? START_FEN;

/** The line to draw: confirmed moves plus our pending one. */
export const visibleLine = (game: LiveGame): PlayedMove[] =>
  game.pending ? [...game.line, game.pending.move] : game.line;

export function reducer(state: LiveState, action: LiveAction): LiveState {
  switch (action.type) {
    case "joining":
      return { ...state, awaitingOwnEcho: true, joined: false, stale: false };
    case "disconnected":
      return state.joined ? { ...state, joined: false } : state;
    case "move": {
      const { game } = state;
      if (!game || game.pending || game.result) return state;
      const move = play(lastFen(game.line), action.uci);
      if (!move) return state;
      return { ...state, game: { ...game, pending: { ply: game.line.length, move } } };
    }
    case "drawDeclined":
      return { ...state, game: state.game && { ...state.game, drawOffer: null } };
    case "rejected":
      return {
        ...state,
        stale: state.stale || action.resync,
        game: state.game && { ...state.game, pending: null },
      };
    case "message":
      return receive(state, action.message, action.at);
  }
}

function receive(state: LiveState, message: ServerMessage, at: number): LiveState {
  if (message.type === "game.state") return fullState(state, message, at);

  const { game } = state;
  if (!game || !("gameId" in message) || message.gameId !== game.gameId) return state;

  switch (message.type) {
    case "game.move": {
      const ply = game.line.length;
      if (message.ply < ply) return state; // already have it
      const move = message.ply === ply ? play(lastFen(game.line), message.uci) : null;
      if (!move) return { ...state, stale: true }; // a gap, or we diverged
      return {
        ...state,
        // Not the move we were waiting for, so the opponent made it.
        opponentOnline: game.pending?.ply === ply ? state.opponentOnline : true,
        game: {
          ...game,
          line: [...game.line, move],
          pending: null,
          drawOffer: null, // the server drops an open offer on every move
          clocks: { ...message.clocks, at },
        },
      };
    }
    case "game.clock":
      return {
        ...state,
        game: { ...game, clocks: { whiteMs: message.whiteMs, blackMs: message.blackMs, at } },
      };
    case "game.draw.offered":
      return { ...state, game: { ...game, drawOffer: message.by } };
    case "game.end":
      return {
        ...state,
        game: {
          ...game,
          result: message.result,
          pending: null,
          drawOffer: null,
          clocks: { ...message.clocks, at },
        },
      };
    case "opponent.status":
      // Only our own arrival can come first after joining, and we never hear
      // about our own departure.
      if (message.status === "connected" && state.awaitingOwnEcho) {
        return { ...state, awaitingOwnEcho: false };
      }
      return { ...state, opponentOnline: message.status === "connected" };
    default:
      return state;
  }
}

function fullState(state: LiveState, message: GameStateMessage, at: number): LiveState {
  const line = replay(message.moves.map((move) => move.uci));
  const pending = state.game?.pending ?? null;
  // Still unplayed on the server: keep it, it is safe to send again.
  const keep = pending !== null && pending.ply === line.length && message.status === "active";
  return {
    ...state,
    stale: false,
    joined: true,
    game: {
      gameId: message.gameId,
      white: message.white,
      black: message.black,
      timeControl: message.timeControl,
      rated: message.rated,
      line,
      pending: keep ? pending : null,
      result: message.result,
      drawOffer: message.drawOffer,
      clocks: { ...message.clocks, at },
    },
  };
}

/** Milliseconds left for `side` at monotonic time `now`. */
export function remainingMs(clocks: ClockSync, side: Side, running: boolean, now: number): number {
  const base = side === "w" ? clocks.whiteMs : clocks.blackMs;
  return Math.max(0, running ? base - Math.max(0, now - clocks.at) : base);
}

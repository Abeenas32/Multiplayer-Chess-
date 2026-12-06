/**
 * Server-Side Clock Domain - Pure, no I/O.
 * Authoritative clock management using monotonic timestamps.
 * Derives remaining time on-demand from lastSwitchAt + process.hrtime.bigint().
 */
import type { TimeControl } from "./types.js";

export interface ClockSnapshot {
  whiteMs: number;
  blackMs: number;
  turn: "w" | "b";
  lastSwitchAt: string; // bigint as string for JSON serialization
  initialMs: number;
  incrementMs: number;
  started: boolean;
}

// Allow time source injection for testing
let timeSource: () => bigint = () => process.hrtime.bigint();

export function setTimeSource(fn: () => bigint): void {
  timeSource = fn;
}

export function resetTimeSource(): void {
  timeSource = () => process.hrtime.bigint();
}

function now(): bigint {
  return timeSource();
}

export class Clock {
  private whiteMs: number;
  private blackMs: number;
  private turn: "w" | "b";
  private lastSwitchAt: bigint;
  private readonly initialMs: number;
  private readonly incrementMs: number;
  private started: boolean;

  private constructor(
    initialMs: number,
    incrementMs: number,
  ) {
    this.initialMs = initialMs;
    this.incrementMs = incrementMs;
    this.whiteMs = initialMs;
    this.blackMs = initialMs;
    this.turn = "w";
    this.lastSwitchAt = 0n;
    this.started = false;
  }

  static create(timeControl: TimeControl): Clock {
    if (!Number.isInteger(timeControl.initialMs) || timeControl.initialMs <= 0) {
      throw new Error("initialMs must be a positive integer");
    }
    if (!Number.isInteger(timeControl.incrementMs) || timeControl.incrementMs < 0) {
      throw new Error("incrementMs must be a non-negative integer");
    }
    return new Clock(timeControl.initialMs, timeControl.incrementMs);
  }

  static fromSnapshot(snapshot: ClockSnapshot): Clock {
    const clock = new Clock(snapshot.initialMs, snapshot.incrementMs);
    clock.whiteMs = snapshot.whiteMs;
    clock.blackMs = snapshot.blackMs;
    clock.turn = snapshot.turn;
    clock.lastSwitchAt = BigInt(snapshot.lastSwitchAt);
    clock.started = snapshot.started;
    return clock;
  }

  start(): void {
    if (this.started) return;
    this.lastSwitchAt = now();
    this.started = true;
  }

  switchTurn(): void {
    if (!this.started) {
      throw new Error("clock not started");
    }

    const nowNs = now();
    const elapsedMs = Number((nowNs - this.lastSwitchAt) / 1_000_000n); // nanoseconds to milliseconds

    // Subtract elapsed time from current player's clock
    if (this.turn === "w") {
      this.whiteMs = Math.max(0, this.whiteMs - elapsedMs);
    } else {
      this.blackMs = Math.max(0, this.blackMs - elapsedMs);
    }

    // Add increment to the player who just moved (the current turn BEFORE switching)
    const playerWhoJustMoved = this.turn;
    if (playerWhoJustMoved === "w") {
      this.whiteMs += this.incrementMs;
    } else {
      this.blackMs += this.incrementMs;
    }

    // Switch turn
    this.turn = this.turn === "w" ? "b" : "w";
    this.lastSwitchAt = nowNs;
  }

  remaining(side: "w" | "b"): number {
    if (!this.started) {
      return side === "w" ? this.whiteMs : this.blackMs;
    }

    const nowNs = now();
    const elapsedMs = Number((nowNs - this.lastSwitchAt) / 1_000_000n);

    if (side === this.turn) {
      const current = side === "w" ? this.whiteMs : this.blackMs;
      return Math.max(0, current - elapsedMs);
    }

    return side === "w" ? this.whiteMs : this.blackMs;
  }

  flagDeadline(): bigint | null {
    if (!this.started) return null;
    const currentMs = this.turn === "w" ? this.whiteMs : this.blackMs;
    if (currentMs <= 0) return this.lastSwitchAt; // Already flagged
    return this.lastSwitchAt + BigInt(currentMs) * 1_000_000n; // Convert ms to nanoseconds
  }

  getTurn(): "w" | "b" {
    return this.turn;
  }

  isStarted(): boolean {
    return this.started;
  }

  toSnapshot(): ClockSnapshot {
    // Capture current remaining times
    const whiteRemaining = this.remaining("w");
    const blackRemaining = this.remaining("b");

    return {
      whiteMs: whiteRemaining,
      blackMs: blackRemaining,
      turn: this.turn,
      lastSwitchAt: this.lastSwitchAt.toString(),
      initialMs: this.initialMs,
      incrementMs: this.incrementMs,
      started: this.started,
    };
  }

  // For testing: advance the internal clock by milliseconds
  __testAdvanceTime(ms: number): void {
    if (!this.started) return;
    this.lastSwitchAt -= BigInt(ms) * 1_000_000n;
  }

  // For testing: directly set remaining time for a side
  __testSetRemaining(side: "w" | "b", ms: number): void {
    if (side === "w") this.whiteMs = ms;
    else this.blackMs = ms;
  }

  // For debugging/testing
  getRawState(): {
    whiteMs: number;
    blackMs: number;
    turn: "w" | "b";
    lastSwitchAt: bigint;
    initialMs: number;
    incrementMs: number;
    started: boolean;
  } {
    return {
      whiteMs: this.whiteMs,
      blackMs: this.blackMs,
      turn: this.turn,
      lastSwitchAt: this.lastSwitchAt,
      initialMs: this.initialMs,
      incrementMs: this.incrementMs,
      started: this.started,
    };
  }
}
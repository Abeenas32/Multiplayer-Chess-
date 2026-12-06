import { describe, expect, it, beforeEach } from "vitest";
import { Clock, resetTimeSource } from "../../src/domain/clock.js";

describe("Clock", () => {
  const timeControl = { initialMs: 60_000, incrementMs: 1_000 };

  beforeEach(() => {
    resetTimeSource();
  });

  describe("create and start", () => {
    it("creates clock with correct initial times", () => {
      const clock = Clock.create(timeControl);
      expect(clock.remaining("w")).toBe(60_000);
      expect(clock.remaining("b")).toBe(60_000);
      expect(clock.getTurn()).toBe("w");
      expect(clock.isStarted()).toBe(false);
    });

    it("rejects non-positive initialMs", () => {
      expect(() => Clock.create({ initialMs: 0, incrementMs: 0 })).toThrow(/initialMs/);
      expect(() => Clock.create({ initialMs: -1, incrementMs: 0 })).toThrow(/initialMs/);
    });

    it("rejects negative incrementMs", () => {
      expect(() => Clock.create({ initialMs: 60_000, incrementMs: -1 })).toThrow(/incrementMs/);
    });

    it("starts clock and records start time", () => {
      const clock = Clock.create(timeControl);
      clock.start();
      expect(clock.isStarted()).toBe(true);
      // Remaining should still be initial (no time elapsed yet)
      // Allow small tolerance for timing overhead
      expect(clock.remaining("w")).toBeCloseTo(60_000, -2);
      expect(clock.remaining("b")).toBeCloseTo(60_000, -2);
    });
  });

  describe("switchTurn", () => {
    it("switches turn from white to black", () => {
      const clock = Clock.create(timeControl);
      clock.start();

      clock.switchTurn();
      expect(clock.getTurn()).toBe("b");
    });

    it("throws if switchTurn called before start", () => {
      const clock = Clock.create(timeControl);
      expect(() => clock.switchTurn()).toThrow(/clock not started/);
    });

    it("applies increment to the player who just moved", () => {
      const clock = Clock.create({ initialMs: 10_000, incrementMs: 2_000 });
      clock.start();

      // White's turn, switch to black -> white gets increment
      clock.switchTurn();
      expect(clock.getTurn()).toBe("b");
      // White should have initial + increment (minus negligible elapsed time)
      // Black should have initial (minus negligible elapsed time)
      const whiteMs = clock.remaining("w");
      const blackMs = clock.remaining("b");
      expect(whiteMs).toBeGreaterThan(10_000);
      expect(blackMs).toBeLessThanOrEqual(10_000);
    });

    it("subtracts elapsed time from current player", () => {
      const clock = Clock.create({ initialMs: 10_000, incrementMs: 0 });
      clock.start();

      // Advance time by 1 second using test method
      clock.__testAdvanceTime(1_000);

      clock.switchTurn();
      const whiteMs = clock.remaining("w");
      expect(whiteMs).toBeLessThan(10_000);
      expect(whiteMs).toBeGreaterThanOrEqual(8_000); // Allow some tolerance
    });

    it("does not go below zero", () => {
      const clock = Clock.create({ initialMs: 100, incrementMs: 0 });
      clock.start();

      // Simulate 10 seconds elapsed (more than initial time)
      clock.__testAdvanceTime(10_000);

      clock.switchTurn();
      expect(clock.remaining("w")).toBe(0);
      expect(clock.remaining("b")).toBe(100); // Opponent's time untouched (initial 100ms)
    });
  });

  describe("remaining", () => {
    it("returns initial time before start", () => {
      const clock = Clock.create(timeControl);
      expect(clock.remaining("w")).toBe(60_000);
      expect(clock.remaining("b")).toBe(60_000);
    });

    it("returns current time after start without turn switch", () => {
      const clock = Clock.create(timeControl);
      clock.start();
      expect(clock.remaining("w")).toBeLessThanOrEqual(60_000);
      expect(clock.remaining("b")).toBe(60_000);
    });

    it("returns correct remaining for both sides after turn switch", () => {
      const clock = Clock.create({ initialMs: 10_000, incrementMs: 0 });
      clock.start();

      // Simulate 2 seconds elapsed on white's turn
      clock.__testAdvanceTime(2_000);

      clock.switchTurn(); // Now black's turn

      const whiteMs = clock.remaining("w");
      const blackMs = clock.remaining("b");

      expect(whiteMs).toBeLessThanOrEqual(8_000);
      expect(whiteMs).toBeGreaterThanOrEqual(7_500);
      expect(blackMs).toBe(10_000);
    });
  });

  describe("flagDeadline", () => {
    it("returns null before start", () => {
      const clock = Clock.create(timeControl);
      expect(clock.flagDeadline()).toBeNull();
    });

    it("returns deadline in nanoseconds after start", () => {
      const clock = Clock.create({ initialMs: 10_000, incrementMs: 0 });
      clock.start();

      const deadline = clock.flagDeadline();
      expect(deadline).not.toBeNull();
      expect(typeof deadline).toBe("bigint");
      expect(deadline! > 0n).toBe(true);
    });

    it("returns past deadline when flag has fallen", () => {
      const clock = Clock.create({ initialMs: 100, incrementMs: 0 });
      clock.start();

      // Simulate 10 seconds elapsed
      clock.__testAdvanceTime(10_000);

      const deadline = clock.flagDeadline();
      expect(deadline).not.toBeNull();
      // Deadline should be in the past
      const pastTime = clock.getRawState().lastSwitchAt + 10_000_000_000n;
      expect(deadline! < pastTime).toBe(true);
    });
  });

  describe("snapshot round-trip", () => {
    it("serializes and restores correctly", () => {
      const clock = Clock.create({ initialMs: 30_000, incrementMs: 5_000 });
      clock.start();
      clock.switchTurn();

      const snapshot = clock.toSnapshot();
      const restored = Clock.fromSnapshot(snapshot);

      expect(restored.remaining("w")).toBeCloseTo(clock.remaining("w"), -2); // Within ~100ms
      expect(restored.remaining("b")).toBeCloseTo(clock.remaining("b"), -2);
      expect(restored.getTurn()).toBe(clock.getTurn());
      expect(restored.isStarted()).toBe(true);
    });

    it("restores unstarted clock correctly", () => {
      const clock = Clock.create(timeControl);
      const snapshot = clock.toSnapshot();
      const restored = Clock.fromSnapshot(snapshot);

      expect(restored.remaining("w")).toBe(60_000);
      expect(restored.remaining("b")).toBe(60_000);
      expect(restored.getTurn()).toBe("w");
      expect(restored.isStarted()).toBe(false);
    });
  });

  describe("increment handling", () => {
    it("adds increment only on turn switch", () => {
      const clock = Clock.create({ initialMs: 5_000, incrementMs: 3_000 });
      clock.start();

      // White's turn, no time elapsed
      clock.switchTurn(); // Black's turn now, white gets +3000

      expect(clock.remaining("w")).toBe(8_000); // 5000 + 3000
      expect(clock.remaining("b")).toBe(5_000);
    });

    it("handles multiple turn switches with increments", () => {
      const clock = Clock.create({ initialMs: 10_000, incrementMs: 1_000 });
      clock.start();

      clock.switchTurn(); // W->B, white gets +1000
      clock.switchTurn(); // B->W, black gets +1000

      expect(clock.getTurn()).toBe("w");
      expect(clock.remaining("w")).toBeCloseTo(11_000, -2); // 10000 + 1000 ± ~100ms
      expect(clock.remaining("b")).toBeCloseTo(11_000, -2); // 10000 + 1000 ± ~100ms
    });
  });
});
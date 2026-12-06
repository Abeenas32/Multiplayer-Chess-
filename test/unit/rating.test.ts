import { describe, expect, it } from "vitest";
import {
  glicko2Update,
  getBucket,
  Rating,
  DEFAULT_RATING,
  DEFAULT_DEVIATION,
  DEFAULT_VOLATILITY,
} from "../../src/domain/rating.js";

describe("Glicko-2 Rating System", () => {
  describe("getBucket", () => {
    it("returns bullet for very fast time controls", () => {
      expect(getBucket({ initialMs: 60_000, incrementMs: 0 })).toBe("bullet"); // 1 min
      expect(getBucket({ initialMs: 120_000, incrementMs: 0 })).toBe("bullet"); // 2 min
      expect(getBucket({ initialMs: 179_000, incrementMs: 0 })).toBe("bullet");
    });

    it("returns blitz for medium time controls", () => {
      expect(getBucket({ initialMs: 180_000, incrementMs: 0 })).toBe("blitz"); // 3 min
      expect(getBucket({ initialMs: 300_000, incrementMs: 0 })).toBe("blitz"); // 5 min
      expect(getBucket({ initialMs: 479_000, incrementMs: 0 })).toBe("blitz");
    });

    it("returns rapid for slow time controls", () => {
      expect(getBucket({ initialMs: 480_000, incrementMs: 0 })).toBe("rapid"); // 8 min
      expect(getBucket({ initialMs: 600_000, incrementMs: 0 })).toBe("rapid"); // 10 min
      expect(getBucket({ initialMs: 900_000, incrementMs: 0 })).toBe("rapid"); // 15 min
    });

    it("accounts for increment in effective time", () => {
      // 1 min + 2s increment ≈ 1 + 40*2/60 = 2.33 min → bullet
      expect(getBucket({ initialMs: 60_000, incrementMs: 2_000 })).toBe("bullet");
      // 3 min + 2s increment ≈ 3 + 1.33 = 4.33 min → blitz
      expect(getBucket({ initialMs: 180_000, incrementMs: 2_000 })).toBe("blitz");
      // 10 min + 5s increment ≈ 10 + 3.33 = 13.33 min → rapid
      expect(getBucket({ initialMs: 600_000, incrementMs: 5_000 })).toBe("rapid");
    });
  });

  describe("glicko2Update", () => {
    it("returns unchanged rating for no games (with slight deviation increase)", () => {
      const player = { rating: 1500, deviation: 200, volatility: 0.06 };
      const updated = glicko2Update(player, []);

      expect(updated.rating).toBe(1500);
      expect(updated.deviation).toBeGreaterThan(200); // Deviation increases
      expect(updated.volatility).toBe(0.06);
    });

    it("handles a single win against equal opponent", () => {
      const player = { rating: 1500, deviation: 200, volatility: 0.06 };
      const opponent = { rating: 1500, deviation: 200, volatility: 0.06 };
      const updated = glicko2Update(player, [{ opponentRating: opponent, score: 1 }]);

      expect(updated.rating).toBeGreaterThan(1500);
      expect(updated.deviation).toBeLessThan(200); // Deviation decreases after game
    });

    it("handles a single loss against equal opponent", () => {
      const player = { rating: 1500, deviation: 200, volatility: 0.06 };
      const opponent = { rating: 1500, deviation: 200, volatility: 0.06 };
      const updated = glicko2Update(player, [{ opponentRating: opponent, score: 0 }]);

      expect(updated.rating).toBeLessThan(1500);
      expect(updated.deviation).toBeLessThan(200);
    });

    it("handles a draw against equal opponent", () => {
      const player = { rating: 1500, deviation: 200, volatility: 0.06 };
      const opponent = { rating: 1500, deviation: 200, volatility: 0.06 };
      const updated = glicko2Update(player, [{ opponentRating: opponent, score: 0.5 }]);

      expect(updated.rating).toBe(1500); // Rating unchanged for draw vs equal
      expect(updated.deviation).toBeLessThan(200);
    });

    it("handles win against stronger opponent", () => {
      const player = { rating: 1500, deviation: 200, volatility: 0.06 };
      const opponent = { rating: 1700, deviation: 100, volatility: 0.06 };
      const updated = glicko2Update(player, [{ opponentRating: opponent, score: 1 }]);

      // Big rating gain for beating stronger opponent
      expect(updated.rating).toBeGreaterThan(1550);
    });

    it("handles loss against weaker opponent", () => {
      const player = { rating: 1500, deviation: 200, volatility: 0.06 };
      const opponent = { rating: 1300, deviation: 100, volatility: 0.06 };
      const updated = glicko2Update(player, [{ opponentRating: opponent, score: 0 }]);

      // Big rating loss for losing to weaker opponent
      expect(updated.rating).toBeLessThan(1450);
    });

    it("handles multiple games in one update", () => {
      const player = { rating: 1500, deviation: 200, volatility: 0.06 };
      const opponents = [
        { rating: 1400, deviation: 150, volatility: 0.06 },
        { rating: 1600, deviation: 150, volatility: 0.06 },
        { rating: 1550, deviation: 100, volatility: 0.06 },
      ];
      const updated = glicko2Update(player, [
        { opponentRating: opponents[0]!, score: 1 },
        { opponentRating: opponents[1]!, score: 0 },
        { opponentRating: opponents[2]!, score: 1 },
      ]);

      // 2 wins, 1 loss
      expect(updated.rating).toBeGreaterThan(1500);
      expect(updated.deviation).toBeLessThan(200);
    });

    it("caps deviation at maximum", () => {
      // New player with high deviation after no games
      const player = { rating: 1500, deviation: 350, volatility: 0.06 };
      const updated = glicko2Update(player, []);
      expect(updated.deviation).toBeLessThanOrEqual(350);
    });

    it("floors deviation at minimum", () => {
      // Very established player
      const player = { rating: 2800, deviation: 30, volatility: 0.06 };
      const opponent = { rating: 2800, deviation: 30, volatility: 0.06 };
      const updated = glicko2Update(player, [{ opponentRating: opponent, score: 0.5 }]);
      expect(updated.deviation).toBeGreaterThanOrEqual(30);
    });
  });

  describe("Rating class", () => {
    it("creates default rating", () => {
      const rating = Rating.createDefault();
      expect(rating.rating).toBe(DEFAULT_RATING);
      expect(rating.deviation).toBe(DEFAULT_DEVIATION);
      expect(rating.volatility).toBe(DEFAULT_VOLATILITY);
      expect(rating.gamesPlayed).toBe(0);
    });

    it("creates from repo data", () => {
      const rating = Rating.fromRepo({ rating: 1600, deviation: 100, volatility: 0.05, gamesPlayed: 50 });
      expect(rating.rating).toBe(1600);
      expect(rating.deviation).toBe(100);
      expect(rating.volatility).toBe(0.05);
      expect(rating.gamesPlayed).toBe(50);
    });

    it("converts to Glicko format", () => {
      const rating = Rating.fromRepo({ rating: 1600, deviation: 100, volatility: 0.05, gamesPlayed: 50 });
      const glicko = rating.toGlicko();
      expect(glicko.rating).toBe(1600);
      expect(glicko.deviation).toBe(100);
      expect(glicko.volatility).toBe(0.05);
    });

    it("updates with game outcomes", () => {
      const rating = Rating.createDefault();
      const opponent = { rating: 1500, deviation: 200, volatility: 0.06 };
      rating.update([{ opponentRating: opponent, score: 1 }]);

      expect(rating.rating).toBeGreaterThan(1500);
      expect(rating.gamesPlayed).toBe(1);
    });

    it("converts to repo format", () => {
      const rating = Rating.createDefault();
      rating.update([{ opponentRating: { rating: 1500, deviation: 200, volatility: 0.06 }, score: 1 }]);
      const repo = rating.toRepo();
      expect(repo.rating).toBe(rating.rating);
      expect(repo.deviation).toBe(rating.deviation);
      expect(repo.volatility).toBe(rating.volatility);
      expect(repo.gamesPlayed).toBe(1);
    });
  });

  // Published Glicko-2 worked example from Glickman's paper
  // Player: 1500 rating, 200 RD, 0.06 volatility
  // Opponents: 1400 (RD 30), 1550 (RD 100), 1700 (RD 300)
  // Results: Win, Loss, Loss
  describe("Glicko-2 worked example (from paper)", () => {
    it("matches expected rating update", () => {
      const player = { rating: 1500, deviation: 200, volatility: 0.06 };
      const opponents = [
        { rating: 1400, deviation: 30, volatility: 0.06 },
        { rating: 1550, deviation: 100, volatility: 0.06 },
        { rating: 1700, deviation: 300, volatility: 0.06 },
      ];

      const updated = glicko2Update(player, [
        { opponentRating: opponents[0]!, score: 1 }, // Win vs 1400
        { opponentRating: opponents[1]!, score: 0 }, // Loss vs 1550
        { opponentRating: opponents[2]!, score: 0 }, // Loss vs 1700
      ]);

      // According to the paper, new rating should be ~1464
      // (allowing some tolerance due to implementation differences)
      expect(updated.rating).toBeGreaterThan(1450);
      expect(updated.rating).toBeLessThan(1480);
      expect(updated.deviation).toBeLessThan(200); // RD decreases
      expect(updated.deviation).toBeGreaterThan(100);
    });
  });
});
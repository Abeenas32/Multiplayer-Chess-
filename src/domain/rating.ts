/**
 * Glicko-2 Rating System - Pure, no I/O.
 * Implementation based on Mark Glickman's Glicko-2 algorithm.
 * See: http://www.glicko.net/glicko/glicko2.pdf
 */
import type { TimeControl } from "./types.js";

export interface GlickoRating {
  rating: number;     // μ (mu) - rating
  deviation: number;  // φ (phi) - rating deviation
  volatility: number; // σ (sigma) - volatility
}

export interface GameOutcome {
  opponentRating: GlickoRating;
  score: 1 | 0.5 | 0; // win, draw, loss
}

// Glicko-2 constants
export const TAU = 0.5;           // System constant (constrains volatility change)
export const DEFAULT_RATING = 1500;
export const DEFAULT_DEVIATION = 350;
export const DEFAULT_VOLATILITY = 0.06;
const CONVERT_TO_GLICKO = 173.7178; // Conversion factor: (rating - 1500) / 173.7178
const CONVERT_FROM_GLICKO = 173.7178;
const MIN_DEVIATION = 30;   // Minimum RD
const MAX_DEVIATION = 350;  // Maximum RD for new players

/**
 * Convert standard rating to Glicko-2 scale (μ)
 */
function toGlickoScale(rating: number): number {
  return (rating - 1500) / CONVERT_TO_GLICKO;
}

/**
 * Convert Glicko-2 scale (μ) to standard rating
 */
function fromGlickoScale(mu: number): number {
  return mu * CONVERT_FROM_GLICKO + 1500;
}

/**
 * Convert standard deviation to Glicko-2 scale (φ)
 */
function toGlickoDeviation(deviation: number): number {
  return deviation / CONVERT_TO_GLICKO;
}

/**
 * Convert Glicko-2 scale (φ) to standard deviation
 */
function fromGlickoDeviation(phi: number): number {
  return phi * CONVERT_FROM_GLICKO;
}

/**
 * g function from Glicko-2 paper
 */
function g(phi: number): number {
  return 1 / Math.sqrt(1 + (3 * phi * phi) / (Math.PI * Math.PI));
}

/**
 * E function from Glicko-2 paper
 */
function E(mu: number, mu_j: number, phi_j: number): number {
  return 1 / (1 + Math.exp(-g(phi_j) * (mu - mu_j)));
}

/**
 * v function from Glicko-2 paper
 */
function v(mu: number, outcomes: GameOutcome[]): number {
  let sum = 0;
  for (const outcome of outcomes) {
    const g_phi = g(outcome.opponentRating.deviation);
    const E_val = E(mu, outcome.opponentRating.rating, outcome.opponentRating.deviation);
    sum += g_phi * g_phi * E_val * (1 - E_val);
  }
  return 1 / sum;
}

/**
 * Delta function from Glicko-2 paper
 */
function delta(mu: number, outcomes: GameOutcome[], v_val: number): number {
  let sum = 0;
  for (const outcome of outcomes) {
    const g_phi = g(outcome.opponentRating.deviation);
    const E_val = E(mu, outcome.opponentRating.rating, outcome.opponentRating.deviation);
    sum += g_phi * (outcome.score - E_val);
  }
  return v_val * sum;
}

/**
 * f function for volatility iteration (Algorithm 3 in Glicko-2 paper)
 */
function f(x: number, delta_sq: number, phi: number, v_val: number, a: number, tau_sq: number): number {
  const ex = Math.exp(x);
  const phi_sq = phi * phi;
  const denom = phi_sq + v_val + ex;
  return (ex * (delta_sq - phi_sq - v_val - ex) / (denom * denom)) - ((x - a) / tau_sq);
}

/**
 * Update volatility using Illinois algorithm (Algorithm 3)
 */
function updateVolatility(
  _mu: number,
  phi: number,
  sigma: number,
  _outcomes: GameOutcome[],
  v_val: number,
  delta_val: number,
): number {
  const a = Math.log(sigma * sigma);
  const tau_sq = TAU * TAU;
  const delta_sq = delta_val * delta_val;
  const phi_sq = phi * phi;

  // Bracket for root finding
  let A = a;
  let B: number;

  if (delta_sq > phi_sq + v_val) {
    B = Math.log(delta_sq - phi_sq - v_val);
  } else {
    let k = 1;
    while (f(a - k * TAU, delta_sq, phi, v_val, a, tau_sq) < 0) {
      k++;
    }
    B = a - k * TAU;
  }

  let fA = f(A, delta_sq, phi, v_val, a, tau_sq);
  let fB = f(B, delta_sq, phi, v_val, a, tau_sq);

  // Illinois algorithm
  for (let i = 0; i < 100; i++) {
    const C = A + (A - B) * fA / (fB - fA);
    const fC = f(C, delta_sq, phi, v_val, a, tau_sq);

    if (Math.abs(C - A) < 1e-6) {
      return Math.exp(C / 2);
    }

    if (fC * fB <= 0) {
      A = B;
      fA = fB;
    } else {
      fA = fA / 2;
    }
    B = C;
    fB = fC;
  }

  return Math.exp(A / 2); // Fallback
}

/**
 * Main Glicko-2 update function
 */
export function glicko2Update(
  player: GlickoRating,
  outcomes: GameOutcome[],
): GlickoRating {
  if (outcomes.length === 0) {
    // No games played - increase deviation (rating decay)
    const newPhi = Math.min(Math.sqrt(player.deviation * player.deviation + player.volatility * player.volatility), MAX_DEVIATION);
    return {
      rating: player.rating,
      deviation: newPhi,
      volatility: player.volatility,
    };
  }

  // Convert to Glicko-2 scale
  const mu = toGlickoScale(player.rating);
  const phi = toGlickoDeviation(player.deviation);
  const sigma = player.volatility;

  // Convert opponents to Glicko-2 scale
  const glickoOutcomes: GameOutcome[] = outcomes.map((o) => ({
    opponentRating: {
      rating: toGlickoScale(o.opponentRating.rating),
      deviation: toGlickoDeviation(o.opponentRating.deviation),
      volatility: o.opponentRating.volatility,
    },
    score: o.score,
  }));

  // Step 1: Compute v
  const v_val = v(mu, glickoOutcomes);

  // Step 2: Compute delta
  const delta_val = delta(mu, glickoOutcomes, v_val);

  // Step 3: Update volatility
  const newSigma = updateVolatility(mu, phi, sigma, glickoOutcomes, v_val, delta_val);

  // Step 4: Update deviation (pre-rating)
  const phi_star = Math.sqrt(phi * phi + newSigma * newSigma);

  // Step 5: Update deviation
  const newPhi = 1 / Math.sqrt(1 / (phi_star * phi_star) + 1 / v_val);

  // Step 6: Update rating
  const newMu = mu + newPhi * newPhi * (delta_val / v_val);

  // Convert back to standard scale
  const newRating = Math.round(fromGlickoScale(newMu));
  const newDeviation = Math.round(fromGlickoDeviation(newPhi));

  // Cap deviation
  const cappedDeviation = Math.max(MIN_DEVIATION, Math.min(newDeviation, MAX_DEVIATION));

  return {
    rating: newRating,
    deviation: cappedDeviation,
    volatility: newSigma,
  };
}

/**
 * Get time control bucket from time control settings
 */
export function getBucket(timeControl: TimeControl): "bullet" | "blitz" | "rapid" {
  const { initialMs, incrementMs } = timeControl;

  // Effective time estimate: initial + 40 * increment (roughly 40 moves per game)
  const effectiveTime = initialMs + 40 * incrementMs;

  if (effectiveTime < 180_000) return "bullet";     // < 3 min
  if (effectiveTime < 480_000) return "blitz";      // 3-8 min
  return "rapid";                                    // > 8 min
}

/**
 * Rating class for convenient manipulation
 */
export class Rating {
  rating: number;
  deviation: number;
  volatility: number;
  gamesPlayed: number;

  constructor(rating: GlickoRating, gamesPlayed: number = 0) {
    this.rating = rating.rating;
    this.deviation = rating.deviation;
    this.volatility = rating.volatility;
    this.gamesPlayed = gamesPlayed;
  }

  static createDefault(): Rating {
    return new Rating({
      rating: DEFAULT_RATING,
      deviation: DEFAULT_DEVIATION,
      volatility: DEFAULT_VOLATILITY,
    }, 0);
  }

  static fromRepo(data: { rating: number; deviation: number; volatility: number; gamesPlayed: number }): Rating {
    return new Rating({
      rating: data.rating,
      deviation: data.deviation,
      volatility: data.volatility,
    }, data.gamesPlayed);
  }

  toGlicko(): GlickoRating {
    return {
      rating: this.rating,
      deviation: this.deviation,
      volatility: this.volatility,
    };
  }

  update(outcomes: GameOutcome[]): void {
    const updated = glicko2Update(this.toGlicko(), outcomes);
    this.rating = updated.rating;
    this.deviation = updated.deviation;
    this.volatility = updated.volatility;
    this.gamesPlayed += outcomes.length;
  }

  toRepo(): { rating: number; deviation: number; volatility: number; gamesPlayed: number } {
    return {
      rating: this.rating,
      deviation: this.deviation,
      volatility: this.volatility,
      gamesPlayed: this.gamesPlayed,
    };
  }
}
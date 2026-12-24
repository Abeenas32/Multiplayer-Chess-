import { Link } from "react-router";
import { ButtonLink } from "../ui/Button";
import { AnimatedChessboard } from "./AnimatedChessboard";

export function Hero() {
  return (
    <section className="hero">
      <div className="hero-copy">
        <h1>Your next move starts here.</h1>
        <p>
          Challenge players, compete in real time, and sharpen your strategy. Every move brings a new
          opportunity.
        </p>
        <div className="hero-actions">
          <ButtonLink variant="primary" size="lg" to="/play">
            Play chess
          </ButtonLink>
          <Link className="btn btn-secondary btn-lg" to="#features">
            Explore features
          </Link>
        </div>
      </div>
      <AnimatedChessboard />
    </section>
  );
}

import type { PieceSymbol } from "chess.js";
import { Link } from "react-router";
import { ButtonLink } from "../ui/Button";
import { Piece } from "../chess/pieces";
import { Logo } from "../layout/Logo";

const BACK_RANK: PieceSymbol[] = ["r", "n", "b", "q", "k", "b", "n", "r"];

export function CallToAction() {
  return (
    <section className="cta">
      <h2>The pieces are set. White to move.</h2>
      <p>Play as a guest without signing up, or make an account you can come back to.</p>
      <ButtonLink variant="primary" size="lg" to="/play">
        Play chess
      </ButtonLink>
      <div className="back-rank" aria-hidden="true">
        {BACK_RANK.map((type, index) => (
          <span key={index}>
            <Piece type={type} color="w" />
          </span>
        ))}
      </div>
    </section>
  );
}

export function Footer() {
  return (
    <footer className="footer">
      <Logo />
      <nav aria-label="Footer">
        <Link to="#features">Features</Link>
        <Link to="#how-it-works">How it works</Link>
        <Link to="/leaderboard">Leaderboard</Link>
        <a href="https://github.com/Abeenas32/Multiplayer-Chess-">Source code</a>
      </nav>
    </footer>
  );
}

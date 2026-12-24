import { CallToAction, Footer } from "../components/landing/Closing";
import { Features } from "../components/landing/Features";
import { GameplayPreview } from "../components/landing/GameplayPreview";
import { Hero } from "../components/landing/Hero";
import { HowItWorks } from "../components/landing/HowItWorks";
import { Navbar } from "../components/landing/Navbar";

export function LandingPage() {
  return (
    <div className="landing">
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <Navbar />
      <main id="main" tabIndex={-1}>
        <Hero />
        <Features />
        <HowItWorks />
        <GameplayPreview />
        <CallToAction />
      </main>
      <Footer />
    </div>
  );
}

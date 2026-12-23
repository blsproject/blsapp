import { useEffect, lazy, Suspense } from "react";
import { ArrowDown, ArrowRight } from "lucide-react";
import { APP_URL, SITE_URL } from "@/lib/siteUrls";
const AboutPage = lazy(() => import("@/components/AboutPage"));
import "./SplashPage.css";
import "./AboutSplashPage.css";

export default function AboutSplashPage() {
  useEffect(() => {
    document.title = "About Brick Label Studio — Built for Builders";
  }, []);

  return (
    <div className="splash-page about-splash-page">
      <a className="splash-skip" href="#about-story">Skip to content</a>
      <header className="splash-header">
        <div className="splash-header-inner">
          <a className="splash-brand" href={SITE_URL} aria-label="Brick Label Studio home">
            <img src="/bls-header-logo-b-transparent.png" alt="Brick Label Studio" width="600" height="150" />
          </a>
          <nav className="splash-nav" aria-label="Main navigation">
            <a href="/#how-it-works">How It Works</a>
            <a href="/#stock">Print Profiles</a>
            <a href="/about">About</a>
            <a href="/shop">Supplies</a>
          </nav>
          <a className="splash-header-cta" href={APP_URL}>Open the Studio <ArrowRight size={16} /></a>
        </div>
      </header>

      <main id="about-story">
        <section className="about-splash-hero">
          <div className="about-splash-hero-inner">
            <p className="eyebrow"><span className="eyebrow-dot" /> A little about the project</p>
            <h1>Built for the joy <em>of quickly finding the right piece.</em></h1>
            <p className="about-splash-lede">The story behind Brick Label Studio, the builder who made it, and the community and tools that helped bring it to life.</p>
            <a className="button-primary" href="#about-details">Read the story <ArrowDown size={18} /></a>
          </div>
        </section>

        <section id="about-details" className="about-splash-content">
          <Suspense fallback={<div className="about-splash-loading">Loading the story…</div>}>
            <AboutPage splashStyled />
          </Suspense>
        </section>
      </main>

      <footer className="splash-footer" aria-label="Site footer">
        <div className="footer-shell">
          <div className="footer-grid">
            <div className="footer-brand-block">
              <a className="splash-brand" href={SITE_URL} aria-label="Brick Label Studio home">
                <img src="/bls-header-logo-transparent.png" alt="Brick Label Studio" width="600" height="150" />
              </a>
              <p>Made for the builders who’ve spent twenty minutes looking for one 1×2 tile.</p>
            </div>
            <nav className="footer-link-group" aria-label="Explore">
              <h3>Explore</h3>
              <a href="/#how-it-works">How It Works</a>
              <a href="/#stock">Print Profiles</a>
              <a href="/shop">Supplies</a>
            </nav>
            <nav className="footer-link-group" aria-label="Project">
              <h3>Project</h3>
              <a href="/about">About</a>
              <a href="/privacy">Privacy</a>
              <a href="https://buymeacoffee.com/bricklabelstudio" target="_blank" rel="noreferrer">Support</a>
            </nav>
          </div>
          <div className="footer-legal">
            <span>© 2027 Brick Label Studio</span>
            <p className="lego-disclaimer">Brick Label Studio is an independent project built by a fan, for fans. It is not affiliated with, authorized, or endorsed by the LEGO Group. LEGO® is a trademark of the LEGO Group. Part catalog from LDraw.org; renders from Rebrickable.</p>
          </div>
        </div>
      </footer>
    </div>
  );
}

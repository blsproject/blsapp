import { useEffect } from "react";
import { ArrowRight } from "lucide-react";
import { APP_URL, SITE_URL } from "@/lib/siteUrls";
import ShopPage from "@/components/ShopPage";
import "./SplashPage.css";
import "./ShopSplashPage.css";

export default function ShopSplashPage() {
  useEffect(() => {
    document.title = "Supplies — Brick Label Studio";
  }, []);

  return (
    <div className="splash-page shop-splash-page">
      <a className="splash-skip" href="#shop-content">Skip to content</a>
      <header className="splash-header">
        <div className="splash-header-inner">
          <a className="splash-brand" href={SITE_URL} aria-label="Brick Label Studio home">
            <img src="/bls-header-logo-b-transparent.png" alt="Brick Label Studio" width="600" height="150" />
          </a>
          <nav className="splash-nav" aria-label="Main navigation">
            <a href="/#how-it-works">How It Works</a>
            <a href="/#stock">Print Profiles</a>
            <a href="/about">About</a>
            <a href="/shop" aria-current="page">Supplies</a>
          </nav>
          <a className="splash-header-cta" href={APP_URL}>Open the Studio <ArrowRight size={16} /></a>
        </div>
      </header>

      <main id="shop-content">
        <section className="shop-splash-hero">
          <div className="shop-splash-hero-inner">
            <p className="eyebrow"><span className="eyebrow-dot" /> Useful tools for your setup</p>
            <h1>Good tools.<br /><em>Better-organized bricks.</em></h1>
            <p className="shop-splash-lede">Optional tools and supplies builders use alongside Brick Label Studio: label makers, tape, label sheets, and storage.</p>
            <a className="button-primary" href="#recommended-products">Browse recommendations <ArrowRight size={17} /></a>
          </div>
        </section>

        <section className="shop-splash-content">
          <ShopPage embedded />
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

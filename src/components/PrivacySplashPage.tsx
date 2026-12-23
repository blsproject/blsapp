import { useEffect, useState } from "react";
import { ArrowRight } from "lucide-react";
import { EditableText, PageContentProvider } from "@/components/EditableContent";
import PrivacyPage from "@/components/PrivacyPage";
import { currentMember } from "@/lib/account";
import { contentApiIsExternal } from "@/lib/pageContent";
import { APP_URL } from "@/lib/siteUrls";
import "./SplashPage.css";
import "./PrivacySplashPage.css";

export default function PrivacySplashPage() {
  const [admin, setAdmin] = useState(false);
  useEffect(() => {
    document.title = "Privacy Policy — Brick Label Studio";
    if (contentApiIsExternal()) return;
    let active = true;
    currentMember().then((member) => {
      if (active) setAdmin(Boolean(member?.admin));
    }).catch(() => {});
    return () => { active = false; };
  }, []);

  return (
    <PageContentProvider page="privacy" admin={admin}>
      <PrivacySplashContent admin={admin} />
    </PageContentProvider>
  );
}

function PrivacySplashContent({ admin }: { admin: boolean }) {
  return (
    <div className="splash-page privacy-splash-page">
      <a className="splash-skip" href="#privacy-content">Skip to content</a>
      <header className="splash-header">
        <div className="splash-header-inner">
          <a className="splash-brand" href="/" aria-label="Brick Label Studio home">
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

      <main id="privacy-content">
        <section className="privacy-splash-hero">
          <div className="privacy-splash-hero-inner">
            <p className="eyebrow"><span className="eyebrow-dot" /> <EditableText page="privacy" k="privacyHeroEyebrow" fallback="Privacy">Privacy</EditableText></p>
            <h1><EditableText page="privacy" k="privacyHeroTitle" fallback="Your labels,">Your labels,</EditableText> <em><EditableText page="privacy" k="privacyHeroAccent" fallback="your data.">your data.</EditableText></em></h1>
            <p className="privacy-splash-lede"><EditableText page="privacy" k="privacyHeroDescription" fallback="What Brick Label Studio keeps, what it doesn’t, and how to reach us with questions about your information.">What Brick Label Studio keeps, what it doesn’t, and how to reach us with questions about your information.</EditableText></p>
          </div>
        </section>

        <section className="privacy-splash-content">
          <PrivacyPage embedded admin={admin} />
        </section>
      </main>

      <footer className="splash-footer" aria-label="Site footer">
        <div className="footer-shell">
          <div className="footer-grid">
            <div className="footer-brand-block">
              <a className="splash-brand" href="/" aria-label="Brick Label Studio home">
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
              <a href="/privacy" aria-current="page">Privacy</a>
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

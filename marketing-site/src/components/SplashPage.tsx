import { useEffect, useState } from "react";
import {
  ArrowDown, ArrowRight, Check, ChevronDown, ChevronLeft, ChevronRight,
  Lightbulb,
} from "lucide-react";
import MemberOnlyTag from "@/components/MemberOnlyTag";
import { PRINT_PROFILES, PrintProfileThumb } from "@/components/PrintProfileThumb";
import type { Output } from "@/lib/label";
import { APP_URL, SITE_URL } from "@/lib/siteUrls";
import "./SplashPage.css";

const STUDIO_URL = APP_URL;
const AVERY_SHEET_NUMBERS = ["5160", "5161", "5162", "5163", "5164", "5167", "22806", "5165"];
const MEMBER_FEATURES = [
  "Full catalog of 70,000+ parts",
  "Upload and sync your own artwork",
  "Import Rebrickable CSV, BrickLink XML, BrickStore BSX, or LEGO® Pick a Brick CSV files",
  "Labels and print settings follow you to any device",
  "Create a favorites list and print them all at once",
  "…and more.",
];

function amazonSearchLink(query: string): string {
  const params = new URLSearchParams({ k: query, tag: "bricklabelstu-20" });
  return `https://www.amazon.com/s?${params.toString()}`;
}

const heroImages = [
  { src: "https://flxbricks.com/wp-content/uploads/2026/12/header-blank-sm.png", alt: "Brick Label Studio header artwork" },
  { src: "https://flxbricks.com/wp-content/uploads/2026/12/bls-ss.png", alt: "Brick Label Studio product screenshot" },
];
const howSteps = [
  {
    title: "Search",
    body: "Search parts by name, design number, or import a set or parts list.",
    features: [
      <>178 core parts ready to use right away</>,
      <><span>65,000+ extended parts across 150+ categories</span> <MemberOnlyTag /></>,
      <><span>Bulk import from Rebrickable (CSV), BrickLink (XML), BrickStore (BSX), or LEGO® Pick a Brick (CSV) to generate labels in seconds</span> <MemberOnlyTag /></>,
    ],
  },
  {
    title: "Customize",
    body: "Customize labels your way—and see every change live as you work.",
    features: [
      <><strong>Artwork Styles:</strong> Switch between line art, shaded, color illustrations, or text-only labels.</>,
      <><strong>Text Colors &amp; Sizes:</strong> Tune font size and contrast for tiny tags or large bins.</>,
      <><strong>Label Elements:</strong> Choose what to include, highlight, or leave out based on your needs.</>,
      <><strong>Part Colors:</strong> Add the color to your label. Text or swatch.</>,
      <><strong>Borders:</strong> Frame labels cleanly for contrast and easy plain-paper trimming.</>,
      <><strong>Padding:</strong> Adjust spacing so text and artwork sit cleanly inside the label.</>,
      <><strong>Barcodes &amp; BrickLink QR Codes:</strong> Add scannable barcodes for inventory sorting, or QR codes linking straight to BrickLink.</>,
      "…and more",
    ],
  },
  {
    title: "Preview & Print",
    body: "Export a print-ready file in seconds when you're ready to go.",
    features: [
      <><strong>Real-time Print Preview:</strong> Check spacing, borders, and layout before you ever hit print</>,
      <><strong>Print on your favorite stock:</strong> Supports Avery pre-cut sheets and rolls, Brother P-touch tape (6–36 mm), and Letter/A4 plain paper</>,
      <><strong>Multi-size output:</strong> Generate matching small-drawer tape and large-bin labels from the same parts list</>,
      <><strong>Yours to keep:</strong> Save your print-ready files so you can easily reprint replacements whenever a drawer wears out or your collection grows</>,
    ],
  },
];
function BrandMark({ light = false }: { light?: boolean }) {
  const logo = light ? "/bls-header-logo-transparent.png" : "/bls-header-logo-b-transparent.png";
  return <a className="splash-brand" href={SITE_URL} aria-label="Brick Label Studio home"><img src={logo} alt="Brick Label Studio" width="600" height="150" /></a>;
}

export default function SplashPage() {
  const [step, setStep] = useState(0);
  const [selectedStock, setSelectedStock] = useState<Output>("tape");
  const [tapeDetailsOpen, setTapeDetailsOpen] = useState(false);
  const [averyDetailsOpen, setAveryDetailsOpen] = useState(false);
  const [letterDetailsOpen, setLetterDetailsOpen] = useState(false);
  const [memberFeaturesOpen, setMemberFeaturesOpen] = useState(false);
  const [heroImageIndex, setHeroImageIndex] = useState(0);
  useEffect(() => {
    const intervalId = window.setInterval(() => {
      setHeroImageIndex((current) => (current + 1) % heroImages.length);
    }, 10_000);
    return () => window.clearInterval(intervalId);
  }, [heroImages.length]);

  return (
    <div className="splash-page">
      <a className="splash-skip" href="#main">Skip to content</a>
      <header className="splash-header">
        <div className="splash-header-inner">
          <BrandMark />
          <nav className="splash-nav" aria-label="Main navigation">
            <a href="#how-it-works">How It Works</a>
            <a href="#stock">Print Profiles</a>
            <a href="#membership">Free vs. Member</a>
            <a href="#about">About</a>
            <a href="/shop">Supplies</a>
          </nav>
          <a className="splash-header-cta" href={STUDIO_URL}>Start Labeling <ArrowRight size={16} /></a>
        </div>
      </header>

      <main id="main">
        <section className="splash-hero splash-hero-image-test" aria-label="Brick Label Studio for your collection">
          <div className="splash-hero-inner">
            <div className="hero-copy">
              <p className="eyebrow"><span className="eyebrow-dot" /> Free label maker for your LEGO® collection</p>
              <h1><span className="hero-brick-word">Every brick</span><br /><em>gets a home.</em></h1>
              <p className="hero-lede">Create custom labels for every bin, box, drawer, or bag in your collection.</p>
              <div className="hero-actions">
                <a className="button-primary" href="#how-it-works">See how it works <ArrowDown size={18} /></a>
              </div>
              <div className="hero-assurances" aria-label="Good to know">
                <span><Check size={15} /> Free to use</span><span><Check size={15} /> No account needed</span><span><Check size={15} /> Saves as you go</span>
              </div>
            </div>
            <div className="hero-visual screenshot-hero hero-carousel">
              <div className={`hero-photo-wrap${heroImageIndex === 1 ? " hero-photo-wrap-screenshot" : ""}`}>
                <img src={heroImages[heroImageIndex].src} alt={heroImages[heroImageIndex].alt} loading="lazy" />
              </div>
              <div className="hero-carousel-dots" role="group" aria-label="Choose hero image">
                {heroImages.map((image, index) => (
                  <button
                    key={image.src}
                    type="button"
                    className={`hero-carousel-dot${heroImageIndex === index ? " is-active" : ""}`}
                    aria-label={`Show image ${index + 1}: ${image.alt}`}
                    aria-pressed={heroImageIndex === index}
                    onClick={() => setHeroImageIndex(index)}
                  />
                ))}
              </div>
            </div>
          </div>
          <div className="hero-bottom-rule hero-bottom-rule-empty"><span>01 — 03</span></div>
        </section>

        <section className="how-section how-section-wide" id="how-it-works" aria-labelledby="how-it-works-title">
          <div className="section-wrap">
            <div className="how-intro how-intro-wide">
              <p className="eyebrow">BUILT FOR SERIOUS SORTING</p>
              <h2 id="how-it-works-title">More than a pretty label.</h2>
              <p className="section-lede">Turn a mixed pile into a collection you can actually find things in.</p>
            </div>
            <div className="how-demo">
              <div className="how-tabs" role="tablist" aria-label="Label-making steps">
                {howSteps.map((item, i) => <button key={item.title} role="tab" aria-selected={step === i} aria-controls="how-panel-wide" id={`how-tab-wide-${i}`} onClick={() => setStep(i)}>{i + 1}. {i === 2 ? "Print" : item.title}</button>)}
              </div>
              <div className="how-panel" id="how-panel-wide" data-step={step === 0 ? "search" : step === 1 ? "customize" : "print"} role="tabpanel" aria-labelledby={`how-tab-wide-${step}`}>
                <div className="how-panel-art">
                  {step === 0 && <div className="catalog-search-screenshot"><img src="/marketing/part-search.png" alt="Brick Label Studio catalog search screen with matching LEGO parts and their design numbers" loading="lazy" /></div>}
                  {step === 1 && <div className="customize-screenshot"><img src="/marketing/label-customize.png" alt="Brick Label Studio label customization screen showing the label design and formatting controls" loading="lazy" /></div>}
                  {step === 2 && <div className="print-profile-screenshot"><img src="/marketing/print-profile.png" alt="Brick Label Studio choose-your-stock screen showing print profile options" loading="lazy" /><img src="/marketing/export.png" alt="Brick Label Studio export screen showing how to create a printable file" loading="lazy" /></div>}
                </div>
                <div className="how-panel-copy">
                  <p>{howSteps[step].body}</p>
                  <ul className="step-highlights">{howSteps[step].features.map((feature, index) => <li key={`wide-${howSteps[step].title}-${index}`}>{feature}</li>)}</ul>
                  {step === 2 && <p className="how-print-tip"><Lightbulb size={15} aria-hidden="true" /><span>Every printer feeds paper a little differently—run a fast test sheet on plain paper first before loading up your label sheets.</span></p>}
                  {step === 1 && <div className="customize-save-note">
                    <p>Your work stays safe—automatically and on your terms.</p>
                    <ul className="step-highlights">
                      <li><strong>Auto-save:</strong> Your label session saves automatically as you edit.</li>
                      <li><strong>Backup &amp; Restore:</strong> Export a full backup in one click, and upload it anytime to restore your settings.</li>
                      <li><strong>Member saves:</strong> Signed-in members can also save their settings anytime in My Account.</li>
                    </ul>
                  </div>}
                </div>
              </div>
              <div className="step-pager"><button onClick={() => setStep((step + 2) % 3)} aria-label="Previous step"><ChevronLeft size={17} /></button><span>0{step + 1} <i>/</i> 03</span><button onClick={() => setStep((step + 1) % 3)} aria-label="Next step"><ChevronRight size={17} /></button></div>
            </div>
          </div>
        </section>

        <section className="stock-section" id="stock">
          <div className="section-wrap stock-inner">
            <div className="stock-intro">
              <p className="eyebrow">MULTIPLE PRINT PROFILES</p>
              <h2>Print on sheets, tape, or plain paper.</h2>
              <p>Choose a built-in profile, check the layout, and print at actual size. No special printer needed for sticker sheets or plain paper.</p>
              <p className="stock-supplies-note">Need labels, tape, or bins? Browse our recommended supplies and tools.</p>
              <a className="button-primary stock-supplies-link" href="/shop">Browse supplies <ArrowRight size={16} /></a>
            </div>
            <div className="stock-options" role="group" aria-label="Select a print profile">
              {[
                { profile: PRINT_PROFILES.find((item) => item.id === "avery5160")!, title: "Avery label sheets", description: "Support for multiple pre-cut stock sheet formats for address, storage, and shipping labels.", expandable: true },
                { profile: PRINT_PROFILES.find((item) => item.id === "tape")!, title: "Brother P-touch TZe tape", description: "Crisp, durable tape labels for drawers, bins, and shelves.", expandable: true },
                { profile: PRINT_PROFILES.find((item) => item.id === "letter")!, title: "Letter & A4 plain paper", description: "Print labels on standard copy paper or card stock. Export a PDF for Letter and A4 sheets.", expandable: true },
              ].map(({ profile, title, description, expandable }) => <article className={`stock-choice ${expandable ? "stock-choice-expandable" : ""}`} key={profile.id}>
                <button type="button" aria-expanded={expandable ? (profile.id === "tape" ? tapeDetailsOpen : profile.id === "letter" ? letterDetailsOpen : averyDetailsOpen) : undefined} aria-controls={expandable ? (profile.id === "tape" ? "tape-profile-details" : profile.id === "letter" ? "letter-profile-details" : "avery-profile-details") : undefined} className="stock-choice-trigger" onClick={() => expandable && (profile.id === "tape" ? setTapeDetailsOpen((open) => !open) : profile.id === "letter" ? setLetterDetailsOpen((open) => !open) : setAveryDetailsOpen((open) => !open))}>
                  <PrintProfileThumb id={profile.id} className="stock-profile-thumb" />
                  <span className="stock-choice-copy"><span className="stock-choice-title">{title}</span><span className="stock-choice-description">{description}</span></span>
                  {expandable && <ChevronDown className="stock-choice-chevron" size={20} aria-hidden="true" />}
                </button>
                {expandable && (profile.id === "tape" ? tapeDetailsOpen : profile.id === "letter" ? letterDetailsOpen : averyDetailsOpen) && <ul className="stock-choice-details" id={profile.id === "tape" ? "tape-profile-details" : profile.id === "letter" ? "letter-profile-details" : "avery-profile-details"}>
                  {profile.id === "tape" ? <>
                    <li>Six TZe widths: {([6, 9, 12, 18, 24, 36] as const).map((width, index) => <span key={width}>{index > 0 && (index === 5 ? ", and " : ", ")}<a href={amazonSearchLink(`Brother TZe ${width}mm tape labels`)} target="_blank" rel="noopener noreferrer sponsored" aria-label={`Shop Brother TZe ${width} mm tape on Amazon`}>{width}</a></span>)} mm</li>
                    <li>Cut lengths from 15 to 300 mm for long names and notes</li>
                    <li>Create print-ready LBX files. No copying and pasting—open your exported batch directly in P-touch Editor and hit print</li>
                  </> : profile.id === "avery5160" ? <>
                    <li>Eight layouts including {AVERY_SHEET_NUMBERS.map((number, index) => <span key={number}>{index > 0 && (index === AVERY_SHEET_NUMBERS.length - 1 ? ", and " : ", ")}<a href={amazonSearchLink(`Avery ${number} labels`)} target="_blank" rel="noopener noreferrer sponsored" aria-label={`Shop Avery ${number} labels on Amazon`}>{number}</a></span>)}</li>
                    <li>30 labels per 5160 sheet, 10 per 5163, 80 per 5167, and more</li>
                    <li>Calibrate each stock to line up with your printer</li>
                    <li className="stock-choice-note"><Lightbulb size={14} aria-hidden="true" /><span>Generic and store-brand sheets are also supported when they state they are compatible with a listed Avery number and layout!</span></li>
                  </> : <>
                    <li>Print on standard US Letter or A4 paper</li>
                    <li>Use plain paper or card stock—no specialty label sheets required</li>
                    <li>Print at actual size, then cut labels to fit your bins and drawers</li>
                  </>}
                </ul>}
                {!expandable && <button type="button" aria-pressed={selectedStock === profile.id} aria-label={`Choose ${profile.name}, ${profile.spec}`} className={`stock-profile-button ${selectedStock === profile.id ? "active" : ""}`} onClick={() => setSelectedStock(profile.id)}>{profile.id !== "letter" && <PrintProfileThumb id={profile.id} className="stock-profile-thumb" />}<span className="stock-profile-copy"><strong>{profile.name}</strong><small>{profile.spec}</small></span></button>}
              </article>)}
            </div>
          </div>
        </section>
        <section className="testimonial-section" aria-label="Builder testimonial">
          <blockquote className="builder-testimonial">
            <span className="testimonial-mark" aria-hidden="true">“</span>
            <p>I didn't have sticker sheets or a label maker—just regular copy paper, scissors, and clear tape. In a few minutes, every drawer on my small sorting wall was labeled. This is great. Thank you!</p>
            <footer>Kayla R. <span>· Weekend Builder</span></footer>
          </blockquote>
        </section>


        <section className="membership-section" id="membership">
          <div className="section-wrap membership-inner">
            <div className="membership-heading"><p className="eyebrow">START FREE. GROW WHEN YOU’RE READY.</p><h2>Labels first.<br /><em>Membership optional.</em></h2><p>Try the whole label-making flow before deciding whether you need more.</p></div>
            <div className="membership-cards">
              <article className="membership-card">
                <span className="membership-label">NO ACCOUNT NEEDED</span><h3>Guest</h3><p className="membership-price">Free, right away</p>
                <ul><li><Check size={16} /> 178 Essential Parts</li><li><Check size={16} /> Create and print labels</li><li><Check size={16} /> Workspace saves on your current device</li></ul>
                <a className="button-primary" href={STUDIO_URL}>Start labeling <ArrowRight size={16} /></a>
              </article>
              <article className="membership-card membership-card-member">
                <span className="membership-label">OPTIONAL FREE ACCOUNT</span><h3>Member</h3><p className="membership-price">More room for your collection</p>
                <div className="member-feature-panel" id="member-feature-list">
                  <ul>{MEMBER_FEATURES.slice(0, 3).map((feature) => <li key={feature}><Check size={15} aria-hidden="true" /><span>{feature}</span></li>)}</ul>
                  <button className="membership-link" type="button" aria-expanded={memberFeaturesOpen} aria-controls="member-feature-extra" onClick={() => setMemberFeaturesOpen((open) => !open)}>{memberFeaturesOpen ? "Show fewer benefits" : "See more benefits"} <ChevronDown size={16} aria-hidden="true" /></button>
                  <ul className="member-feature-extra" id="member-feature-extra" hidden={!memberFeaturesOpen}>{MEMBER_FEATURES.slice(3).map((feature) => <li key={feature}><Check size={15} aria-hidden="true" /><span>{feature}</span></li>)}</ul>
                  {memberFeaturesOpen && <p>You can keep using Brick Label Studio without an account. Labels then stay on this device only.</p>}
                </div>
              </article>
            </div>
          </div>
        </section>

        <section className="about-splash" id="about" aria-labelledby="about-splash-title">
          <div className="about-splash-inner">
            <div className="about-joe-card">
              <img src="/bls-joe-label-maker.png" alt="Joe, Brick Label Studio's creator, holding a label maker" width="448" height="600" loading="lazy" />
              <div className="about-joe-note"><strong>Hey, I’m Joe.</strong><span>I built Brick Label Studio to make sorting my own bricks faster—and I hope it saves you some time, too.</span></div>
            </div>
            <div className="about-splash-copy">
              <p className="eyebrow">ABOUT BRICK LABEL STUDIO</p>
              <h2 id="about-splash-title">Made by a builder,<br />for builders.</h2>
              <p>Brick Label Studio is a free, indie label maker designed for LEGO® builders, collectors, and sorters. Create, customize, and batch-print sharp storage labels for any setup—from a handful of desktop bins to an entire sorting wall or BrickLink store.</p>
              <p>Whatever size your collection is, the goal is simple: spend less time digging for a piece and more time building.</p>
              <a className="button-primary about-learn-more" href="/about">Learn more about this project <ArrowRight size={17} /></a>
              <div className="about-splash-stats" aria-label="Brick Label Studio at a glance">
                <div><strong>70,000+</strong><span>parts to search</span></div>
                <div><strong>40+</strong><span>LEGO® colors</span></div>
                <div><strong>20+</strong><span>print profiles</span></div>
                <div><strong>$0</strong><span>to use</span></div>
              </div>
              <div className="about-support-card">
                <img src="/bls-donate-joe-transparent.png" alt="" width="448" height="600" loading="lazy" />
                <div><strong>Brick Label Studio is free to use</strong><span>Hosting and ongoing upkeep still cost money. If the studio has helped you organize your collection, you can support its continued upkeep by buying Joe a coffee. Every contribution helps keep it available to builders.</span></div>
                <a href="https://buymeacoffee.com/bricklabelstudio" target="_blank" rel="noreferrer">Support this project</a>
              </div>
            </div>
          </div>
        </section>

        <section className="closing-section"><h2>Ready to <em>start sorting?</em></h2><a className="button-primary button-closing" href={STUDIO_URL}>Open the Studio <ArrowRight size={18} /></a><span className="closing-note">Free to use · No account needed</span></section>
      </main>

      <footer className="splash-footer" aria-label="Site footer">
        <div className="footer-shell">
          <div className="footer-grid">
            <div className="footer-brand-block">
              <BrandMark light />
              <p>Made for the builders who’ve spent twenty minutes looking for one 1×2 tile.</p>
            </div>
            <nav className="footer-link-group" aria-label="Explore">
              <h3>Explore</h3>
              <a href="#how-it-works">How It Works</a>
              <a href="#stock">Print Profiles</a>
              <a href="/shop">Supplies</a>
            </nav>
            <nav className="footer-link-group" aria-label="About Brick Label Studio">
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

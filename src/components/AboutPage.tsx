import { useEffect, useState, type ReactNode } from "react";
import { ArrowLeft, ExternalLink } from "lucide-react";
import { cn } from "@/lib/utils";
import { SupportActions, SupportArt, SupportCopy } from "@/components/SupportDialogs";
import {
  DONATE_URL,
  HOME_URL,
  SUPPORT_EMAIL,
  applyAccessScale,
  applyUiInk,
  loadAccessScale,
  loadUiInk,
} from "@/lib/support";

/** The long-form project story. Standalone page: owns its header, article and footer. */

// Local copy of the supplied artwork avoids third-party hotlink failures.
const ABOUT_IMAGE = "/bls-animated-logo.gif";
const JOE_IMAGE = "/bls-lego-joe-hq.jpg";

const HEADER_BTN =
  "inline-flex h-9 items-center justify-center gap-1.5 rounded-lg px-2.5 text-[13px] font-medium text-zinc-700 ring-1 ring-zinc-200 transition hover:bg-zinc-50 hover:text-zinc-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 sm:px-3 sm:text-[14px]";

const FOOTER_LINK =
  "rounded text-[13px] font-medium text-zinc-600 transition hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 focus-visible:ring-offset-2";

/** Inline body link: azure ink, quiet underline that firms up on hover. */
function A({
  href,
  children,
  external = false,
  className,
}: {
  href: string;
  children: ReactNode;
  external?: boolean;
  className?: string;
}) {
  return (
    <a
      href={href}
      {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
      className={cn(
        "font-medium text-primary underline decoration-primary/30 decoration-1 underline-offset-2 transition hover:decoration-primary focus-visible:rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60",
        className,
      )}
    >
      {children}
      {external && (
        <>
          <ExternalLink aria-hidden className="ml-1 inline-block h-3.5 w-3.5 align-[-2px] opacity-70" />
          <span className="sr-only"> (opens in a new tab)</span>
        </>
      )}
    </a>
  );
}

function H2({ children }: { children: ReactNode }) {
  return (
    <h2 className="mt-12 text-[20px] font-semibold tracking-tight text-zinc-900 sm:mt-14 sm:text-[23px]">
      {children}
    </h2>
  );
}

const P = "mt-4 text-[16px] leading-[1.75] text-zinc-700 sm:text-[17px]";

function Bullets({ items }: { items: ReactNode[] }) {
  return (
    <ul className="mt-4 space-y-3">
      {items.map((item, i) => (
        <li key={i} className="flex gap-3 text-[16px] leading-[1.65] text-zinc-700 sm:text-[17px]">
          <span aria-hidden className="mt-[10px] h-1.5 w-1.5 shrink-0 rounded-full bg-primary/60" />
          <span>{item}</span>
        </li>
      ))}
    </ul>
  );
}

/** Bold lead-in for a bullet, e.g. "Saved Label Lists: …". */
function Lead({ children }: { children: ReactNode }) {
  return <strong className="font-semibold text-zinc-900">{children}</strong>;
}

export default function AboutPage() {
  // Same persisted accessibility preferences App applies: zoomed interface text
  // and the optional all-black UI ink (index.css handles the colour rules).
  useEffect(() => {
    applyAccessScale(loadAccessScale());
    applyUiInk(loadUiInk());
    document.title = "About This Project — Brick Label Studio";
  }, []);

  // Keep the story readable even if the artwork cannot be loaded.
  const [showArt, setShowArt] = useState(true);
  const [showJoe, setShowJoe] = useState(true);

  return (
    <div className="min-h-screen bg-white text-zinc-900">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-lg focus:bg-white focus:px-4 focus:py-2 focus:text-[14px] focus:font-semibold focus:text-primary focus:ring-2 focus:ring-primary/60"
      >
        Skip to content
      </a>

      {/* Header */}
      <header className="sticky top-0 z-30 border-b border-zinc-200/80 bg-white/80 backdrop-blur-xl">
        <div className="mx-auto flex h-16 w-full max-w-5xl items-center gap-3 px-4 sm:h-20 sm:px-6">
          <a
            href={HOME_URL}
            title="Brick Label Studio Home"
            className="block min-w-0 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
          >
            <img
              src="/bls-header-logo-b-transparent.png"
              alt="Brick Label Studio"
              width={600}
              height={150}
              className="h-auto max-h-9 w-auto max-w-[210px] object-contain object-left sm:max-h-11 sm:max-w-[280px]"
            />
          </a>
          <a
            href="/"
            aria-label="Back to Label Studio"
            title="Back to Label Studio"
            className={cn(HEADER_BTN, "ml-auto shrink-0")}
          >
            <ArrowLeft aria-hidden className="h-4 w-4" />
            <span className="hidden sm:inline">Back to Label Studio</span>
          </a>
        </div>
      </header>

      <main
        id="main"
        tabIndex={-1}
        className="mx-auto w-full max-w-3xl scroll-mt-16 px-5 pb-8 pt-10 focus-visible:outline-none sm:scroll-mt-20 sm:px-8 sm:pt-16"
      >
        <h1 className="sr-only">About This Project</h1>
        <div className={cn("grid items-center gap-8", showArt && "lg:grid-cols-[minmax(0,1fr)_318px] lg:gap-6")}>
          <p className="text-[18px] leading-[1.6] text-pretty text-zinc-700 sm:text-[20px]">
            <strong className="font-bold text-zinc-900">Brick Label Studio</strong> is a free, independent label generator built for LEGO® builders, collectors, and
            sorters—making it easy to design, customize, and batch-print clean storage labels for every bin in your
            collection.
          </p>
          {showArt && (
            <figure className="w-[72.25%] max-w-[318px] justify-self-center lg:w-full lg:justify-self-end">
              <img
                src={ABOUT_IMAGE}
                alt="Animated Brick Label Studio logo"
                width={422}
                height={355}
                decoding="async"
                onError={() => setShowArt(false)}
                className="h-auto w-full object-contain"
              />
            </figure>
          )}
        </div>

        <article>
          {/* Float the photo so the intro wraps beside it, then uses the full width below. */}
          <div className="mt-8 flow-root">
            {showJoe && (
              <img
                src={JOE_IMAGE}
                alt="Joe, the creator of Brick Label Studio"
                width={1792}
                height={2400}
                decoding="async"
                onError={() => setShowJoe(false)}
                className="float-left mb-3 mr-4 mt-1 h-auto w-24 object-contain sm:mb-4 sm:mr-6 sm:w-[170px]"
              />
            )}
            <div className="space-y-4 text-[16px] leading-[1.75] text-zinc-700 sm:text-[17px]">
              <p>
                Hi, I’m Joe — a LEGO® builder and collector (okay, hoarder) based in the beautiful Finger Lakes region
                of upstate New York. I created Brick Label Studio to organize my own collection using my handy P-touch
                label maker. Because I also rely on Avery sheet labels of different sizes for larger overflow bins, I
                needed a single tool that could handle both formats, print in bulk, and output the same part across
                multiple label sizes for different drawer and bin setups. I wondered if fellow builders and sorters were
                running into the exact same headache—so I put it all online and here we are!
              </p>
              <p className="clear-left">
                <img
                  src="/bls-sorting-legos.png"
                  alt="Sorting drawers for a LEGO parts collection"
                  width={695}
                  height={559}
                  decoding="async"
                  className="float-right mb-3 ml-4 mt-1 h-auto w-[164.16px] object-contain sm:mb-4 sm:ml-6 sm:w-[290.7px]"
                />
                If you’re sorting and labeling a collection of your own—from a few small bins to multiple drawer
                setups, all the way to a BrickLink store with a warehouse full of parts—I hope you find this useful and
                that it saves you some time!
              </p>
              <p>
                If you have feedback, a bug report, or a feature idea, drop me a line at{" "}
                <a
                  href={`mailto:${SUPPORT_EMAIL}`}
                  className="font-medium text-primary underline decoration-primary/30 underline-offset-2 transition hover:decoration-primary focus-visible:rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
                >
                  {SUPPORT_EMAIL}
                </a>
                . Thanks for stopping by and giving it a spin!
              </p>
            </div>
          </div>

          <H2>The Basics and How it Works</H2>
          <ol className="mt-5 space-y-4">
            {[
              "Choose your parts (or upload your own image).",
              "Add them to your Labels to Print list.",
              "Select your Print Profile (Brother tape, Avery sheets, or good ol’ plain paper).",
              "Preview and Export the file with your labels.",
              "Print that file using your printer or compatible P-touch label maker.",
            ].map((step, i, steps) => (
              <li key={step} className="flex items-start gap-3.5">
                <span
                  aria-hidden
                  className="mt-[1px] flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary/10 text-[13px] font-semibold text-primary"
                >
                  {i + 1}
                </span>
                <span className="text-[16px] leading-[1.65] text-zinc-700 sm:text-[17px]">
                  {step}
                  {i === steps.length - 1 && (
                    <span className="mt-1.5 block text-[14px] leading-[1.6] text-zinc-500">
                      While this tool takes care of the heavy lifting, every printer feeds paper a little differently—so
                      print a quick test sheet on plain paper first to verify your alignment before loading up your label
                      sheets!
                    </span>
                  )}
                </span>
              </li>
            ))}
          </ol>

          <H2>Fine-Tune Your Labels in Real Time</H2>
          <p className={P}>
            Want to dial in the details? Tweak colors, layouts, and settings with a live preview before you print. (I
            went a little overboard on the options—and I’m still adding more.)
          </p>
          <Bullets
            items={[
              "Change text and background colors",
              "Toggle plural part names",
              "Adjust text size and flip placement",
              "Add borders with multiple style and thickness options",
              "Rewrite any label text completely",
              <>
                Add{" "}
                <A href="https://www.bricklink.com/" external>
                  BrickLink
                </A>{" "}
                QR codes to scan and restock low bins in seconds
              </>,
            ]}
          />
          <p className={cn(P, "indent-[18px]")}>
            <em>...just to name a few!</em> It’s borderline ridiculous how much you can customize here—so jump in and play around with it.
          </p>

          <H2>Sign Up for a Free Account</H2>
          <p className={P}>
            Want a little more out of this service? I added a free (for the time being) basic membership you can sign up for with an email and a
            password that unlocks:
          </p>
          <Bullets
            items={[
              <>
                <Lead>Saved Label Lists:</Lead> Save your projects and come back to them anytime.
              </>,
              <>
                <Lead>Extended LDraw Graphics:</Lead> Tap into a much larger library of part graphics (fair warning:
                this feature is still experimental, so a few renders can be a little janky).
              </>,
              <>
                <Lead>Artwork Uploads:</Lead> Upload an image or SVG vector to create a custom label.
              </>,
            ]}
          />

          <section aria-labelledby="looking-ahead" className="mt-12 flow-root sm:mt-14 sm:grid sm:grid-cols-[1fr_180px] sm:items-center sm:gap-8">
          <SupportArt />
          <div className="sm:col-start-1 sm:row-start-1">
          <h2 id="looking-ahead" className="text-[20px] font-semibold tracking-tight text-zinc-900 sm:text-[23px]">Help Support Brick Label Studio</h2>
          <SupportCopy paragraphClassName={P} />

          <SupportActions className="mt-6" />
          </div>
          </section>

          <H2>Kudos &amp; Acknowledgements</H2>
          <ul className="mt-4 space-y-4">
            <li className="text-[16px] leading-[1.65] text-zinc-700 sm:text-[17px]">
              <Lead>
                <A href="https://www.lego.com/" external>
                  The LEGO Group
                </A>
                :
              </Lead>{" "}
              None of us would be here without them.
            </li>
            <li className="text-[16px] leading-[1.65] text-zinc-700 sm:text-[17px]">
              <Lead>
                <A href="https://brickarchitect.com/" external>
                  Brick Architect
                </A>
                :
              </Lead>{" "}
              Tom Alphin’s LEGO Parts Guide and the Legacy Edition label project were a huge inspiration! If a label
              here is missing or looks a little janky, you’ll probably find a great one over there—and be sure to check
              out the legendary{" "}
              <A href="https://brickarchitect.com/guide/" external>
                LEGO Storage Guide
              </A>{" "}
              too, a must-read packed with ideas whether you’re starting a sorting project from scratch or leveling up
              your current setup.
            </li>
            <li className="text-[16px] leading-[1.65] text-zinc-700 sm:text-[17px]">
              <Lead>
                <A href="https://rebrickable.com/downloads/" external>
                  Rebrickable LEGO Catalog Database
                </A>
                :
              </Lead>{" "}
              All of the part names, numbers, and categories came from their database, which saved me a ton of time.
            </li>
            <li className="text-[16px] leading-[1.65] text-zinc-700 sm:text-[17px]">
              <Lead>
                <A href="https://www.ldraw.org/" external>
                  LDraw.org Official Parts Library
                </A>
                :
              </Lead>{" "}
              Thousands of part drawings that also saved me a ton of time. As mentioned, some of the artwork can look a
              little janky—if you run into one, try switching the artwork style under Customize from Line Art to Shaded
              or Color to see if it improves clarity on your prints. This is a work in progress.
            </li>
          </ul>

          <aside className="mt-12 rounded-2xl bg-zinc-50 p-5 text-[14px] leading-[1.7] text-zinc-600 ring-1 ring-zinc-200 sm:p-6">
            <strong className="font-semibold text-zinc-900">Disclaimer:</strong> Brick Label Studio is an independent
            project built by a fan, for fans—it is not affiliated with, authorized, or endorsed by the LEGO Group. LEGO®
            and the Brick and Knob configurations are trademarks of the LEGO Group. This tool is provided free of charge
            and "as is," without guarantees or warranties of any kind (so please double-check your print alignment
            before running a full sheet!).
          </aside>
        </article>
      </main>

      {/* Footer */}
      <footer className="border-t border-zinc-200/80 bg-white">
        <div className="mx-auto flex w-full max-w-5xl flex-col gap-4 px-5 py-8 sm:flex-row sm:items-center sm:justify-between sm:px-8">
          <p className="text-[13px] text-zinc-500">© 2026 Brick Label Studio</p>
          <nav aria-label="Footer" className="flex flex-wrap items-center gap-x-5 gap-y-2">
            <a href="/" className={FOOTER_LINK}>
              Brick Label Studio
            </a>
            <a href={HOME_URL} className={FOOTER_LINK}>
              Home
            </a>
            <a
              href={DONATE_URL}
              target="_blank"
              rel="noopener noreferrer"
              className={FOOTER_LINK}
            >
              Donate
              <span className="sr-only"> (opens in a new tab)</span>
            </a>
            <a href={`mailto:${SUPPORT_EMAIL}`} className={FOOTER_LINK}>
              Contact
            </a>
          </nav>
        </div>
      </footer>
    </div>
  );
}

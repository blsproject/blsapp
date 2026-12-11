import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";
import { SupportActions, SupportCopy } from "@/components/SupportDialogs";
import { InfoPage, A, H2, P, Lead, Bullets } from "@/components/InfoPage";
import { SUPPORT_EMAIL } from "@/lib/support";
import { currentMember } from "@/lib/account";
import { EditableImage, EditableText, PageContentProvider } from "@/components/EditableContent";

/** The long-form project story. Standalone page sharing InfoPage chrome. */

// Local copy of the supplied artwork avoids third-party hotlink failures.
const ABOUT_IMAGE = "/bls-animated-logo.gif";
const JOE_IMAGE = "/bls-joe-label-maker.png";
const BASICS_NOTE =
  "While this tool takes care of the heavy lifting, every printer feeds paper a little differently—so print a quick test sheet on plain paper first to verify your alignment before loading up your label sheets!";
const DISCLAIMER_BODY =
  'Brick Label Studio is an independent project built by a fan, for fans—it is not affiliated with, authorized, or endorsed by the LEGO Group. LEGO® and the Brick and Knob configurations are trademarks of the LEGO Group. This tool is provided free of charge and "as is," without guarantees or warranties of any kind (so please double-check your print alignment before running a full sheet!).';

export default function AboutPage({ embedded = false, admin = false }: { embedded?: boolean; admin?: boolean }) {
  // Keep the story readable even if the artwork cannot be loaded.
  const [showArt, setShowArt] = useState(true);
  const [showJoe, setShowJoe] = useState(true);
  // Standalone /about route probes the account once; embedded rendering gets `admin` from App.
  const [isAdmin, setIsAdmin] = useState(admin);
  useEffect(() => {
    if (embedded || admin) return;
    let active = true;
    currentMember().then(
      (m) => {
        if (active && m?.admin) setIsAdmin(true);
      },
      () => {
        /* guests keep defaults */
      },
    );
    return () => {
      active = false;
    };
  }, [embedded, admin]);

  return (
    <PageContentProvider page="about" admin={isAdmin}>
    <InfoPage title="About This Project — Brick Label Studio" h1="About This Project" embedded={embedded}>
      <div className={cn("grid items-center gap-8", showArt && "lg:grid-cols-[minmax(0,1fr)_318px] lg:gap-6")}>
        <p className="text-[18px] leading-[1.6] text-pretty text-zinc-700 sm:text-[20px]">
          <EditableText page="about" k="intro" fallback="Brick Label Studio is a free, independent label generator built for LEGO® builders, collectors, and sorters—making it easy to design, customize, and batch-print clean storage labels for every bin in your collection.">
            <strong className="font-bold text-zinc-900">Brick Label Studio</strong> is a free, independent label generator built for LEGO® builders, collectors, and
            sorters—making it easy to design, customize, and batch-print clean storage labels for every bin in your
            collection.
          </EditableText>
        </p>
        {showArt && (
          <figure className="w-[72.25%] max-w-[318px] justify-self-center lg:w-full lg:justify-self-end">
            <EditableImage
              page="about"
              k="art"
              src={ABOUT_IMAGE}
              alt="Animated Brick Label Studio logo"
              width={422}
              height={355}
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
            <EditableImage
              page="about"
              k="creatorPhoto"
              src={JOE_IMAGE}
              alt="Joe, the creator of Brick Label Studio"
              width={448}
              height={600}
              onError={() => setShowJoe(false)}
              wrapperClassName="float-left mb-3 mr-4 mt-1 sm:mb-4 sm:mr-6"
              className="h-auto w-24 object-contain sm:w-[170px]"
            />
          )}
          <div className="space-y-4 text-[16px] leading-[1.75] text-zinc-700 sm:text-[17px]">
            <EditableText page="about" k="creatorIntro" className="block" fallback="Hi, I’m Joe — a LEGO® builder and collector (okay, hoarder) based in the beautiful Finger Lakes region of upstate New York. I created Brick Label Studio to organize my own collection using my handy P-touch label maker. Because I also rely on Avery sheet labels of different sizes for larger overflow bins, I needed a single tool that could handle both formats, print in bulk, and output the same part across multiple label sizes for different drawer and bin setups. I wondered if fellow builders and sorters were running into the exact same headache—so I put it all online and here we are!">
              <p>
                Hi, I’m Joe — a LEGO® builder and collector (okay, hoarder) based in the beautiful Finger Lakes region
                of upstate New York. I created Brick Label Studio to organize my own collection using my handy P-touch
                label maker. Because I also rely on Avery sheet labels of different sizes for larger overflow bins, I
                needed a single tool that could handle both formats, print in bulk, and output the same part across
                multiple label sizes for different drawer and bin setups. I wondered if fellow builders and sorters were
                running into the exact same headache—so I put it all online and here we are!
              </p>
            </EditableText>
            <p className="clear-left">
              <EditableImage
                page="about"
                k="sortingPhoto"
                src="/bls-joe-sorting-bins.png"
                alt="Sorting drawers for a LEGO parts collection"
                width={600}
                height={511}
                wrapperClassName="float-right mb-3 ml-4 mt-1 sm:mb-4 sm:ml-6"
                className="h-auto w-[164.16px] object-contain sm:w-[290.7px]"
              />
              <EditableText page="about" k="sortingText" fallback="If you’re sorting and labeling a collection of your own—from a few small bins to multiple drawer setups, all the way to a BrickLink store with a warehouse full of parts—I hope you find this useful and that it saves you some time!">
                If you’re sorting and labeling a collection of your own—from a few small bins to multiple drawer
                setups, all the way to a BrickLink store with a warehouse full of parts—I hope you find this useful and
                that it saves you some time!
              </EditableText>
            </p>
            <p>
              <EditableText page="about" k="feedback" fallback={`If you have feedback, a bug report, or a feature idea, drop me a line at ${SUPPORT_EMAIL}. Thanks for stopping by and giving it a spin!`}>
                If you have feedback, a bug report, or a feature idea, drop me a line at{" "}
                <a
                  href={`mailto:${SUPPORT_EMAIL}`}
                  className="font-medium text-primary underline decoration-primary/30 underline-offset-2 transition hover:decoration-primary focus-visible:rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
                >
                  {SUPPORT_EMAIL}
                </a>
                . Thanks for stopping by and giving it a spin!
              </EditableText>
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
                <EditableText page="about" k={`basicsStep${i + 1}`} fallback={step}>
                  {step}
                </EditableText>
                {i === steps.length - 1 && (
                  <span className="mt-1.5 block text-[14px] leading-[1.6] text-zinc-500">
                    <EditableText page="about" k="basicsNote" fallback={BASICS_NOTE}>
                      {BASICS_NOTE}
                    </EditableText>
                  </span>
                )}
              </span>
            </li>
          ))}
        </ol>

        <H2>Fine-Tune Your Labels in Real Time</H2>
        <p className={P}>
          <EditableText page="about" k="tuneIntro" fallback="Want to dial in the details? Tweak colors, layouts, and settings with a live preview before you print. (I went a little overboard on the options—and I’m still adding more.)">
            Want to dial in the details? Tweak colors, layouts, and settings with a live preview before you print. (I
            went a little overboard on the options—and I’m still adding more.)
          </EditableText>
        </p>
        <Bullets
          className="pl-5"
          items={[
            <EditableText key="t1" page="about" k="tuneBullet1" fallback="Change text and background colors">Change text and background colors</EditableText>,
            <EditableText key="t2" page="about" k="tuneBullet2" fallback="Toggle plural part names">Toggle plural part names</EditableText>,
            <EditableText key="t3" page="about" k="tuneBullet3" fallback="Adjust text size and flip placement">Adjust text size and flip placement</EditableText>,
            <EditableText key="t4" page="about" k="tuneBullet4" fallback="Add borders with multiple style and thickness options">Add borders with multiple style and thickness options</EditableText>,
            <EditableText key="t5" page="about" k="tuneBullet5" fallback="Rewrite any label text completely">Rewrite any label text completely</EditableText>,
            <EditableText key="t6" page="about" k="tuneBullet6" fallback="Add BrickLink QR codes to scan and restock low bins in seconds">
              Add{" "}
              <A href="https://www.bricklink.com/" external>
                BrickLink
              </A>{" "}
              QR codes to scan and restock low bins in seconds
            </EditableText>,
          ]}
        />
        <p className={cn(P, "indent-[18px]")}>
          <EditableText page="about" k="tuneOutro" fallback="...just to name a few! It’s borderline ridiculous how much you can customize here—so jump in and play around with it.">
            <em>...just to name a few!</em> It’s borderline ridiculous how much you can customize here—so jump in and play around with it.
          </EditableText>
        </p>

        <H2>Sign Up for a Free Account</H2>
        <p className={P}>
          <EditableText page="about" k="signupIntro" fallback="Want a little more out of this service? I added a free (for the time being) basic membership you can sign up for with an email and a password that unlocks:">
            Want a little more out of this service? I added a free (for the time being) basic membership you can sign up for with an email and a
            password that unlocks:
          </EditableText>
        </p>
        <Bullets
          className="pl-5"
          items={[
            <EditableText key="b1" page="about" k="memberBenefit1" fallback="Saved Label Lists: Save your projects and come back to them anytime.">
              <Lead>Saved Label Lists:</Lead> Save your projects and come back to them anytime.
            </EditableText>,
            <EditableText key="b2" page="about" k="memberBenefit2" fallback="Extended LDraw Graphics: Tap into a much larger library of part graphics (fair warning: this feature is still experimental, so a few renders can be a little janky).">
              <Lead>Extended LDraw Graphics:</Lead> Tap into a much larger library of part graphics (fair warning:
              this feature is still experimental, so a few renders can be a little janky).
            </EditableText>,
            <EditableText key="b3" page="about" k="memberBenefit3" boldPrefix="Your Own Artwork:" fallback="Your Own Artwork: Upload an image or SVG vector to create a custom label or fill in a label with a missing image.">
              <strong className="font-bold text-zinc-900">Your Own Artwork:</strong> Upload an image or SVG vector to create a custom label or fill in a label with a missing image.
            </EditableText>,
            <EditableText key="b4" page="about" k="memberBenefit4" fallback="Favorite Parts: Create a list of your favorites. Send them all to print at once.">
              <Lead>Favorite Parts:</Lead> Create a list of your favorites. Send them all to print at once.
            </EditableText>,
          ]}
        />

        <section aria-labelledby="looking-ahead" className="mt-12 flow-root sm:mt-14 sm:grid sm:grid-cols-[1fr_180px] sm:items-center sm:gap-8">
        <span className="block sm:col-start-2 sm:row-start-1 sm:float-none sm:m-0 sm:w-full sm:max-w-[180px] sm:justify-self-center">
          <EditableImage
            page="about"
            k="supportArt"
            src="/bls-donate-joe-transparent.png"
            alt="Illustration supporting the Studio Tip Jar"
            width={448}
            height={600}
            wrapperClassName="block"
            className="float-right mb-2 ml-4 mt-1 h-auto w-24 object-contain sm:float-none sm:m-0 sm:w-full"
          />
        </span>
        <div className="sm:col-start-1 sm:row-start-1">
        <h2 id="looking-ahead" className="text-[20px] font-semibold tracking-tight text-zinc-900 sm:text-[23px]">Help Support Brick Label Studio</h2>
        <SupportCopy paragraphClassName={P} editable />

        <SupportActions className="mt-6" />
        </div>
        </section>

        <H2>Kudos &amp; Acknowledgements</H2>
        <ul className="mt-4 space-y-4">
          <li className="text-[16px] leading-[1.65] text-zinc-700 sm:text-[17px]">
            <EditableText page="about" k="kudosLego" fallback="The LEGO Group: None of us would be here without them.">
              <Lead>
                <A href="https://www.lego.com/" external>
                  The LEGO Group
                </A>
                :
              </Lead>{" "}
              None of us would be here without them.
            </EditableText>
          </li>
          <li className="text-[16px] leading-[1.65] text-zinc-700 sm:text-[17px]">
            <EditableText page="about" k="kudosBrickArchitect" fallback="Brick Architect: Tom Alphin’s LEGO Parts Guide and the Legacy Edition label project were a huge inspiration! If a label here is missing or looks a little janky, you’ll probably find a great one over there—and be sure to check out the legendary LEGO Storage Guide too, a must-read packed with ideas whether you’re starting a sorting project from scratch or leveling up your current setup.">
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
            </EditableText>
          </li>
          <li className="text-[16px] leading-[1.65] text-zinc-700 sm:text-[17px]">
            <EditableText page="about" k="kudosRebrickable" fallback="Rebrickable LEGO Catalog Database: All of the part names, numbers, and categories came from their database, which saved me a ton of time.">
              <Lead>
                <A href="https://rebrickable.com/downloads/" external>
                  Rebrickable LEGO Catalog Database
                </A>
                :
              </Lead>{" "}
              All of the part names, numbers, and categories came from their database, which saved me a ton of time.
            </EditableText>
          </li>
          <li className="text-[16px] leading-[1.65] text-zinc-700 sm:text-[17px]">
            <EditableText page="about" k="kudosLdraw" fallback="LDraw.org Official Parts Library: Thousands of part drawings that also saved me a ton of time. As mentioned, some of the artwork can look a little janky—if you run into one, try switching the artwork style under Customize from Line Art to Shaded or Color to see if it improves clarity on your prints. This is a work in progress.">
              <Lead>
                <A href="https://www.ldraw.org/" external>
                  LDraw.org Official Parts Library
                </A>
                :
              </Lead>{" "}
              Thousands of part drawings that also saved me a ton of time. As mentioned, some of the artwork can look a
              little janky—if you run into one, try switching the artwork style under Customize from Line Art to Shaded
              or Color to see if it improves clarity on your prints. This is a work in progress.
            </EditableText>
          </li>
        </ul>

        <aside className="mt-12 rounded-2xl bg-zinc-50 p-5 text-[14px] leading-[1.7] text-zinc-600 ring-1 ring-zinc-200 sm:p-6">
          <strong className="font-semibold text-zinc-900">Disclaimer:</strong>{" "}
          <EditableText page="about" k="disclaimer" fallback={DISCLAIMER_BODY}>
            {DISCLAIMER_BODY}
          </EditableText>
        </aside>
      </article>
    </InfoPage>
    </PageContentProvider>
  );
}

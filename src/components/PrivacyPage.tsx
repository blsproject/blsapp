import { InfoPage, A, InfoH2, Lead, P } from "@/components/InfoPage";
import { SUPPORT_EMAIL } from "@/lib/support";

/** Privacy Policy standalone page sharing InfoPage chrome. */

export default function PrivacyPage() {
  return (
    <InfoPage title="Privacy Policy — Brick Label Studio" h1="Privacy Policy">
      <InfoH2 id="the-short-version">The Short Version</InfoH2>
      <p className={P}>
        Brick Label Studio is built to help you organize your bricks, not collect your data. We don’t sell your
        information, run invasive ad trackers, or hoard your files.
      </p>

      <InfoH2 id="label-designs-uploaded-artwork">Label Designs &amp; Uploaded Artwork</InfoH2>
      <p className={P}>
        <Lead>Local Processing:</Lead> Any labels you design, catalog searches you make, and custom artwork you upload
        are processed locally in your browser or temporarily on our server to generate your download and are not
        stored on our servers or shared with third parties.
      </p>
      <p className={P}>
        <Lead>Saved Preferences:</Lead> Your app settings (such as label dimensions, font choices, or layout
        preferences) may be saved locally in your browser’s storage (localStorage) purely so you don’t have to
        reconfigure them every time you visit. You can clear this anytime through your browser settings.
      </p>

      <InfoH2 id="donations-supporter-wall">Donations &amp; Supporter Wall</InfoH2>
      <p className={P}>
        <Lead>Payment Processing:</Lead> If you choose to support Brick Label Studio with a tip or donation, your
        payment is handled securely by Stripe / Buy Me a Coffee. We never see or store your credit card or banking
        details.
      </p>
      <p className={P}>
        <Lead>Supporter Wall Recognition:</Lead> If you opt in to be listed on our Supporter Wall, we will display
        only the name or handle you provide. If you’d ever like your name updated or removed from the wall, just
        reach out and we’ll take care of it right away.
      </p>

      <InfoH2 id="basic-website-analytics-hosting">Basic Website Analytics &amp; Hosting</InfoH2>
      <p className={P}>
        <Lead>Minimal Metrics:</Lead> Our hosting providers may collect basic, anonymized technical data—such as
        general region, browser type, and page views—to help keep the site fast, spot broken features, and see which
        tools are most useful.
      </p>
      <p className={P}>
        <Lead>Cookies:</Lead> Brick Label Studio does not use third-party advertising cookies.
      </p>

      <InfoH2 id="third-party-data-links">Third-Party Data &amp; Links</InfoH2>
      <p className={P}>
        Part numbers, names, and vector geometry are powered by catalog data from{" "}
        <A href="https://rebrickable.com/downloads/" external>
          Rebrickable
        </A>{" "}
        and{" "}
        <A href="https://www.ldraw.org/" external>
          LDraw
        </A>
        .
      </p>
      <p className={P}>
        Our site contains links to external platforms (like our donation page or community links). Once you leave
        Brick Label Studio, those sites’ own privacy policies apply.
      </p>

      <InfoH2 id="contact">Contact</InfoH2>
      <p className={P}>
        Have a question about your data, or want to change how you’re listed on the Supporter Wall? Email us anytime
        at <A href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</A>.
      </p>
    </InfoPage>
  );
}

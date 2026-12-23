"use client";

import { useEffect, useState } from "react";
import { InfoPage, A, InfoH2, Lead, P } from "@/components/InfoPage";
import { SUPPORT_EMAIL } from "@/lib/support";
import { currentMember } from "@/lib/account";
import { contentApiIsExternal } from "@/lib/pageContent";
import { EditableText, PageContentProvider } from "@/components/EditableContent";

/** Privacy Policy standalone page sharing InfoPage chrome. */

const PRIVACY_COPY = {
  shortVersionHeading: "The Short Version",
  shortVersionP1: "Brick Label Studio is built to help you organize your bricks, not collect your data. We don’t sell your information, run invasive ad trackers, or hoard your files.",
  artworkHeading: "Label Designs & Uploaded Artwork",
  artworkLocalProcessing: "Local Processing: Any labels you design, catalog searches you make, and custom artwork you upload are processed locally in your browser or temporarily on our server to generate your download and are not stored on our servers or shared with third parties.",
  artworkSavedPreferences: "Saved Preferences: Your app settings (such as label dimensions, font choices, or layout preferences) may be saved locally in your browser’s storage (localStorage) purely so you don’t have to reconfigure them every time you visit. You can clear this anytime through your browser settings.",
  donationsHeading: "Donations & Supporter Wall",
  donationsPayment: "Payment Processing: If you choose to support Brick Label Studio with a tip or donation, your payment is handled securely by Stripe / Buy Me a Coffee. We never see or store your credit card or banking details.",
  donationsWall: "Supporter Wall Recognition: If you opt in to be listed on our Supporter Wall, we will display only the name or handle you provide. If you’d ever like your name updated or removed from the wall, just reach out and we’ll take care of it right away.",
  analyticsHeading: "Basic Website Analytics & Hosting",
  analyticsMetrics: "Minimal Metrics: Our hosting providers may collect basic, anonymized technical data—such as general region, browser type, and page views—to help keep the site fast, spot broken features, and see which tools are most useful.",
  analyticsCookies: "Cookies: Brick Label Studio does not use third-party advertising cookies.",
  thirdPartyHeading: "Third-Party Data & Links",
  thirdPartySources: "Part numbers, names, and vector geometry are powered by catalog data from Rebrickable and LDraw.",
  thirdPartyLinks: "Our site contains links to external platforms (like our donation page or community links). Once you leave Brick Label Studio, those sites’ own privacy policies apply.",
  contactHeading: "Contact",
  contactP1: `Have a question about your data, or want to change how you’re listed on the Supporter Wall? Email us anytime at ${SUPPORT_EMAIL}.`,
} as const;

export default function PrivacyPage({ embedded = false, admin }: { embedded?: boolean; admin?: boolean } = {}) {
  const [isAdmin, setIsAdmin] = useState(admin ?? false);
  useEffect(() => {
    if (admin !== undefined || contentApiIsExternal()) return;
    let active = true;
    currentMember().then((member) => {
      if (active && member?.admin) setIsAdmin(true);
    }).catch(() => {});
    return () => { active = false; };
  }, [admin, embedded]);

  return (
    <PageContentProvider page="privacy" admin={isAdmin}>
    <InfoPage title="Privacy Policy — Brick Label Studio" h1="Privacy Policy" embedded={embedded}>
      <InfoH2 id="the-short-version"><EditableText page="privacy" k="shortVersionHeading" fallback={PRIVACY_COPY.shortVersionHeading}>{PRIVACY_COPY.shortVersionHeading}</EditableText></InfoH2>
      <p className={P}><EditableText page="privacy" k="shortVersionP1" fallback={PRIVACY_COPY.shortVersionP1}>{PRIVACY_COPY.shortVersionP1}</EditableText></p>

      <InfoH2 id="label-designs-uploaded-artwork"><EditableText page="privacy" k="artworkHeading" fallback={PRIVACY_COPY.artworkHeading}>{PRIVACY_COPY.artworkHeading}</EditableText></InfoH2>
      <p className={P}><EditableText page="privacy" k="artworkLocalProcessing" boldPrefix="Local Processing:" fallback={PRIVACY_COPY.artworkLocalProcessing}><><Lead>Local Processing:</Lead> Any labels you design, catalog searches you make, and custom artwork you upload are processed locally in your browser or temporarily on our server to generate your download and are not stored on our servers or shared with third parties.</></EditableText></p>
      <p className={P}><EditableText page="privacy" k="artworkSavedPreferences" boldPrefix="Saved Preferences:" fallback={PRIVACY_COPY.artworkSavedPreferences}><><Lead>Saved Preferences:</Lead> Your app settings (such as label dimensions, font choices, or layout preferences) may be saved locally in your browser’s storage (localStorage) purely so you don’t have to reconfigure them every time you visit. You can clear this anytime through your browser settings.</></EditableText></p>

      <InfoH2 id="donations-supporter-wall"><EditableText page="privacy" k="donationsHeading" fallback={PRIVACY_COPY.donationsHeading}>{PRIVACY_COPY.donationsHeading}</EditableText></InfoH2>
      <p className={P}><EditableText page="privacy" k="donationsPayment" boldPrefix="Payment Processing:" fallback={PRIVACY_COPY.donationsPayment}><><Lead>Payment Processing:</Lead> If you choose to support Brick Label Studio with a tip or donation, your payment is handled securely by Stripe / Buy Me a Coffee. We never see or store your credit card or banking details.</></EditableText></p>
      <p className={P}><EditableText page="privacy" k="donationsWall" boldPrefix="Supporter Wall Recognition:" fallback={PRIVACY_COPY.donationsWall}><><Lead>Supporter Wall Recognition:</Lead> If you opt in to be listed on our Supporter Wall, we will display only the name or handle you provide. If you’d ever like your name updated or removed from the wall, just reach out and we’ll take care of it right away.</></EditableText></p>

      <InfoH2 id="basic-website-analytics-hosting"><EditableText page="privacy" k="analyticsHeading" fallback={PRIVACY_COPY.analyticsHeading}>{PRIVACY_COPY.analyticsHeading}</EditableText></InfoH2>
      <p className={P}><EditableText page="privacy" k="analyticsMetrics" boldPrefix="Minimal Metrics:" fallback={PRIVACY_COPY.analyticsMetrics}><><Lead>Minimal Metrics:</Lead> Our hosting providers may collect basic, anonymized technical data—such as general region, browser type, and page views—to help keep the site fast, spot broken features, and see which tools are most useful.</></EditableText></p>
      <p className={P}><EditableText page="privacy" k="analyticsCookies" boldPrefix="Cookies:" fallback={PRIVACY_COPY.analyticsCookies}><><Lead>Cookies:</Lead> Brick Label Studio does not use third-party advertising cookies.</></EditableText></p>

      <InfoH2 id="third-party-data-links"><EditableText page="privacy" k="thirdPartyHeading" fallback={PRIVACY_COPY.thirdPartyHeading}>{PRIVACY_COPY.thirdPartyHeading}</EditableText></InfoH2>
      <p className={P}><EditableText page="privacy" k="thirdPartySources" fallback={PRIVACY_COPY.thirdPartySources}><>Part numbers, names, and vector geometry are powered by catalog data from <A href="https://rebrickable.com/downloads/" external>Rebrickable</A> and <A href="https://www.ldraw.org/" external>LDraw</A>.</></EditableText></p>
      <p className={P}><EditableText page="privacy" k="thirdPartyLinks" fallback={PRIVACY_COPY.thirdPartyLinks}>{PRIVACY_COPY.thirdPartyLinks}</EditableText></p>

      <InfoH2 id="contact"><EditableText page="privacy" k="contactHeading" fallback={PRIVACY_COPY.contactHeading}>{PRIVACY_COPY.contactHeading}</EditableText></InfoH2>
      <p className={P}><EditableText page="privacy" k="contactP1" fallback={PRIVACY_COPY.contactP1}><>Have a question about your data, or want to change how you’re listed on the Supporter Wall? Email us anytime at <A href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</A>.</></EditableText></p>
    </InfoPage>
    </PageContentProvider>
  );
}

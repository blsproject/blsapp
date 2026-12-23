import { useEffect, useState } from "react";
import { Printer, Tag, Boxes, FileText, Store, Package, Layers, Scissors, type LucideIcon } from "lucide-react";
import { InfoPage, A, InfoH2, P } from "@/components/InfoPage";
import { SUPPORT_EMAIL } from "@/lib/support";
import { currentMember } from "@/lib/account";
import { contentApiIsExternal } from "@/lib/pageContent";
import { EditableText, PageContentProvider } from "@/components/EditableContent";

/** Amazon Associates tag. Every outbound product link carries it. */
const AMAZON_AFFILIATE_TAG = "bricklabelstu-20";

/**
 * Search-based links until product ASINs are confirmed. Search URLs stay valid
 * when a listing changes, and the affiliate tag is applied to every link.
 */
function amazonLink(query: string): string {
  const params = new URLSearchParams({ k: query, tag: AMAZON_AFFILIATE_TAG });
  return `https://www.amazon.com/s?${params.toString()}`;
}

interface ShopItem {
  id: string;
  name: string;
  blurb: string;
  query: string;
  icon: LucideIcon;
  image?: string;
  imageAlt?: string;
  contentKey: string;
}

const SHOP_COPY = {
  intro: "Optional tools and supplies to help label, sort, store, and organize your LEGO® collection.",
  categoryLabelingTitle: "Labeling supplies",
  categoryLabelingDescription: "Mark drawers and containers with printed or replaceable labels.",
  categoryStorageTitle: "Storage & sorting",
  categoryStorageDescription: "Keep parts separated, visible, and easy to reach.",
  categoryPrintingTitle: "Printing & paper",
  categoryPrintingDescription: "Paper options for custom labels, dividers, and sorting cards.",
  affiliateTitle: "Affiliate Disclosure",
  affiliateDisclosure: "Brick Label Studio is a participant in the Amazon Services LLC Associates Program. When you buy through these links, we may earn a small commission at no extra cost to you. This supports the free app.",
  questions: "Questions about these recommendations? Email us at",
  productCta: "Browse Products",
} as const;

const SHOP_ITEMS: ShopItem[] = [
  {
    id: "arko-mills-bins",
    contentKey: "ArkoMills",
    name: "Small Parts Storage Bins & Drawers",
    blurb: "Stackable bins and drawer cabinets keep loose parts sorted, visible, and close at hand.",
    query: "small parts storage bins stackable drawer organizer",
    icon: Boxes,
    image: "https://flxbricks.com/wp-content/uploads/2026/12/arko-mills.webp",
    imageAlt: "Arko Mills parts storage bins",
  },
  {
    id: "brother-p-touch",
    contentKey: "BrotherPtouch",
    name: "Brother P-touch Label Makers",
    blurb: "Handheld label makers for shelves, drawers, and bin fronts.",
    query: "Brother P-touch label maker",
    icon: Printer,
    image: "https://flxbricks.com/wp-content/uploads/2026/12/brother-printer.jpg",
    imageAlt: "Brother P-touch handheld label maker",
  },
  {
    id: "reclosable-poly-bags",
    contentKey: "PolyBags",
    name: "Reclosable Poly Bags",
    blurb: "Keep small part groups together and easy to identify inside drawers or storage bins.",
    query: "reclosable clear poly bags assorted sizes",
    icon: Package,
  },
  {
    id: "adhesive-label-sleeves",
    contentKey: "LabelSleeves",
    name: "Slide-In Adhesive Label Sleeves",
    blurb: "Clear adhesive pockets hold replaceable paper labels on drawers, bins, and cases.",
    query: "clear adhesive label holder sleeves slide in",
    icon: Tag,
  },
  {
    id: "cardstock",
    contentKey: "Cardstock",
    name: "Printable Cardstock",
    blurb: "Sturdier paper for printed labels, dividers, and custom sorting cards.",
    query: "white cardstock printer paper inkjet laser",
    icon: FileText,
  },
  {
    id: "stackable-sorting-sifters",
    contentKey: "SortingTrays",
    name: "Stackable Sorting Trays & Sifters",
    blurb: "Separate mixed small parts into manageable groups while sorting or cleaning up.",
    query: "stackable sorting trays small parts sifter",
    icon: Layers,
  },
  {
    id: "drawer-organizers",
    contentKey: "DrawerOrganizers",
    name: "Drawer Dividers & Organizer Trays",
    blurb: "Create flexible compartments for parts that need their own space within a larger drawer.",
    query: "small parts drawer organizer tray adjustable dividers",
    icon: Boxes,
  },
  {
    id: "parts-picking-tools",
    contentKey: "PickingTools",
    name: "Parts-Picking Tools",
    blurb: "Tweezers and scoop tools make it easier to retrieve tiny pieces from deep bins.",
    query: "precision tweezers small parts scoop tool",
    icon: Scissors,
  },
  {
    id: "brother-label-tape",
    contentKey: "TzeTape",
    name: "Brother TZe Label Tape",
    blurb: "Laminated 12 mm tape in black on white for crisp, durable labels.",
    query: "Brother TZe 12mm label tape",
    icon: Tag,
    image: "https://flxbricks.com/wp-content/uploads/2026/12/brother-tape-ss.webp",
    imageAlt: "Brother TZe label tape cartridges",
  },
  {
    id: "avery-printer-sheets",
    contentKey: "AverySheets",
    name: "Avery Printer Label Sheets",
    blurb: "Blank sheets for inkjet and laser printers, cut to match your layout.",
    query: "Avery printer label sheets",
    icon: FileText,
    image: "https://flxbricks.com/wp-content/uploads/2026/12/avery-labels.jpg",
    imageAlt: "Avery printable label sheets",
  },
];

interface ShopCategory {
  id: string;
  contentKey: "Labeling" | "Storage" | "Printing";
  title: string;
  description: string;
  items: ShopItem[];
}

const SHOP_CATEGORIES: ShopCategory[] = [
  {
    id: "labeling-supplies",
    contentKey: "Labeling",
    title: "Labeling supplies",
    description: "Mark drawers and containers with printed or replaceable labels.",
    items: [
      SHOP_ITEMS[1],
      SHOP_ITEMS[3],
      SHOP_ITEMS[8],
      SHOP_ITEMS[9],
    ],
  },
  {
    id: "storage-and-sorting",
    contentKey: "Storage",
    title: "Storage & sorting",
    description: "Keep parts separated, visible, and easy to reach.",
    items: [
      SHOP_ITEMS[0],
      SHOP_ITEMS[2],
      SHOP_ITEMS[5],
      SHOP_ITEMS[6],
      SHOP_ITEMS[7],
    ],
  },
  {
    id: "printing-and-paper",
    contentKey: "Printing",
    title: "Printing & paper",
    description: "Paper options for custom labels, dividers, and sorting cards.",
    items: [SHOP_ITEMS[4]],
  },
];

function ProductCard({ item }: { item: ShopItem }) {
  const Icon = item.icon;
  return (
    <li className="flex flex-col overflow-hidden rounded-2xl border border-zinc-200 bg-white">
      {item.image ? (
        <a href={amazonLink(item.query)} target="_blank" rel="noopener noreferrer sponsored" aria-label={`View ${item.name} on Amazon`} className="block focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/60">
          <img src={item.image} alt={item.imageAlt ?? item.name} className="aspect-[4/3] w-full object-contain bg-white p-4 transition-opacity hover:opacity-90" loading="lazy" />
        </a>
      ) : (
        <div aria-hidden className="flex aspect-[4/3] items-center justify-center bg-zinc-100 text-zinc-400">
          <Icon className="h-10 w-10" strokeWidth={1.5} />
        </div>
      )}
      <div className="flex flex-1 flex-col p-5">
        <h3 className="text-[16px] font-semibold tracking-tight text-zinc-900"><EditableText page="shop" k={`item${item.contentKey}Name`} fallback={item.name}>{item.name}</EditableText></h3>
        <p className="mt-2 flex-1 text-[14px] leading-relaxed text-zinc-600"><EditableText page="shop" k={`item${item.contentKey}Blurb`} fallback={item.blurb}>{item.blurb}</EditableText></p>
        <a
          href={amazonLink(item.query)}
          target="_blank"
          rel="noopener noreferrer sponsored"
          className="mt-4 inline-flex h-10 items-center justify-center rounded-xl bg-primary text-[14px] font-semibold text-white transition hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 focus-visible:ring-offset-2"
        >
          <Store className="mr-2 h-4 w-4" aria-hidden="true" />
          <EditableText page="shop" k="productCta" fallback={SHOP_COPY.productCta}>{SHOP_COPY.productCta}</EditableText>
          <span className="sr-only"> (opens in a new tab)</span>
        </a>
      </div>
    </li>
  );
}

export default function ShopPage({ embedded = false, admin }: { embedded?: boolean; admin?: boolean }) {
  const [isAdmin, setIsAdmin] = useState(admin ?? false);
  useEffect(() => {
    if (admin !== undefined || contentApiIsExternal()) return;
    let active = true;
    currentMember().then((member) => {
      if (active && member?.admin) setIsAdmin(true);
    }).catch(() => {});
    return () => { active = false; };
  }, [admin]);

  return (
    <PageContentProvider page="shop" admin={isAdmin}>
    <InfoPage title="Supplies — Brick Label Studio" h1="Supplies" embedded={embedded}>
      <h3 className="text-[20px] font-semibold leading-snug text-primary">
        <EditableText page="shop" k="intro" fallback={SHOP_COPY.intro}>{SHOP_COPY.intro}</EditableText>
      </h3>

      {SHOP_CATEGORIES.map((category) => (
        <section key={category.id} aria-labelledby={`${category.id}-title`} className="mt-8 first:mt-5">
          <InfoH2 id={`${category.id}-title`}><EditableText page="shop" k={`category${category.contentKey}Title`} fallback={category.title}>{category.title}</EditableText></InfoH2>
          <p className="mt-2 text-[14px] leading-relaxed text-zinc-600"><EditableText page="shop" k={`category${category.contentKey}Description`} fallback={category.description}>{category.description}</EditableText></p>
          <ul className="mt-5 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {category.items.map((item) => (
              <ProductCard key={item.id} item={item} />
            ))}
          </ul>
        </section>
      ))}

      <InfoH2 id="affiliate-disclosure"><EditableText page="shop" k="affiliateTitle" fallback={SHOP_COPY.affiliateTitle}>{SHOP_COPY.affiliateTitle}</EditableText></InfoH2>
      <p className="mt-4 text-[14px] leading-relaxed text-zinc-600">
        <EditableText page="shop" k="affiliateDisclosure" fallback={SHOP_COPY.affiliateDisclosure}>
          Brick Label Studio is a participant in the Amazon Services LLC Associates Program. When you buy through these links, we may earn a small commission at no extra cost to you. This supports the free app.
        </EditableText>
      </p>
      <p className={P}>
        <EditableText page="shop" k="questions" fallback={SHOP_COPY.questions}>{SHOP_COPY.questions}</EditableText>{" "}<A href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</A>.
      </p>
    </InfoPage>
    </PageContentProvider>
  );
}

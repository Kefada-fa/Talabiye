import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { t } from "@/lib/i18n";
import { getDashboardContext } from "@/lib/backoffice/context";
import { getShopSettings } from "@/lib/backoffice/settings";
import { getDesignData } from "@/lib/backoffice/design";
import { getRestaurantData, getRestaurantSettings, requestNow } from "@/lib/restaurant/data";
import { can } from "@/lib/backoffice/rights";
import { FindHighlighter, SettingsSearch } from "@/components/backoffice/settings/settings-search";
import { getDeliveryPartners } from "@/lib/orders/delivery";
import { getLoyaltyData } from "@/lib/loyalty/data";
import { findSettingsSection, SETTINGS_BASE } from "@/lib/settings/sections";
import { PageTitle } from "@/components/backoffice/ui";
import { SettingsSectionView } from "@/components/backoffice/settings/settings-page";

const s = t.backoffice.settings;

export async function generateMetadata({ params }: PageProps<"/dashboard/settings/[section]">): Promise<Metadata> {
  const section = findSettingsSection((await params).section);
  return { title: section ? `${section.label} · ${s.title}` : s.title };
}

/** One settings section, e.g. /dashboard/settings/delivery. */
export default function SettingsSectionPage({ params }: PageProps<"/dashboard/settings/[section]">) {
  return (
    <div className="flex flex-col">
      {/* Phone: back to the list of sections */}
      <Link href={SETTINGS_BASE} className="mb-2 inline-flex min-h-11 w-fit items-center font-semibold text-bo-accent md:hidden">
        ← {s.title}
      </Link>
      <Suspense fallback={<p className="py-10 text-center text-bo-muted">{t.common.loading}</p>}>
        <SectionLoader params={params} />
      </Suspense>
    </div>
  );
}

async function SectionLoader({ params }: { params: PageProps<"/dashboard/settings/[section]">["params"] }) {
  const section = findSettingsSection((await params).section);
  if (!section) notFound();

  const ctx = await getDashboardContext();
  if (!ctx.current) return null; // the layout shows "No shop yet"
  // Read with the user's own session: members can read, only owners can save.
  const isRestaurant = section.slug === "restaurant" || section.slug === "add-ons" || section.slug === "meal-deals";
  const [settings, design, restaurant, partners, loyalty, rest] = await Promise.all([
    getShopSettings(ctx.current.id),
    // Theme + Page sections also need the items, approved reviews, colour dots.
    section.slug === "theme" || section.slug === "page-sections" || section.slug === "filters" || section.slug === "link-bio" ? getDesignData(ctx.current.id) : undefined,
    isRestaurant ? getRestaurantData(ctx.current.id, ctx.current.role === "owner") : undefined,
    section.slug === "delivery" ? getDeliveryPartners(ctx.current.id) : undefined,
    section.slug === "loyalty" ? getLoyaltyData(ctx.current.id, ctx.current.role === "owner", { name: ctx.current.name, slug: ctx.current.slug }) : undefined,
    getRestaurantSettings(ctx.current.id),
  ]);
  if (!settings) return null;

  return (
    <>
      <PageTitle title={s.title} subtitle={s.subtitle} />
      {can(ctx.current.role, "settings_search") && <SettingsSearch role={ctx.current.role} restaurantOn={rest.settings.restaurantOn} />}
      {/* ?find=<place> from the search: open its tab, scroll, highlight (Step 14.5) */}
      <FindHighlighter />
      <SettingsSectionView
        // Another shop chosen in the switcher → start fresh.
        key={`${settings.shopId}:${section.slug}`}
        section={section.slug}
        settings={settings}
        readOnly={ctx.current.role !== "owner"}
        email={ctx.user.email}
        design={design}
        restaurant={restaurant}
        partners={partners}
        loyalty={loyalty}
        now={requestNow()}
      />
    </>
  );
}

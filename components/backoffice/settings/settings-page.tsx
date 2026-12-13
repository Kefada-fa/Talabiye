"use client";

import { t } from "@/lib/i18n";
import { TaxesSection } from "./taxes-section";
import type { SettingsSectionSlug } from "@/lib/settings/sections";
import type { ShopSettings } from "@/lib/settings/types";
import type { DesignData } from "@/lib/backoffice/design";
import { ThemeSection } from "./theme-section";
import { PageSectionsEditor } from "./page-sections";
import { FiltersSection } from "./filters-section";
import { AccountSection } from "./account-section";
import { Note, SettingsProvider } from "./kit";
import { CatalogListsSection, PresetsSection } from "./list-sections";
import { InvoicesSection, NotificationsSection, PaymentsSection, TemplatesSection } from "./order-sections";
import { CheckoutOptionsSection, ShopInfoSection } from "./info-sections";
import { ProfileSection } from "./profile-section";
import { LinkBioSection } from "./link-bio-section";
import type { RestaurantData } from "@/lib/restaurant/data";
import { QuickControls } from "@/components/backoffice/restaurant/quick-controls";
import { RestaurantSettingsForm } from "@/components/backoffice/restaurant/restaurant-settings";
import { AddonGroupsManager } from "@/components/backoffice/restaurant/addon-groups";
import { DealsList } from "@/components/backoffice/restaurant/deals-list";
import { TablesEditor } from "@/components/backoffice/tables/tables-editor";
import { DeliveryPage } from "./delivery-page";
import { LoyaltyPage } from "./loyalty-page";
import type { LoyaltyData } from "@/lib/loyalty/data";
import type { Partners } from "@/lib/orders/delivery";
import {
  LinkPreviewSection,
  OrderingSection,
  PolicySection,
  ProductPageSection,
  ReviewsSection,
} from "./shop-sections";

const s = t.backoffice.settings;

/** Link in bio (custom buttons can open an item). */
function LinkBioPage({ settings, design }: { settings: ShopSettings; design?: DesignData }) {
  return <LinkBioSection settings={settings} products={(design?.products ?? []).map((p) => ({ id: p.id, name: p.name }))} />;
}

type RestaurantSlug = "restaurant" | "add-ons" | "meal-deals";

const VIEWS: Record<Exclude<SettingsSectionSlug, "account" | "delivery" | "loyalty" | RestaurantSlug>, React.ComponentType<{ settings: ShopSettings; design?: DesignData }>> = {
  theme: ThemeSection,
  "page-sections": PageSectionsEditor,
  filters: FiltersSection,
  profile: ProfileSection,
  "link-preview": LinkPreviewSection,
  ordering: OrderingSection,
  "product-page": ProductPageSection,
  "checkout-options": CheckoutOptionsSection,
  taxes: TaxesSection,
  "shop-info": ShopInfoSection,
  "link-bio": LinkBioPage,
  policy: PolicySection,
  reviews: ReviewsSection,
  deposits: PaymentsSection,
  whatsapp: TemplatesSection,
  notifications: NotificationsSection,
  invoices: InvoicesSection,
  lists: CatalogListsSection,
  "option-types": PresetsSection,
};

/** ONE settings section (its own page). */
export function SettingsSectionView({
  section,
  settings,
  readOnly,
  email,
  design,
  restaurant,
  partners,
  loyalty,
  now = 0,
}: {
  section: SettingsSectionSlug;
  settings: ShopSettings;
  readOnly: boolean;
  email: string | null;
  design?: DesignData;
  /** Settings → Restaurant / Add-on groups / Meal deals. */
  restaurant?: RestaurantData;
  /** Settings → Delivery: companies + drivers (Step 11 B1). */
  partners?: Partners;
  /** Settings → Loyalty (Step 10b++). */
  loyalty?: LoyaltyData;
  now?: number;
}) {
  if (section === "account") return <AccountSection email={email} />;
  if (section === "delivery") {
    return (
      <SettingsProvider readOnly={readOnly}>
        <div className="flex flex-col gap-4">
          {readOnly && <Note tone="warning">{s.readOnly}</Note>}
          <DeliveryPage settings={settings} partners={partners ?? { companies: [], drivers: [] }} />
        </div>
      </SettingsProvider>
    );
  }
  if (section === "loyalty") {
    if (!loyalty) return null;
    return (
      <SettingsProvider readOnly={readOnly}>
        <LoyaltyPage data={loyalty} isOwner={!readOnly} />
      </SettingsProvider>
    );
  }
  if (section === "restaurant" || section === "add-ons" || section === "meal-deals") {
    if (!restaurant) return null;
    return (
      <SettingsProvider readOnly={readOnly}>
        <div className="flex flex-col gap-4">
          {section === "restaurant" && (
            <QuickControls
              isOwner={!readOnly}
              now={now}
              initial={{ ...restaurant.settings, acceptingOrders: restaurant.shop.acceptingOrders, pausedAt: restaurant.shop.pausedAt }}
            />
          )}
          {readOnly && section === "restaurant" && <Note tone="warning">{s.readOnly}</Note>}
          {section === "restaurant" && <RestaurantSettingsForm data={restaurant} />}
          {section === "restaurant" && restaurant.settings.restaurantOn && restaurant.settings.dineInOn && (
            <TablesEditor initial={restaurant.tables} isOwner={!readOnly} />
          )}
          {section === "add-ons" && <AddonGroupsManager groups={restaurant.groups} isOwner={!readOnly} featureOn={restaurant.settings.addonsOn} now={now} />}
          {section === "meal-deals" && <DealsList data={restaurant} now={now} />}
        </div>
      </SettingsProvider>
    );
  }
  const View = VIEWS[section];
  return (
    <SettingsProvider readOnly={readOnly}>
      <div className="flex flex-col gap-4">
        {readOnly && <Note tone="warning">{s.readOnly}</Note>}
        <View settings={settings} design={design} />
      </div>
    </SettingsProvider>
  );
}

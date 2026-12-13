import { t } from "@/lib/i18n";

/**
 * The Settings sub-sections, grouped, in menu order. Each one is its own
 * page: /dashboard/settings/<slug>. Used by the sidebar dropdown, the phone
 * list and the section pages, so they always match.
 */
const s = t.backoffice.settings;
const g = s.groups;

export const SETTINGS_GROUPS = [
  { id: "shop", label: g.shop },
  { id: "selling", label: g.selling },
  { id: "shopPage", label: g.shopPage },
  { id: "messages", label: g.messages },
  { id: "catalog", label: g.catalog },
  { id: "restaurant", label: g.restaurant },
  { id: "account", label: g.account },
] as const;

export type SettingsGroupId = (typeof SETTINGS_GROUPS)[number]["id"];

export const SETTINGS_SECTIONS = [
  // Shop
  { slug: "profile", group: "shop", label: s.profile.title, intro: s.profile.intro },
  { slug: "link-preview", group: "shop", label: s.linkPreview.title, intro: s.linkPreview.intro },
  { slug: "shop-info", group: "shop", label: s.shopInfo.title, intro: s.shopInfo.intro },
  { slug: "link-bio", group: "shop", label: s.linkBio.title, intro: s.linkBio.intro },
  // Selling
  { slug: "ordering", group: "selling", label: s.ordering.title, intro: s.ordering.intro },
  { slug: "delivery", group: "selling", label: s.delivery.title, intro: s.delivery.intro },
  { slug: "checkout-options", group: "selling", label: s.checkoutOptions.title, intro: s.checkoutOptions.intro },
  { slug: "deposits", group: "selling", label: s.paymentsTitle, intro: s.whish.intro },
  { slug: "taxes", group: "selling", label: s.taxes.title, intro: s.taxes.intro },
  { slug: "loyalty", group: "selling", label: t.backoffice.loyalty.title, intro: t.backoffice.loyalty.intro },
  // Shop page
  { slug: "theme", group: "shopPage", label: s.theme.title, intro: s.theme.intro },
  { slug: "page-sections", group: "shopPage", label: s.pageSections.title, intro: s.pageSections.intro },
  { slug: "filters", group: "shopPage", label: s.filters.title, intro: s.filters.intro },
  { slug: "product-page", group: "shopPage", label: s.productPage.title, intro: s.productPage.intro },
  { slug: "policy", group: "shopPage", label: s.policy.title, intro: s.policy.intro },
  { slug: "reviews", group: "shopPage", label: s.reviews.title, intro: s.reviews.intro },
  // Messages & invoices
  { slug: "whatsapp", group: "messages", label: s.templates.title, intro: s.templates.intro },
  { slug: "notifications", group: "messages", label: s.notifications.title, intro: s.notifications.intro },
  { slug: "invoices", group: "messages", label: s.invoices.title, intro: s.invoices.intro },
  // Catalog
  { slug: "lists", group: "catalog", label: s.lists.title, intro: s.lists.intro },
  { slug: "option-types", group: "catalog", label: s.presets.title, intro: s.presets.intro },
  // Restaurant (10b)
  { slug: "restaurant", group: "restaurant", label: t.backoffice.restaurant.title, intro: t.backoffice.restaurant.intro },
  { slug: "add-ons", group: "restaurant", label: t.backoffice.restaurant.addonsTitle, intro: t.backoffice.restaurant.addonsIntro },
  { slug: "meal-deals", group: "restaurant", label: t.backoffice.restaurant.dealsTitle, intro: t.backoffice.restaurant.dealsIntro },
  // Account
  { slug: "account", group: "account", label: s.account.title, intro: s.account.intro },
] as const satisfies readonly { slug: string; group: SettingsGroupId; label: string; intro: string }[];

export type SettingsSectionSlug = (typeof SETTINGS_SECTIONS)[number]["slug"];

export const SETTINGS_BASE = "/dashboard/settings";

export function findSettingsSection(slug: string) {
  return SETTINGS_SECTIONS.find((x) => x.slug === slug) ?? null;
}

/** The sections of each group, in order (for menus). */
export function settingsByGroup() {
  return SETTINGS_GROUPS.map((group) => ({
    ...group,
    sections: SETTINGS_SECTIONS.filter((x) => x.group === group.id),
  }));
}

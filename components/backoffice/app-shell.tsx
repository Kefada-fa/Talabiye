"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { switchShopAction } from "@/lib/backoffice/actions";
import { getLiveNeedsAction } from "@/app/dashboard/live/actions";
import { logOutAction } from "@/lib/auth/actions";
import { fill, t } from "@/lib/i18n";
import { SETTINGS_BASE } from "@/lib/settings/sections";
import { SettingsMenu } from "./settings/settings-menu";
import { SettingsSearch } from "./settings/settings-search";
import {
  BoxIcon, ChartIcon, CloseIcon, DotsIcon, ExternalIcon, GearIcon, HomeIcon,
  InvoiceIcon, LiveIcon, LogoutIcon, MenuIcon, PlusIcon, PulseIcon, SearchIcon, StarIcon, UsersIcon,
} from "./icons";

type ShopInfo = { id: string; name: string; slug: string; logoUrl: string | null };

const nav = t.backoffice.nav;

const NAV = [
  { href: "/dashboard", label: nav.home, Icon: HomeIcon, exact: true },
  // Live = what's happening now (Orders · Kitchen · Tables); its badge = what needs you.
  { href: "/dashboard/live", label: nav.live, Icon: LiveIcon, badge: true },
  { href: "/dashboard/invoices", label: nav.invoices, Icon: InvoiceIcon },
  { href: "/dashboard/inventory", label: nav.inventory, Icon: BoxIcon },
  { href: "/dashboard/customers", label: nav.customers, Icon: UsersIcon },
  { href: "/dashboard/reviews", label: nav.reviews, Icon: StarIcon },
  { href: "/dashboard/reports", label: nav.reports, Icon: ChartIcon },
  { href: "/dashboard/traffic", label: nav.traffic, Icon: PulseIcon },
  { href: "/dashboard/settings", label: nav.settings, Icon: GearIcon },
] as const;

const PHONE_TABS = NAV.slice(0, 4); // Home, Live, Invoices, Inventory (+ More)
const MORE_ITEMS = NAV.slice(4); // Customers, Reviews, Reports, Traffic, Settings
/** Restaurant mode (10b): the Menu page, after Inventory (phone: in More). */
const MENU_ITEM = { href: "/dashboard/menu", label: nav.menuPage, Icon: MenuIcon };
type NavItem = { href: string; label: string; Icon: (p: { className?: string }) => React.ReactNode; exact?: boolean; badge?: boolean };

function isActive(pathname: string, href: string, exact?: boolean) {
  return exact ? pathname === href : pathname === href || pathname.startsWith(href + "/");
}

/** Page title for the phone top bar. */
function titleFor(pathname: string): string {
  // Pages that aren't in the menu but have their own name.
  if (isActive(pathname, "/dashboard/back-in-stock")) return t.backoffice.backInStock.title;
  const match = [...NAV, MENU_ITEM as NavItem].reverse().find((n) => isActive(pathname, n.href, "exact" in n && n.exact));
  return match?.label ?? nav.home;
}

/** Live's link opens the tab with the oldest waiting item. */
const liveHref = (tab: Needs["tab"]) => (tab ? `/dashboard/live?tab=${tab}` : "/dashboard/live");
type Needs = { total: number; tab: "orders" | "tables" | null };

/**
 * Back-office frame: dark sidebar (computer) or top bar + bottom tabs
 * (phone, under 768px). Shows the "needs you" count on Live, refreshed on
 * every page change and every 60 seconds.
 */
export function AppShell({
  shop,
  shops,
  initialNeeds,
  restaurantOn = false,
  search = null,
  children,
}: {
  /** Settings search in the sidebar (Step 14.5): who is looking; null = no right / no box. */
  search?: { role: "owner" | "staff" } | null;
  shop: ShopInfo;
  shops: { id: string; name: string }[];
  initialNeeds: Needs;
  /** Restaurant mode on → the Menu page in the menu. */
  restaurantOn?: boolean;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  // ?sheet=1 = the sheet only (print popup / hidden print frame): no menu, no bars, no polling.
  const sheet = useSearchParams().get("sheet") === "1";
  const navItems: readonly NavItem[] = restaurantOn ? [...NAV.slice(0, 4), MENU_ITEM, ...NAV.slice(4)] : NAV;
  const moreItems: readonly NavItem[] = restaurantOn ? [MENU_ITEM, ...MORE_ITEMS] : MORE_ITEMS;
  // (The layout gives AppShell a new `key` per shop, so this starts fresh
  // after a shop switch.)
  const [needs, setNeeds] = useState<Needs>(initialNeeds);
  const hrefOf = (item: NavItem) => (item.badge ? liveHref(needs.tab) : item.href);
  // The "More" sheet remembers the page it was opened on, so it closes by
  // itself when the user goes to another page.
  const [moreOpenOn, setMoreOpenOn] = useState<string | null>(null);
  const moreOpen = moreOpenOn === pathname;
  const setMoreOpen = (open: boolean) => setMoreOpenOn(open ? pathname : null);
  // Phone: the settings search screen, closed again by any page change (S14-1).
  const [searchOpenOn, setSearchOpenOn] = useState<string | null>(null);
  const searchOpen = searchOpenOn === pathname;
  const setSearchOpen = (open: boolean) => setSearchOpenOn(open ? pathname : null);
  // Computer sidebar: "Settings" opens / closes its list (open at first
  // when you're on a Settings page).
  const [settingsOpen, setSettingsOpen] = useState(() => isActive(pathname, SETTINGS_BASE));

  // Refresh the count on every page change and every 60 seconds.
  useEffect(() => {
    if (sheet) return;
    let alive = true;
    const refresh = () =>
      getLiveNeedsAction(shop.id)
        .then((n) => alive && setNeeds({ total: n.total, tab: n.tab }))
        .catch(() => {});
    refresh();
    const timer = setInterval(refresh, 60_000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [pathname, shop.id, sheet]);

  if (sheet) {
    return (
      <main data-sheet className="flex-1 bg-white">
        {children}
      </main>
    );
  }

  return (
    <div className="flex min-h-full flex-1">
      {/* ---------- Computer: sidebar ---------- */}
      <aside className="sticky top-0 hidden h-screen print:hidden w-64 shrink-0 flex-col bg-bo-sidebar text-bo-sidebar-text md:flex">
        <ShopHeader shop={shop} shops={shops} pathname={pathname} />
        {search && <SettingsSearch variant="sidebar" role={search.role} restaurantOn={restaurantOn} />}
        <nav aria-label={nav.menu} className="flex-1 overflow-y-auto px-3 py-2">
          <ul className="flex flex-col gap-1">
            {navItems.map((item) => {
              const active = isActive(pathname, item.href, "exact" in item && item.exact);
              const isSettings = item.href === SETTINGS_BASE;
              const rowClass = `flex min-h-11 w-full items-center gap-3 rounded-xl px-3 text-start text-[15px] font-medium transition-colors ${
                active ? "bg-bo-sidebar-active text-white" : "hover:bg-bo-sidebar-active/60 hover:text-white"
              }`;
              if (isSettings) {
                // A toggle: press = open the list, press again = close it.
                return (
                  <li key={item.href}>
                    <button
                      type="button"
                      onClick={() => setSettingsOpen((o) => !o)}
                      aria-expanded={settingsOpen}
                      aria-controls="settings-menu"
                      title={t.backoffice.settings.toggleMenu}
                      className={rowClass}
                    >
                      <item.Icon />
                      <span className="flex-1">{item.label}</span>
                      <span aria-hidden className={`text-xs transition-transform ${settingsOpen ? "rotate-180" : ""}`}>▾</span>
                    </button>
                    {settingsOpen && <SettingsMenu pathname={pathname} variant="sidebar" />}
                  </li>
                );
              }
              return (
                <li key={item.href}>
                  <Link href={hrefOf(item)} aria-current={active && pathname === item.href ? "page" : undefined} className={rowClass}>
                    <item.Icon />
                    <span className="flex-1">{item.label}</span>
                    {"badge" in item && item.badge && <CountBadge count={needs.total} />}
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>
        <div className="flex flex-col gap-1 border-t border-white/10 px-3 py-3">
          <a
            href={`/${shop.slug}`}
            target="_blank"
            rel="noopener noreferrer"
            className="flex min-h-11 items-center gap-3 rounded-xl px-3 text-[15px] font-medium hover:bg-bo-sidebar-active/60 hover:text-white"
          >
            <ExternalIcon />
            {nav.viewShop}
          </a>
          <form action={logOutAction}>
            <button
              type="submit"
              className="flex min-h-11 w-full items-center gap-3 rounded-xl px-3 text-left text-[15px] font-medium hover:bg-bo-sidebar-active/60 hover:text-white"
            >
              <LogoutIcon />
              {nav.logOut}
            </button>
          </form>
        </div>
      </aside>

      {/* ---------- Main area ---------- */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Phone: top bar */}
        <header className="sticky top-0 z-20 flex h-14 items-center justify-between gap-3 border-b border-bo-border bg-bo-card px-4 md:hidden print:hidden">
          <h1 className="truncate font-bo-heading text-lg font-semibold">{titleFor(pathname)}</h1>
          <div className="flex shrink-0 items-center gap-2">
          {search && (
            <button
              type="button"
              onClick={() => setSearchOpen(true)}
              aria-label={t.backoffice.settings.search.label}
              aria-expanded={searchOpen}
              className="flex h-11 w-11 items-center justify-center rounded-full text-bo-ink hover:bg-bo-page"
            >
              <SearchIcon className="h-6 w-6" />
            </button>
          )}
          <Link
            href={pathname.startsWith("/dashboard/inventory") ? "/dashboard/inventory/new" : "/dashboard/live/new"}
            aria-label={pathname.startsWith("/dashboard/inventory") ? t.backoffice.inventory.add : nav.newInvoice}
            className="flex h-11 w-11 items-center justify-center rounded-full bg-bo-accent text-white hover:bg-bo-accent-hover"
          >
            <PlusIcon className="h-6 w-6" />
          </Link>
          </div>
        </header>

        {/* Phone: the settings search screen (S14-1), from the top bar's search icon. */}
        {search && searchOpen && (
          <div className="fixed inset-0 z-40 bg-bo-page md:hidden print:hidden" role="dialog" aria-modal="true" aria-label={t.backoffice.settings.search.label}>
            <div className="flex items-start gap-2 border-b border-bo-border bg-bo-card px-4 py-2">
              <SettingsSearch variant="sheet" role={search.role} restaurantOn={restaurantOn} onDone={() => setSearchOpen(false)} />
              <button
                type="button"
                onClick={() => setSearchOpen(false)}
                aria-label={t.common.close}
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full hover:bg-bo-page"
              >
                <CloseIcon className="h-6 w-6" />
              </button>
            </div>
          </div>
        )}

        <main className="flex-1 px-4 pb-28 pt-5 md:px-8 md:pb-10 md:pt-8 print:p-0">
          {/* Live is a wide board (tablet landscape first). */}
          <div className={`mx-auto w-full ${isActive(pathname, "/dashboard/live") ? "max-w-none" : "max-w-5xl"}`}>{children}</div>
        </main>

        {/* Phone: bottom tabs */}
        <nav
          aria-label={nav.menu}
          className="fixed inset-x-0 bottom-0 z-20 border-t border-bo-border bg-bo-card pb-[env(safe-area-inset-bottom)] md:hidden print:hidden"
        >
          <ul className="grid grid-cols-5">
            {PHONE_TABS.map((item) => {
              const active = isActive(pathname, item.href, "exact" in item && item.exact);
              return (
                <li key={item.href}>
                  <Link
                    href={hrefOf(item)}
                    aria-current={active ? "page" : undefined}
                    className={`relative flex min-h-14 flex-col items-center justify-center gap-0.5 text-[11px] font-medium ${
                      active ? "text-bo-accent" : "text-bo-muted"
                    }`}
                  >
                    <span className="relative">
                      <item.Icon className="h-6 w-6" />
                      {"badge" in item && item.badge && needs.total > 0 && (
                        <span className="absolute -right-3 -top-1.5">
                          <CountBadge count={needs.total} small />
                        </span>
                      )}
                    </span>
                    {item.label}
                  </Link>
                </li>
              );
            })}
            <li>
              <button
                type="button"
                onClick={() => setMoreOpen(true)}
                aria-haspopup="dialog"
                aria-expanded={moreOpen}
                className={`flex min-h-14 w-full flex-col items-center justify-center gap-0.5 text-[11px] font-medium ${
                  moreItems.some((i) => isActive(pathname, i.href)) ? "text-bo-accent" : "text-bo-muted"
                }`}
              >
                <DotsIcon className="h-6 w-6" />
                {nav.more}
              </button>
            </li>
          </ul>
        </nav>
      </div>

      {moreOpen && (
        <MoreSheet shop={shop} shops={shops} items={moreItems} pathname={pathname} onClose={() => setMoreOpen(false)} />
      )}
    </div>
  );
}

function CountBadge({ count, small = false }: { count: number; small?: boolean }) {
  if (count <= 0) return null;
  return (
    <span
      aria-label={fill(nav.needsBadge, { count })}
      className={`inline-flex items-center justify-center rounded-full bg-bo-attention font-bold text-bo-ink ${
        small ? "h-4 min-w-4 px-1 text-[10px]" : "h-6 min-w-6 px-1.5 text-xs"
      }`}
    >
      {count > 99 ? "99+" : count}
    </span>
  );
}

/** Shop initial/logo, name, link — plus the shop switcher if there are several. */
function ShopHeader({
  shop,
  shops,
  pathname,
  dark = true,
}: {
  shop: ShopInfo;
  shops: { id: string; name: string }[];
  pathname: string;
  dark?: boolean;
}) {
  const formRef = useRef<HTMLFormElement>(null);
  return (
    <div className={`flex flex-col gap-3 px-5 py-5 ${dark ? "" : "border-b border-bo-border"}`}>
      <div className="flex items-center gap-3">
        {shop.logoUrl ? (
          // eslint-disable-next-line @next/next/no-img-element -- shop logos can come from any website for now
          <img src={shop.logoUrl} alt="" className="h-10 w-10 shrink-0 rounded-xl object-cover" />
        ) : (
          <span aria-hidden className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-bo-accent font-bo-heading text-lg font-bold text-white">
            {shop.name.trim().charAt(0).toUpperCase()}
          </span>
        )}
        <div className="min-w-0">
          <p className={`truncate font-bo-heading text-base font-semibold ${dark ? "text-white" : "text-bo-ink"}`}>{shop.name}</p>
          <p className={`truncate text-xs ${dark ? "text-bo-sidebar-text/80" : "text-bo-muted"}`}>/{shop.slug}</p>
        </div>
      </div>
      {shops.length > 1 && (
        <form ref={formRef} action={switchShopAction}>
          <input type="hidden" name="next" value={pathname} />
          <label htmlFor={dark ? "shop-switch" : "shop-switch-sheet"} className="sr-only">{t.backoffice.switchShop}</label>
          <select
            id={dark ? "shop-switch" : "shop-switch-sheet"}
            name="shop_id"
            defaultValue={shop.id}
            onChange={() => formRef.current?.requestSubmit()}
            className={`min-h-11 w-full rounded-xl px-3 text-sm ${
              dark ? "border border-white/15 bg-bo-sidebar-active text-white" : "border border-bo-border bg-white text-bo-ink"
            }`}
          >
            {shops.map((s) => (
              <option key={s.id} value={s.id}>{s.name}</option>
            ))}
          </select>
          <noscript>
            <button type="submit" className="mt-2 min-h-11 w-full rounded-xl bg-bo-accent text-white">{t.backoffice.switchShop}</button>
          </noscript>
        </form>
      )}
    </div>
  );
}

/** Phone: the "More" sheet (Reports, Traffic, Settings, View my shop, Log out). */
function MoreSheet({
  shop,
  shops,
  items,
  pathname,
  onClose,
}: {
  shop: ShopInfo;
  shops: { id: string; name: string }[];
  items: readonly NavItem[];
  pathname: string;
  onClose: () => void;
}) {
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const row = "flex min-h-12 w-full items-center gap-3 rounded-xl px-3 text-base font-medium text-bo-ink hover:bg-bo-page";

  return (
    <div className="fixed inset-0 z-30 md:hidden" role="dialog" aria-modal="true" aria-label={nav.more}>
      <button type="button" aria-label={nav.close} onClick={onClose} className="absolute inset-0 bg-black/40" />
      <div className="absolute inset-x-0 bottom-0 rounded-t-3xl bg-bo-card pb-[calc(env(safe-area-inset-bottom)+12px)] shadow-xl">
        <div className="flex items-center justify-between px-5 pt-4">
          <p className="font-bo-heading text-lg font-semibold">{nav.more}</p>
          <button ref={closeRef} type="button" onClick={onClose} aria-label={nav.close} className="flex h-11 w-11 items-center justify-center rounded-full hover:bg-bo-page">
            <CloseIcon />
          </button>
        </div>
        {shops.length > 1 && <ShopHeader shop={shop} shops={shops} pathname={pathname} dark={false} />}
        <ul className="flex flex-col gap-1 px-3 py-2">
          {items.map((item) => (
            <li key={item.href}>
              <Link href={item.href} className={row} aria-current={isActive(pathname, item.href) ? "page" : undefined}>
                <item.Icon className="h-5 w-5 text-bo-muted" />
                {item.label}
              </Link>
            </li>
          ))}
          <li>
            <a href={`/${shop.slug}`} target="_blank" rel="noopener noreferrer" className={row}>
              <ExternalIcon className="h-5 w-5 text-bo-muted" />
              {nav.viewShop}
            </a>
          </li>
          <li>
            <form action={logOutAction}>
              <button type="submit" className={row}>
                <LogoutIcon className="h-5 w-5 text-bo-muted" />
                {nav.logOut}
              </button>
            </form>
          </li>
        </ul>
      </div>
    </div>
  );
}

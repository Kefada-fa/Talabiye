import type { Metadata } from "next";
import { Suspense } from "react";
import { t } from "@/lib/i18n";
import { SETTINGS_BASE } from "@/lib/settings/sections";
import { getDashboardContext } from "@/lib/backoffice/context";
import { can } from "@/lib/backoffice/rights";
import { getRestaurantSettings } from "@/lib/restaurant/data";
import { SettingsMenu } from "@/components/backoffice/settings/settings-menu";
import { SettingsSearch } from "@/components/backoffice/settings/settings-search";
import { PageTitle } from "@/components/backoffice/ui";

const s = t.backoffice.settings;

export const metadata: Metadata = { title: s.title };

/**
 * Settings home: the search box (Step 14.5) + the sections, grouped. On a computer the same list is
 * also in the sidebar (under Settings); on a phone this is the menu.
 */
export default function SettingsHome() {
  return (
    <div className="flex flex-col">
      <PageTitle title={s.title} subtitle={s.chooseSection} />
      <Suspense fallback={null}>
        <SearchBox />
      </Suspense>
      <p className="mb-4 text-bo-muted md:hidden">{s.chooseSection}</p>
      <SettingsMenu pathname={SETTINGS_BASE} variant="page" />
    </div>
  );
}

async function SearchBox() {
  const ctx = await getDashboardContext();
  if (!ctx.current || !can(ctx.current.role, "settings_search")) return null;
  const rest = await getRestaurantSettings(ctx.current.id);
  return <SettingsSearch role={ctx.current.role} restaurantOn={rest.settings.restaurantOn} />;
}

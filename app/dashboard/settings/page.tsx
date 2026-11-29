import type { Metadata } from "next";
import { t } from "@/lib/i18n";
import { SETTINGS_BASE } from "@/lib/settings/sections";
import { SettingsMenu } from "@/components/backoffice/settings/settings-menu";
import { PageTitle } from "@/components/backoffice/ui";

const s = t.backoffice.settings;

export const metadata: Metadata = { title: s.title };

/**
 * Settings home: the sections, grouped. On a computer the same list is
 * also in the sidebar (under Settings); on a phone this is the menu.
 */
export default function SettingsHome() {
  return (
    <div className="flex flex-col">
      <PageTitle title={s.title} subtitle={s.chooseSection} />
      <p className="mb-4 text-bo-muted md:hidden">{s.chooseSection}</p>
      <SettingsMenu pathname={SETTINGS_BASE} variant="page" />
    </div>
  );
}

"use client";

import Link from "next/link";
import { useState } from "react";
import { fill, t } from "@/lib/i18n";
import { SETTINGS_BASE, settingsByGroup, type SettingsGroupId } from "@/lib/settings/sections";

const s = t.backoffice.settings;

/** The group of the page we're on (it starts open). */
function currentGroup(pathname: string): SettingsGroupId | null {
  const slug = pathname.startsWith(`${SETTINGS_BASE}/`) ? pathname.slice(SETTINGS_BASE.length + 1).split("/")[0] : "";
  return settingsByGroup().find((g) => g.sections.some((x) => x.slug === slug))?.id ?? null;
}

/**
 * The grouped Settings menu. Every group heading opens / closes its
 * sections. Only the group of the current page starts open.
 *   - "sidebar": small, on the dark computer sidebar
 *   - "page":    big cards, the phone's Settings list
 */
export function SettingsMenu({ pathname, variant }: { pathname: string; variant: "sidebar" | "page" }) {
  const [open, setOpen] = useState<Set<SettingsGroupId>>(() => {
    const g = currentGroup(pathname);
    return new Set(g ? [g] : []);
  });
  const toggle = (id: SettingsGroupId) =>
    setOpen((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const groups = settingsByGroup();

  if (variant === "sidebar") {
    return (
      <div id="settings-menu" aria-label={s.menuLabel} className="ms-5 mt-1 flex flex-col border-s border-white/10 ps-2">
        {groups.map((group) => {
          const isOpen = open.has(group.id);
          const hasCurrent = group.sections.some((x) => pathname === `${SETTINGS_BASE}/${x.slug}`);
          return (
            <div key={group.id} className="flex flex-col">
              <button
                type="button"
                onClick={() => toggle(group.id)}
                aria-expanded={isOpen}
                aria-controls={`settings-group-${group.id}`}
                title={fill(s.toggleGroup, { group: group.label })}
                className={`flex min-h-11 w-full items-center justify-between rounded-lg px-3 text-start text-[11px] font-semibold uppercase tracking-wider transition-colors hover:bg-bo-sidebar-active/60 hover:text-white ${
                  hasCurrent ? "text-white" : "text-bo-sidebar-text/60"
                }`}
              >
                {group.label}
                <span aria-hidden className={`text-[10px] transition-transform ${isOpen ? "rotate-180" : ""}`}>▾</span>
              </button>
              {isOpen && (
                <ul id={`settings-group-${group.id}`} className="flex flex-col gap-0.5 pb-1">
                  {group.sections.map((sub) => {
                    const href = `${SETTINGS_BASE}/${sub.slug}`;
                    const active = pathname === href;
                    return (
                      <li key={sub.slug}>
                        <Link
                          href={href}
                          aria-current={active ? "page" : undefined}
                          className={`flex min-h-11 items-center rounded-lg px-3 ps-5 text-[13px] transition-colors ${
                            active ? "bg-white/10 font-semibold text-white" : "text-bo-sidebar-text/85 hover:bg-bo-sidebar-active/60 hover:text-white"
                          }`}
                        >
                          {sub.label}
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          );
        })}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      {groups.map((group) => {
        const isOpen = open.has(group.id);
        return (
          <section key={group.id} className="overflow-hidden rounded-bo-card border border-bo-border bg-bo-card">
            <h2>
              <button
                type="button"
                onClick={() => toggle(group.id)}
                aria-expanded={isOpen}
                aria-controls={`settings-page-group-${group.id}`}
                className="flex min-h-14 w-full items-center justify-between gap-3 px-5 py-3 text-start hover:bg-bo-page"
              >
                <span className="min-w-0">
                  <span className="block font-bo-heading text-base font-semibold text-bo-ink">{group.label}</span>
                  <span className="block truncate text-sm text-bo-muted">{group.sections.map((x) => x.label).join(" · ")}</span>
                </span>
                <span aria-hidden className={`text-bo-muted transition-transform ${isOpen ? "rotate-180" : ""}`}>▾</span>
              </button>
            </h2>
            {isOpen && (
              <ul id={`settings-page-group-${group.id}`} className="border-t border-bo-border">
                {group.sections.map((section, i) => (
                  <li key={section.slug} className={i > 0 ? "border-t border-bo-border" : ""}>
                    <Link
                      href={`${SETTINGS_BASE}/${section.slug}`}
                      className="flex min-h-14 items-center justify-between gap-3 py-3 pe-5 ps-8 hover:bg-bo-page"
                    >
                      <span className="min-w-0">
                        <span className="block font-semibold text-bo-ink">{section.label}</span>
                        <span className="block truncate text-sm text-bo-muted">{section.intro}</span>
                      </span>
                      <span aria-hidden className="text-xl text-bo-muted rtl:rotate-180">›</span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>
        );
      })}
    </div>
  );
}

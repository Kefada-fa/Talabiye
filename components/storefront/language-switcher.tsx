"use client";

import { usePathname, useRouter } from "next/navigation";
import { useId, useTransition } from "react";
import { t } from "@/lib/i18n";
import type { Lang } from "@/lib/i18n/owner-text";
import { LANG_COOKIE, showLanguageSwitcher } from "@/lib/storefront/shop-language";

/**
 * Customer language switcher — on the shop HOME page only (other pages
 * need the header space for the shop name). Renders NOTHING while the shop
 * offers only one language. The choice is kept in a cookie for this shop's pages (1
 * year); the page reloads its data in that language.
 */
export function LanguageSwitcher({ slug, languages, current }: { slug: string; languages: Lang[]; current: Lang }) {
  const router = useRouter();
  const id = useId();
  const [pending, startTransition] = useTransition();
  const path = usePathname();
  const home = path.replace(/\/+$/, "") === `/${slug}`;
  if (!home || !showLanguageSwitcher({ languages })) return null;

  function choose(lang: string) {
    try {
      document.cookie = `${LANG_COOKIE}=${encodeURIComponent(lang)}; path=/${slug}; max-age=31536000; samesite=lax`;
    } catch {
      /* cookies blocked: stay in the current language */
    }
    startTransition(() => router.refresh());
  }

  return (
    <span className="inline-flex items-center">
      <label htmlFor={id} className="sr-only">{t.shop.language}</label>
      <select
        id={id}
        value={current}
        disabled={pending}
        onChange={(e) => choose(e.target.value)}
        className="min-h-11 rounded-full border border-current/20 bg-transparent px-3 text-sm font-semibold"
      >
        {languages.map((l) => (
          <option key={l} value={l} lang={l}>
            {t.shop.languageNames[l]}
          </option>
        ))}
      </select>
    </span>
  );
}

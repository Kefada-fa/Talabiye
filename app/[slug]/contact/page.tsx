import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { fill, t } from "@/lib/i18n";
import { formatLebanesePhone } from "@/lib/phone";
import { getShopBySlug } from "@/lib/storefront/data";
import { DAYS } from "@/lib/storefront/hours";
import { getShopView } from "@/lib/storefront/shop-view";
import { SKINS } from "@/lib/storefront/skins";
import { shopText, txt } from "@/lib/storefront/view";
import { ContactButtons } from "@/components/storefront/sections";
import { SocialIcons } from "@/components/storefront/shop-footer";
import { OpenNowChip } from "@/components/storefront/open-now";

export async function generateMetadata({ params }: PageProps<"/[slug]/contact">): Promise<Metadata> {
  const shop = await getShopBySlug((await params).slug);
  return { title: shop ? fill(t.shop.contactPage.title, { shop: shop.name }) : t.shop.notFoundTitle };
}

/** Contact page: call / WhatsApp, numbers, social links, hours, address, directions. Empty parts hide. */
export default function ContactPage({ params }: PageProps<"/[slug]/contact">) {
  return (
    <Suspense fallback={<p className="py-16 text-center text-sf-muted">{t.common.loading}</p>}>
      <Contact params={params} />
    </Suspense>
  );
}

async function Contact({ params }: { params: PageProps<"/[slug]/contact">["params"] }) {
  const view = await getShopView((await params).slug);
  if (!view) notFound();
  const { shop, theme, reader } = view;
  const skin = SKINS[theme];
  const c = t.shop.contactPage;
  const name = shopText(shop, "name", reader);
  const text = txt(shop.contactText, reader);
  const address = txt(shop.addressText, reader);
  const hours = shop.hours;
  const card = `flex flex-col gap-3 p-5 ${skin.card}`;

  return (
    <div className="mx-auto flex w-full max-w-[1200px] flex-col gap-8 px-4 py-8">
      <h1 className={`${skin.heading} text-4xl`}>{fill(c.title, { shop: name })}</h1>
      {text && <p className="max-w-2xl whitespace-pre-line leading-relaxed">{text}</p>}
      <ContactButtons shop={shop} theme={theme} />

      <div className="grid gap-4 md:grid-cols-2">
        {(shop.callNumber || shop.whatsappNumber) && (
          <section className={card}>
            <h2 className="font-sf-heading text-xl font-semibold">{c.phones}</h2>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
              {shop.callNumber && (
                <>
                  <dt className="text-sf-muted">{c.callNumber}</dt>
                  <dd><a href={`tel:${shop.callNumber}`} className="inline-flex min-h-11 items-center font-semibold" dir="ltr">{formatLebanesePhone(shop.callNumber)}</a></dd>
                </>
              )}
              {shop.whatsappNumber && (
                <>
                  <dt className="text-sf-muted">{c.whatsappNumber}</dt>
                  <dd><a href={`https://wa.me/${shop.whatsappNumber.replace(/\D/g, "")}`} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center font-semibold" dir="ltr">{formatLebanesePhone(shop.whatsappNumber)}</a></dd>
                </>
              )}
            </dl>
          </section>
        )}

        {hours && (
          <section className={card}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-sf-heading text-xl font-semibold">{c.hours}</h2>
              <OpenNowChip hours={hours} />
            </div>
            <table className="w-full text-sm">
              <tbody>
                {DAYS.filter((d) => hours[d]).map((d) => {
                  const h = hours[d]!;
                  return (
                    <tr key={d} className="border-b border-sf-border last:border-0">
                      <th scope="row" className="py-2 pe-3 text-start font-medium">{t.shop.days[d]}</th>
                      <td className="py-2 text-end tabular-nums" dir="ltr">{h.open ? `${h.from} – ${h.to}` : c.closedDay}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </section>
        )}

        {(address || shop.mapsUrl) && (
          <section className={card}>
            <h2 className="font-sf-heading text-xl font-semibold">{c.address}</h2>
            {address && <p className="whitespace-pre-line">{address}</p>}
            {shop.mapsUrl && (
              <a href={shop.mapsUrl} target="_blank" rel="noopener noreferrer" className={`${skin.button} w-fit`}>
                {c.directions}
              </a>
            )}
          </section>
        )}

        <SocialBlock shop={shop} name={name} title={c.social} card={card} />
      </div>
    </div>
  );
}

function SocialBlock({ shop, name, title, card }: { shop: Parameters<typeof SocialIcons>[0]["shop"]; name: string; title: string; card: string }) {
  if (!shop.instagram && !shop.facebook && !shop.tiktok && !shop.xHandle) return null;
  return (
    <section className={card}>
      <h2 className="font-sf-heading text-xl font-semibold">{title}</h2>
      <SocialIcons shop={shop} name={name} />
    </section>
  );
}

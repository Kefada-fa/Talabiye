/**
 * "Get directions" links: Google Maps or Waze only, https only.
 *   Google: google.com/maps…, www.google.com/maps…, maps.google.com…,
 *           goo.gl/maps…, maps.app.goo.gl/…  (any google.<country> too)
 *   Waze:   waze.com/ul…, www.waze.com/ul…, waze.com/live-map…, ul.waze.com/…
 * Older links that don't match are kept in the database but hidden on the
 * shop page; the owner sees a notice in Settings → Shop info.
 */
const GOOGLE = /^https:\/\/(?:(?:www\.)?google\.[a-z]{2,3}(?:\.[a-z]{2})?\/maps(?:[/?#]|$)|maps\.google\.[a-z]{2,3}(?:\.[a-z]{2})?(?:[/?#]|$)|goo\.gl\/maps\/|maps\.app\.goo\.gl\/)/i;
const WAZE = /^https:\/\/(?:(?:www\.)?waze\.com\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?(?:ul|live-map)(?:[/?#]|$)|ul\.waze\.com\/)/i;

export function isDirectionsLink(url: string | null | undefined): boolean {
  if (!url || url.length > 500 || /[\s<>"\\]/.test(url)) return false;
  return GOOGLE.test(url) || WAZE.test(url);
}

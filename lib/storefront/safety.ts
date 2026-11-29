/**
 * Content safety rules — the SAME rules as the database (migration
 * 20261129100000_storefront_data.sql), so forms can say what's wrong
 * before saving. The database checks again; texts are always shown as
 * text (React escapes them), never as HTML.
 */

/** Looks like an HTML tag ("<script", "<img", "</div>", "<!--").
 *  Normal texts like "<3" or "Orders < $10" are fine. */
export function hasHtmlTag(text: string): boolean {
  return /<\s*\/?\s*[A-Za-z!]/.test(text);
}

/** A safe link: an internal shop path ("/…", not "//…") or https://. */
export function isSafeLink(link: string): boolean {
  if (!link || link.length > 500 || /[\s<>"\\]/.test(link)) return false;
  return /^\/([^/]|$)/.test(link) || /^https:\/\/[A-Za-z0-9.-]+\.[A-Za-z]{2,}(\/|\?|#|$)/i.test(link);
}

const VIDEO_LINK = new RegExp(
  "^https://(www\\.|m\\.)?(" +
    "instagram\\.com/(reel|reels|p)/[A-Za-z0-9_-]{5,40}/?" +
    "|tiktok\\.com/@[A-Za-z0-9._]{1,40}/video/[0-9]{5,25}" +
    "|vm\\.tiktok\\.com/[A-Za-z0-9]{5,20}/?" +
    "|youtube\\.com/(watch\\?v=[A-Za-z0-9_-]{11}|shorts/[A-Za-z0-9_-]{11})" +
    "|youtu\\.be/[A-Za-z0-9_-]{11}" +
    ")([?&][A-Za-z0-9_=&.%-]{0,100})?$",
  "i",
);

/** Product video links: Instagram, TikTok or YouTube only (https). */
export function isVideoLink(url: string): boolean {
  return !!url && url.length <= 300 && VIDEO_LINK.test(url);
}

/** Which site a video link is from (for the cover + embed in 10.3). */
export function videoSite(url: string): "instagram" | "tiktok" | "youtube" | null {
  if (!isVideoLink(url)) return null;
  if (/instagram\.com/i.test(url)) return "instagram";
  if (/tiktok\.com/i.test(url)) return "tiktok";
  return "youtube";
}

/** Item video upload limits (hero video: 8 MB, set in the section editor). */
export const ITEM_VIDEO = {
  maxBytes: 15 * 1024 * 1024,
  maxSeconds: 30,
  types: ["video/mp4", "video/quicktime", "video/webm"] as const,
};
export const HERO_VIDEO_MAX_BYTES = 8 * 1024 * 1024;

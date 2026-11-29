import Image from "next/image";
import { t } from "@/lib/i18n";
import { DEFAULT_FOCUS, focusStyle, type PhotoFocus } from "@/components/photo/focused-photo";

const OWN = `${(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").replace(/\/+$/, "")}/storage/v1/object/public/`;

/**
 * A shop photo inside a frame (size / aspect / rounding = className),
 * showing the seller's chosen part (focus + zoom). Photos from our own
 * storage go through next/image (right size per screen, WebP/AVIF, lazy);
 * old photos from other websites use a plain <img>. No photo → a quiet
 * placeholder in the theme colours.
 */
export function ShopImage({
  src,
  alt,
  focus = DEFAULT_FOCUS,
  sizes = "(min-width: 1024px) 25vw, 50vw",
  className = "",
  preload = false,
}: {
  src: string | null;
  alt: string;
  focus?: PhotoFocus;
  sizes?: string;
  className?: string;
  preload?: boolean;
}) {
  if (!src) {
    return (
      <div role="img" aria-label={alt || t.product.noPhoto} className={`flex items-center justify-center bg-sf-border/50 text-sf-muted ${className}`}>
        <svg viewBox="0 0 24 24" className="h-1/4 w-1/4 opacity-60" fill="none" stroke="currentColor" strokeWidth={1.5} aria-hidden>
          <path d="M6 8h12l-1 12H7L6 8Z" strokeLinejoin="round" />
          <path d="M9 8V6a3 3 0 0 1 6 0v2" strokeLinecap="round" />
        </svg>
      </div>
    );
  }
  return (
    <div className={`relative overflow-hidden bg-sf-border/40 ${className}`}>
      {src.startsWith(OWN) ? (
        <Image src={src} alt={alt} fill sizes={sizes} {...(preload ? { preload: true } : { loading: "lazy" as const })} style={focusStyle(focus)} className="select-none" />
      ) : (
        // eslint-disable-next-line @next/next/no-img-element -- older photos linked from other websites
        <img src={src} alt={alt} loading={preload ? "eager" : "lazy"} className="absolute inset-0 h-full w-full select-none" style={focusStyle(focus)} />
      )}
    </div>
  );
}

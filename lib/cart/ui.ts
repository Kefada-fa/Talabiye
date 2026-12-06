"use client";

/**
 * Small browser-only helpers for the cart's look and feel:
 *   openCart()      → the cart drawer slides in
 *   flyToCart(img)  → a small copy of the item photo flies to the cart icon,
 *                     then the icon bounces (nothing moves for reduced motion)
 */
export const CART_OPEN = "sf:cart-open";
export const CART_CLOSE = "sf:cart-close";
export const CART_BUMP = "sf:cart-bump";
/** Event asking the Menu home to open a dish in its sheet (detail = the item id). */
export const OPEN_DISH = "sf:open-dish";

export function openCart() {
  window.dispatchEvent(new Event(CART_OPEN));
}

export function closeCart() {
  window.dispatchEvent(new Event(CART_CLOSE));
}

/** Asks the Menu home's dish sheet to open this item; true = it did (no page change needed). */
export function askOpenDish(id: string): boolean {
  const ask = new CustomEvent(OPEN_DISH, { detail: id, cancelable: true });
  window.dispatchEvent(ask);
  return ask.defaultPrevented;
}

const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

export function flyToCart(from: HTMLElement | null, photo: string | null) {
  const bump = () => window.dispatchEvent(new Event(CART_BUMP));
  const target = document.querySelector<HTMLElement>("[data-cart-target]");
  if (!from || !target || reducedMotion()) return bump();
  const a = from.getBoundingClientRect();
  const b = target.getBoundingClientRect();
  if (!a.width || !b.width) return bump();

  const size = Math.min(96, a.width * 0.5, a.height * 0.5);
  const ghost = document.createElement("div");
  ghost.setAttribute("aria-hidden", "true");
  Object.assign(ghost.style, {
    position: "fixed",
    zIndex: "60",
    left: `${a.left + a.width / 2 - size / 2}px`,
    top: `${a.top + a.height / 2 - size / 2}px`,
    width: `${size}px`,
    height: `${size}px`,
    borderRadius: "16px",
    pointerEvents: "none",
    backgroundColor: "var(--sf-accent)",
    backgroundImage: photo ? `url("${photo.replace(/"/g, "%22")}")` : "none",
    backgroundSize: "cover",
    backgroundPosition: "center",
    boxShadow: "0 8px 24px rgba(0,0,0,.25)",
  });
  document.body.appendChild(ghost);
  const dx = b.left + b.width / 2 - (a.left + a.width / 2);
  const dy = b.top + b.height / 2 - (a.top + a.height / 2);
  const anim = ghost.animate(
    [
      { transform: "translate(0, 0) scale(1)", opacity: 1 },
      { transform: `translate(${dx * 0.5}px, ${dy * 0.5 - 60}px) scale(0.6)`, opacity: 0.9, offset: 0.55 },
      { transform: `translate(${dx}px, ${dy}px) scale(0.15)`, opacity: 0.3 },
    ],
    { duration: 650, easing: "cubic-bezier(.4,.1,.3,1)" },
  );
  anim.onfinish = () => {
    ghost.remove();
    bump();
  };
}

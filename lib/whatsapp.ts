/**
 * The ONE place that builds WhatsApp links. wa.me wants the number as
 * digits only ("96170000000", never "+961 70 000 000"), and the message
 * fully encoded (spaces, &, #, new lines, Arabic…).
 */

/** "+961 70 000 000" → "96170000000". */
export const waDigits = (phone: string): string => phone.replace(/\D/g, "");

/** A chat with a number, optionally with a prepared message. */
export function waLink(phone: string, text?: string): string {
  const to = waDigits(phone);
  return text ? `https://wa.me/${to}?text=${encodeURIComponent(text)}` : `https://wa.me/${to}`;
}

/** "Share on WhatsApp": the person picks who to send it to. */
export const waShareLink = (text: string): string => `https://wa.me/?text=${encodeURIComponent(text)}`;

import { t } from "@/lib/i18n";

/**
 * Spam trap: a field people never see, never reach with Tab and screen
 * readers never read (aria-hidden + inert + off-screen, both directions),
 * but simple bots fill in. The server refuses the form if it isn't empty.
 */
export function Honeypot() {
  return (
    <div aria-hidden="true" inert className="pointer-events-none absolute start-0 top-0 h-px w-px overflow-hidden opacity-0 [clip-path:inset(50%)]">
      <label>
        {t.checkout.honeypotLabel}
        <input type="text" name="website" tabIndex={-1} autoComplete="off" defaultValue="" />
      </label>
    </div>
  );
}

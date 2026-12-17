/*
 * Runs once when the server starts (Next.js instrumentation). Refuses to start with an email setup that can't work
 * (lib/notifications/email-mode.ts): e.g. EMAIL_MODE=resend-test without EMAIL_TEST_TO, or EMAIL_MODE=live on
 * localhost. Prints only the problem — never a key.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { emailSetup } = await import("./lib/notifications/email-mode");
  const setup = emailSetup(process.env);
  if (!setup.ok) {
    console.error(`\n✖ Email setup: ${setup.error}\n  Fix it in .env.local, then start the server again.\n`);
    throw new Error(`Email setup: ${setup.error}`);
  }
  console.info(`📧 Emails: EMAIL_MODE=${setup.mode}${setup.testTo ? ` (every email goes to ${setup.testTo})` : ""}`);
}

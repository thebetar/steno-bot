// Send one test email: npm run checkmail -- you@example.com

import { normalizeEmail } from "../addresses.ts";
import { ConfigError, emailEnabled, emailSender, loadSettings, secretsOf } from "../config.ts";
import { EmailError, sendTextEmail } from "../emailer.ts";
import { redact, setSecrets } from "../log.ts";

async function main(argv: string[]): Promise<number> {
  if (argv.length !== 1) {
    console.error("Usage: npm run checkmail -- you@example.com");
    return 2;
  }
  const address = normalizeEmail(argv[0]);
  if (!address) {
    console.error("That is not a valid email address.");
    return 2;
  }
  let settings;
  try {
    settings = loadSettings();
  } catch (err) {
    if (err instanceof ConfigError) {
      console.error(`Configuration problem: ${err.message}`);
      return 1;
    }
    throw err;
  }
  setSecrets(secretsOf(settings));
  if (!emailEnabled(settings)) {
    console.error("Email is not configured: set SMTP_HOST, SMTP_USER and SMTP_PASSWORD in .env.");
    return 1;
  }
  console.log(`Sending a test email from ${emailSender(settings)} to ${address} via ${settings.smtpHost}:${settings.smtpPort} ...`);
  try {
    await sendTextEmail(settings, address, "steno-bot test email",
      "This is a test email from steno-bot. If you can read this, email works.\n");
  } catch (err) {
    if (err instanceof EmailError) {
      console.error(redact(`Failed: ${err.message}`));
      return 1;
    }
    throw err;
  }
  console.log("Sent. Check the inbox (and the spam folder).");
  return 0;
}

process.exitCode = await main(process.argv.slice(2));

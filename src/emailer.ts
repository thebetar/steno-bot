// Sending email over SMTP with implicit TLS (port 465), via nodemailer.

import nodemailer from "nodemailer";
import { normalizeEmail } from "./addresses.ts";
import { emailEnabled, emailSender, type Settings } from "./config.ts";

/** Sending failed; the message is safe to show (no secrets). */
export class EmailError extends Error {
  override name = "EmailError";
}

export interface Mail {
  from: string;
  to: string;
  subject: string;
  text: string;
  date: Date;
}

export interface MailTransport {
  sendMail(mail: Mail): Promise<unknown>;
  close?(): void;
}

export type TransportFactory = (options: Record<string, unknown>) => MailTransport;

export function buildEmail(sender: string, recipient: string, subject: string, body: string): Mail {
  const to = normalizeEmail(recipient);
  const from = normalizeEmail(sender);
  if (!to) throw new EmailError("invalid recipient address");
  if (!from) throw new EmailError("invalid sender address (check SMTP_FROM / SMTP_USER)");
  if (/[\r\n]/.test(subject)) throw new EmailError("invalid subject");
  return { from, to, subject, text: body, date: new Date() };
}

export function defaultSubject(now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `Transcript ${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())} ${p(now.getHours())}:${p(now.getMinutes())}`;
}

export function transportOptions(s: Settings): Record<string, unknown> {
  return {
    host: s.smtpHost,
    port: s.smtpPort,
    secure: true, // implicit TLS (SMTPS); certificates are verified by default
    auth: { user: s.smtpUser, pass: s.smtpPassword },
    tls: { minVersion: "TLSv1.2", rejectUnauthorized: true },
    connectionTimeout: 30_000,
    greetingTimeout: 30_000,
    socketTimeout: 60_000,
  };
}

const defaultFactory: TransportFactory = (options) => nodemailer.createTransport(options) as unknown as MailTransport;

export async function sendEmail(s: Settings, mail: Mail, factory: TransportFactory = defaultFactory): Promise<void> {
  if (!emailEnabled(s)) throw new EmailError("email is not configured on the server");
  const transport = factory(transportOptions(s));
  try {
    await transport.sendMail(mail);
  } catch (err) {
    const e = err as { code?: string; responseCode?: number; message?: string };
    if (e.code === "EAUTH") throw new EmailError("SMTP login failed (check SMTP_USER / SMTP_PASSWORD)");
    if (e.code === "EENVELOPE") throw new EmailError("the mail server refused the recipient address");
    throw new EmailError(`${e.code ?? "error"}: ${String(e.message ?? err).slice(0, 200)}`);
  } finally {
    transport.close?.();
  }
}

export async function sendTextEmail(s: Settings, recipient: string, subject: string, body: string, factory?: TransportFactory): Promise<void> {
  await sendEmail(s, buildEmail(emailSender(s) ?? "", recipient, subject, body), factory);
}

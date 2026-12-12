// Strict email address validation (also guards against header injection).

const LOCAL_RE = /^[A-Za-z0-9_%+-]+(?:\.[A-Za-z0-9_%+-]+)*$/;
const LABEL_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;
const TLD_RE = /^(?:[A-Za-z]{2,63}|xn--[A-Za-z0-9-]{1,59})$/;

/**
 * Returns a cleaned address, or undefined if it is not a plain, safe address.
 * Only local@domain: ASCII letters, digits and ". _ % + -" in the local part and a
 * dotted hostname. No display names, quotes, commas, brackets, spaces or control chars.
 */
export function normalizeEmail(raw: string | undefined | null): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  const addr = raw.trim();
  if (!addr || addr.length > 254) return undefined;
  if (!/^[\x21-\x7e]+$/.test(addr)) return undefined; // printable ASCII, no spaces/controls
  const parts = addr.split("@");
  if (parts.length !== 2) return undefined;
  const [local, domain] = parts as [string, string];
  if (local.length < 1 || local.length > 64 || !LOCAL_RE.test(local)) return undefined;
  if (domain.length > 253) return undefined;
  const labels = domain.split(".");
  if (labels.length < 2) return undefined;
  if (!labels.every((l) => LABEL_RE.test(l))) return undefined;
  if (!TLD_RE.test(labels[labels.length - 1] ?? "")) return undefined;
  return `${local}@${domain.toLowerCase()}`;
}

/**
 * Workspace privacy rules (docs/workspace.md §4). Pure functions, no I/O.
 *
 * The desktop app applies these before anything is stored or sent; the
 * CRM applies them again on every batch it receives, so a buggy or old
 * app version can't store more than the rules allow.
 *
 * KEEP IN SYNC with the CRM: crm-_-final/src/lib/workspace/privacy.ts (same code).
 */

export type Category = "portal" | "work" | "non_work" | "other";

export interface CategoryRules {
  portal: readonly string[];
  work: readonly string[];
  nonWork: readonly string[];
}

export const DEFAULT_RULES: CategoryRules = {
  portal: [
    "gst.gov.in",
    "incometax.gov.in",
    "mca.gov.in",
    "tdscpc.gov.in",
    "tin-nsdl.com",
    "protean-tinpan.com",
    "epfindia.gov.in",
    "esic.gov.in",
    "udyamregistration.gov.in",
    "fssai.gov.in",
    "ipindia.gov.in",
    "dgft.gov.in",
  ],
  work: [
    "deccanfilings.com",
    "google.com",
    "drive.google.com",
    "docs.google.com",
    "mail.google.com",
    "web.whatsapp.com",
    "icai.org",
  ],
  nonWork: [
    "youtube.com",
    "facebook.com",
    "instagram.com",
    "netflix.com",
    "primevideo.com",
    "hotstar.com",
    "x.com",
    "twitter.com",
    "reddit.com",
    "linkedin.com",
    "amazon.in",
    "flipkart.com",
    "cricbuzz.com",
  ],
};

const MAX_PATH = 500;
const MAX_TITLE = 300;

/** Does `domain` equal `rule` or sit under it (sub.rule)? */
export function domainMatches(domain: string, rule: string): boolean {
  const d = domain.toLowerCase();
  const r = rule.toLowerCase().replace(/^\.+/, "");
  return d === r || d.endsWith("." + r);
}

export function categorize(domain: string, rules: CategoryRules = DEFAULT_RULES): Category {
  if (rules.portal.some((r) => domainMatches(domain, r))) return "portal";
  // Non-work before work: "youtube.com" must not ride on a broad work rule.
  if (rules.nonWork.some((r) => domainMatches(domain, r))) return "non_work";
  if (rules.work.some((r) => domainMatches(domain, r))) return "work";
  return "other";
}

// Order matters: e-mail first (it can hold digits), GSTIN before PAN (a
// GSTIN contains a PAN), Aadhaar (12 digits) before phone (10 digits).
// Letter/digit boundaries, not \b: "_" counts as a word character for \b,
// so "ITRV_ABCDE1234F_2025.pdf" would slip through.
const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const GSTIN = /(?<![A-Z0-9])\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d](?![A-Z0-9])/gi;
const PAN = /(?<![A-Z0-9])[A-Z]{5}\d{4}[A-Z](?![A-Z0-9])/gi;
// "+91" numbers first: "+919876543210" is 12 digits and would read as Aadhaar.
const PHONE_INTL = /\+91[ -]?\d{5}[ -]?\d{5}(?!\d)/g;
const AADHAAR = /(?<!\d)\d{4}[ -]?\d{4}[ -]?\d{4}(?!\d)/g;
const PHONE = /(?<!\d)(?:91[ -])?\d{5}[ -]?\d{5}(?!\d)/g;

/** Replace PAN, Aadhaar, phone, e-mail and GSTIN with placeholders. */
export function maskSensitive(text: string): string {
  return text
    .replace(EMAIL, "[EMAIL]")
    .replace(GSTIN, "[GSTIN]")
    .replace(PAN, "[PAN]")
    .replace(PHONE_INTL, "[PHONE]")
    .replace(AADHAAR, "[AADHAAR]")
    .replace(PHONE, "[PHONE]");
}

export interface CleanUrl {
  domain: string;
  /** Only for portal domains; null otherwise. Never has a query or fragment. */
  path: string | null;
  category: Category;
}

/**
 * Domain + path from a URL, query string and fragment dropped. Path only
 * for portal domains, masked. Null for anything that isn't http(s)
 * (about:, file:, data:, chrome:, …): those aren't logged.
 */
export function cleanUrl(raw: string, rules: CategoryRules = DEFAULT_RULES): CleanUrl | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  const domain = u.hostname.toLowerCase().replace(/\.$/, "");
  if (!domain || domain.length > 253) return null;
  const category = categorize(domain, rules);
  let path: string | null = null;
  if (category === "portal") {
    let p = u.pathname || "/";
    try {
      p = decodeURIComponent(p);
    } catch {
      /* keep the encoded form */
    }
    path = maskSensitive(p).slice(0, MAX_PATH);
  }
  return { domain, path, category };
}

/** Masked title for portal pages; no title at all for other domains. */
export function cleanTitle(title: string | null | undefined, category: Category): string | null {
  if (category !== "portal" || !title) return null;
  const t = maskSensitive(title).replace(/\s+/g, " ").trim().slice(0, MAX_TITLE);
  return t || null;
}

/** Masked download name (size is logged separately). */
export function cleanFileName(name: string): string {
  return maskSensitive(name).slice(0, 200);
}

// Which pages may use the microphone, camera and screen sharing: only the
// CRM itself (Team Chat voice / video calls). Portal tabs, and anything else
// the CRM pane is sent to, never get them.

/** Allowed for every page. */
export const ALWAYS_ALLOWED = new Set(["clipboard-sanitized-write", "fullscreen"]);
/** Allowed only for the CRM's own pages. */
export const CRM_ONLY = new Set(["media", "display-capture"]);

export function sameOrigin(url: string | null | undefined, home: string): boolean {
  if (!url) return false;
  try {
    return new URL(url).origin === new URL(home).origin;
  } catch {
    return false;
  }
}

/** May this page have this permission? `crmUrl` is null for portal tabs. */
export function allowPermission(permission: string, pageUrl: string | null | undefined, crmUrl: string | null): boolean {
  if (ALWAYS_ALLOWED.has(permission)) return true;
  return CRM_ONLY.has(permission) && crmUrl !== null && sameOrigin(pageUrl, crmUrl);
}

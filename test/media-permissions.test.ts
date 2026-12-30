import { describe, expect, it } from "vitest";
import { allowPermission, sameOrigin } from "../src/shared/media-permissions";

const CRM = "https://crm.deccanfilings.com/dashboard";

describe("media permissions", () => {
  it("CRM pages may use microphone/camera and share the screen", () => {
    expect(allowPermission("media", "https://crm.deccanfilings.com/team-chat?room=x", CRM)).toBe(true);
    expect(allowPermission("display-capture", "https://crm.deccanfilings.com/", CRM)).toBe(true);
  });

  it("nothing else does", () => {
    expect(allowPermission("media", "https://evil.example/", CRM)).toBe(false);
    expect(allowPermission("media", "http://crm.deccanfilings.com/", CRM)).toBe(false);
    expect(allowPermission("media", "https://crm.deccanfilings.com.evil.example/", CRM)).toBe(false);
    expect(allowPermission("media", "https://services.gst.gov.in/", null)).toBe(false);
    expect(allowPermission("media", undefined, CRM)).toBe(false);
    expect(allowPermission("geolocation", "https://crm.deccanfilings.com/", CRM)).toBe(false);
    expect(allowPermission("notifications", "https://crm.deccanfilings.com/", CRM)).toBe(false);
  });

  it("the CRM opened in a tab gets them too; portals in tabs don't", () => {
    expect(allowPermission("media", "https://crm.deccanfilings.com/team-chat", CRM)).toBe(true);
    expect(allowPermission("media", "https://services.gst.gov.in/", CRM)).toBe(false);
    expect(allowPermission("display-capture", "https://www.incometax.gov.in/", CRM)).toBe(false);
  });

  it("clipboard and full screen stay allowed everywhere", () => {
    expect(allowPermission("fullscreen", "https://services.gst.gov.in/", null)).toBe(true);
    expect(allowPermission("clipboard-sanitized-write", "https://x.example/", null)).toBe(true);
  });

  it("origin check", () => {
    expect(sameOrigin("not a url", CRM)).toBe(false);
    expect(sameOrigin("https://crm.deccanfilings.com:443/x", CRM)).toBe(true);
  });
});

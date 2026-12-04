import { describe, expect, it } from "vitest";

import { categorize, cleanFileName, cleanTitle, cleanUrl, maskSensitive } from "../src/shared/privacy";

describe("maskSensitive", () => {
  it("masks PAN", () => {
    expect(maskSensitive("PAN ABCDE1234F filed")).toBe("PAN [PAN] filed");
    expect(maskSensitive("abcde1234f")).toBe("[PAN]");
  });
  it("masks GSTIN as a whole, not as a PAN inside it", () => {
    expect(maskSensitive("GSTIN 36ABCDE1234F1Z5 return")).toBe("GSTIN [GSTIN] return");
  });
  it("masks Aadhaar with and without spaces", () => {
    expect(maskSensitive("Aadhaar 1234 5678 9012")).toBe("Aadhaar [AADHAAR]");
    expect(maskSensitive("id 123456789012.")).toBe("id [AADHAAR].");
    expect(maskSensitive("1234-5678-9012")).toBe("[AADHAAR]");
  });
  it("masks phone numbers, 10 digits and +91", () => {
    expect(maskSensitive("call 9876543210")).toBe("call [PHONE]");
    expect(maskSensitive("call +91 9876543210 now")).toBe("call [PHONE] now");
    expect(maskSensitive("+919876543210")).toBe("[PHONE]");
    expect(maskSensitive("98765 43210")).toBe("[PHONE]");
  });
  it("masks e-mail addresses", () => {
    expect(maskSensitive("from a.b+x@example.co.in ok")).toBe("from [EMAIL] ok");
  });
  it("leaves ordinary text and short numbers alone", () => {
    expect(maskSensitive("GSTR-3B for March 2026, ARN 12345")).toBe("GSTR-3B for March 2026, ARN 12345");
  });
  it("masks several things in one string", () => {
    expect(maskSensitive("ABCDE1234F / 9876543210 / x@y.com")).toBe("[PAN] / [PHONE] / [EMAIL]");
  });
});

describe("categorize", () => {
  it("knows portals, work, non-work and other", () => {
    expect(categorize("services.gst.gov.in")).toBe("portal");
    expect(categorize("eportal.incometax.gov.in")).toBe("portal");
    expect(categorize("www.mca.gov.in")).toBe("portal");
    expect(categorize("www.tdscpc.gov.in")).toBe("portal");
    expect(categorize("docs.google.com")).toBe("work");
    expect(categorize("www.youtube.com")).toBe("non_work");
    expect(categorize("example.org")).toBe("other");
  });
  it("does not match look-alike domains", () => {
    expect(categorize("gst.gov.in.evil.com")).toBe("other");
    expect(categorize("notgst.gov.in")).toBe("other");
  });
});

describe("cleanUrl", () => {
  it("drops query strings and fragments from portal URLs", () => {
    expect(cleanUrl("https://services.gst.gov.in/services/auth/fowelcome?pan=ABCDE1234F#top")).toEqual({
      domain: "services.gst.gov.in",
      path: "/services/auth/fowelcome",
      category: "portal",
    });
  });
  it("keeps the domain only for non-portal sites", () => {
    expect(cleanUrl("https://www.google.com/search?q=secret+client")).toEqual({
      domain: "www.google.com",
      path: null,
      category: "work",
    });
    expect(cleanUrl("https://www.youtube.com/watch?v=abc")).toEqual({ domain: "www.youtube.com", path: null, category: "non_work" });
  });
  it("masks identifiers inside portal paths", () => {
    expect(cleanUrl("https://eportal.incometax.gov.in/iec/ABCDE1234F/view")?.path).toBe("/iec/[PAN]/view");
    expect(cleanUrl("https://www.mca.gov.in/a/x%40y.com")?.path).toBe("/a/[EMAIL]");
  });
  it("ignores non-web URLs", () => {
    expect(cleanUrl("about:blank")).toBeNull();
    expect(cleanUrl("file:///C:/secret.pdf")).toBeNull();
    expect(cleanUrl("data:text/html,hi")).toBeNull();
    expect(cleanUrl("not a url")).toBeNull();
  });
  it("lower-cases the host and drops the port", () => {
    expect(cleanUrl("HTTPS://Services.GST.gov.in:443/x")?.domain).toBe("services.gst.gov.in");
  });
});

describe("cleanTitle / cleanFileName", () => {
  it("keeps masked titles for portals only", () => {
    expect(cleanTitle("Return ABCDE1234F  |  GST", "portal")).toBe("Return [PAN] | GST");
    expect(cleanTitle("My bank statement", "other")).toBeNull();
    expect(cleanTitle("Some video", "non_work")).toBeNull();
    expect(cleanTitle("", "portal")).toBeNull();
  });
  it("masks download names", () => {
    expect(cleanFileName("ITRV_ABCDE1234F_2025.pdf")).toBe("ITRV_[PAN]_2025.pdf");
  });
});

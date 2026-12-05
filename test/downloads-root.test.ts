import { describe, expect, it } from "vitest";

import { pickDownloadsRoot } from "../src/shared/links";

const LOCAL = "C:/DF Workspace";
const DOCS = "C:/Users/me/OneDrive/Documents/DF Workspace";

describe("pickDownloadsRoot", () => {
  it("uses the local folder (outside OneDrive) when it can", () => {
    expect(pickDownloadsRoot([LOCAL, DOCS], () => true)).toBe(LOCAL);
  });
  it("falls back to Documents when the local folder can't be used", () => {
    expect(pickDownloadsRoot([LOCAL, DOCS], (d) => d !== LOCAL)).toBe(DOCS);
  });
  it("returns the last choice if nothing is usable", () => {
    expect(pickDownloadsRoot([LOCAL, DOCS], () => false)).toBe(DOCS);
  });
});

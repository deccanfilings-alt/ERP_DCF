import { describe, expect, it } from "vitest";

import { MAX_DOWNLOADS, formatBytes, parseDownloads, serializeDownloads, summarize, type DownloadRow } from "../src/shared/downloads";

const row = (o: Partial<DownloadRow> = {}): DownloadRow => ({
  id: 1,
  name: "GSTR3B.pdf",
  folder: "C:/Users/x/Documents/DF Workspace/Unsorted",
  file: "C:/Users/x/Documents/DF Workspace/Unsorted/GSTR3B.pdf",
  state: "completed",
  received: 10,
  total: 10,
  at: "2026-12-05T10:00:00.000Z",
  ...o,
});

describe("downloads list", () => {
  it("round-trips, and a download cut off by a restart shows as interrupted", () => {
    const back = parseDownloads(serializeDownloads([row(), row({ name: "b.pdf", state: "progressing", received: 3 })]));
    expect(back).toHaveLength(2);
    expect(back[0]).toMatchObject({ name: "GSTR3B.pdf", state: "completed" });
    expect(back[1]).toMatchObject({ name: "b.pdf", state: "interrupted", received: 3 });
  });
  it("ignores junk and keeps the newest", () => {
    expect(parseDownloads("{")).toEqual([]);
    expect(parseDownloads(JSON.stringify([5, null, { name: 1 }, { name: "a", file: "f", folder: "d", state: "weird" }]))).toMatchObject([{ name: "a", state: "interrupted" }]);
    const many = Array.from({ length: MAX_DOWNLOADS + 20 }, (_, i) => row({ name: `${i}.pdf` }));
    const kept = parseDownloads(serializeDownloads(many));
    expect(kept).toHaveLength(MAX_DOWNLOADS);
    expect(kept.at(-1)?.name).toBe(`${MAX_DOWNLOADS + 19}.pdf`);
  });
});

describe("summary for the button", () => {
  it("counts running downloads and their overall percent", () => {
    expect(summarize([row()])).toEqual({ active: 0, percent: null });
    expect(summarize([row({ state: "progressing", received: 25, total: 100 }), row({ state: "progressing", received: 75, total: 100 })])).toEqual({ active: 2, percent: 50 });
    expect(summarize([row({ state: "progressing", received: 5, total: 0 })])).toEqual({ active: 1, percent: null });
  });
  it("formats sizes", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(2 * 1048576)).toBe("2 MB");
  });
});

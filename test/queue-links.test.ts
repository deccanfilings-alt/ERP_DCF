import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { DurableQueue } from "../src/shared/queue";
import {
  addressToUrl,
  chromeUserAgent,
  deepLinkFromArgv,
  downloadFolderParts,
  isWebUrl,
  parseDeepLink,
  safeName,
  uniqueFileName,
} from "../src/shared/links";

const dirs: string[] = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "dfw-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe("DurableQueue", () => {
  it("survives a restart and forgets confirmed items", () => {
    const d = tmp();
    const q = new DurableQueue<{ id: string; v: number }>(d);
    q.add({ id: "a", v: 1 });
    q.add({ id: "b", v: 2 });
    q.add({ id: "a", v: 9 }); // same id: ignored
    q.remove(["a"]);
    q.close();

    const q2 = new DurableQueue<{ id: string; v: number }>(d);
    expect(q2.peek(10)).toEqual([{ id: "b", v: 2 }]);
    q2.close();
  });

  it("skips a torn last line from a crash", () => {
    const d = tmp();
    fs.writeFileSync(path.join(d, "pending.jsonl"), '{"t":"add","s":{"id":"a"}}\n{"t":"add","s":{"id":"b"');
    const q = new DurableQueue<{ id: string }>(d);
    expect(q.peek(10).map((x) => x.id)).toEqual(["a"]);
    q.close();
  });

  it("returns oldest first, up to the limit", () => {
    const q = new DurableQueue<{ id: string }>(tmp());
    for (let i = 0; i < 5; i++) q.add({ id: `s${i}` });
    expect(q.peek(3).map((x) => x.id)).toEqual(["s0", "s1", "s2"]);
    expect(q.size).toBe(5);
    q.close();
  });
});

describe("deep links", () => {
  const id = "0b6f8d2e-3c4a-4f5b-9a6c-1d2e3f4a5b6c";
  it("parses job links", () => {
    expect(parseDeepLink(`dfworkspace://job/${id}?portal=gst`)).toEqual({ jobId: id, portal: "gst" });
    expect(parseDeepLink(`dfworkspace://job/${id.toUpperCase()}/`)).toEqual({ jobId: id, portal: null });
    expect(parseDeepLink(`dfworkspace://job/${id}?portal=evil`)).toEqual({ jobId: id, portal: null });
  });
  it("reads open links, with an optional portal", () => {
    expect(parseDeepLink("dfworkspace://open")).toEqual({ jobId: null, portal: null });
    expect(parseDeepLink("dfworkspace://open/?portal=traces")).toEqual({ jobId: null, portal: "traces" });
    expect(parseDeepLink("dfworkspace://open?portal=evil")).toEqual({ jobId: null, portal: null });
  });
  it("rejects anything else", () => {
    expect(parseDeepLink("dfworkspace://job/not-a-uuid")).toBeNull();
    expect(parseDeepLink(`dfworkspace://open/${id}`)).toBeNull();
    expect(parseDeepLink("dfworkspace://close")).toBeNull();
    expect(parseDeepLink(`https://job/${id}`)).toBeNull();
    expect(parseDeepLink("garbage")).toBeNull();
  });
  it("finds the link in Windows argv", () => {
    expect(deepLinkFromArgv(["app.exe", "--flag", `dfworkspace://job/${id}?portal=mca`])?.portal).toBe("mca");
    expect(deepLinkFromArgv(["app.exe"])).toBeNull();
  });
});

describe("download folders", () => {
  it("uses client and job, made safe for Windows", () => {
    expect(downloadFolderParts({ id: "j", service_name: "GSTR-3B: March", website_order_id: "DCF-1", client_name: 'ABC "Traders"/Pvt.' })).toEqual([
      "ABC Traders Pvt",
      "DCF-1 - GSTR-3B March",
    ]);
    expect(downloadFolderParts(null)).toEqual(["Unsorted"]);
    expect(downloadFolderParts({ id: "j", service_name: "ITR", website_order_id: "X", client_name: null })[0]).toBe("No client");
  });
  it("avoids reserved names and path tricks", () => {
    expect(safeName("CON")).toBe("Unnamed");
    expect(safeName("..\\..\\Windows")).toBe(".. .. Windows");
    expect(safeName("")).toBe("Unnamed");
  });
  it("numbers duplicates", () => {
    const taken = new Set(["a.pdf", "a (2).pdf"]);
    expect(uniqueFileName("a.pdf", (n) => taken.has(n))).toBe("a (3).pdf");
    expect(uniqueFileName("b.pdf", (n) => taken.has(n))).toBe("b.pdf");
  });
});

describe("address bar and browser", () => {
  it("turns input into URLs", () => {
    expect(addressToUrl("gst.gov.in")).toBe("https://gst.gov.in");
    expect(addressToUrl("https://x.com/a")).toBe("https://x.com/a");
    expect(addressToUrl("localhost:1645")).toBe("http://localhost:1645");
    expect(addressToUrl("gstr 3b due date")).toBe("https://www.google.com/search?q=gstr%203b%20due%20date");
  });
  it("allows only web URLs", () => {
    expect(isWebUrl("https://a.in")).toBe(true);
    expect(isWebUrl("file:///C:/Windows")).toBe(false);
    expect(isWebUrl("javascript:alert(1)")).toBe(false);
  });
  it("builds a plain Chrome user agent", () => {
    expect(chromeUserAgent("140.0.7339.80")).toBe(
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
    );
  });
});

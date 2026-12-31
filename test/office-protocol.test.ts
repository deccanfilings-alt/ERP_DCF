import { describe, expect, it } from "vitest";
import {
  allowed,
  cleanFileName,
  cleanRelPath,
  decodeFrame,
  encodeFrame,
  isHiddenName,
  isInside,
  matchesSearch,
  parseReq,
  sortEntries,
  uniqueName,
} from "../src/shared/office-protocol";

describe("office files: paths", () => {
  it("clean paths inside a shared folder", () => {
    expect(cleanRelPath("")).toEqual([]);
    expect(cleanRelPath("ABC Traders/GST 2026\\March.pdf")).toEqual(["ABC Traders", "GST 2026", "March.pdf"]);
    expect(cleanRelPath("./a//b")).toEqual(["a", "b"]);
  });

  it("refuses anything that could leave the folder", () => {
    for (const bad of ["..", "a/../../Windows", "C:\\Windows", "a/b:secret", "con", "aux.txt", "a/b. ", "x\u0000y", 5, null]) {
      expect(cleanRelPath(bad)).toBeNull();
    }
    expect(cleanRelPath("a".repeat(1001))).toBeNull();
  });

  it("upload names: one plain segment", () => {
    expect(cleanFileName("  GSTR-3B.pdf ")).toBe("GSTR-3B.pdf");
    expect(cleanFileName("a/b.pdf")).toBe("a_b.pdf");
    expect(cleanFileName("..")).toBeNull();
    expect(cleanFileName("x:y")).toBeNull();
  });

  it("inside the folder: real paths, any case", () => {
    expect(isInside("D:\\Clients", "D:\\Clients")).toBe(true);
    expect(isInside("D:\\Clients", "d:\\clients\\ABC\\a.pdf")).toBe(true);
    expect(isInside("D:\\Clients", "D:\\Clients2\\a.pdf")).toBe(false);
    expect(isInside("D:\\Clients\\", "D:\\Salaries")).toBe(false);
  });

  it("hidden names and taken names", () => {
    expect(isHiddenName("~$Book1.xlsx")).toBe(true);
    expect(isHiddenName("desktop.ini")).toBe(true);
    expect(isHiddenName("a.pdf.dfw-part")).toBe(true);
    expect(isHiddenName("GST.pdf")).toBe(false);
    const taken = new Set(["GST.pdf", "GST (2).pdf"]);
    expect(uniqueName("GST.pdf", (n) => taken.has(n))).toBe("GST (3).pdf");
    expect(uniqueName("README", (n) => n === "README")).toBe("README (2)");
    expect(uniqueName("new.xlsx", () => false)).toBe("new.xlsx");
  });
});

describe("office files: messages", () => {
  it("binary frames round-trip", () => {
    const f = encodeFrame(7, 3, 65536 * 9, new Uint8Array([1, 2, 3]));
    expect(decodeFrame(f.buffer as ArrayBuffer)).toMatchObject({ id: 7, handle: 3, offset: 589824 });
    expect(Array.from(decodeFrame(f)!.data)).toEqual([1, 2, 3]);
    expect(decodeFrame(new Uint8Array(4))).toBeNull();
  });

  it("requests", () => {
    expect(parseReq('{"t":"req","id":1,"op":"list","folder":"x","path":""}')).toMatchObject({ op: "list" });
    expect(parseReq('{"t":"res","id":1}')).toBeNull();
    expect(parseReq("not json")).toBeNull();
  });

  it("folders first, numbers in order", () => {
    const e = (name: string, dir = false) => ({ name, dir, size: 0, mtime: 0 });
    expect(sortEntries([e("b 10.pdf"), e("Zeta", true), e("b 9.pdf"), e("alpha", true)]).map((x) => x.name)).toEqual([
      "alpha",
      "Zeta",
      "b 9.pdf",
      "b 10.pdf",
    ]);
  });

  it("search and view-only", () => {
    expect(matchesSearch("ABC Traders GSTR-3B March.pdf", "abc march")).toBe(true);
    expect(matchesSearch("ABC.pdf", "abc xyz")).toBe(false);
    expect(matchesSearch("ABC.pdf", "  ")).toBe(false);
    const viewOnly = { id: "f", name: "Salaries", view_only: true };
    expect(allowed(viewOnly, "open")).toBe(true);
    expect(allowed(viewOnly, "download")).toBe(false);
    expect(allowed(viewOnly, "upload")).toBe(false);
    expect(allowed(undefined, "open")).toBe(false);
  });
});

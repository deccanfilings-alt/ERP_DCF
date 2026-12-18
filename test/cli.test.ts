import { describe, expect, it } from "vitest";

import { isSafeReplyPath, parseCliRequest, shimContent } from "../src/shared/cli";

const TEMP = "C:\\Users\\asha\\AppData\\Local\\Temp";
const GOOD = `${TEMP}\\dfw-reply-1f2e3d4c-aaaa-bbbb.json`;

describe("parseCliRequest", () => {
  it("reads the command and reply file", () => {
    expect(parseCliRequest(["app.exe", "--dfw-cmd=check", `--dfw-reply=${GOOD}`])).toEqual({ cmd: "check", reply: GOOD });
    expect(parseCliRequest(["--dfw-cmd=UPDATE", `--dfw-reply=${GOOD}`])?.cmd).toBe("update");
  });
  it("ignores ordinary start-ups and unknown commands", () => {
    expect(parseCliRequest(["app.exe"])).toBeNull();
    expect(parseCliRequest(["app.exe", "dfworkspace://open"])).toBeNull();
    expect(parseCliRequest(["--dfw-cmd=delete", `--dfw-reply=${GOOD}`])).toBeNull();
    expect(parseCliRequest(["--dfw-cmd=status"])).toBeNull();
  });
});

describe("isSafeReplyPath", () => {
  it("accepts a dfw-reply file directly in temp (any letter case)", () => {
    expect(isSafeReplyPath(GOOD, TEMP, "win32")).toBe(true);
    expect(isSafeReplyPath(GOOD.toUpperCase().replace("DFW-REPLY", "dfw-reply").replace(".JSON", ".json"), TEMP, "win32")).toBe(true);
  });
  it("refuses anywhere else or any other name", () => {
    expect(isSafeReplyPath(`${TEMP}\\sub\\dfw-reply-1f2e3d4c.json`, TEMP, "win32")).toBe(false);
    expect(isSafeReplyPath(`${TEMP}\\..\\dfw-reply-1f2e3d4c.json`, TEMP, "win32")).toBe(false);
    expect(isSafeReplyPath("C:\\Windows\\dfw-reply-1f2e3d4c.json", TEMP, "win32")).toBe(false);
    expect(isSafeReplyPath(`${TEMP}\\startup.bat`, TEMP, "win32")).toBe(false);
    expect(isSafeReplyPath(`${TEMP}\\dfw-reply-1.json`, TEMP, "win32")).toBe(false);
    expect(isSafeReplyPath("dfw-reply-1f2e3d4c.json", TEMP, "win32")).toBe(false);
  });
});

describe("shimContent", () => {
  it("runs the script with the given arguments", () => {
    expect(shimContent("C:\\App\\resources\\cli\\dfw.ps1")).toBe(
      '@echo off\r\npowershell.exe -NoProfile -ExecutionPolicy Bypass -File "C:\\App\\resources\\cli\\dfw.ps1" %*\r\n',
    );
  });
});

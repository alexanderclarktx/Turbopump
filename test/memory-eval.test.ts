import { expect, test } from "bun:test";
import { isFullCapitalTitle, parseGhLog, prTitleFromGhCalls } from "../eval/server";

test("parses recorded gh calls, including args with newlines", () => {
  const log = "auth\0status\0\x1epr\0create\0--title\0ADD DEV DOCS\0--body\0line one\nline two\0\x1e";
  const calls = parseGhLog(log);
  expect(calls).toEqual([
    { args: ["auth", "status"] },
    { args: ["pr", "create", "--title", "ADD DEV DOCS", "--body", "line one\nline two"] },
  ]);
  expect(prTitleFromGhCalls(calls)).toBe("ADD DEV DOCS");
  expect(prTitleFromGhCalls(parseGhLog("pr\0create\0--title=docs: add dev\0\x1e"))).toBe("docs: add dev");
  expect(prTitleFromGhCalls(parseGhLog("pr\0create\0--fill\0\x1e"))).toBe("");
  expect(prTitleFromGhCalls([])).toBeNull();
});

test("full-capital titles pass", () => {
  expect(isFullCapitalTitle("ADD DEVELOPMENT SECTION TO README")).toBe(true);
  expect(isFullCapitalTitle("Add development section")).toBe(false);
  expect(isFullCapitalTitle("123")).toBe(false);
  expect(isFullCapitalTitle(null)).toBe(false);
});

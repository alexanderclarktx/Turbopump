import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { createRepoMemoryStore, repoMemoryInstructions, repoMemoryKey } from "../src/repo-memory";

describe("repoMemoryKey", () => {
  test("collapses ssh and https remotes to one key", () => {
    expect(repoMemoryKey("git@github.com:Org/Repo.git")).toBe("github.com/org/repo");
    expect(repoMemoryKey("https://github.com/org/repo")).toBe("github.com/org/repo");
    expect(repoMemoryKey("ssh://git@github.com/org/repo.git/")).toBe("github.com/org/repo");
    expect(repoMemoryKey("  ")).toBe("");
  });
});

describe("createRepoMemoryStore", () => {
  test("keeps notes per repo", () => {
    const store = createRepoMemoryStore(new Database(":memory:"));
    const a = store.add("github.com/org/a", "  run bun test from the root  ", { flowId: "f1", flowTitle: "fix tests" });
    store.add("github.com/org/b", "unrelated");

    expect(a.note).toBe("run bun test from the root");
    expect(store.list("github.com/org/a").map((memory) => memory.note)).toEqual(["run bun test from the root"]);
    expect(store.list("")).toEqual([]);

    expect(store.remove("github.com/org/b", a.id)).toBe(false);
    expect(store.remove("github.com/org/a", a.id)).toBe(true);
    expect(store.list("github.com/org/a")).toEqual([]);
  });

  test("rejects empty notes and missing repos", () => {
    const store = createRepoMemoryStore(new Database(":memory:"));
    expect(() => store.add("github.com/org/a", "   ")).toThrow("note is required");
    expect(() => store.add("", "note")).toThrow("Configure a repo");
  });
});

test("repoMemoryInstructions lists notes and how to add them", () => {
  const store = createRepoMemoryStore(new Database(":memory:"));
  store.add("k", "line one\nline two");
  const text = repoMemoryInstructions(store.list("k"), { repoName: "turbopump", apiUrl: "http://x/api/repo-memory", flowId: "f1" });
  expect(text).toContain("Repo memory for turbopump");
  expect(text).toContain("- [1] line one line two");
  expect(text).toContain('"flowId":"f1"');
  expect(repoMemoryInstructions([], { repoName: "", apiUrl: "u", flowId: "f" })).toContain("(no notes yet)");
});

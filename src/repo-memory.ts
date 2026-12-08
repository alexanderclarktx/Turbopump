import type { Database } from "bun:sqlite";

export type RepoMemory = {
  id: number;
  repoKey: string;
  note: string;
  flowId: string;
  flowTitle: string;
  createdAt: string;
};

export const repoMemoryNoteMaxLength = 2000;

// Collapse the different spellings of a remote (ssh, https, trailing .git) to
// one key so notes follow the repo rather than the exact url in settings.
export function repoMemoryKey(repoUrl: string) {
  const trimmed = repoUrl.trim();
  if (!trimmed) return "";
  const scp = /^[\w.-]+@([^:/]+):(.+)$/.exec(trimmed);
  let key = scp ? `${scp[1]}/${scp[2]}` : trimmed.replace(/^[a-z+]+:\/\//i, "").replace(/^[^@/]+@/, "");
  key = key.replace(/\.git\/?$/i, "").replace(/\/+$/, "");
  return key.toLowerCase();
}

export function normalizeRepoMemoryNote(value: unknown) {
  if (typeof value !== "string" || !value.trim()) throw new Error("note is required.");
  const note = value.trim();
  if (note.length > repoMemoryNoteMaxLength) {
    throw new Error(`note must be ${repoMemoryNoteMaxLength} characters or fewer.`);
  }
  return note;
}

export function createRepoMemoryStore(db: Database) {
  db.exec(`
    create table if not exists repo_memories (
      id integer primary key autoincrement,
      repoKey text not null,
      note text not null,
      flowId text not null default '',
      flowTitle text not null default '',
      createdAt text not null
    );
    create index if not exists repo_memories_repo_key_id_idx on repo_memories(repoKey, id);
  `);
  const listStmt = db.query("select * from repo_memories where repoKey = ? order by id asc");
  const insertStmt = db.query(
    "insert into repo_memories (repoKey, note, flowId, flowTitle, createdAt) values (?, ?, ?, ?, ?) returning *",
  );
  const deleteStmt = db.query("delete from repo_memories where id = ? and repoKey = ?");

  return {
    list(repoKey: string) {
      if (!repoKey) return [];
      return listStmt.all(repoKey) as RepoMemory[];
    },
    add(repoKey: string, note: string, source: { flowId?: string; flowTitle?: string } = {}) {
      if (!repoKey) throw new Error("Configure a repo before saving memories.");
      return insertStmt.get(
        repoKey,
        normalizeRepoMemoryNote(note),
        source.flowId ?? "",
        source.flowTitle ?? "",
        new Date().toISOString(),
      ) as RepoMemory;
    },
    remove(repoKey: string, id: number) {
      return deleteStmt.run(id, repoKey).changes > 0;
    },
  };
}

export function repoMemoryInstructions(memories: RepoMemory[], options: { repoName: string; apiUrl: string; flowId: string }) {
  const lines = [
    `Repo memory for ${options.repoName || "this repo"} (notes shared by every Turbopump session on this repo):`,
    ...(memories.length
      ? memories.map((memory) => `- [${memory.id}] ${memory.note.replace(/\s*\n\s*/g, " ")}`)
      : ["- (no notes yet)"]),
    "",
    "Save a note when you learn something durable and non-obvious that future sessions on this repo should know",
    "(build/test quirks, conventions, gotchas, where things live). Keep notes to one or two sentences and don't",
    "duplicate existing ones. Don't save task-specific progress.",
    `- add: curl -s -X POST ${options.apiUrl} -H 'content-type: application/json' -d '{"note":"...","flowId":"${options.flowId}"}'`,
    `- remove an outdated note: curl -s -X DELETE ${options.apiUrl}/<id>`,
    `- list current notes: curl -s ${options.apiUrl}`,
  ];
  return lines.join("\n");
}

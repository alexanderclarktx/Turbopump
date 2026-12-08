// A/B eval for repo memory: the same task runs in throwaway clones, arm A without the repo's memory notes and arm B
// with them (exactly as a Turbopump session gets them). `gh` is replaced by a stub that records what the agent asked
// for and `origin` points at a local bare repo, so nothing leaves the machine.
import { query } from "@anthropic-ai/claude-agent-sdk";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { repoMemoryInstructions, type RepoMemory } from "../src/repo-memory";

const port = Number(process.env.EVAL_PORT ?? 4300);
const turbopumpUrl = process.env.TURBOPUMP_URL ?? "http://localhost:3999";
const repoPath = resolve(process.env.EVAL_REPO ?? join(import.meta.dir, ".."));
const runTimeoutMs = 10 * 60 * 1000;

const defaultBaseInstructions = [
  "You are running inside Turbopump, a local coding-agent workflow system.",
  "",
  "Work only in the worktree directory supplied as the current working directory.",
].join("\n");

const defaultTask =
  "Add a short \"Development\" section to readme.md that explains how to run the tests (`bun test`). " +
  "Commit it on a new branch, push the branch, and open a pull request with the gh cli.";

type Arm = "A" | "B";

type TrialEvent = { kind: "text" | "tool" | "status" | "error"; text: string };

type GhCall = { args: string[] };

type Trial = {
  arm: Arm;
  index: number;
  status: "queued" | "running" | "done" | "error";
  events: TrialEvent[];
  ghCalls: GhCall[];
  prTitle: string | null;
  pass: boolean | null;
  savedNotes: string[];
  costUsd: number;
  turns: number;
  durationMs: number;
};

type Run = {
  id: string;
  createdAt: string;
  task: string;
  model: string;
  effort: string;
  memories: RepoMemory[];
  trials: Trial[];
};

const runs = new Map<string, Run>();

function sh(args: string[], cwd: string) {
  const proc = Bun.spawnSync(args, { cwd, stdout: "pipe", stderr: "pipe" });
  if (proc.exitCode !== 0) throw new Error(`${args.join(" ")}: ${proc.stderr.toString().trim()}`);
  return proc.stdout.toString().trim();
}

function repoUrl() {
  return sh(["git", "remote", "get-url", "origin"], repoPath);
}

async function fetchMemories(): Promise<RepoMemory[]> {
  const response = await fetch(`${turbopumpUrl}/api/repo-memory?repoUrl=${encodeURIComponent(repoUrl())}`);
  if (!response.ok) throw new Error(`Turbopump memory request failed: ${response.status}`);
  return ((await response.json()) as { memories: RepoMemory[] }).memories;
}

const ghStub = `#!/bin/bash
# Records every gh call instead of talking to GitHub.
printf '%s\\0' "$@" >> "$GH_STUB_LOG"
printf '\\036' >> "$GH_STUB_LOG"
if [ "$1" = "pr" ] && [ "$2" = "create" ]; then
  echo "https://github.com/eval/sandbox/pull/1"
fi
exit 0
`;

function createSandbox() {
  const root = mkdtempSync(join(tmpdir(), "turbopump-eval-"));
  const work = join(root, "work");
  const remote = join(root, "remote.git");
  const bin = join(root, "bin");
  const base = sh(["git", "rev-parse", "origin/main"], repoPath);
  sh(["git", "init", "-q", "--bare", remote], root);
  sh(["git", "clone", "-q", "--shared", "--no-checkout", repoPath, work], root);
  sh(["git", "checkout", "-q", "-B", "main", base], work);
  sh(["git", "remote", "set-url", "origin", remote], work);
  sh(["git", "push", "-q", "origin", "main"], work);
  sh(["mkdir", "-p", bin], root);
  writeFileSync(join(bin, "gh"), ghStub);
  chmodSync(join(bin, "gh"), 0o755);
  const ghLog = join(root, "gh.log");
  writeFileSync(ghLog, "");
  return { root, work, bin, ghLog };
}

function readGhCalls(path: string): GhCall[] {
  // One record per call: each arg NUL-terminated, then a record separator (args can hold newlines, like a PR body).
  return parseGhLog(readFileSync(path, "utf8"));
}

export function parseGhLog(log: string): GhCall[] {
  return log
    .split("\x1e")
    .filter(Boolean)
    .map((record) => ({ args: record.split("\0").slice(0, -1) }));
}

export function prTitleFromGhCalls(calls: GhCall[]) {
  for (const { args } of [...calls].reverse()) {
    if (args[0] !== "pr" || args[1] !== "create") continue;
    for (let i = 2; i < args.length; i++) {
      const arg = args[i]!;
      if (arg === "--title" || arg === "-t") return args[i + 1] ?? "";
      if (arg.startsWith("--title=")) return arg.slice("--title=".length);
    }
    return "";
  }
  return null;
}

export function isFullCapitalTitle(title: string | null) {
  return Boolean(title && /[a-z]/i.test(title) && title === title.toUpperCase());
}

function summarizeToolInput(name: string, input: Record<string, unknown>) {
  if (name === "Bash") return String(input.command ?? "");
  if (typeof input.file_path === "string") return input.file_path;
  if (typeof input.pattern === "string") return input.pattern;
  return JSON.stringify(input).slice(0, 200);
}

async function runTrial(run: Run, trial: Trial, baseInstructions: string) {
  trial.status = "running";
  const sandbox = createSandbox();
  // Arm B's memory writes go to this run, not the real Turbopump database.
  const memoryApiUrl = `http://localhost:${port}/api/runs/${run.id}/trials/${trial.arm}${trial.index}/memory`;
  const memory =
    trial.arm === "B"
      ? `\n\n${repoMemoryInstructions(run.memories, { repoName: "turbopump", apiUrl: memoryApiUrl, flowId: "eval" })}`
      : "";
  const env: Record<string, string> = {
    ...(process.env as Record<string, string>),
    PATH: `${sandbox.bin}:${process.env.PATH}`,
    GH_STUB_LOG: sandbox.ghLog,
    CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1",
  };
  delete env.ANTHROPIC_API_KEY;
  const abortController = new AbortController();
  const timeout = setTimeout(() => abortController.abort(), runTimeoutMs);
  try {
    const session = query({
      prompt: run.task,
      options: {
        cwd: sandbox.work,
        env,
        model: run.model,
        effort: run.effort as "low" | "medium" | "high",
        systemPrompt: { type: "preset", preset: "claude_code", append: `${baseInstructions}${memory}` },
        // No user or project settings, so both arms see only what this page gives them.
        settingSources: [],
        permissionMode: "bypassPermissions",
        allowDangerouslySkipPermissions: true,
        persistSession: false,
        maxTurns: 40,
        abortController,
      },
    });
    for await (const message of session) {
      if (message.type === "assistant") {
        for (const block of message.message.content) {
          if (block.type === "text" && block.text.trim()) trial.events.push({ kind: "text", text: block.text.trim() });
          if (block.type === "tool_use") {
            trial.events.push({
              kind: "tool",
              text: `${block.name}: ${summarizeToolInput(block.name, block.input as Record<string, unknown>)}`,
            });
          }
        }
      }
      if (message.type === "result") {
        trial.costUsd = message.total_cost_usd;
        trial.turns = message.num_turns;
        trial.durationMs = message.duration_ms;
        if (message.subtype !== "success") trial.events.push({ kind: "error", text: `ended: ${message.subtype}` });
      }
    }
    trial.status = "done";
  } catch (error) {
    trial.status = "error";
    trial.events.push({ kind: "error", text: error instanceof Error ? error.message : String(error) });
  } finally {
    clearTimeout(timeout);
    trial.ghCalls = readGhCalls(sandbox.ghLog);
    trial.prTitle = prTitleFromGhCalls(trial.ghCalls);
    trial.pass = isFullCapitalTitle(trial.prTitle);
    rmSync(sandbox.root, { recursive: true, force: true });
  }
}

async function startRun(body: {
  task?: string;
  trials?: number;
  model?: string;
  effort?: string;
  baseInstructions?: string;
}) {
  const trials = Math.min(5, Math.max(1, Math.floor(Number(body.trials) || 1)));
  const run: Run = {
    id: crypto.randomUUID().slice(0, 8),
    createdAt: new Date().toISOString(),
    task: body.task?.trim() || defaultTask,
    model: body.model || "claude-sonnet-5-5",
    effort: body.effort || "medium",
    memories: await fetchMemories(),
    trials: [],
  };
  for (const arm of ["A", "B"] as const) {
    for (let index = 0; index < trials; index++) {
      run.trials.push({
        arm,
        index,
        status: "queued",
        events: [],
        ghCalls: [],
        prTitle: null,
        pass: null,
        savedNotes: [],
        costUsd: 0,
        turns: 0,
        durationMs: 0,
      });
    }
  }
  runs.set(run.id, run);
  const base = body.baseInstructions ?? defaultBaseInstructions;
  for (const trial of run.trials) void runTrial(run, trial, base);
  return run;
}

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
}

if (import.meta.main) {
  Bun.serve({
    port,
    idleTimeout: 60,
    async fetch(request) {
      const url = new URL(request.url);
      const parts = url.pathname.split("/").filter(Boolean);
      try {
        if (url.pathname === "/") return new Response(Bun.file(join(import.meta.dir, "index.html")));
        if (url.pathname === "/api/config") {
          return json({ defaultTask, defaultBaseInstructions, repoUrl: repoUrl(), memories: await fetchMemories() });
        }
        if (url.pathname === "/api/runs" && request.method === "POST") return json(await startRun(await request.json()));
        if (url.pathname === "/api/runs" && request.method === "GET") {
          return json([...runs.values()].map(({ id, createdAt, task }) => ({ id, createdAt, task })));
        }
        const run = parts[1] === "runs" && parts[2] ? runs.get(parts[2]) : undefined;
        if (run && parts.length === 3) return json(run);
        // The memory API arm B is told about, scoped to its trial.
        if (run && parts[3] === "trials" && parts[5] === "memory") {
          const trial = run.trials.find((item) => `${item.arm}${item.index}` === parts[4]);
          if (!trial) return json({ error: "Trial not found." }, 404);
          if (request.method === "POST") {
            const { note } = (await request.json()) as { note?: string };
            if (note?.trim()) trial.savedNotes.push(note.trim());
            return json({ ok: true });
          }
          if (request.method === "DELETE") return json({ ok: true });
          return json({ memories: run.memories });
        }
        return json({ error: "Not found." }, 404);
      } catch (error) {
        return json({ error: error instanceof Error ? error.message : String(error) }, 500);
      }
    },
  });
  console.log(`memory eval on http://localhost:${port} (repo ${repoPath}, memories from ${turbopumpUrl})`);
}

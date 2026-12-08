import { api } from "./net.js";
import { els, state } from "./state.js";

const dateFormatter = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });

export function setRepoMemories(memories) {
  state.repoMemories = Array.isArray(memories) ? memories : [];
  renderRepoMemories();
}

function memoryItem(memory) {
  const item = document.createElement("li");
  item.className = "memory-item";
  item.dataset.memoryId = String(memory.id);

  const note = document.createElement("p");
  note.className = "memory-note";
  note.textContent = memory.note;

  const meta = document.createElement("div");
  meta.className = "memory-meta";
  const source = document.createElement("span");
  const created = new Date(memory.createdAt);
  const date = Number.isNaN(created.getTime()) ? "" : dateFormatter.format(created);
  source.textContent = [memory.flowTitle, date].filter(Boolean).join(" · ");

  const remove = document.createElement("button");
  remove.type = "button";
  remove.className = "memory-remove";
  remove.setAttribute("aria-label", "Forget note");
  remove.textContent = "×";

  meta.append(source, remove);
  item.append(note, meta);
  return item;
}

export function renderRepoMemories() {
  const memories = state.repoMemories;
  els.memoryCount.textContent = memories.length ? String(memories.length) : "";
  els.memoryEmpty.hidden = memories.length > 0;
  els.memoryList.replaceChildren(...memories.map(memoryItem));
}

export async function handleMemoryListClick(event) {
  const button = event.target.closest(".memory-remove");
  if (!button) return;
  const id = button.closest(".memory-item")?.dataset.memoryId;
  if (!id) return;
  button.disabled = true;
  try {
    await api(`/api/repo-memory/${encodeURIComponent(id)}`, { method: "DELETE" });
  } catch {
    button.disabled = false;
  }
}

export async function handleMemoryFormSubmit(event) {
  event.preventDefault();
  const note = els.memoryInput.value.trim();
  if (!note) return;
  els.memoryInput.disabled = true;
  try {
    await api("/api/repo-memory", { method: "POST", body: JSON.stringify({ note }) });
    els.memoryInput.value = "";
  } finally {
    els.memoryInput.disabled = false;
    els.memoryInput.focus({ preventScroll: true });
  }
}

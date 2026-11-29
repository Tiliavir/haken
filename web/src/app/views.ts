/**
 * Views: what a list, a label view or a smart list shows, and in which
 * order a drop there is written. The UI renders these and the service
 * reorders by them, so both see the same tasks. Never stored on the server
 * (chapter 8).
 */
import { byCodeUnit } from "../domain/compare.js";
import { HakenError } from "../domain/errors.js";
import { asFocusOrder, compareFocus, type FocusPart } from "../domain/focus.js";
import { sortLabels } from "../domain/labels.js";
import { compareTasks } from "../domain/order.js";
import type { Due, TaskView } from "../domain/vtodo.js";
import type { ListItem, Snapshot, TaskItem } from "./service.js";

export type SmartId = "focus" | "important" | "planned" | "all";
export const SMART: readonly SmartId[] = ["focus", "important", "planned", "all"];

/** A view: a smart list, a list or a label. */
export type ListId =
  | { readonly kind: "smart"; readonly id: SmartId }
  | { readonly kind: "list"; readonly href: string }
  | { readonly kind: "label"; readonly name: string };

/** Device-local calendar date `YYYY-MM-DD`. */
export function localDate(instant: number): string {
  const d = new Date(instant);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function dueDate(due: Due): string {
  return due.kind === "date" ? due.date : localDate(due.instant);
}

function open(item: TaskItem): boolean {
  return item.view !== null && !item.view.done;
}

/** Due today or overdue, open. */
export function dueNow(item: TaskItem, today: string): boolean {
  const v = item.view;
  return v !== null && !v.done && v.due !== null && dueDate(v.due) <= today;
}

/**
 * *Focus*: first everything due today or overdue (oldest due date first),
 * then the tasks the user put on Focus (most recently added first). The
 * second part does not reset at midnight; a task stays until it is taken
 * off. Completed: tasks completed today that were due or put on Focus.
 */
export interface FocusParts {
  readonly due: TaskItem[];
  readonly picked: TaskItem[];
  readonly completed: TaskItem[];
}

/**
 * *Focus*: first everything due today or overdue, then the tasks the user put
 * on Focus; each part in its own order (manual, else by due date or by the day
 * added). No reset at midnight. Completed: tasks completed today that were due
 * or on Focus.
 */
export function focusParts(snapshot: Snapshot, now: number): FocusParts {
  const today = localDate(now);
  const all = snapshot.lists.filter((l) => !l.errorlogs).flatMap((l) => l.tasks);
  const byPart = (part: FocusPart) => (a: TaskItem, b: TaskItem) =>
    a.view === null || b.view === null ? 0 : compareFocus(part)(a.view, b.view);
  const due = all.filter((t) => dueNow(t, today)).sort(byPart("due"));
  const picked = all
    .filter((t) => t.view !== null && !t.view.done && t.view.focus !== null && !dueNow(t, today))
    .sort(byPart("picked"));
  const completed = all.filter((t) => {
    const v = t.view;
    if (v === null || !v.done || v.completedAt === null || localDate(v.completedAt) !== today)
      return false;
    return v.focus !== null || (v.due !== null && dueDate(v.due) <= today);
  });
  return { due, picked, completed };
}

/** One group of *Quick add*: `list` is the list's name for the list groups, else `null`. */
export interface QuickAddGroup {
  readonly kind: "dueSoon" | "important" | "list";
  readonly list: string | null;
  readonly tasks: readonly TaskItem[];
}

const DUE_SOON_DAYS = 7;

function dueKey(due: Due): number {
  if (due.kind === "date-time") return due.instant;
  const [y, m, d] = due.date.split("-").map(Number) as [number, number, number];
  return new Date(y, m - 1, d).getTime();
}

/**
 * *Quick add* in *Focus*: the open tasks not yet in Focus, each once, in the
 * first group it matches: due in the next 7 days (by due date), important,
 * then by list (list order, task order). `query` filters by title, ignoring case.
 */
export function quickAddGroups(snapshot: Snapshot, now: number, query: string): QuickAddGroup[] {
  const today = localDate(now);
  const d = new Date(now);
  const limit = localDate(
    new Date(d.getFullYear(), d.getMonth(), d.getDate() + DUE_SOON_DAYS).getTime(),
  );
  const needle = query.trim().toLocaleLowerCase();
  const lists = snapshot.lists.filter((l) => !l.errorlogs);
  const candidate = (t: TaskItem): boolean =>
    t.view !== null &&
    !t.view.done &&
    t.view.focus === null &&
    !dueNow(t, today) &&
    t.view.summary.toLocaleLowerCase().includes(needle);
  const soon = (t: TaskItem): boolean =>
    t.view !== null && t.view.due !== null && dueDate(t.view.due) <= limit;
  const key = (t: TaskItem): number => (t.view?.due ? dueKey(t.view.due) : 0);
  const all = lists.flatMap((l) => l.tasks.filter(candidate));
  const dueSoon = all.filter(soon).sort((a, b) => {
    const k = key(a) - key(b);
    return k === 0 ? byCodeUnit(a.href, b.href) : k;
  });
  const important = all.filter((t) => !soon(t) && t.view?.important === true);
  const rest = (t: TaskItem): boolean => !soon(t) && t.view?.important !== true;
  const groups: QuickAddGroup[] = [
    { kind: "dueSoon", list: null, tasks: dueSoon },
    { kind: "important", list: null, tasks: important },
    ...lists.map((l) => ({
      kind: "list" as const,
      list: l.name,
      tasks: l.tasks.filter((t) => candidate(t) && rest(t)),
    })),
  ];
  return groups.filter((g) => g.tasks.length > 0);
}

export function focusTasks(snapshot: Snapshot, now: number): TaskItem[] {
  const p = focusParts(snapshot, now);
  return [...p.due, ...p.picked, ...p.completed];
}

function matches(id: SmartId, item: TaskItem, today: string): boolean {
  const v = item.view;
  if (v === null) return false;
  switch (id) {
    case "focus":
      return dueNow(item, today);
    case "important":
      return !v.done && v.important;
    case "planned":
      return !v.done && v.due !== null;
    case "all":
      return true;
  }
}

export interface ShownList {
  readonly title: string | null;
  readonly smart: SmartId | null;
  /** Set for a label view. */
  readonly label: string | null;
  readonly list: ListItem | null;
  readonly tasks: readonly TaskItem[];
  readonly openCount: number;
  /** Manual order: in a real list and in a label view. */
  readonly sortable: boolean;
}

export function smartTasks(snapshot: Snapshot, id: SmartId, now: number): TaskItem[] {
  if (id === "focus") return focusTasks(snapshot, now);
  const today = localDate(now);
  const all = snapshot.lists
    .filter((l) => !l.errorlogs)
    .flatMap((l) => l.tasks.filter((t) => matches(id, t, today)));
  if (id === "planned") {
    return all.sort((a, b) => {
      const da = a.view?.due ? dueDate(a.view.due) : "";
      const db = b.view?.due ? dueDate(b.view.due) : "";
      return byCodeUnit(da, db);
    });
  }
  return all;
}

export function smartCount(snapshot: Snapshot, id: SmartId, now: number): number {
  return smartTasks(snapshot, id, now).filter(open).length;
}

export function show(snapshot: Snapshot, id: ListId, now: number): ShownList | null {
  if (id.kind === "smart") {
    const tasks = smartTasks(snapshot, id.id, now);
    return {
      title: null,
      smart: id.id,
      label: null,
      list: null,
      tasks,
      openCount: tasks.filter(open).length,
      sortable: false,
    };
  }
  if (id.kind === "label") {
    const tasks = labelTasks(snapshot, id.name);
    return {
      title: id.name,
      smart: null,
      label: id.name,
      list: null,
      tasks,
      openCount: tasks.filter(open).length,
      sortable: true,
    };
  }
  const list = snapshot.lists.find((l) => l.href === id.href);
  if (list === undefined) return null;
  return {
    title: list.name,
    smart: null,
    label: null,
    list,
    tasks: list.tasks,
    openCount: list.openCount,
    sortable: true,
  };
}

/** Target list for adding from a smart list: the first user list (not errorlogs). */
export function defaultList(snapshot: Snapshot): ListItem | null {
  return snapshot.lists.find((l) => !l.errorlogs) ?? null;
}

function userTasks(snapshot: Snapshot): TaskItem[] {
  return snapshot.lists.filter((l) => !l.errorlogs).flatMap((l) => l.tasks);
}

/** Labels in use on tasks of the user's lists, in the manual order, the rest by name (ADR-20261111-label-order). */
export function labelNames(snapshot: Snapshot, collator: Intl.Collator): string[] {
  const names = new Set<string>();
  for (const item of userTasks(snapshot)) for (const c of item.view?.categories ?? []) names.add(c);
  return sortLabels(names, snapshot.labelOrder, collator);
}

/** A label view: open tasks in manual order, then completed ones as in their lists. */
export function labelTasks(snapshot: Snapshot, label: string): TaskItem[] {
  const tasks = userTasks(snapshot).filter((t) => t.view?.categories.includes(label) === true);
  const openTasks = tasks
    .filter(open)
    .sort((a, b) => (a.view === null || b.view === null ? 0 : compareTasks(a.view, b.view)));
  return [...openTasks, ...tasks.filter((t) => !open(t))];
}

export function labelCount(snapshot: Snapshot, label: string): number {
  return labelTasks(snapshot, label).filter(open).length;
}

/** Readable tasks and steps of the user's lists that carry `label` (what a rename or delete rewrites). */
export function labelUses(snapshot: Snapshot, label: string): number {
  return userTasks(snapshot)
    .flatMap((t) => [t, ...t.steps])
    .filter((t) => t.view?.categories.includes(label) === true).length;
}

/** The user's lists, without *errorlogs*. */
export function userLists(snapshot: Snapshot): ListItem[] {
  return snapshot.lists.filter((l) => !l.errorlogs);
}

/** The open tasks a drop in a view reorders, as shown, and the property the order is written to. */
export interface ManualOrder {
  readonly tasks: readonly TaskItem[];
  /** `tasks`' views sorted as shown; `sortOrder` holds the effective order, for `reorder()`. */
  readonly views: readonly TaskView[];
  readonly property: "sortOrder" | "focusOrder";
}

/**
 * The manual order `href` is moved in: the open tasks of a list or a label
 * view (`X-APPLE-SORT-ORDER`), or of the *Focus* part the task is in
 * (`X-HAKEN-FOCUS-ORDER`). Other views have no manual order.
 */
export function manualOrder(
  snapshot: Snapshot,
  view: ListId,
  href: string,
  now: number,
): ManualOrder {
  let tasks: TaskItem[];
  let part: FocusPart | null = null;
  if (view.kind === "list") {
    const list = snapshot.lists.find((l) => l.href === view.href);
    if (list === undefined) throw new HakenError("app", "Unknown list", { path: view.href });
    tasks = list.tasks.filter(open);
  } else if (view.kind === "label") {
    tasks = labelTasks(snapshot, view.name).filter(open);
  } else if (view.id === "focus") {
    const parts = focusParts(snapshot, now);
    part = parts.due.some((t) => t.href === href) ? "due" : "picked";
    tasks = parts[part];
  } else {
    throw new HakenError("app", "View has no manual order", { view: view.id });
  }
  if (!tasks.some((t) => t.href === href))
    throw new HakenError("app", "Moved task is not in the view", { path: href });
  const views = tasks.flatMap((t) => (t.view === null ? [] : [t.view]));
  return part === null
    ? { tasks, views: views.toSorted(compareTasks), property: "sortOrder" }
    : { tasks, views: asFocusOrder(views, part), property: "focusOrder" };
}

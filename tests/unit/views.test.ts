// Views (app/views.ts): the manual order a drop is written in.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Snapshot, TaskItem } from "../../web/src/app/service.js";
import { manualOrder } from "../../web/src/app/views.js";
import { HakenError } from "../../web/src/domain/errors.js";
import { createTask, parseResource, readTask, type TaskView } from "../../web/src/domain/vtodo.js";

const NOW = new Date("2026-11-29T10:00:00");
const base = readTask(
  parseResource(
    createTask(
      { uid: "b", summary: "b", sortOrder: 0, parentUid: null, important: false, due: null },
      NOW,
    ),
  ),
);

function item(list: string, uid: string, v: Partial<TaskView>): TaskItem {
  return {
    href: `${list}${uid}.ics`,
    list,
    view: { ...base, uid, summary: uid, ...v },
    invalid: null,
    steps: [],
    conflicts: [],
    pending: false,
    tooLarge: false,
  };
}

const today = { kind: "date", date: "2026-11-29" } as const;
const lists = {
  a: [
    item("/a/", "a1", { sortOrder: 5, categories: ["Home"] }),
    item("/a/", "a2", { sortOrder: 1, focus: "2026-11-20" }),
    item("/a/", "a3", { sortOrder: 2, due: today, focusOrder: 9 }),
    item("/a/", "a4", { done: true, categories: ["Home"] }),
  ],
  b: [item("/b/", "b1", { sortOrder: 3, categories: ["Home"], focus: "2026-11-25" })],
};

const snapshot: Snapshot = {
  account: null,
  settings: {} as Snapshot["settings"],
  lists: [
    { href: "/a/", name: "A", color: null, errorlogs: false, tasks: lists.a, openCount: 3 },
    { href: "/b/", name: "B", color: null, errorlogs: false, tasks: lists.b, openCount: 1 },
  ],
  labelOrder: [],
  labelEmoji: new Map(),
  status: { kind: "local" },
  lastSync: null,
  pending: 0,
  quarantined: [],
};

const uids = (o: { views: readonly TaskView[] }) => o.views.map((v) => v.uid);
const at = NOW.getTime();

test("a list: its open tasks by sort order, written to X-APPLE-SORT-ORDER", () => {
  const o = manualOrder(snapshot, { kind: "list", href: "/a/" }, "/a/a1.ics", at);
  assert.equal(o.property, "sortOrder");
  assert.deepEqual(uids(o), ["a2", "a3", "a1"]);
});

test("a label view: open tasks of all lists carrying the label", () => {
  const o = manualOrder(snapshot, { kind: "label", name: "Home" }, "/b/b1.ics", at);
  assert.equal(o.property, "sortOrder");
  assert.deepEqual(uids(o), ["b1", "a1"]);
});

test("Focus: the part the task is in, by effective focus order", () => {
  const focus = { kind: "smart", id: "focus" } as const;
  const due = manualOrder(snapshot, focus, "/a/a3.ics", at);
  assert.equal(due.property, "focusOrder");
  assert.deepEqual(uids(due), ["a3"]);
  assert.deepEqual(
    due.views.map((v) => v.sortOrder),
    [9],
  );
  const picked = manualOrder(snapshot, focus, "/a/a2.ics", at);
  assert.deepEqual(uids(picked), ["b1", "a2"]);
});

test("a task outside the view, a completed task and views without manual order throw", () => {
  assert.throws(
    () => manualOrder(snapshot, { kind: "list", href: "/a/" }, "/b/b1.ics", at),
    HakenError,
  );
  assert.throws(
    () => manualOrder(snapshot, { kind: "list", href: "/a/" }, "/a/a4.ics", at),
    HakenError,
  );
  assert.throws(
    () => manualOrder(snapshot, { kind: "smart", id: "focus" }, "/a/a1.ics", at),
    HakenError,
  );
  assert.throws(
    () => manualOrder(snapshot, { kind: "smart", id: "important" }, "/a/a1.ics", at),
    HakenError,
  );
  assert.throws(
    () => manualOrder(snapshot, { kind: "list", href: "/x/" }, "/a/a1.ics", at),
    HakenError,
  );
});

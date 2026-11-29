// Local edit (app/edits.ts): the write rules every command relies on.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { LocalEdit } from "../../web/src/app/edits.js";
import { HakenError } from "../../web/src/domain/errors.js";
import { createTask, parseResource, readTask, resourceGroups } from "../../web/src/domain/vtodo.js";
import { SCHEMA, type TaskRecord } from "../../web/src/store/records.js";

const NOW = new Date("2026-11-29T10:00:00Z");

function record(uid: string, summary = "Milk"): TaskRecord {
  const ics = createTask(
    {
      uid,
      summary,
      sortOrder: 1,
      parentUid: null,
      important: false,
      due: null,
      focus: null,
      categories: [],
    },
    NOW,
  );
  return {
    schema: SCHEMA,
    href: `/l/${uid}.ics`,
    list: "/l/",
    uid,
    ics,
    etag: '"1"',
    deleted: false,
    invalid: null,
  };
}

for (const server of [true, false]) {
  describe(server ? "server account" : "local account", () => {
    test("an edit expects the read ics and queues a put only for server accounts", () => {
      const r = record("a");
      const local = new LocalEdit(server, NOW);
      const ics = local.edit(r, { kind: "summary", value: "Bread" });
      assert.ok(ics !== null);
      assert.equal(readTask(parseResource(ics)).summary, "Bread");
      const c = local.changes();
      assert.deepEqual(c.putTasks, [{ ...r, ics }]);
      assert.deepEqual(c.expect, [{ href: r.href, ics: r.ics }]);
      assert.deepEqual(
        c.addOps,
        server ? [{ kind: "put", href: r.href, groups: ["SUMMARY"], editedAt: NOW.getTime() }] : [],
      );
    });

    test("an edit that changes nothing writes nothing", () => {
      const local = new LocalEdit(server, NOW);
      assert.equal(local.edit(record("a"), { kind: "summary", value: "Milk" }), null);
      assert.ok(local.empty);
      assert.deepEqual(local.changes(), { putTasks: [], deleteTasks: [], expect: [], addOps: [] });
    });

    test("a new resource must not exist yet", () => {
      const r = record("a");
      const local = new LocalEdit(server, NOW);
      local.create(r);
      const c = local.changes();
      assert.deepEqual(c.expect, [{ href: r.href, ics: null }]);
      assert.deepEqual(
        c.addOps,
        server
          ? [{ kind: "put", href: r.href, groups: resourceGroups(r.ics), editedAt: NOW.getTime() }]
          : [],
      );
    });

    test("a delete is soft until sync confirms it on server accounts, hard on local ones", () => {
      const r = record("a");
      const local = new LocalEdit(server, NOW);
      local.delete(r);
      const c = local.changes();
      assert.deepEqual(c.expect, [{ href: r.href, ics: r.ics }]);
      if (server) {
        assert.deepEqual(c.putTasks, [{ ...r, deleted: true }]);
        assert.deepEqual(c.deleteTasks, []);
        assert.deepEqual(c.addOps, [
          { kind: "delete", href: r.href, groups: [], editedAt: NOW.getTime() },
        ]);
      } else {
        assert.deepEqual(c.putTasks, []);
        assert.deepEqual(c.deleteTasks, [r.href]);
        assert.deepEqual(c.addOps, []);
      }
    });
  });
}

test("replace queues the given groups, else all of the resource", () => {
  const a = record("a");
  const b = record("b");
  const local = new LocalEdit(true, NOW);
  local.replace(a, record("a", "Bread").ics, ["SUMMARY"]);
  local.replace(b, record("b", "Eggs").ics);
  assert.deepEqual(
    local.changes().addOps?.map((o) => o.groups),
    [["SUMMARY"], resourceGroups(b.ics)],
  );
});

test("extra changes pass through", () => {
  const local = new LocalEdit(true, NOW);
  local.delete(record("a"));
  assert.deepEqual(local.changes({ deleteConflicts: [7] }).deleteConflicts, [7]);
});

test("a task written twice in one edit throws instead of losing the first write", () => {
  const r = record("a");
  const local = new LocalEdit(true, NOW);
  local.edit(r, { kind: "summary", value: "Bread" });
  assert.throws(() => local.edit(r, { kind: "important", value: true }), HakenError);
  assert.throws(() => local.delete(r), HakenError);
});

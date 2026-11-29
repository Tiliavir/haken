/**
 * Local edit: collects the task writes of one command and turns them into
 * one `Changes` for `AccountStore.commit`, so every command keeps the write
 * rules ([sync strategy](../../../docs/arc42/adr/ADR-20261103-sync-strategy.md)):
 *
 * - every write expects the task's `ics` as it was read (`null` for a new
 *   resource): a concurrent change fails the commit with `StaleError`;
 * - server accounts get one outbox entry per write, local accounts none
 *   ([implementation baseline](../../../docs/arc42/adr/ADR-20261105-implementation-baseline.md));
 * - a delete is soft on server accounts until sync confirms it;
 * - an edit that changes nothing writes nothing.
 */
import { HakenError } from "../domain/errors.js";
import { applyEdit, resourceGroups, type TaskEdit } from "../domain/vtodo.js";
import type { Changes } from "../store/account.js";
import type { OutboxInput, TaskRecord } from "../store/records.js";

/** Everything of `Changes` a local edit does not set itself. */
export type Extra = Omit<Changes, "putTasks" | "deleteTasks" | "expect" | "addOps">;

export class LocalEdit {
  private readonly putTasks: TaskRecord[] = [];
  private readonly deleteTasks: string[] = [];
  private readonly expect: { href: string; ics: string | null }[] = [];
  private readonly addOps: OutboxInput[] = [];
  private readonly written = new Set<string>();

  constructor(
    private readonly server: boolean,
    readonly now: Date,
  ) {}

  /** Applies `edit` to `record`; returns the new `ics`, or `null` when nothing changed. */
  edit(record: TaskRecord, edit: TaskEdit): string | null {
    const result = applyEdit(record.ics, edit, this.now);
    if (result.groups.length === 0) return null;
    this.write({ ...record, ics: result.ics }, record.ics, result.groups);
    return result.ics;
  }

  /** Replaces the content of `record`; `groups` are the changed property groups (default: all). */
  replace(record: TaskRecord, ics: string, groups: readonly string[] = resourceGroups(ics)): void {
    this.write({ ...record, ics }, record.ics, groups);
  }

  /** A new resource; the commit fails if one exists at its path. */
  create(record: TaskRecord): void {
    this.write(record, null, resourceGroups(record.ics));
  }

  delete(record: TaskRecord): void {
    this.claim(record.href);
    this.expect.push({ href: record.href, ics: record.ics });
    if (!this.server) {
      this.deleteTasks.push(record.href);
      return;
    }
    this.putTasks.push({ ...record, deleted: true });
    this.addOps.push({
      kind: "delete",
      href: record.href,
      groups: [],
      editedAt: this.now.getTime(),
    });
  }

  /** No task written. */
  get empty(): boolean {
    return this.written.size === 0;
  }

  changes(extra: Extra = {}): Changes {
    return {
      ...extra,
      putTasks: [...this.putTasks],
      deleteTasks: [...this.deleteTasks],
      expect: [...this.expect],
      addOps: [...this.addOps],
    };
  }

  private write(next: TaskRecord, expected: string | null, groups: readonly string[]): void {
    this.claim(next.href);
    this.putTasks.push(next);
    this.expect.push({ href: next.href, ics: expected });
    if (this.server)
      this.addOps.push({
        kind: "put",
        href: next.href,
        groups: [...groups],
        editedAt: this.now.getTime(),
      });
  }

  /** A second write would expect the old `ics` and lose the first one. */
  private claim(href: string): void {
    if (this.written.has(href))
      throw new HakenError("app", "Task written twice in one edit", { path: href });
    this.written.add(href);
  }
}

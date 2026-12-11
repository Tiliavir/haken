/**
 * `<haken-app>`: composition of the screens, routing and explicit
 * re-rendering. Every snapshot change renders the visible panes again;
 * nothing updates itself implicitly.
 */
import { type ChangelogEntry, loadChangelog, unseen } from "../app/changelog.js";
import { APP_VERSION } from "../app/errors.js";
import type { AppService, Notice } from "../app/service.js";
import { defaultList, type ListId } from "../app/views.js";
import type { Ctx } from "./context.js";
import { isDragging, onDragEnd } from "./dnd/sortable.js";
import { fill, h } from "./dom.js";
import { flushAll } from "./fields.js";
import { t } from "./i18n.js";
import { liveRegion } from "./live.js";
import { parseHash, type Route, toHash } from "./route.js";
import { HakenList } from "./screens/list.js";
import { HakenSettings } from "./screens/settings.js";
import { HakenSetup, reauthDialog } from "./screens/setup.js";
import { HakenSidebar } from "./screens/sidebar.js";
import { HakenTask } from "./screens/task.js";
import { dueLabel } from "./screens/taskparts.js";
import { applyTheme } from "./theme.js";

/** Share of the storage quota above which haken warns. */
const STORAGE_WARN = 0.8;

export function defineElements(): void {
  customElements.define("haken-sidebar", HakenSidebar);
  customElements.define("haken-list", HakenList);
  customElements.define("haken-task", HakenTask);
  customElements.define("haken-settings", HakenSettings);
  customElements.define("haken-setup", HakenSetup);
  customElements.define("haken-app", HakenApp);
}

interface Focus {
  readonly key: string;
  readonly value: string | null;
  readonly start: number | null;
  readonly end: number | null;
}

/** Re-render focus key: `data-focus`, then `#id`, then `@name` of a text field. */
function focusKey(el: HTMLElement, name: string | null): string | null {
  const explicit = el.dataset["focus"];
  if (explicit !== undefined) return explicit;
  if (el.id !== "") return `#${el.id}`;
  return name === null ? null : `@${name}`;
}

/** *What's new*: summary and changes of each version, newest first (CHANGELOG.md, English). */
function changelogDialog(dialog: HTMLDialogElement, entries: readonly ChangelogEntry[]): void {
  fill(
    dialog,
    h(
      "form",
      { method: "dialog", class: "changelog" },
      h("h2", {}, t("whatsNew.title")),
      h(
        "div",
        { class: "changelog-entries" },
        entries.map((e) =>
          h(
            "section",
            {},
            h("h3", {}, t("whatsNew.version", { version: e.version })),
            e.summary === "" ? null : h("p", { lang: "en" }, e.summary),
            e.sections.flatMap((s) => [
              h("h4", { lang: "en" }, s.title),
              h(
                "ul",
                { lang: "en" },
                s.items.map((i) => h("li", {}, i)),
              ),
            ]),
          ),
        ),
      ),
      h(
        "div",
        { class: "actions" },
        h(
          "button",
          { type: "submit", class: "button primary", autofocus: true },
          t("whatsNew.close"),
        ),
      ),
    ),
  );
  dialog.showModal();
}

export class HakenApp extends HTMLElement {
  private app: AppService | null = null;
  private readonly sidebar = new HakenSidebar();
  private readonly list = new HakenList();
  private readonly task = new HakenTask();
  private readonly settings = new HakenSettings();
  private readonly setup = new HakenSetup();
  private readonly toast = h("div", { class: "toast", role: "status", "aria-live": "polite" });
  private readonly update = h("div", { class: "update-bar", role: "status", hidden: true });
  private readonly reauth = h("dialog", { class: "dialog" });
  private readonly dialog = h("dialog", { class: "dialog" });
  private pending = false;
  /** Where focus goes on the first render of `hash` (after a delete). */
  private focusNext: { readonly hash: string; readonly keys: readonly string[] } | null = null;
  private updateWaiting = false;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  /** The screen in front of the toast, update bar and dialogs; the only child a render swaps. */
  private screen: HTMLElement | null = null;

  attach(app: AppService): void {
    this.app = app;
    this.after(liveRegion());
    app.addEventListener("change", () => this.schedule());
    app.addEventListener("notice", (e) => this.onNotice((e as CustomEvent<Notice>).detail));
    app.addEventListener("advanced", (e) => this.onAdvanced((e as CustomEvent<string>).detail));
    window.addEventListener("hashchange", () => this.schedule());
    window
      .matchMedia("(prefers-color-scheme: dark)")
      .addEventListener("change", () => this.schedule());
    onDragEnd(() => {
      if (this.pending) this.schedule();
    });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") this.storageCheck();
    });
    this.storageCheck();
    this.schedule();
    this.whatsNew(app).catch((error: unknown) => app.reporter.report(error, "Show what's new"));
  }

  /**
   * A new version took over this page (service worker). The page keeps
   * running the old code until it is loaded again; offer that, never force it.
   * May come before the app (and its messages) is ready: the bar is drawn by
   * the next render.
   */
  updateReady(): void {
    this.updateWaiting = true;
    if (this.app !== null) this.schedule();
  }

  private renderUpdate(): void {
    if (!this.updateWaiting || !this.update.hidden) return;
    fill(
      this.update,
      h("span", {}, t("update.ready")),
      h(
        "button",
        {
          type: "button",
          class: "button primary",
          onclick: () => {
            flushAll();
            location.reload();
          },
        },
        t("update.reload"),
      ),
    );
    this.update.hidden = false;
  }

  /**
   * After an update, shows the changelog of the versions not seen yet, once.
   * A first start only remembers the version: there is nothing new to it.
   */
  private async whatsNew(app: AppService): Promise<void> {
    const seen = app.snapshot.settings.seenVersion;
    if (seen === APP_VERSION) return;
    if (app.snapshot.account?.ready !== true) {
      await app.setSetting("seenVersion", APP_VERSION);
      return;
    }
    const entries = unseen(await loadChangelog(), seen, APP_VERSION);
    await app.setSetting("seenVersion", APP_VERSION);
    if (this.dialog.open) return;
    changelogDialog(this.dialog, entries);
  }

  private storageCheck(): void {
    this.checkStorage().catch((error: unknown) =>
      this.app?.reporter.report(error, "Check storage quota"),
    );
  }

  /** Warns while the browser's storage for haken is nearly full: new edits could fail to save. */
  private async checkStorage(): Promise<void> {
    const { usage, quota } = await navigator.storage.estimate();
    if (usage !== undefined && quota !== undefined && quota > 0 && usage / quota > STORAGE_WARN)
      this.notify(t("notice.storageFull", { percent: Math.round((usage / quota) * 100) }));
  }

  private schedule(): void {
    if (isDragging()) {
      this.pending = true;
      return;
    }
    this.pending = false;
    this.render();
  }

  private ctx(app: AppService, route: Route): Ctx {
    return {
      app,
      snapshot: app.snapshot,
      route,
      now: Date.now(),
      navigate: (r, focus) => {
        const hash = toHash(r);
        this.focusNext = focus === undefined ? null : { hash, keys: focus };
        // The same hash fires no hashchange: render here, so the focus is placed now.
        if (location.hash === hash) this.schedule();
        else location.hash = hash;
      },
      run: (operation, fn) => {
        fn().catch((error: unknown) => {
          this.notify(t("error.generic"));
          return app.reporter.report(error, operation);
        });
      },
      notify: (text) => this.notify(text),
      signIn: () => reauthDialog(this.ctx(app, route), this.reauth),
      rerender: () => this.schedule(),
      dialog: this.dialog,
    };
  }

  private render(): void {
    const app = this.app;
    if (app === null) return;
    const snapshot = app.snapshot;
    applyTheme(snapshot.settings.theme, snapshot.settings.accent);
    this.renderUpdate();
    const focus = this.captureFocus();
    let route = parseHash(location.hash);
    const account = snapshot.account;
    if (!account?.ready) {
      this.setup.render(this.ctx(app, route));
      this.show(this.setup);
      this.placeFocus(focus);
      return;
    }
    // Desktop shows a list next to the sidebar; start with the first one.
    if (route.kind === "lists" && window.matchMedia("(min-width: 721px)").matches) {
      const first = defaultList(snapshot);
      if (first !== null) route = { kind: "list", list: { kind: "list", href: first.href } };
    }
    const ctx = this.ctx(app, route);
    this.sidebar.render(ctx);
    const panes: HTMLElement[] = [h("aside", { class: "pane pane-sidebar" }, this.sidebar)];
    let view: string = route.kind;
    if (route.kind === "settings") {
      this.settings.render(ctx);
      panes.push(h("main", { class: "pane pane-main" }, this.settings));
    } else if (route.kind === "list" || route.kind === "task") {
      const listId: ListId = route.list;
      this.list.render(ctx, listId);
      panes.push(h("main", { class: "pane pane-main" }, this.list));
      if (route.kind === "task") {
        this.task.render(ctx, listId, route.task);
        panes.push(
          h("section", { class: "pane pane-detail", "aria-label": t("task.detail") }, this.task),
        );
      }
    } else {
      view = "lists";
    }
    this.show(h("div", { class: "shell", "data-view": view }, panes));
    this.placeFocus(focus);
  }

  /**
   * Swaps only the screen. The dialogs, toast and update bar stay attached:
   * a removed open modal dialog leaves the top layer and comes back as a
   * non-modal one, drawn inline below the page (HTML, dialog removing steps).
   */
  private show(screen: HTMLElement): void {
    if (this.screen === null) fill(this, screen, this.toast, this.update, this.reauth, this.dialog);
    else if (this.screen !== screen) this.screen.replaceWith(screen);
    this.screen = screen;
  }

  /** A focus requested by `navigate` wins, on its route; otherwise focus stays where it was. */
  private placeFocus(focus: Focus | null): void {
    const next = this.focusNext;
    if (next !== null && toHash(parseHash(location.hash)) === next.hash) {
      this.focusNext = null;
      const target = next.keys
        .map((k) => this.focusTarget(k))
        .find((el): el is HTMLElement => el instanceof HTMLElement && el.checkVisibility());
      if (target !== undefined) {
        target.focus();
        return;
      }
    }
    this.restoreFocus(focus);
  }

  private captureFocus(): Focus | null {
    const el = document.activeElement;
    if (!(el instanceof HTMLElement) || !this.contains(el)) return null;
    // Key by data-focus, then id, then form-field name (add-task, add-step, label, new-list).
    // Only free-text fields: a radio group shares one name, and restoring a value there would corrupt it.
    const textual =
      el instanceof HTMLTextAreaElement ||
      (el instanceof HTMLInputElement && ["text", "password", "search"].includes(el.type));
    const name = textual ? el.getAttribute("name") : null;
    const key = focusKey(el, name);
    if (key === null) return null;
    const editable =
      el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement ? el : null;
    return {
      key,
      value: editable?.value ?? null,
      start: editable?.selectionStart ?? null,
      end: editable?.selectionEnd ?? null,
    };
  }

  /** Keeps focus and any text the user is still typing across a re-render. */
  private restoreFocus(focus: Focus | null): void {
    if (focus === null) return;
    const el = this.focusTarget(focus.key);
    if (!(el instanceof HTMLElement)) return;
    if (
      (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) &&
      focus.value !== null
    ) {
      if (el.type !== "file" && el.type !== "color" && el.type !== "date") el.value = focus.value;
      const selectable = el instanceof HTMLTextAreaElement || el.type === "text";
      if (selectable && focus.start !== null && focus.end !== null)
        el.setSelectionRange(focus.start, focus.end);
    }
    // The user may have scrolled away from the field (e.g. while the on-screen keyboard covers it).
    el.focus({ preventScroll: true });
  }

  private focusTarget(key: string): Element | null {
    if (key.startsWith("#")) return document.getElementById(key.slice(1));
    if (key.startsWith("@")) return this.querySelector(`[name="${CSS.escape(key.slice(1))}"]`);
    return this.querySelector(`[data-focus="${CSS.escape(key)}"]`);
  }

  notify(text: string): void {
    this.toast.textContent = text;
    this.toast.classList.add("visible");
    if (this.toastTimer !== null) clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => this.toast.classList.remove("visible"), 5000);
  }

  /** A repeating task was completed and moved to its next occurrence. */
  private onAdvanced(href: string): void {
    const view = this.app?.findItem(href)?.view ?? null;
    if (view === null) return;
    const due = dueLabel(view, Date.now());
    this.notify(t("notice.advanced", { title: view.summary, date: due ?? "" }));
  }

  private onNotice(notice: Notice): void {
    if (document.visibilityState !== "visible" || this.app === null) return;
    const item = this.app.findItem(notice.href);
    const title = item?.view?.summary ?? "";
    switch (notice.kind) {
      case "merged":
        this.notify(t("notice.merged", { title }));
        return;
      case "restored":
        this.notify(item === null ? t("notice.listRestored") : t("notice.restored", { title }));
        return;
      case "too-large":
        this.notify(t("task.serverTooLarge"));
        return;
    }
  }
}

import { WebContentsView, session, type Session, type WebContents } from "electron";

import { isWebUrl } from "../shared/links";

/**
 * The right-hand pane: real browser tabs, each its own WebContentsView in
 * the `persist:portals` session (portal logins survive restarts and are
 * kept apart from the CRM session).
 */

export const PORTAL_PARTITION = "persist:portals";

export interface TabInfo {
  id: number;
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  zoom: number;
  /** A new tab that hasn't been sent anywhere yet: the UI shows its start page. */
  blank: boolean;
}

export interface TabEvents {
  changed(): void;
  navigated(tab: Tab): void;
  titled(tab: Tab): void;
  focused(tab: Tab): void;
  /** A mouse button was pressed in the tab (counted, nothing else kept). */
  clicked(tab: Tab): void;
  closed(tabId: number): void;
  /** A link or pop-up asked for a new window: open it as a tab. */
  openTab(url: string): void;
  /** A dfworkspace:// link was clicked inside a page. */
  deepLink(url: string): void;
}

export interface Tab {
  id: number;
  view: WebContentsView;
}

let nextId = 1;

export function portalSession(): Session {
  return session.fromPartition(PORTAL_PARTITION);
}

export class TabManager {
  readonly tabs: Tab[] = [];
  activeId: number | null = null;

  constructor(
    private readonly events: TabEvents,
    private readonly devTools: boolean,
  ) {}

  get active(): Tab | null {
    return this.tabs.find((t) => t.id === this.activeId) ?? null;
  }

  get(id: number): Tab | null {
    return this.tabs.find((t) => t.id === id) ?? null;
  }

  /** Nothing loaded and nothing loading: the start page shows instead of the page. */
  isBlank(t: Tab): boolean {
    const wc = t.view.webContents;
    return !isWebUrl(wc.getURL()) && !wc.isLoading();
  }

  create(url: string): Tab {
    const view = new WebContentsView({
      webPreferences: {
        partition: PORTAL_PARTITION,
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        webSecurity: true,
        plugins: true, // built-in PDF viewer
        devTools: this.devTools,
        spellcheck: false,
      },
    });
    const tab: Tab = { id: nextId++, view };
    this.tabs.push(tab);
    this.wire(tab);
    if (isWebUrl(url)) void view.webContents.loadURL(url).catch(() => undefined);
    this.activeId = tab.id;
    this.events.changed();
    return tab;
  }

  activate(id: number): Tab | null {
    const t = this.get(id);
    if (!t) return null;
    this.activeId = id;
    this.events.changed();
    return t;
  }

  close(id: number): void {
    const i = this.tabs.findIndex((t) => t.id === id);
    if (i < 0) return;
    const [t] = this.tabs.splice(i, 1);
    this.events.closed(id);
    if (this.activeId === id) this.activeId = (this.tabs[i] ?? this.tabs[i - 1])?.id ?? null;
    t.view.webContents.close();
    this.events.changed();
  }

  info(t: Tab): TabInfo {
    const wc = t.view.webContents;
    return {
      id: t.id,
      url: wc.getURL(),
      title: wc.getTitle() || "New tab",
      loading: wc.isLoading(),
      canGoBack: wc.navigationHistory.canGoBack(),
      canGoForward: wc.navigationHistory.canGoForward(),
      zoom: wc.getZoomLevel(),
      blank: this.isBlank(t),
    };
  }

  list(): TabInfo[] {
    return this.tabs.map((t) => this.info(t));
  }

  private wire(tab: Tab): void {
    const wc: WebContents = tab.view.webContents;
    const changed = () => this.events.changed();

    wc.setWindowOpenHandler(({ url }) => {
      if (url.toLowerCase().startsWith("dfworkspace:")) this.events.deepLink(url);
      else if (isWebUrl(url)) this.events.openTab(url);
      return { action: "deny" };
    });
    wc.on("will-navigate", (e, url) => {
      if (url.toLowerCase().startsWith("dfworkspace:")) {
        e.preventDefault();
        this.events.deepLink(url);
      } else if (!isWebUrl(url)) e.preventDefault(); // no file://, no custom schemes
    });
    wc.on("will-redirect", (e, url) => {
      if (!isWebUrl(url)) e.preventDefault();
    });
    wc.on("did-navigate", () => {
      this.events.navigated(tab);
      changed();
    });
    wc.on("did-navigate-in-page", (_e, _url, isMainFrame) => {
      if (!isMainFrame) return;
      this.events.navigated(tab);
      changed();
    });
    wc.on("page-title-updated", () => {
      this.events.titled(tab);
      changed();
    });
    wc.on("did-start-loading", changed);
    wc.on("did-stop-loading", changed);
    wc.on("focus", () => this.events.focused(tab));
    // Click counts: seen in the main process, nothing is injected into the
    // page. Only the fact that a button went down is passed on: never the
    // position, the element or any text.
    wc.on("input-event", (_e, input) => {
      if (input.type === "mouseDown") this.events.clicked(tab);
    });
    wc.on("zoom-changed", (_e, dir) => {
      wc.setZoomLevel(Math.max(-5, Math.min(5, wc.getZoomLevel() + (dir === "in" ? 0.5 : -0.5))));
      changed();
    });
  }
}

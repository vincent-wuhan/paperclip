// @vitest-environment jsdom

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OPSKEEPER_DATA_KEY, OpsKeeperDashboardWidget, OpsKeeperMirrorView } from "../src/ui/index.js";
import type { OpsKeeperIncident, OpsKeeperIncidentDetail } from "../src/types.js";
import type { OpsKeeperMirrorData } from "../src/ui/index.js";

const COMPANY_ID = "11111111-1111-4111-8111-111111111111";
const BASE_URL = "https://opskeeper.example/api/v1";

type BridgeGlobal = typeof globalThis & {
  __paperclipPluginBridge__?: {
    sdkUi?: Record<string, unknown>;
  };
};

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const incident: OpsKeeperIncident = {
  id: "incident-1",
  title: "Database saturation",
  severity: "high",
  state: "investigating",
  openedAt: "2026-10-09T00:00:00Z",
  updatedAt: "2026-10-09T00:05:00Z",
  resolvedAt: null,
  owner: "sre",
  opskeeperUrl: "https://opskeeper.example/incidents/incident-1",
  payloadHash: "hash-1"
};

const detail: OpsKeeperIncidentDetail = {
  ...incident,
  summary: "Connection pool is exhausted",
  timeline: [
    { id: "ev-1", occurredAt: "2026-10-09T00:01:00Z", actor: "investigator", kind: "evidence", message: "Pool metrics collected" },
    { id: "ev-2", occurredAt: "2026-10-09T00:02:00Z", actor: "oncall", kind: "ack", message: "Acknowledged" }
  ],
  rca: { cause: "pool leak", narrative: "A transaction did not release its connection.", author: "investigator", updatedAt: "2026-10-09T00:10:00Z" },
  evidence: [
    { id: "e1", kind: "metric", label: "Pool usage", url: "https://opskeeper.example/evidence/pool" },
    { id: "e2", kind: "log", label: "Blocked query", url: "https://logs.example/query/abc" }
  ]
};

const EMPTY_MIRROR: OpsKeeperMirrorData = {
  cursor: null,
  lastSuccessAt: null,
  lastAttemptAt: null,
  lastError: null,
  stale: true,
  incidents: [],
  details: {},
  sourceBaseUrl: BASE_URL
};

function freshMirror(overrides: Partial<OpsKeeperMirrorData> = {}): OpsKeeperMirrorData {
  return {
    cursor: "cursor-2",
    lastSuccessAt: "2026-12-22T00:00:00Z",
    lastAttemptAt: "2026-12-22T00:00:00Z",
    lastError: null,
    stale: false,
    incidents: [incident],
    details: { [incident.id]: detail },
    sourceBaseUrl: BASE_URL,
    ...overrides
  };
}

interface RenderResult {
  container: HTMLDivElement;
  unmount(): void;
}

function render(element: ReturnType<typeof createElement>): RenderResult {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root: Root = createRoot(container);
  act(() => {
    root.render(element);
  });
  return {
    container,
    unmount() {
      act(() => {
        root.unmount();
      });
      container.remove();
    }
  };
}

function stubBridge(data: OpsKeeperMirrorData | null, options: { loading?: boolean; error?: { code: string; message: string } | null } = {}) {
  const calls: Array<{ key: string; params?: Record<string, unknown> }> = [];
  (globalThis as BridgeGlobal).__paperclipPluginBridge__ = {
    sdkUi: {
      usePluginData: (key: string, params?: Record<string, unknown>) => {
        calls.push({ key, params });
        return {
          data,
          loading: options.loading ?? false,
          error: options.error ?? null,
          refresh: () => undefined
        };
      },
      usePluginAction: () => {
        throw new Error("The OpsKeeper mirror UI must not invoke plugin actions (read-only).");
      }
    }
  };
  return calls;
}

function text(container: HTMLElement): string {
  return container.textContent ?? "";
}

function click(element: Element): void {
  act(() => {
    (element as HTMLElement).click();
  });
}

describe("OpsKeeperDashboardWidget (bridge wiring)", () => {
  let rendered: RenderResult | null = null;

  afterEach(() => {
    rendered?.unmount();
    rendered = null;
    delete (globalThis as BridgeGlobal).__paperclipPluginBridge__;
  });

  it("requests the mirror scoped to the active company", () => {
    const calls = stubBridge(freshMirror());
    rendered = render(createElement(OpsKeeperDashboardWidget, { context: { companyId: COMPANY_ID } } as never));
    expect(calls).toEqual([{ key: OPSKEEPER_DATA_KEY, params: { companyId: COMPANY_ID } }]);
  });

  it("renders a loading state without touching the data", () => {
    stubBridge(null, { loading: true });
    rendered = render(createElement(OpsKeeperDashboardWidget, { context: { companyId: COMPANY_ID } } as never));
    expect(rendered.container.querySelector("[data-opskeeper-state='loading']")).not.toBeNull();
    expect(text(rendered.container)).toContain("Loading OpsKeeper incidents");
  });

  it("surfaces a bridge error as an alert instead of throwing", () => {
    stubBridge(null, { error: { code: "WORKER_UNAVAILABLE", message: "plugin worker is not running" } });
    rendered = render(createElement(OpsKeeperDashboardWidget, { context: { companyId: COMPANY_ID } } as never));
    const alert = rendered.container.querySelector("[role='alert']");
    expect(alert).not.toBeNull();
    expect(text(alert as HTMLElement)).toContain("Unable to read the OpsKeeper mirror.");
    expect(text(alert as HTMLElement)).toContain("WORKER_UNAVAILABLE");
    expect(text(alert as HTMLElement)).toContain("plugin worker is not running");
  });

  it("explains that the mirror needs a company workspace", () => {
    stubBridge(null);
    rendered = render(createElement(OpsKeeperDashboardWidget, { context: { companyId: null } } as never));
    expect(rendered.container.querySelector("[data-opskeeper-state='no-company']")).not.toBeNull();
    expect(text(rendered.container)).toContain("outside a company workspace");
  });
});

describe("OpsKeeperMirrorView (incident list)", () => {
  let rendered: RenderResult | null = null;

  afterEach(() => {
    rendered?.unmount();
    rendered = null;
  });

  it("renders every mirrored incident with severity, title, state and update time", () => {
    const second: OpsKeeperIncident = {
      ...incident,
      id: "incident-2",
      title: "Disk pressure on node-3",
      severity: "critical",
      state: "open",
      opskeeperUrl: "https://opskeeper.example/incidents/incident-2",
      payloadHash: "hash-2"
    };
    rendered = render(createElement(OpsKeeperMirrorView, { data: freshMirror({ incidents: [incident, second] }) }));
    const rows = rendered.container.querySelectorAll("tr[data-opskeeper-incident]");
    expect(rows).toHaveLength(2);
    expect(text(rows[0])).toContain("Database saturation");
    expect(text(rows[0])).toContain("high");
    expect(text(rows[0])).toContain("investigating");
    expect(text(rows[0])).toContain("incident-1");
    expect(text(rows[1])).toContain("Disk pressure on node-3");
    expect(text(rows[1])).toContain("critical");
  });

  it("links each incident to OpsKeeper using the record's own opskeeperUrl", () => {
    rendered = render(createElement(OpsKeeperMirrorView, { data: freshMirror() }));
    const link = rendered.container.querySelector("tr[data-opskeeper-incident='incident-1'] a") as HTMLAnchorElement;
    expect(link.getAttribute("href")).toBe("https://opskeeper.example/incidents/incident-1");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toContain("noopener");
    expect(link.getAttribute("rel")).toContain("noreferrer");
  });

  it("falls back to the OpsKeeper incident route derived from the configured base URL", () => {
    const data = freshMirror({
      incidents: [{ ...incident, opskeeperUrl: "" }],
      details: { [incident.id]: { ...detail, opskeeperUrl: "" } }
    });
    rendered = render(createElement(OpsKeeperMirrorView, { data }));
    const link = rendered.container.querySelector("tr[data-opskeeper-incident='incident-1'] a") as HTMLAnchorElement;
    expect(link.getAttribute("href")).toBe("https://opskeeper.example/alerts/incidents/incident-1");
  });

  it("refuses to render an unsafe opskeeperUrl as a link", () => {
    const data = freshMirror({
      incidents: [{ ...incident, opskeeperUrl: "javascript:alert(1)" }],
      details: {}
    });
    rendered = render(createElement(OpsKeeperMirrorView, { data }));
    const links = rendered.container.querySelectorAll("a");
    for (const link of Array.from(links)) {
      expect(link.getAttribute("href")?.startsWith("javascript:")).toBe(false);
    }
  });

  it("shows no link placeholder when neither a record URL nor a base URL is available", () => {
    const data = freshMirror({ incidents: [{ ...incident, opskeeperUrl: "" }], details: {}, sourceBaseUrl: null });
    rendered = render(createElement(OpsKeeperMirrorView, { data }));
    const row = rendered.container.querySelector("tr[data-opskeeper-incident='incident-1']") as HTMLElement;
    expect(row.querySelector("a")).toBeNull();
    expect(text(row)).toContain("No link");
  });
});

describe("OpsKeeperMirrorView (stale state)", () => {
  let rendered: RenderResult | null = null;

  afterEach(() => {
    rendered?.unmount();
    rendered = null;
  });

  it("makes a stale mirror visibly out of date and shows the last error", () => {
    rendered = render(
      createElement(OpsKeeperMirrorView, {
        data: freshMirror({
          stale: true,
          lastError: "OpsKeeper 503: upstream unavailable",
          lastAttemptAt: "2026-12-22T00:05:00Z",
          lastSuccessAt: "2026-12-22T00:00:00Z"
        })
      })
    );
    const banner = rendered.container.querySelector("[data-opskeeper-stale='true']") as HTMLElement;
    expect(banner).not.toBeNull();
    expect(banner.getAttribute("role")).toBe("status");
    expect(text(banner)).toContain("Stale view");
    expect(text(banner)).toContain("may not reflect the current state in OpsKeeper");
    expect(text(banner)).toContain("OpsKeeper 503: upstream unavailable");
    // Incidents are still shown (with the warning), not hidden.
    expect(rendered.container.querySelectorAll("tr[data-opskeeper-incident]")).toHaveLength(1);
  });

  it("does not show the stale banner when the mirror is fresh", () => {
    rendered = render(createElement(OpsKeeperMirrorView, { data: freshMirror() }));
    expect(rendered.container.querySelector("[data-opskeeper-stale='true']")).toBeNull();
    expect(rendered.container.querySelector("[data-opskeeper-stale='false']")).not.toBeNull();
    expect(text(rendered.container)).toContain("Up to date");
  });
});

describe("OpsKeeperMirrorView (empty states)", () => {
  let rendered: RenderResult | null = null;

  afterEach(() => {
    rendered?.unmount();
    rendered = null;
  });

  it("explains that nothing has been synced yet (never-synced)", () => {
    rendered = render(createElement(OpsKeeperMirrorView, { data: EMPTY_MIRROR }));
    const empty = rendered.container.querySelector("[data-opskeeper-empty='never-synced']") as HTMLElement;
    expect(empty).not.toBeNull();
    expect(text(empty)).toContain("No incidents have been mirrored yet.");
  });

  it("explains that the list is empty because the sync failed (sync-failed)", () => {
    rendered = render(
      createElement(OpsKeeperMirrorView, {
        data: { ...EMPTY_MIRROR, lastSuccessAt: "2026-12-21T00:00:00Z", lastError: "OpsKeeper 401: unauthorized", stale: true }
      })
    );
    const empty = rendered.container.querySelector("[data-opskeeper-empty='sync-failed']") as HTMLElement;
    expect(empty).not.toBeNull();
    expect(text(empty)).toContain("last sync failed");
  });

  it("reports a genuinely empty OpsKeeper as empty, not as an error (synced-empty)", () => {
    rendered = render(
      createElement(OpsKeeperMirrorView, {
        data: { ...EMPTY_MIRROR, stale: false, lastSuccessAt: "2026-12-22T00:00:00Z", lastAttemptAt: "2026-12-22T00:00:00Z" }
      })
    );
    const empty = rendered.container.querySelector("[data-opskeeper-empty='synced-empty']") as HTMLElement;
    expect(empty).not.toBeNull();
    expect(text(empty)).toContain("OpsKeeper reported no incidents at the last sync.");
    expect(rendered.container.querySelector("[role='alert']")).toBeNull();
  });

  it("tolerates a null data payload without throwing", () => {
    rendered = render(createElement(OpsKeeperMirrorView, { data: null }));
    expect(rendered.container.querySelector("[data-opskeeper-empty='never-synced']")).not.toBeNull();
  });
});

describe("OpsKeeperMirrorView (incident detail: timeline, RCA, evidence)", () => {
  let rendered: RenderResult | null = null;

  afterEach(() => {
    rendered?.unmount();
    rendered = null;
  });

  function expandFirst(container: HTMLElement): HTMLElement {
    const toggle = container.querySelector(
      "tr[data-opskeeper-incident='incident-1'] button[aria-controls]"
    ) as HTMLButtonElement;
    expect(toggle).not.toBeNull();
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    click(toggle);
    const detailNode = document.getElementById(toggle.getAttribute("aria-controls") ?? "") as HTMLElement;
    expect(detailNode).not.toBeNull();
    return detailNode;
  }

  it("collapses detail by default and toggles it locally", () => {
    rendered = render(createElement(OpsKeeperMirrorView, { data: freshMirror() }));
    expect(rendered.container.querySelector("[data-opskeeper-detail]")).toBeNull();
    expandFirst(rendered.container);
    expect(rendered.container.querySelector("[data-opskeeper-detail='incident-1']")).not.toBeNull();
    const toggle = rendered.container.querySelector(
      "tr[data-opskeeper-incident='incident-1'] button[aria-controls]"
    ) as HTMLButtonElement;
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(text(toggle)).toContain("Hide details");
    click(toggle);
    expect(rendered.container.querySelector("[data-opskeeper-detail]")).toBeNull();
  });

  it("renders the mirrored timeline in order with time, kind, actor and message", () => {
    rendered = render(createElement(OpsKeeperMirrorView, { data: freshMirror() }));
    const node = expandFirst(rendered.container);
    const list = node.querySelector("ol[aria-label='Incident timeline']") as HTMLOListElement;
    expect(list).not.toBeNull();
    const items = Array.from(list.querySelectorAll("li"));
    expect(items).toHaveLength(2);
    expect(text(items[0])).toContain("Pool metrics collected");
    expect(text(items[0])).toContain("investigator");
    expect(text(items[0])).toContain("evidence");
    expect(text(items[1])).toContain("Acknowledged");
    expect(text(node)).toContain("Timeline");
  });

  it("renders the RCA summary with cause, narrative and author", () => {
    rendered = render(createElement(OpsKeeperMirrorView, { data: freshMirror() }));
    const node = expandFirst(rendered.container);
    expect(text(node)).toContain("RCA summary");
    expect(text(node)).toContain("pool leak");
    expect(text(node)).toContain("A transaction did not release its connection.");
    expect(text(node)).toContain("investigator");
    expect(text(node)).toContain("Connection pool is exhausted");
  });

  it("renders evidence links as outbound anchors and hides unsafe ones", () => {
    const unsafe: OpsKeeperIncidentDetail = {
      ...detail,
      evidence: [...detail.evidence, { id: "e3", kind: "log", label: "Suspicious", url: "javascript:alert(1)" }]
    };
    rendered = render(
      createElement(OpsKeeperMirrorView, {
        data: freshMirror({ details: { [incident.id]: unsafe } })
      })
    );
    const node = expandFirst(rendered.container);
    const list = node.querySelector("ul[aria-label='Evidence links']") as HTMLUListElement;
    const links = Array.from(list.querySelectorAll("a")) as HTMLAnchorElement[];
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      "https://opskeeper.example/evidence/pool",
      "https://logs.example/query/abc"
    ]);
    expect(links[0].getAttribute("target")).toBe("_blank");
    expect(links[0].getAttribute("rel")).toContain("noopener");
    expect(text(list)).toContain("metric: Pool usage");
    expect(text(list)).toContain("unsafe link hidden");
  });

  it("shows explicit empty states (not errors) when the mirror has no detail for the incident", () => {
    rendered = render(createElement(OpsKeeperMirrorView, { data: freshMirror({ details: {} }) }));
    const node = expandFirst(rendered.container);
    expect(text(node)).toContain("No summary in the mirror");
    expect(text(node)).toContain("RCA summary is unavailable until the incident detail is mirrored");
    expect(text(node)).toContain("Timeline is unavailable until the incident detail is mirrored");
    expect(text(node)).toContain("Evidence links are unavailable until the incident detail is mirrored");
    expect(rendered.container.querySelector("[role='alert']")).toBeNull();
  });

  it("shows explicit empty states when the mirrored detail arrays are empty or the RCA is null", () => {
    const sparse: OpsKeeperIncidentDetail = { ...incident, summary: undefined, timeline: [], rca: null, evidence: [] };
    rendered = render(createElement(OpsKeeperMirrorView, { data: freshMirror({ details: { [incident.id]: sparse } }) }));
    const node = expandFirst(rendered.container);
    expect(text(node)).toContain("No RCA summary in the mirror for this incident.");
    expect(text(node)).toContain("No timeline entries in the mirror for this incident.");
    expect(text(node)).toContain("No evidence links in the mirror for this incident.");
    expect(text(node)).toContain("OpsKeeper does not currently expose an evidence endpoint");
    expect(rendered.container.querySelector("[role='alert']")).toBeNull();
  });

  it("treats an RCA object with no cause or narrative as unpublished", () => {
    const blankRca: OpsKeeperIncidentDetail = { ...detail, rca: { author: "investigator" } };
    rendered = render(createElement(OpsKeeperMirrorView, { data: freshMirror({ details: { [incident.id]: blankRca } }) }));
    const node = expandFirst(rendered.container);
    expect(text(node)).toContain("No RCA summary has been published for this incident.");
  });
});

describe("OpsKeeperMirrorView (read-only invariant)", () => {
  let rendered: RenderResult | null = null;

  afterEach(() => {
    rendered?.unmount();
    rendered = null;
  });

  it("exposes only outbound links and local expand/collapse controls", () => {
    rendered = render(createElement(OpsKeeperMirrorView, { data: freshMirror() }));
    const container = rendered.container;
    // Expand every incident so the full detail surface is included.
    for (const toggle of Array.from(container.querySelectorAll("button[aria-controls]"))) {
      click(toggle);
    }

    const buttons = Array.from(container.querySelectorAll("button")) as HTMLButtonElement[];
    expect(buttons.length).toBeGreaterThan(0);
    for (const button of buttons) {
      expect(button.getAttribute("type")).toBe("button");
      // The only permitted button is the local details toggle, which must
      // reference an element inside this widget (no navigation, no actions).
      const controls = button.getAttribute("aria-controls");
      expect(controls).not.toBeNull();
      expect(container.querySelector(`#${controls}`)).not.toBeNull();
    }
    const labels = buttons.map((button) => text(button));
    for (const label of labels) {
      expect(label === "Show details" || label === "Hide details").toBe(true);
    }

    // No inputs/forms/selects: nothing here can submit anything anywhere.
    expect(container.querySelector("input, select, textarea, form")).toBeNull();

    // Every anchor is an outbound http(s) link to a new tab; none is a
    // javascript:, data:, or in-app action URL.
    for (const link of Array.from(container.querySelectorAll("a")) as HTMLAnchorElement[]) {
      const href = link.getAttribute("href") ?? "";
      expect(href.startsWith("https://") || href.startsWith("http://")).toBe(true);
      expect(link.getAttribute("target")).toBe("_blank");
    }

    const forbidden = ["Resync", "Acknowledge", "Ack", "Resolve", "Silence", "Assign", "Claim", "Close", "Dispatch", "Run", "Trigger"];
    for (const word of forbidden) {
      expect(labels.some((label) => label.toLowerCase().includes(word.toLowerCase()))).toBe(false);
    }
    expect(container.textContent).not.toContain("Resync");
  });

  it("labels the surface as read-only", () => {
    rendered = render(createElement(OpsKeeperMirrorView, { data: freshMirror() }));
    expect(text(rendered.container)).toContain("Read-only mirror");
  });
});

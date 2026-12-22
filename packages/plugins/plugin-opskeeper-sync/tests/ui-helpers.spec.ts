import { describe, expect, it } from "vitest";
import {
  OPSKEEPER_INCIDENT_PATH_PREFIX,
  buildIncidentDeepLink,
  classifyEmptyMirror,
  formatDateTime,
  severityTone,
} from "../src/ui/index.js";
import type { MirrorState, OpsKeeperIncident } from "../src/types.js";

const BASE_URL = "https://opskeeper.example/api/v1";

function incident(overrides: Partial<OpsKeeperIncident> = {}): OpsKeeperIncident {
  return {
    id: "incident-1",
    title: "Database saturation",
    severity: "high",
    state: "investigating",
    openedAt: "2026-10-09T00:00:00Z",
    updatedAt: "2026-10-09T00:05:00Z",
    resolvedAt: null,
    owner: "sre",
    opskeeperUrl: "https://opskeeper.example/incidents/incident-1",
    payloadHash: "hash-1",
    ...overrides
  };
}

describe("OpsKeeper deep links", () => {
  it("prefers the incident's own opskeeperUrl when it is a safe absolute URL", () => {
    const own = "https://opskeeper.example/some/other/path?x=1";
    expect(buildIncidentDeepLink(incident({ opskeeperUrl: own }), BASE_URL)).toBe(own);
    expect(buildIncidentDeepLink(incident({ opskeeperUrl: own }), undefined)).toBe(own);
  });

  it("derives the OpsKeeper incident detail route from the configured base URL", () => {
    // Base URL may include a path prefix and trailing slash; only the origin is used.
    expect(buildIncidentDeepLink(incident({ opskeeperUrl: "" }), BASE_URL)).toBe(
      `https://opskeeper.example${OPSKEEPER_INCIDENT_PATH_PREFIX}/incident-1`
    );
    expect(buildIncidentDeepLink(incident({ opskeeperUrl: "" }), "https://opskeeper.example/")).toBe(
      `https://opskeeper.example${OPSKEEPER_INCIDENT_PATH_PREFIX}/incident-1`
    );
  });

  it("encodes unusual incident ids and refuses to inject path segments", () => {
    expect(buildIncidentDeepLink(incident({ id: "a/b", opskeeperUrl: "" }), BASE_URL)).toBe(
      `https://opskeeper.example${OPSKEEPER_INCIDENT_PATH_PREFIX}/a%2Fb`
    );
    expect(buildIncidentDeepLink(incident({ id: "../admin", opskeeperUrl: "" }), BASE_URL)).toBe(
      `https://opskeeper.example${OPSKEEPER_INCIDENT_PATH_PREFIX}/..%2Fadmin`
    );
  });

  it("returns null instead of an unsafe or unresolvable link", () => {
    expect(OPSKEEPER_INCIDENT_PATH_PREFIX).toBe("/alerts/incidents");
    expect(buildIncidentDeepLink(incident({ opskeeperUrl: "javascript:alert(1)" }), BASE_URL)).toBe(
      `https://opskeeper.example${OPSKEEPER_INCIDENT_PATH_PREFIX}/incident-1`
    );
    expect(buildIncidentDeepLink(incident({ opskeeperUrl: "javascript:alert(1)" }), undefined)).toBeNull();
    expect(buildIncidentDeepLink(incident({ opskeeperUrl: "javascript:alert(1)" }), "not a url")).toBeNull();
    expect(buildIncidentDeepLink(incident({ id: "", opskeeperUrl: "" }), BASE_URL)).toBeNull();
    expect(buildIncidentDeepLink(incident({ opskeeperUrl: "data:text/html,x" }), null)).toBeNull();
  });
});

describe("OpsKeeper mirror empty-state classification", () => {
  const fresh: MirrorState = {
    cursor: null,
    lastSuccessAt: "2026-12-22T00:00:00Z",
    lastAttemptAt: "2026-12-22T00:00:00Z",
    lastError: null,
    stale: false,
    incidents: [],
    details: {}
  };

  it("treats a missing state or a state without a successful sync as never-synced", () => {
    expect(classifyEmptyMirror(null)).toBe("never-synced");
    expect(classifyEmptyMirror({ ...fresh, lastSuccessAt: null, stale: true })).toBe("never-synced");
  });

  it("treats a stale state with a recorded error as a failed sync", () => {
    expect(classifyEmptyMirror({ ...fresh, stale: true, lastError: "OpsKeeper 503: upstream unavailable" })).toBe("sync-failed");
  });

  it("treats a state whose last sync succeeded as synced-but-empty", () => {
    expect(classifyEmptyMirror(fresh)).toBe("synced-empty");
    // Stale only because of age (no error) is still "synced, maybe outdated",
    // not a failure — the stale banner covers that case separately.
    expect(classifyEmptyMirror({ ...fresh, stale: true, lastError: null })).toBe("synced-empty");
  });
});

describe("OpsKeeper UI formatting helpers", () => {
  it("maps severities to visual tones and passes unknown values through neutrally", () => {
    expect(severityTone("critical")).toBe("error");
    expect(severityTone("HIGH")).toBe("warning");
    expect(severityTone("warning")).toBe("warning");
    expect(severityTone("medium")).toBe("info");
    expect(severityTone("low")).toBe("info");
    expect(severityTone("sev-unknown")).toBe("neutral");
  });

  it("formats ISO timestamps and degrades gracefully on missing or invalid values", () => {
    expect(formatDateTime(null)).toBe("never");
    expect(formatDateTime(undefined)).toBe("never");
    expect(formatDateTime("not-a-date")).toBe("not-a-date");
    const formatted = formatDateTime("2026-10-09T00:05:00Z");
    expect(formatted).not.toBe("");
    expect(formatted).not.toBe("never");
    expect(Number.isNaN(Date.parse("2026-10-09T00:05:00Z"))).toBe(false);
  });
});

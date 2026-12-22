import { useState, type ReactNode } from "react";
import { usePluginData, type PluginWidgetProps } from "@paperclipai/plugin-sdk/ui";
import type {
  MirrorState,
  OpsKeeperEvidence,
  OpsKeeperIncident,
  OpsKeeperIncidentDetail,
  OpsKeeperRca,
  OpsKeeperTimelineEntry
} from "../types.js";

// ---------------------------------------------------------------------------
// OpsKeeper Incident Mirror — dashboard widget (read-only)
//
// This UI renders only what the worker has already mirrored into Paperclip.
// It never calls OpsKeeper directly and never mutates OpsKeeper state: every
// clickable control is either (a) an outbound link to OpsKeeper or (b) a
// local expand/collapse of mirrored detail.
//
// Styling note: plugin UI bundles are loaded as ES modules by the host, which
// does not run Tailwind over plugin output. Like the other plugins in this
// repo, we use inline styles that resolve to the host's CSS design tokens
// (with fallbacks) so the widget matches the host theme in light/dark mode.
// ---------------------------------------------------------------------------

/** Extra, non-persisted context the worker attaches to the data response. */
export interface OpsKeeperMirrorData extends MirrorState {
  /**
   * Configured OpsKeeper API base URL. Used only to derive a deep link when a
   * mirrored incident does not carry its own `opskeeperUrl`.
   */
  sourceBaseUrl?: string | null;
}

/** Data key served by `ctx.data.register("opskeeper-incidents", …)` in worker.ts. */
export const OPSKEEPER_DATA_KEY = "opskeeper-incidents";

/**
 * OpsKeeper SPA route for an incident detail page.
 * Verified against the OpsKeeper web app router:
 * `web/src/App.tsx` → `<Route path="/alerts/incidents/:id" element={<IncidentDetailPage />} />`
 * and `web/src/pages/IncidentDetail.tsx` reads `useParams<{ id: string }>()`.
 */
export const OPSKEEPER_INCIDENT_PATH_PREFIX = "/alerts/incidents";

const tokens = {
  border: "var(--border, oklch(0.269 0 0))",
  card: "var(--card, oklch(0.205 0 0))",
  bg: "var(--background, oklch(0.145 0 0))",
  fg: "var(--foreground, oklch(0.985 0 0))",
  muted: "var(--muted-foreground, oklch(0.708 0 0))",
  accent: "var(--accent, oklch(0.269 0 0))",
  primary: "var(--primary, oklch(0.985 0 0))",
  destructive: "var(--destructive, oklch(0.637 0.237 25.331))",
  warningFg: "oklch(0.75 0.15 75)",
  warningBg: "oklch(0.27 0.06 75)",
  okFg: "oklch(0.7 0.14 150)",
  okBg: "oklch(0.27 0.05 150)",
};

const fontMono = "var(--font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace)";

const styles = {
  section: { display: "grid", gap: "0.75rem" } as const,
  header: {
    display: "flex",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: "1rem",
    flexWrap: "wrap",
  } as const,
  title: { fontSize: "0.95rem", fontWeight: 600, color: tokens.fg } as const,
  muted: { fontSize: "0.8rem", color: tokens.muted } as const,
  mono: { fontFamily: fontMono, fontSize: "0.75rem" } as const,
  banner: (kind: "warning" | "error" | "ok") => ({
    display: "grid",
    gap: "0.25rem",
    padding: "0.5rem 0.75rem",
    borderRadius: "0.375rem",
    fontSize: "0.8rem",
    border: `1px solid ${tokens.border}`,
    background: kind === "warning" ? tokens.warningBg : kind === "error" ? tokens.card : tokens.okBg,
    color: kind === "warning" ? tokens.warningFg : kind === "error" ? tokens.fg : tokens.okFg,
  }) as const,
  table: {
    width: "100%",
    borderCollapse: "collapse",
    fontSize: "0.8rem",
    background: tokens.card,
    border: `1px solid ${tokens.border}`,
  } as const,
  th: {
    textAlign: "left",
    padding: "0.4rem 0.6rem",
    fontWeight: 500,
    color: tokens.muted,
    borderBottom: `1px solid ${tokens.border}`,
    whiteSpace: "nowrap",
  } as const,
  td: {
    padding: "0.45rem 0.6rem",
    verticalAlign: "top",
    borderBottom: `1px solid ${tokens.border}`,
    color: tokens.fg,
  } as const,
  link: { color: tokens.primary, textDecoration: "underline", textUnderlineOffset: 2 } as const,
  badge: (kind: "warning" | "error" | "info" | "neutral") => ({
    display: "inline-block",
    padding: "0.05rem 0.4rem",
    borderRadius: "999px",
    fontSize: "0.7rem",
    fontWeight: 500,
    border: `1px solid ${tokens.border}`,
    background:
      kind === "warning" ? tokens.warningBg : kind === "error" ? tokens.card : kind === "info" ? tokens.accent : tokens.bg,
    color: kind === "warning" ? tokens.warningFg : kind === "error" ? tokens.destructive : tokens.fg,
  }) as const,
  toggle: {
    background: "transparent",
    border: "none",
    padding: 0,
    color: tokens.primary,
    cursor: "pointer",
    font: "inherit",
    textDecoration: "underline",
    textUnderlineOffset: 2,
  } as const,
  detail: {
    display: "grid",
    gap: "0.6rem",
    padding: "0.6rem 0.75rem",
    marginTop: "0.5rem",
    borderRadius: "0.375rem",
    border: `1px solid ${tokens.border}`,
    background: tokens.bg,
  } as const,
  detailHeading: { fontSize: "0.72rem", fontWeight: 600, letterSpacing: "0.06em", textTransform: "uppercase", color: tokens.muted } as const,
  empty: (muted = true) => ({
    padding: "0.5rem 0.75rem",
    borderRadius: "0.375rem",
    border: `1px dashed ${tokens.border}`,
    fontSize: "0.78rem",
    color: muted ? tokens.muted : tokens.fg,
    background: tokens.bg,
  }) as const,
  timeline: { display: "grid", gap: "0.4rem", margin: 0, padding: 0, listStyle: "none" } as const,
  timelineItem: {
    display: "grid",
    gridTemplateColumns: "9.5rem 1fr",
    gap: "0.6rem",
    padding: "0.35rem 0",
    borderBottom: `1px solid ${tokens.border}`,
  } as const,
  evidenceList: { display: "grid", gap: "0.3rem", margin: 0, padding: 0, listStyle: "none" } as const,
};

// ---------------------------------------------------------------------------
// Pure helpers (exported for unit tests; no React rendering required)
// ---------------------------------------------------------------------------

/**
 * Resolve the OpsKeeper deep link for a mirrored incident.
 *
 * Preference order:
 * 1. `incident.opskeeperUrl` when it is a safe absolute http(s) URL — the
 *    client already rejects non-http(s) schemes, but we re-check here because
 *    the mirror is read back from plugin state and could have been written by
 *    an older plugin version.
 * 2. Otherwise derive `${origin(sourceBaseUrl)}/alerts/incidents/${id}`.
 * 3. Otherwise `null` (caller renders a "no link" placeholder rather than a
 *    dead or unsafe anchor).
 */
export function buildIncidentDeepLink(incident: OpsKeeperIncident, sourceBaseUrl?: string | null): string | null {
  const own = safeHttpUrl(incident.opskeeperUrl);
  if (own) return own.toString();
  if (!sourceBaseUrl) return null;
  const base = safeHttpUrl(sourceBaseUrl);
  if (!base) return null;
  const id = String(incident.id ?? "").trim();
  if (!id) return null;
  return `${base.origin}${OPSKEEPER_INCIDENT_PATH_PREFIX}/${encodeURIComponent(id)}`;
}

function safeHttpUrl(value: unknown): URL | null {
  if (typeof value !== "string" || value.length === 0) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return url;
  } catch {
    return null;
  }
}

/**
 * Classify why the incident list is empty so the UI can show a meaningful
 * empty state instead of a generic "nothing here".
 */
export type EmptyMirrorReason =
  | "never-synced"
  | "sync-failed"
  | "synced-empty";

export function classifyEmptyMirror(state: OpsKeeperMirrorData | null): EmptyMirrorReason {
  if (!state || state.lastSuccessAt === null) return "never-synced";
  if (state.stale && state.lastError) return "sync-failed";
  return "synced-empty";
}

export function formatDateTime(value: string | null | undefined): string {
  if (!value) return "never";
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return value;
  return new Date(parsed).toLocaleString();
}

/** Human label for a severity value; unknown values pass through as-is. */
export function severityTone(severity: string): "error" | "warning" | "info" | "neutral" {
  const value = severity.toLowerCase();
  if (value === "critical" || value === "fatal" || value === "p0") return "error";
  if (value === "high" || value === "major" || value === "error" || value === "p1" || value === "warn" || value === "warning") return "warning";
  if (value === "medium" || value === "minor" || value === "info" || value === "p2" || value === "low" || value === "p3") return "info";
  return "neutral";
}

// ---------------------------------------------------------------------------
// Widget
// ---------------------------------------------------------------------------

export function OpsKeeperDashboardWidget({ context }: PluginWidgetProps) {
  const companyId = context.companyId ?? "";
  const { data, loading, error } = usePluginData<OpsKeeperMirrorData>(OPSKEEPER_DATA_KEY, { companyId });

  if (!companyId) {
    return (
      <div style={styles.muted} data-opskeeper-state="no-company">
        OpsKeeper mirror is unavailable outside a company workspace.
      </div>
    );
  }
  if (loading) {
    return (
      <div style={styles.muted} role="status" data-opskeeper-state="loading">
        Loading OpsKeeper incidents…
      </div>
    );
  }
  if (error) {
    return (
      <div style={styles.banner("error")} role="alert" data-opskeeper-state="error">
        <strong>Unable to read the OpsKeeper mirror.</strong>
        <span>This view is read-only and does not change anything in OpsKeeper.</span>
        <span style={styles.mono}>{error.code}: {error.message}</span>
      </div>
    );
  }

  return <OpsKeeperMirrorView data={data} />;
}

/** Presentational part of the widget; exported so tests can render it without the bridge. */
export function OpsKeeperMirrorView({ data }: { data: OpsKeeperMirrorData | null }) {
  const incidents = data?.incidents ?? [];
  const sourceBaseUrl = data?.sourceBaseUrl ?? null;

  return (
    <section style={styles.section} aria-label="OpsKeeper incident mirror" data-opskeeper-state="ready">
      <header style={styles.header}>
        <strong style={styles.title}>OpsKeeper incidents</strong>
        <span style={styles.muted}>Read-only mirror · actions live in OpsKeeper</span>
      </header>

      <FreshnessBanner data={data} />

      {incidents.length === 0 ? (
        <MirrorEmptyState data={data} />
      ) : (
        <IncidentTable incidents={incidents} details={data?.details ?? {}} sourceBaseUrl={sourceBaseUrl} />
      )}
    </section>
  );
}

function FreshnessBanner({ data }: { data: OpsKeeperMirrorData | null }) {
  const stale = data?.stale ?? true;
  const lastSuccessAt = data?.lastSuccessAt ?? null;
  const lastAttemptAt = data?.lastAttemptAt ?? null;
  const lastError = data?.lastError ?? null;

  if (stale) {
    return (
      <div
        role="status"
        aria-live="polite"
        data-opskeeper-stale="true"
        style={styles.banner("warning")}
      >
        <strong>Stale view — this may not reflect the current state in OpsKeeper.</strong>
        <span>Last successful sync: {formatDateTime(lastSuccessAt)}</span>
        <span>Last attempt: {formatDateTime(lastAttemptAt)}</span>
        {lastError ? (
          <span>
            Last error: <span style={styles.mono}>{lastError}</span>
          </span>
        ) : null}
        <span>Open the incident in OpsKeeper to confirm before acting on it.</span>
      </div>
    );
  }

  return (
    <div role="status" aria-live="polite" data-opskeeper-stale="false" style={styles.banner("ok")}>
      <span>Up to date · last successful sync {formatDateTime(lastSuccessAt)}</span>
    </div>
  );
}

function MirrorEmptyState({ data }: { data: OpsKeeperMirrorData | null }) {
  const reason = classifyEmptyMirror(data);
  const heading =
    reason === "never-synced" ? "No incidents have been mirrored yet."
    : reason === "sync-failed" ? "The mirror is empty because the last sync failed."
    : "OpsKeeper reported no incidents at the last sync.";
  const detail =
    reason === "never-synced"
      ? "The sync job runs every minute. If this message persists, check the plugin configuration and that OpsKeeper's read-only incident API is reachable."
      : reason === "sync-failed"
        ? "The last error is shown above. This plugin is read-only; nothing in OpsKeeper was changed."
        : `Last successful sync: ${formatDateTime(data?.lastSuccessAt ?? null)}.`;
  return (
    <div style={styles.empty()} role="status" data-opskeeper-empty={reason}>
      <div style={{ fontWeight: 500, color: tokens.fg }}>{heading}</div>
      <div>{detail}</div>
    </div>
  );
}

function IncidentTable({
  incidents,
  details,
  sourceBaseUrl,
}: {
  incidents: OpsKeeperIncident[];
  details: Record<string, OpsKeeperIncidentDetail>;
  sourceBaseUrl: string | null;
}) {
  return (
    <table style={styles.table} aria-label="Mirrored OpsKeeper incidents">
      <thead>
        <tr>
          <th style={styles.th}>Severity</th>
          <th style={styles.th}>Incident</th>
          <th style={styles.th}>State</th>
          <th style={styles.th}>Updated</th>
          <th style={styles.th}>OpsKeeper</th>
        </tr>
      </thead>
      <tbody>
        {incidents.map((incident) => (
          <IncidentRow
            key={incident.id}
            incident={incident}
            detail={details[incident.id]}
            sourceBaseUrl={sourceBaseUrl}
          />
        ))}
      </tbody>
    </table>
  );
}

function IncidentRow({
  incident,
  detail,
  sourceBaseUrl,
}: {
  incident: OpsKeeperIncident;
  detail: OpsKeeperIncidentDetail | undefined;
  sourceBaseUrl: string | null;
}) {
  const [expanded, setExpanded] = useState(false);
  const deepLink = buildIncidentDeepLink(incident, sourceBaseUrl);
  const detailKey = `opskeeper-detail-${incident.id}`;

  return (
    <>
      <tr data-opskeeper-incident={incident.id}>
        <td style={styles.td}>
          <span style={styles.badge(severityTone(incident.severity))}>{incident.severity}</span>
        </td>
        <td style={styles.td}>
          <div style={{ fontWeight: 500 }}>{incident.title}</div>
          <div style={{ ...styles.mono, color: tokens.muted }}>{incident.id}</div>
        </td>
        <td style={styles.td}>{incident.state}</td>
        <td style={styles.td}>{formatDateTime(incident.updatedAt ?? incident.openedAt)}</td>
        <td style={{ ...styles.td, whiteSpace: "nowrap" }}>
          <span style={{ display: "inline-flex", gap: "0.75rem", alignItems: "center" }}>
            {deepLink ? (
              <a href={deepLink} target="_blank" rel="noopener noreferrer" style={styles.link}>
                Open in OpsKeeper
              </a>
            ) : (
              <span style={styles.muted} title="No OpsKeeper URL is configured for this incident">No link</span>
            )}
            <button
              type="button"
              style={styles.toggle}
              aria-expanded={expanded}
              aria-controls={detailKey}
              onClick={() => setExpanded((value) => !value)}
            >
              {expanded ? "Hide details" : "Show details"}
            </button>
          </span>
        </td>
      </tr>
      {expanded ? (
        <tr>
          <td colSpan={5} style={{ ...styles.td, background: tokens.card }}>
            <IncidentDetail id={detailKey} detail={detail} incident={incident} sourceBaseUrl={sourceBaseUrl} />
          </td>
        </tr>
      ) : null}
    </>
  );
}

function IncidentDetail({
  id,
  detail,
  incident,
  sourceBaseUrl,
}: {
  id: string;
  detail: OpsKeeperIncidentDetail | undefined;
  incident: OpsKeeperIncident;
  sourceBaseUrl: string | null;
}) {
  // When the mirror has no detail record for this incident (for example, the
  // list was mirrored but the detail fetch has not completed, or the detail
  // endpoint is not available) we still render every section with an explicit
  // empty state so the user knows what is missing rather than seeing nothing.
  const resolved = detail ?? null;
  return (
    <div id={id} style={styles.detail} data-opskeeper-detail={incident.id}>
      <Section title="Summary">
        {resolved?.summary ? (
          <p style={{ margin: 0 }}>{resolved.summary}</p>
        ) : (
          <EmptyNote>
            No summary in the mirror. OpsKeeper's incident detail has not been mirrored for this incident yet.
          </EmptyNote>
        )}
      </Section>

      <Section title="RCA summary">
        <RcaSummary rca={resolved?.rca ?? null} hasDetail={resolved !== null} />
      </Section>

      <Section title="Timeline">
        <Timeline entries={resolved?.timeline ?? null} />
      </Section>

      <Section title="Evidence links">
        <EvidenceLinks evidence={resolved?.evidence ?? null} />
      </Section>

      <div style={{ ...styles.muted, display: "flex", gap: "0.75rem", flexWrap: "wrap" }}>
        <span>Owner: {incident.owner ?? "unassigned"}</span>
        <span>Opened: {formatDateTime(incident.openedAt)}</span>
        {incident.resolvedAt ? <span>Resolved: {formatDateTime(incident.resolvedAt)}</span> : null}
        <span>Updated in OpsKeeper: {formatDateTime(incident.updatedAt ?? incident.openedAt)}</span>
        {sourceBaseUrl ? <span style={styles.mono}>Source: {sourceBaseUrl}</span> : null}
      </div>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div style={{ display: "grid", gap: "0.3rem" }}>
      <div style={styles.detailHeading}>{title}</div>
      {children}
    </div>
  );
}

function EmptyNote({ children, tone = "muted" }: { children: ReactNode; tone?: "muted" | "warning" }) {
  return (
    <div style={styles.empty(tone === "muted")} role="note">
      {children}
    </div>
  );
}

function RcaSummary({ rca, hasDetail }: { rca: OpsKeeperRca | null; hasDetail: boolean }) {
  if (!rca) {
    return (
      <EmptyNote>
        {hasDetail
          ? "No RCA summary in the mirror for this incident."
          : "RCA summary is unavailable until the incident detail is mirrored. This requires OpsKeeper's incident detail/RCA endpoint to be integrated with the sync client."}
      </EmptyNote>
    );
  }
  const hasContent = Boolean(rca.cause || rca.narrative);
  if (!hasContent) {
    return <EmptyNote>No RCA summary has been published for this incident.</EmptyNote>;
  }
  return (
    <div style={{ display: "grid", gap: "0.35rem" }}>
      {rca.cause ? (
        <div>
          <span style={styles.muted}>Cause: </span>
          <span>{rca.cause}</span>
        </div>
      ) : null}
      {rca.narrative ? (
        <div style={{ whiteSpace: "pre-wrap" }}>{rca.narrative}</div>
      ) : null}
      <div style={{ ...styles.muted, display: "flex", gap: "0.75rem", flexWrap: "wrap" }}>
        {rca.author ? <span>Author: {rca.author}</span> : null}
        {rca.updatedAt ? <span>Updated: {formatDateTime(rca.updatedAt)}</span> : null}
      </div>
    </div>
  );
}

function Timeline({ entries }: { entries: OpsKeeperTimelineEntry[] | null }) {
  if (!entries) {
    return (
      <EmptyNote>
        Timeline is unavailable until the incident detail is mirrored. This requires OpsKeeper's incident events/timeline endpoint to be integrated with the sync client.
      </EmptyNote>
    );
  }
  if (entries.length === 0) {
    return <EmptyNote>No timeline entries in the mirror for this incident.</EmptyNote>;
  }
  return (
    <ol style={styles.timeline} aria-label="Incident timeline">
      {entries.map((entry, index) => {
        const key = entry.id ? `${entry.id}` : `${entry.occurredAt}:${index}`;
        return (
          <li key={key} style={styles.timelineItem}>
            <span style={{ ...styles.mono, color: tokens.muted }}>{formatDateTime(entry.occurredAt)}</span>
            <span style={{ display: "grid", gap: "0.15rem" }}>
              <span style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
                {entry.kind ? <span style={styles.badge("neutral")}>{entry.kind}</span> : null}
                {entry.actor ? <span style={styles.muted}>by {entry.actor}</span> : null}
              </span>
              <span>{entry.message}</span>
            </span>
          </li>
        );
      })}
    </ol>
  );
}

function EvidenceLinks({ evidence }: { evidence: OpsKeeperEvidence[] | null }) {
  if (!evidence) {
    return (
      <EmptyNote>
        Evidence links are unavailable until the incident detail is mirrored. This requires OpsKeeper to provide an evidence endpoint; it is not integrated yet.
      </EmptyNote>
    );
  }
  if (evidence.length === 0) {
    return (
      <EmptyNote>
        No evidence links in the mirror for this incident. OpsKeeper does not currently expose an evidence endpoint to this plugin; evidence links will appear here once it does.
      </EmptyNote>
    );
  }
  return (
    <ul style={styles.evidenceList} aria-label="Evidence links">
      {evidence.map((item, index) => {
        const href = safeHttpUrl(item.url);
        const key = item.id ? `${item.id}` : `${item.url}:${index}`;
        if (!href) {
          return (
            <li key={key} style={styles.muted} title="This evidence URL was blocked because it is not an http(s) URL">
              {item.kind ? `${item.kind}: ` : ""}
              {item.label} <span style={styles.mono}>(unsafe link hidden)</span>
            </li>
          );
        }
        return (
          <li key={key}>
            <span style={styles.muted}>{item.kind ? `${item.kind}: ` : ""}</span>
            <a href={href.toString()} target="_blank" rel="noopener noreferrer" style={styles.link}>
              {item.label}
            </a>
          </li>
        );
      })}
    </ul>
  );
}

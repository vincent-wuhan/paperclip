# OpsKeeper Incident Mirror

This Paperclip plugin implements the first Phase A slice: a read-only, company-scoped
OpsKeeper incident mirror. It polls through the host HTTP bridge, stores only mirror
state, exposes read-only agent tools, and renders a dashboard widget with the incident
list, per-incident timeline, RCA summary, evidence links, OpsKeeper deep links, and a
stale-state banner.

OpsKeeper remains the authoritative source for incidents, approvals, remediation, and
audit. This plugin has no approval, repair, shell, or MCP mutation capability.

## What the UI shows (task 3.6)

The dashboard widget (`OpsKeeperDashboardWidget`, slot `opskeeper-incident-mirror`)
renders **only what the worker has already mirrored into Paperclip**. Every clickable
control is either an outbound link to OpsKeeper or a local expand/collapse of mirrored
detail. There is no "ack", "resolve", "assign", "resync", or any other button.

| Surface | Source in the mirror | Behaviour when the data is missing |
|---|---|---|
| Incident list | `state.incidents[]` | Empty state distinguishes *never synced*, *sync failed*, and *synced but empty* (`data-opskeeper-empty`). |
| Timeline | `state.details[id].timeline[]` | "Timeline is unavailable until the incident detail is mirrored." |
| RCA summary | `state.details[id].rca` and `.summary` | "RCA summary is unavailable until the incident detail is mirrored." / "No RCA summary has been published." |
| Evidence links | `state.details[id].evidence[]` | "Evidence links are unavailable…" and, when the array is empty, notes that OpsKeeper does not yet expose an evidence endpoint. Unsafe (`javascript:`/`data:`) evidence URLs are rendered as text, never as anchors. |
| OpsKeeper deep link | `incident.opskeeperUrl`, else derived from `opskeeperBaseUrl` | "No link" placeholder when neither is available. |

**Deep link format** (verified against the OpsKeeper web router, `web/src/App.tsx`:
`<Route path="/alerts/incidents/:id">`, consumed by `web/src/pages/IncidentDetail.tsx`
via `useParams<{ id: string }>()`):

```
<opskeeper-origin>/alerts/incidents/<incident id>
```

The incident's own `opskeeperUrl` always wins when it is a safe absolute http(s) URL;
the derived route is only a fallback. Only the origin of `opskeeperBaseUrl` is used.

**Stale state.** The worker marks the mirror stale when the last sync errored or when
`lastSuccessAt` is older than `staleAfterMs` (default 120 000 ms). The widget shows a
warning banner (`role="status"`, `data-opskeeper-stale="true"`) with the last successful
sync time, the last attempt, and the last error; incidents stay visible underneath it.

### Known gap: the OpsKeeper API this client expects does not exist yet

The sync client (`src/client.ts`) calls a contract that the current OpsKeeper manager
does **not** serve. Verified against the OpsKeeper repository on 2026-12-22:

| Plugin client calls | Expects | OpsKeeper actually serves |
|---|---|---|
| `GET {base}/incidents?cursor=` | `{ incidents[], nextCursor }` | `GET /v1/alerts/incidents?page=&page_size=` → `{ items[], total }` |
| Row fields | `title`, `state`, `openedAt`, **`opskeeperUrl`**, **`payloadHash`** (all required) | `summary`, `status`, `fired_at`, `rule_name`…; no `opskeeperUrl`, no `payloadHash` |
| `GET {base}/incidents/{id}` | detail with `timeline[]`, `evidence[]`, `rca` | events are a separate endpoint `GET /v1/alerts/incidents/{id}/events`; RCA is `GET /v1/alerts/incidents/{id}/investigation`; **no evidence endpoint exists** |

Consequences today: `listIncidents()` discards every row that fails its required-field
check, so the mirror stays empty and the widget shows the *never-synced / synced-empty*
state rather than incidents. Nothing errors, because an empty `incidents` array is a
valid response shape. The UI surfaces above are complete and tested against the mirror
shape; they will populate once OpsKeeper ships a read-only endpoint that speaks the
plugin contract (OpsKeeper-side task 3.2 / the Phase A read-only API). The plugin does
**not** invent or guess those endpoints.

## Configuration

All settings are company-scoped plugin config (`instanceConfigSchema` in
`src/manifest.ts`). Only `opskeeperBaseUrl` is required.

| Key | Required | Default | Meaning |
|---|---|---|---|
| `opskeeperBaseUrl` | **yes** | — | HTTPS base URL of the read-only OpsKeeper API. Validated by `onValidateConfig` (must parse as a URL, must be `https:` unless `allowInsecureHttp`, host must be in `allowedHosts`). |
| `opskeeperTokenRef` | no | _(no token sent)_ | Secret reference `{ type: "secret_ref", secretId, version? }` for the scoped read-only service-account token. Resolved at sync time via `ctx.secrets.resolve` and sent as `Authorization: Bearer …`. Never stored in state or logs. |
| `allowedHosts` | no | `[hostname of opskeeperBaseUrl]` | Explicit host allowlist. If set, `opskeeperBaseUrl`'s host **must** be in it or config validation fails. |
| `allowInsecureHttp` | no | `false` | Development only: permits `http://` base URLs and `http://` incident links. Keep `false` in production. |
| `requestTimeoutMs` | no | `10000` | Per-request timeout, 1 000–30 000 ms (`AbortController`). |
| `staleAfterMs` | no | `120000` | Age threshold, 30 000–600 000 ms, after which a mirror with no error is still treated as stale. |

Validation: `POST /api/plugins/:pluginId/config/test` runs `onValidateConfig` and
returns the list of errors above.

The job runs on the manifest schedule `*/1 * * * *` (every minute) for **every**
company that has a config row; a company with invalid config logs
`OpsKeeper company sync failed` and is skipped without touching its mirror.

## Runbook (task 3.13)

### 1. Configuration

1. Create a scoped read-only OpsKeeper service account (OpsKeeper task 3.2) and store
   its token as a Paperclip secret.
2. `POST /api/plugins/:pluginId/config` with `opskeeperBaseUrl` and
   `opskeeperTokenRef` (plus `allowedHosts` if your egress policy needs it).
3. `POST /api/plugins/:pluginId/config/test` — expect `ok: true`.
4. `POST /api/plugins/:pluginId/jobs/:jobId/trigger` to run the sync once, then check
   the widget. Until the OpsKeeper endpoint described under *Known gap* exists, the
   widget will show the empty state; that is expected and is not a misconfiguration.

### 2. Sync recovery — detecting a stuck mirror

**Symptoms (widget):** the stale banner is shown with
`data-opskeeper-stale="true"`; it prints *Last successful sync*, *Last attempt*, and
*Last error*.

**Where to look, in order:**

1. `GET /api/plugins/:pluginId/jobs/:jobId/runs` — did the job run at all? The host
   does **not** retry failed runs automatically; a run that threw is marked failed and
   the next minute's schedule is the next attempt.
2. `GET /api/plugins/:pluginId/logs` — the worker logs either
   `OpsKeeper read-only sync failed` (upstream fetch/detail error; the mirror **was**
   updated with `stale: true` and `lastError`) or `OpsKeeper company sync failed`
   (config/secret error thrown **before** any fetch; the mirror was **not** written,
   so `lastError` in the widget will *not* change — only its age will make it stale).
   Which message you see tells you which layer is broken.
3. `GET /api/plugins/:pluginId/health` — registry/manifest/worker status.

**Recovery paths:**

| Cause | Fix |
|---|---|
| Upstream `4xx/5xx` or timeout (lastError starts with `OpsKeeper <status>:`) | Fix OpsKeeper availability or the token scope, then trigger the job. The next successful run clears `stale` and `lastError` automatically. |
| `opskeeperBaseUrl is required`, `must be a secret reference`, `not in allowedHosts`, `must use HTTPS` | Fix config via the config route; these are thrown by `readConfig`/`validateBaseUrl` before any fetch. |
| Token cannot be resolved | `ctx.secrets.resolve` throws; logged as `OpsKeeper company sync failed`. Re-create the secret or fix `opskeeperTokenRef`. |
| Mirror content is wrong because of a bad cursor | See below. |

**Cursor and reset.** The cursor lives inside the mirror state, which is a single
`plugin_state` row per company:
`plugin_id = <pluginId>, scope_kind = 'company', scope_id = <companyId>, namespace = 'default', state_key = 'mirror'`.
`syncOnce` calls `listIncidents(previous.cursor)` and stores
`cursor: list.nextCursor ?? previous.cursor`. There is currently **no** operator action,
route, or UI to reset the cursor — the plugin registers no reset action. To reset,
delete that `plugin_state` row directly (the next run starts from `cursor: null` and
rebuilds the mirror from an empty state). **Consequence of resetting:** the incidents
and details arrays are rebuilt from scratch, so until the next successful sync the
widget shows *never-synced*; there is no OpsKeeper-side effect because the plugin is
read-only. Do **not** edit the row's JSON by hand unless you keep the
`MirrorState` shape — `readMirror` coerces missing fields but an incident without
`id`/`title`/… will not render.

### 3. Approval errors

**This plugin does not handle approvals.** It declares no `approvals.*` capability, has
no approval bridge, and `tests/plugin.spec.ts` asserts `approvals.respond` is absent.
The approval bridge is OpsKeeper-side task 3.8 and is not implemented in this fork.
There are therefore no approval error paths to operate on here, and none are documented.

When the bridge is added later, the runbook will need to cover: the
`approvalBridgeEnabled=false` default and how to prove it is still off; idempotency and
replay handling for decision submissions; actor-mismatch and payload-hash mismatch
errors; and the audit readback. None of that code exists today.

### 4. Disable and rollback

**Disable (keeps everything):** `POST /api/plugins/:pluginId/disable` (instance
admin; body `{ reason? }`). Allowed only from `ready`. The worker is stopped and the
job, tools, data and action registrations are unregistered; the plugin row moves to
`disabled`; **config and mirror state are preserved**. Re-enable with
`POST /api/plugins/:pluginId/enable`. If the plugin was disabled for longer than
`staleAfterMs` (default 2 min), the widget shows the stale banner until the first
successful job run after re-enable; the mirror content itself is unchanged.

**Uninstall:**
- `DELETE /api/plugins/:pluginId` — soft delete, 30-day retention, state and config kept.
- `DELETE /api/plugins/:pluginId?purge=true` — hard delete. `plugin_state` and
  `plugin_config` cascade on the plugin row (`ON DELETE CASCADE`), so the mirror and
  configuration are gone. The resolved secret is **not** touched (secrets are separate
  objects); remove the service-account token in OpsKeeper yourself if it is no longer
  needed.

**OpsKeeper-side cleanup after disable:** none is required. The plugin never writes to
OpsKeeper. The only OpsKeeper-side artefact is the read-only service account you
created; revoke it when you decommission the integration for good.

**Rollback to the previous plugin version:** `POST /api/plugins/:pluginId/upgrade`
with `{ "version": "<previous version>" }`. The host passes `version` straight to
`fetchAndValidate` with no semver gate, so a downgrade is the same call as an upgrade.
The worker is deactivated, that version is installed, the manifest ID must match, and —
because this plugin's capability list is unchanged between 0.1.x builds — it returns to
`ready` without approval. Config and mirror state are untouched by upgrade. If the
target version declares a capability the current manifest does not, the loader
**rejects the upgrade with a 400** (`introduces new capabilities that require
approval`) rather than installing it. For a **local-path install**, omitting `version`
re-reads the package from the stored `packagePath`, so a rollback is: check out the old
source, `pnpm build`, then `POST …/upgrade` with an empty body.

### 5. Upgrading the Paperclip upstream

This fork trails `paperclipai/paperclip` by thousands of commits. Before rebasing or
merging upstream:

1. **SDK version.** `@paperclipai/plugin-sdk` is `workspace:*`; check the SDK's
   `package.json` version and `README.md` changelog after the merge. The plugin uses:
   `definePlugin`, `runWorker`, `ctx.config.get`, `ctx.state.get/set`, `ctx.secrets.resolve`,
   `ctx.http.fetch`, `ctx.companies.list`, `ctx.jobs.register`, `ctx.data.register`,
   `ctx.actions.register`, `ctx.tools.register`, `onValidateConfig`, `onHealth`; and from
   `/ui`: `usePluginData`, `PluginWidgetProps`.
2. **Manifest schema.** `PaperclipPluginManifestV1`, the `ui.slots[].type: "dashboardWidget"`
   slot, the `jobs[]` cron declaration, and the capability names
   (`companies.read`, `jobs.schedule`, `http.outbound`, `secrets.read-ref`,
   `plugin.state.read/write`, `agent.tools.register`, `ui.dashboardWidget.register`).
   Run the host's manifest validator (`server/src/services/plugin-manifest-validator.ts`)
   against `dist/manifest.js` after building.
3. **UI loading contract.** The host fetches `dist/ui/index.js`, rewrites **only** the
   bare specifiers `react`, `react/jsx-runtime`, `react-dom*`, and
   `@paperclipai/plugin-sdk/ui` to blob shims (`ui/src/plugins/slots.tsx`). The UI must
   therefore stay a **single file** with no relative imports, and must not import
   anything else bare. `pnpm build` here is `tsc` only (same as the `hello-world`
   example), so check `dist/ui/index.js` after a build.
4. **Verify on the new host.** From the plugin directory:
   `pnpm test && pnpm typecheck && pnpm build`, then `POST /api/plugins/install` with
   `{ "packageName": "<path to this package>", "isLocalPath": true }` on a dev instance,
   run the job once, and confirm the widget renders. `tests/plugin.spec.ts` also asserts
   the read-only capability boundary — keep it green.

## Verification

```bash
pnpm --filter @paperclipai/plugin-opskeeper-sync test
pnpm --filter @paperclipai/plugin-opskeeper-sync typecheck
pnpm --filter @paperclipai/plugin-opskeeper-sync build
```

`tests/ui-helpers.spec.ts` and `tests/ui-widget.spec.ts` cover the widget: incident
list rendering, deep-link `href` (own URL and derived fallback), stale banner, empty
states for never-synced / failed / synced-empty, per-section empty states for missing
timeline / RCA / evidence, and a read-only invariant asserting the only interactive
controls are outbound links and the local details toggle.

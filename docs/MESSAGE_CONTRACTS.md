# Message Contracts

This document records the extension message boundary between popup, content scripts, and the background service worker. Keep it updated whenever a message type, response shape, sender validation rule, or storage key prefix changes.

## Background messages

```text
Popup/content -> background
├── GET_EXTENSION_ENABLED
├── SET_EXTENSION_ENABLED
├── OPEN_OR_FOCUS_NOTEBOOKLM
├── OPEN_WEB_STORE_FEEDBACK
├── LOAD_PREFERENCES
├── SAVE_PREFERENCES
├── SAVE_STATE
├── LOAD_STATE
├── LOAD_STATE_HISTORY
├── APPEND_STATE_HISTORY
├── DELETE_STATE_HISTORY_ENTRY
├── CLEAR_STATE_HISTORY
├── APPEND_DEVELOPER_LOG
├── LOAD_DEVELOPER_LOGS
└── CLEAR_DEVELOPER_LOGS
```

Notebook-scoped storage messages require a sender tab on either the current `https://notebook.google.com/notebook/` origin or the compatibility `https://notebooklm.google.com/notebook/` origin. Beyond the exact allowed origin and URL prefix, `SAVE_STATE` / `LOAD_STATE` require `request.key` to equal `sourcesPlusState_<sender projectId>`, while `APPEND_STATE_HISTORY` / `LOAD_STATE_HISTORY` / `DELETE_STATE_HISTORY_ENTRY` / `CLEAR_STATE_HISTORY` require exact equality with `sourcesPlusHistory_<sender projectId>`; otherwise the worker returns `unauthorized_sender`. Prefix/suffix lookalikes, including notebook `123` trying to use a key for `1234`, are not ownership matches. For those state/history messages only, a bare `/notebook/` URL does not add an extra project-id rejection.

Developer-log messages use a stricter ownership rule. `APPEND_DEVELOPER_LOG` / `LOAD_DEVELOPER_LOGS` / `CLEAR_DEVELOPER_LOGS` require a non-empty project id parsed from the sender tab URL and require `request.key` to equal `sourcesPlusDeveloperLogs_<projectId>` exactly. Suffix matches, longer shared-prefix ids, extra key segments, cross-notebook keys, and a bare `/notebook/` URL all return `unauthorized_sender` before any storage read or write.

Global messages that are not notebook-state writes, such as extension enable/disable, preferences, tab focus/open, and web store feedback, are not tied to one notebook state key.

`OPEN_OR_FOCUS_NOTEBOOKLM` reuses the sender tab when it is already on a supported Notebook home page. From an external page, the worker first focuses an existing notebook tab and requires its `FOCUS_MANAGER` response to contain `success: true`; if no notebook is open, it reuses an existing supported home tab before creating a new current-origin home tab. A missing, rejected, or negative manager response returns `tab_message_failed` instead of reporting a successful focus.

`LOAD_PREFERENCES` returns `sourcesPlusPreferences` fields such as `developerModeEnabled`, `welcomeOnboardingSeenVersion`, `whatsNewSeenVersion`, `historyRetentionLimit`, `languageOverride`, `dragMode`, `commandShortcuts`, `visibleQuickViewKinds`, and `appearance`. It also returns derived `usageState.hasExistingPluginData` and `usageState.hasStoredPreferences` booleans so content code can distinguish first-time users from users upgrading with existing local extension data. `SAVE_PREFERENCES` accepts partial preference updates and merges them with the existing stored object so toggling one preference does not clear the other stored preference fields.

`appearance` is a nested object containing visual customization preferences. Currently includes `hoverSpotlightEnabled` (boolean, default true), which the interface no longer uses and which is kept only so existing settings stay valid. `SAVE_PREFERENCES` deep-merges partial `appearance` updates so the background SW preserves sibling keys when more are added.

`dragMode` is a top-level scalar enum (`reflow` default / `classic`) normalized by `normalizeDragMode`; `SAVE_PREFERENCES` accepts `{ dragMode }` and merges it like other top-level scalars. A missing (`undefined`) value defaults to `reflow`, an explicit valid choice is preserved, and invalid values (including `null`) fall back to `classic`. Both modes use the six-dot handle and pointer input; `classic` keeps its blue insertion line and placement semantics.

## Storage message key rules

The exact prefixes and key builders used by both content and background live in
`src/utils/storage-contract.js`; message handlers validate the declared prefix and
then bind the complete key to the sender notebook through that shared contract.

```text
SAVE_STATE / LOAD_STATE
└── key must start with sourcesPlusState_

LOAD_STATE_HISTORY / APPEND_STATE_HISTORY / DELETE_STATE_HISTORY_ENTRY / CLEAR_STATE_HISTORY
└── key must start with sourcesPlusHistory_

APPEND_DEVELOPER_LOG / LOAD_DEVELOPER_LOGS / CLEAR_DEVELOPER_LOGS
└── key must equal sourcesPlusDeveloperLogs_<sender projectId>
```

`APPEND_STATE_HISTORY` entries may include `label` and `manual` for user-created restore points. The message type is unchanged; the background worker applies the current `historyRetentionLimit` preference when saving or loading history.

History deletion and clearing use the same exact notebook ownership check and the same per-notebook state FIFO as `SAVE_STATE` and `APPEND_STATE_HISTORY`:

```json
{
  "type": "DELETE_STATE_HISTORY_ENTRY",
  "key": "sourcesPlusHistory_<projectId>",
  "entryId": "<non-empty history entry id>"
}
```

```json
{
  "type": "CLEAR_STATE_HISTORY",
  "key": "sourcesPlusHistory_<projectId>",
  "scope": "automatic"
}
```

`scope` is either `automatic` (remove automatic entries and preserve every manual restore point) or `all` (remove all entries after explicit UI confirmation). A missing/blank `entryId` or any other scope is rejected with `runtime_failure` before storage is touched.

A successful mutation returns the updated bounded history and fresh notebook storage diagnostics:

```json
{
  "success": true,
  "changed": true,
  "deletedCount": 2,
  "freedBytes": 2048,
  "history": [],
  "storageUsageBytes": 4096,
  "storageQuotaBytes": 10485760,
  "storageUsageRatio": 0.0004,
  "storageWarning": false,
  "historyEntryCount": 0,
  "historyTrimmed": false
}
```

`changed` is false and `deletedCount`/`freedBytes` are zero when the requested entry or scope removes nothing. Usage includes the retained primary, rotated backup, updated history, and best-effort bytes for the remaining extension keys. A write failure uses the existing `storage_quota_exceeded` or `runtime_failure` code and reports diagnostics for the retained history when available.

`DELETE_STATE_HISTORY_ENTRY` and `CLEAR_STATE_HISTORY` are serialized on the state key derived from the exact history key. Therefore they cannot race a same-notebook primary/backup/history `SAVE_STATE` or history append; history loads wait for that FIFO before reading. Different notebook keys remain independent.

Invalid keys return:

```json
{ "success": false, "errorCode": "invalid_storage_key" }
```

Unauthorized notebook senders return:

```json
{ "success": false, "errorCode": "unauthorized_sender" }
```

## State save/load responses

`SAVE_STATE` writes are serialized per storage key in the background worker and guarded by save revision metadata. A `stale_revision.currentRevision` is informational: content must not use it as a new base for the same unmerged local snapshot. Conflict UI offers Refresh; failed-save Retry remains for ordinary storage failures. A same-notebook `LOAD_STATE` waits for an already pending `SAVE_STATE` on that key before issuing its storage read, so it returns the persisted revision after the save settles. Loads for different notebook keys remain independent and can proceed in parallel.

Successful saves return:

```json
{
  "success": true,
  "saveRevision": 12,
  "savedAt": "2026-05-16T00:00:00.000Z",
  "storageUsageBytes": 1234,
  "storageQuotaBytes": 10485760,
  "storageUsageRatio": 0.01,
  "storageWarning": false,
  "historyEntryCount": 5,
  "historyTrimmed": false
}
```

Successful loads return the compatibility `data` projection plus both untouched
raw candidates and the same-notebook history read after that FIFO wait:

```json
{
  "success": true,
  "data": {},
  "primaryState": {},
  "backupState": {},
  "history": []
}
```

`data` remains for older content callers. Current content code must classify
`primaryState` and `backupState` before migration or current-schema shape repair;
`null` represents a missing candidate. Normal production reads send
`LOAD_STATE` first and therefore cannot overtake a pending same-key `SAVE_STATE`.
A direct `chrome.storage.local.get` is a read-only fallback only when runtime
messaging is absent, throws, or reports `runtime.lastError`; an explicit
background rejection is not bypassed.

Rejected saves use one of the shared error codes:

```text
stale_revision
storage_quota_exceeded
runtime_failure
invalid_storage_key
unauthorized_sender
```

Content scripts must not bypass explicit background rejection with a direct primary-state `chrome.storage.local.set`. A direct local fallback is considered only when runtime messaging is unavailable and `allowLocalFallback !== false`; lifecycle and import critical saves set `allowLocalFallback: false`. The fallback must reject a nonzero `_saveRevision` equal to stored state when the persistable snapshots differ, returning `equal_revision_conflict` without writing; an equivalent equal-revision retry remains idempotent.

`visibilitychange:hidden` and `pagehide` enqueue critical `SAVE_STATE` requests through this same per-key FIFO. If a normal save is already in flight, the lifecycle request waits behind it and uses the revision acknowledged by that earlier save as its `baseRevision`. The lifecycle path writes only the session recovery snapshot before dispatch and never performs a second direct primary write. `import_pending`, `import_ack_unknown`, and `import_rollback_required` own their recovery slot: lifecycle cannot replace or clear them, and it skips its captured snapshot while any import-owned recovery remains. This prevents a rejected or ambiguous imported runtime snapshot from being persisted later by teardown.

## Content messages

```text
Popup/background -> content
├── GET_MANAGER_STATUS
├── FOCUS_MANAGER
├── SWITCH_SOURCE_VIEW
├── ENABLE_MANAGER
└── DISABLE_MANAGER
```

`GET_MANAGER_STATUS` should report whether the manager is ready, the current reason when it is not ready, notebook/project context, and source view controls.

`SWITCH_SOURCE_VIEW` requires a ready, mounted manager, matching the popup control availability. It preserves label-view selection state before clicking Gemini Notebook native view controls. It never clicks a direct-action auto-label control (class `label-auto-button` or auto-label/relabel wording without `aria-haspopup="menu"`): with no genuine switch the response is `success: false`, `reason: source_view_switch_control_missing`, and for the label view `errorMessageKey: popup_reason_label_view_unavailable`. The operation and every polling/finalization continuation are bound to the current notebook, route, request generation and manager instance. A normal native view control may replace its own host DOM: only that explicitly clicked, same-notebook request may hand off within the original confirmation deadline to a newly mounted manager, after reattachment and native target-view confirmation. Old callbacks never scan or save through a new token directly. Disable, route change, a newer request or an unconfirmed target cancels the old operation without applying state to a later context.

The popup treats an action as complete only when the content response contains `success: true`. A missing response, `null`, or an object without explicit success is a retryable failure: the popup remains open and must not display the requested state as completed.

`ENABLE_MANAGER` and `DISABLE_MANAGER` toggle the in-page manager without changing stored notebook organization data.

`DISABLE_MANAGER` synchronously flushes any pending debounced state into the background save queue, then synchronously removes the manager host and interaction sources. It responds immediately without waiting for the save callback:

```json
{
  "success": true,
  "disabled": true,
  "saveStarted": true
}
```

Content scripts also observe `chrome.storage.local` `extensionEnabled` through `storage.onChanged` and read it at startup (including on the home page), so every open tab converges even when the popup only forwards the message to its active tab. A duplicate disable (storage event plus forwarded message) is a no-op and answers `{ "success": true, "disabled": true, "saveStarted": false }`.

Destroy, route teardown, panel collapse, and source-detail suspension use the same flush-before-cleanup ordering. Panel collapse and source-detail suspension additionally preserve the in-memory reattach snapshot.

## Developer log messages

Developer logging is controlled by `sourcesPlusPreferences.developerModeEnabled`. When disabled, content code should not append new logs. First-run welcome onboarding is controlled by `sourcesPlusPreferences.welcomeOnboardingSeenVersion`, and What's New dismissal is controlled by `sourcesPlusPreferences.whatsNewSeenVersion` using the same preference messages.

Log payloads are structured and sanitized before storage:

```json
{
  "id": "2026-05-16T00:00:00.000Z:1",
  "timestamp": "2026-05-16T00:00:00.000Z",
  "level": "info",
  "category": "source_sync",
  "event": "native_label_preview_ready",
  "notebookId": "project-id",
  "details": {
    "labelCount": 3,
    "sourceCount": 12
  }
}
```

Developer logs are bounded to 500 entries and approximately 512 KB per notebook.

`APPEND_DEVELOPER_LOG` and `CLEAR_DEVELOPER_LOGS` share one FIFO per exact developer-log key. This prevents two concurrent append read-modify-write operations from dropping an entry and preserves append/clear arrival order. `LOAD_DEVELOPER_LOGS` waits for the pending task on its own key before reading, while operations for different notebook keys remain independent and may run in parallel.

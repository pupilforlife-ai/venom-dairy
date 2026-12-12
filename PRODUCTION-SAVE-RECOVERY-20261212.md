# Production save recovery (12 December 2026)

**Update after live diagnosis:** read [Live diagnosis and revised approval plan](LIVE-DIAGNOSIS-AND-APPROVAL-PLAN-20261212.md). The authenticated live checks found specific deadlocks, retry conflicts and response-construction timeouts. The immediate record-table migration proposed below is deferred. No implementation is authorized until the owner approves the revised plan.

## Current status and correction to the earlier plan

This is a diagnosis and release plan. It is not a production fix. The live deployment and production records have not been changed by this worktree.

The earlier plan omitted an executable cutover, end-to-end save acknowledgement, a complete writer inventory and a safe rollback after new records exist. It also proposed record-level storage before confirming that this is the smallest sufficient fix. Those omissions are corrected below. The measurements described here are earlier observations; no fresh database inspection has occurred in this session.

## Evidence

- The current production path stores all paneer rounds in the single `app_state` row `vejoy_productionRounds`. `recordProductionRoundActivity` sends each paneer stage change to `paneer-traceability`, which reads shared collections, prepares a full replacement value, then calls `commit_paneer_traceability`.
- The commit function takes the same advisory lock for every paneer command, locks the relevant `app_state` rows, compares collection versions, and updates the full JSON value. The audit trigger then saves the entire old and new JSON values in `app_state_history`.
- The linked database inspection found roughly 15 `app_state` rows and roughly 6,030 `app_state_history` rows using about 970 MB. These are measurements at inspection time, not a current capacity reading.
- A preserved November source snapshot contains 281 production rounds in a 502 KB JSON collection. Updating one round through the current path transmits and audits the collection, rather than only that round. The live collection may be larger; this snapshot is used only to illustrate amplification.
- In a sample of 1,000 recent Supabase gateway log events, 95th-percentile origin times were about 40 seconds for `/auth/v1/user`, 110 seconds for `/rest/v1/profiles`, and 74 seconds for `/rest/v1/app_state`. The same sample contained 500 and 504 responses from the paneer commit RPC. These are sampled observations; they do not prove which database resource is saturated.
- Local browser-only demo actions are fast. This does not exercise authenticated Supabase writes and cannot validate a production performance fix.

## Likely fault chain

Whole-collection reads/writes, a global command lock, repeated compare-and-retry work, and full-snapshot audit writes amplify each small stage edit. These are verified code properties. Whether their CPU, IO, locking or connection cost explains the observed profile/auth delay is still a hypothesis. The exact database wait/error category must be confirmed from PostgreSQL and PostgREST logs before selecting the production change.

## Exact code paths and required changes

| Path | Current work on a small edit | Recovery change |
| --- | --- | --- |
| `src/store/AppContext.tsx` | Paneer activity enters the trace command; other screens still call the generic whole-collection setter. | Route operational actions to targeted, acknowledged commands, retaining the existing UI and arithmetic rules. |
| `src/traceability/transport.ts` and `supabase/functions/paneer-traceability/index.ts` | Each command authenticates, reads the profile and whole collection snapshots, prepares replacement JSON, retries conflicts, and receives collection values. | Keep stable operation IDs and replay semantics; send only the round or stock records needed and return only changed records. |
| `src/traceability/server/commands.ts` and generated `supabase/functions/_shared/paneerCommands.js` | The pure transition prepares an entire `vejoy_productionRounds` array for one stage change. | Keep its validation and calculations, but isolate the changed record and its dependency versions. Generate the Edge copy from the same source. |
| `supabase/migrations/20261211120000_narrow_paneer_activity_dependencies.sql` (candidate only) | Still takes one global advisory lock and updates a full JSON collection. | Replace this candidate with a tested record-scoped commit. Never deploy the candidate as a claimed complete fix. |
| `supabase/migrations/20261029150000_atomic_paneer_packing.sql` and later wrappers | Atomic packing locks and rewrites the complete rounds and finished-stock arrays. | Preserve source checks, corrections, idempotency and stock arithmetic; commit only the affected round and packing/stock records. |
| `src/hooks/useSupabaseState.ts` | Generic edits read, merge and compare full collections, then retry up to eight times. Realtime can trigger further full reads. | Move hot operational collections to record-level synchronization and precise conflict messages. Do not silently merge disputed source quantities. |
| `supabase/migrations/20261012010000_protect_shared_app_state.sql` | The active audit trigger stores both full collection images per update. | Preserve the historical table and active audit protections; add append-only record-level audit for new writes, with verified before/after reconstruction. |
| `src/components/AuthGate.tsx` | Login waits for the profile query. The Dec 11 callback deadlock was fixed, but a slow profile query still blocks entry. | Measure and resolve the database delay first; then verify normal and expired-session login without bypassing approval checks. |

Do not normalize every collection blindly. Profile the slow commands and migrate the hot collections in dependency order. A stage-only optimization cannot resolve packing, cutting, butter and login latency by itself. Keep the old `app_state` collection readable for recovery until the new source is validated; block stale whole-collection writes at the cutover, and do not run two writable authorities.

## Preserved behavior

- Existing round, packing, stock, HCP, ingredient, and audit records remain source records.
- Server authorization, idempotency receipts, version/conflict detection, existing safety triggers, and old-client protection remain active.
- The phone card layout, desktop board, and local browser-only QC preview remain unchanged.
- All production data corrections are separate from this code recovery and require exact IDs and snapshots.

## Recovery sequence

1. Capture a restricted current-state snapshot and database metrics: table/index sizes, active queries, lock waits, connection usage, CPU/IO, and the error codes for failed commit RPCs. Establish the live release commit and record before-change counts and checksums.
2. Rehearse against a separate database copy with production-sized data. Measure login, stage, cutting, after-cutting, packing, and concurrent device saves. Reproduce retries and older open clients.
3. Implement the smallest change justified by execution gate 1. If record-level storage is required, use the explicit schema, acknowledgement, guard and cutover design below. Otherwise preserve storage authority and fix the measured query/trigger/API defect with equivalent safety checks.
4. Preserve full historical snapshots and verify the new audit chain can reconstruct the same before/after round state. Do not truncate or disable the existing audit/history tables as a shortcut.
5. Run the full application and SQL test suites, simulate concurrent edits to different and the same rounds, lost responses, old clients, transfers, overdraws, lot isolation, and historical stock totals. Compare record counts/checksums before and after.
6. Publish the exact tested commit after a known-good code baseline. Verify deployment, live read-only totals, browser console, and measured login/save latency. If the gate fails, use the compatible rollback described below; never deploy an old whole-collection writer against the new authority.

## Execution gate 1: reproduce and locate the delay

Before implementing a storage migration:

1. Verify the deployed frontend SHA, Edge function revision, applied migration list, trigger/function definitions and project identity. A Git baseline tag is a recovery reference, not proof that the tagged release is healthy.
2. Run `supabase/diagnostics/production_latency_readonly_20261212.sql`. Correlate blocking PIDs, query age, lock waits, active connections, dead tuples and relation sizes with PostgreSQL, PostgREST, auth and Edge error logs. Retrieve existing query statistics if enabled; do not enable extensions, reset statistics, vacuum or change compute during diagnosis.
3. Measure browser request start, token acquisition, profile fetch, Edge execution, database commit and response/render completion. Keep UTC timestamps, request/operation IDs, action names, response status, retry count, bytes and durations. Exclude tokens, passwords and production payloads from timing logs. Match IDs to service logs; distinguish a request queued in the browser from one executing slowly on the server.
4. Use an agreed historical window and report its event count, sampling/retention gaps, p50/p95/p99 and timeout/error count per endpoint. A 1,000-event recent sample is not a complete historical baseline. Measure login separately from production saves.
5. Reproduce the failing action on an isolated, authorized database copy at current production size and at twice that size. Exercise 1, 5 and 10 simultaneous clients. Reproduce with the currently deployed code first. No synthetic production writes are needed.
6. Select the smallest evidence-supported change. If one trigger/query or API/session defect dominates, fix that implementation while preserving its decisions and rerun the same workload. Choose the record-level cutover only if collection contention/amplification remains material. Document before/after measurements for either path.

## Writer inventory and delivery order

The first isolated recovery candidate must cover all writers of `vejoy_productionRounds`, not only paneer, if that collection changes authority. Otherwise an untouched butter or Halloumi screen could still overwrite the old collection. Delivery groups below are test/development order; they are not permission to leave two live writable sources.

| Priority | User actions | Current persistence | Required acknowledgement and regression coverage |
| --- | --- | --- | --- |
| 0 | Sign-in, session refresh, profile/approval check | Auth API and `profiles`; `AuthGate.tsx`, `Login.tsx` | Approval remains mandatory. Measure password login, existing session, expired token, denied profile, refresh failure and slow profile independently. |
| 1 | Paneer vat/start, cream, coagulation, pressing, cooling, resting, cutting/cloth, after-cutting, trays, quantity/type corrections | `recordProductionRoundActivity`, trace commands and some generic `updateProductionRound` calls | Every action awaits one confirmed command; preserve all recipe, audit, tray, net-weight and owner correction behavior. |
| 1 | Paneer packing/correction, loose-case assembly, returns, custody/handover, PAN111 and retention transfer | Atomic packing RPC and trace commands; rounds/stock/intermediate/movements/trace documents | Transaction covers all affected source and destination records; preserve mixed-lot sources, labels, partial transfers and replay identity. |
| 2 | Butter creation/stages, output, blending, brick/ball packing, losses/closure; ghee creation/stages/AF-oil review/packing | Output/loss/ghee-create RPCs plus generic round/lot/stock setters in `ButterTab.tsx`, `GheeTab.tsx`, `AppContext.tsx` | Preserve internal/external source isolation, late allocation, permitted overdraws, proportions and owner/admin restrictions. Multi-record actions must commit together. |
| 2 | Halloumi and amasi creation/stages/output/packing; crumbing sources/recipe/balances/packing; naan records | Generic round setters, `vejoy_crumbingBatches` and stock setters | Include these writers in the rounds cutover. Source pool deductions and output must be atomic; preserve current product flows. |
| 3 | Milk receiving/planning/sales/rejection, shifts and CIP; distribution discrepancies/returns | Mixed trace/RPC/generic setters across `MilkReceiving.tsx`, `Distribution.tsx`, `AppContext.tsx` | Preserve milk balance, allowed sales source fallback, CIP/handover, historical labels, discrepancy accounting and lot isolation. |
| 3 | Dashboard checklist, temperatures/cold chain, waste and utilities; instructions | Generic collection setters in their pages/hooks | Await persisted confirmation; retain timestamp/user and existing linked records. Profile before migrating these lower-volume collections. |

The implementation checklist must enumerate each call site (including pages outside the Production Board), its target records and test. A release cannot claim that all saves are fixed while generic background writers for those actions remain.

## Concrete record-level design, only if execution gate 1 justifies it

Retain existing source IDs and JSON record shapes initially. This avoids combining a performance repair with changed product calculations. Use explicit domain tables rather than another generic writable state store:

| Table | Identity and document | Indexed dependencies |
| --- | --- | --- |
| `production_rounds` | Existing round `id` text primary key; `document` JSONB; `version` bigint | `milk_lot_id`, `cream_lot_id`, `shift_id`, `product_type`; preserve missing/legacy links until reviewed |
| `milk_lots`, `cream_lots`, `production_shifts` | Existing `id` text primary key; same versioned document contract | Existing lot code/source/shift links; assert existing uniqueness before adding constraints |
| `finished_stock_lots`, `intermediate_lots` | Existing stock/lot `id` text primary key; same versioned document contract | Packing run/source identity, milk/cream lot and status; retain all historical movements |
| `distribution_handovers`, `crumbing_batches` | Existing `id` text primary key; same versioned document contract | Source allocations, lot, batch and movement identity |
| `traceability_records` | Composite primary key `(record_kind, record_id)` for existing lot plans, prefix records, mixed cases, retention records and other trace entries | Existing source/lot/round IDs; preserve nested audit content during import |
| `production_commands` | Primary key `operation_id`; actor UUID, command kind, canonical request digest, confirmed result/record versions and server timestamps | One receipt for one logical action; never reuse an ID for changed quantities |
| `production_record_audit` | Immutable event ID; command ID, table/record ID, before/after versions and documents, actor UUID and server timestamp | Record history and command lookup; insert atomically with the source write |
| `production_storage_control` | Singleton server-managed authority/epoch and required writer protocol | Readable by approved clients; no browser update permission |

Every versioned source table also has server-set `updated_at` and `updated_by`. Reuse existing IDs as text; converting old IDs or reassigning lots is outside this repair. Do not add referential constraints that would reject existing legacy source links without an explicit remediation plan.

Read access uses RLS with current approved profile/role checks. Browser table writes are denied; approved server commands are the only write entry. The server derives the actor from the verified session, checks command-specific role and field permissions, reads current source records, and uses the same tested transition rules. A browser-supplied role, timestamp, balance or arbitrary replacement document is never authority.

Each command supplies its operation ID and expected versions of the records it changes or consumes. The commit locks those records in deterministic table/key order, rechecks versions and availability, validates the transition, writes source/destination records plus audit and receipt in one transaction, then returns their actual stored values/versions. A competing edit to the same record fails clearly; edits to unrelated rounds do not take a global paneer lock. Shared ingredient-bag allocation still serializes the affected lot/ingredient allocation, because avoiding duplicate bag consumption is a real dependency.

Readers keep the existing `AppContext` arrays as a UI adapter built from versioned records. Fetch the selected lot and any source/stock dependencies needed by the page; cross-lot reports must explicitly query all contributing lots. Subscribe to small record/version notifications and fetch only missed records. Do not maintain the old JSON collections as synchronously rewritten compatibility projections, which would recreate the bottleneck. The old snapshot is a frozen recovery source after cutover, not a second authority.

## Save acknowledgement contract

- All operational mutators return a rejecting `Promise` containing the confirmed command receipt and affected record versions. Generic `void` setters are not a success contract.
- The form retains entered values and its stable operation ID while pending. Double taps share that attempt; the page shows saving immediately. Close/reset/show success only after the server confirms the transaction.
- A definitive validation rejection keeps the form editable and shows the reason. A network timeout/lost response means outcome unknown: check/replay the same operation ID before permitting a new submission. Do not report failure as proof that nothing was saved.
- A replay from the same actor with the same canonical request returns the stored receipt without another stock/round change. The same ID with different data is rejected. After a confirmed rejection, an edited submission receives a new ID.
- Initial loads distinguish loading, failed and empty. A missing/partial realtime payload never replaces an array with `undefined`; old events cannot overwrite newer record versions.
- Browser tests must cover a delayed response, database rejection, dropped successful response, double tap, reload/reconnect and two devices. Assert form state, visible confirmation and persisted record/audit/receipt counts.

## Cutover and old-client gate

1. Build and test new tables, commands, UI readers and **every affected writer** in staging. Audit guards must retain equivalent protections on the new authority; existing triggers remain enabled on legacy tables. Classify each guard as validation, audit or derived reconciliation and test its decisions before replacement code is eligible.
2. Deploy a compatible application/Edge release with the new protocol available but the legacy authority still selected. This release must work against both modes. Rehearse both modes and its rollback release before touching production authority.
3. Prepare a restricted recovery snapshot with project identity, migration/function hashes, collection versions, row counts and document checksums. During an online preparatory import, legacy remains the only writer and imported rows are inaccessible to operational reads/writes. Initial seed is not cutover.
4. At final activation, take short ordered locks on the legacy source rows and the storage-control row, catch up from their latest committed versions, and assert imported counts/checksums/source identities. Set the new authority epoch in the **same transaction**. A lock timeout or assertion failure rolls back activation. If a final import cannot fit the measured short-lock budget, stop and redesign the import/catch-up; do not keep staff blocked by a long migration.
5. Legacy guards reject changes to migrated collections whenever the new epoch is active, regardless of browser age or Edge version. Legacy RPCs also enforce this gate. The compatible UI refreshes its mode and reads current records; an old client receives a clear update-required error. Test stale clients that began before and during activation.
6. If activation cannot be performed safely while staff are recording, leave legacy active and schedule a brief coordinated cutover. Do not promise uninterrupted writes across an untested authority switch. Isolated development and rehearsals leave production running throughout.

## Rollback that preserves newer records

- Before authority activation: roll back candidate code; legacy data remains authoritative. Remove no source or audit records.
- After activation: roll back only to the **tested compatible release** that understands the active epoch and new tables. Keep the new authority, old-client gate, command receipts and audit enabled. A pre-recovery frontend is not a valid rollback target.
- Never change the epoch back or copy the old snapshot over live tables as a quick rollback. If a reverse migration becomes necessary, design and rehearse it against the latest committed records with the same count/checksum/lock gates; preserve every post-cutover write.
- On a release-gate failure, stop further rollout. Use the compatible known-good commands/UI or a rehearsed forward fix. The snapshot is a recovery reference, not an instruction to restore whole collections over ongoing work.

## Verification and acceptance evidence

Run against the exact release SHA, exact Edge artifact and exact migration set:

| Gate | Required evidence |
| --- | --- |
| Data preservation | Before/after source IDs, record counts, per-record checksums, audit continuity and lot/product totals. No unexplained change in milk, cream, butter, ghee, paneer, HCP, packed quantities or transfers. Preserve historical discrepancies explicitly. |
| Concurrent saves | Different rounds, same round, shared source pool/bag, source consumed while packing, and stock transferred while corrected. One source cannot be consumed twice; stale source edits fail without data loss. |
| Retry safety | Lost response, duplicate/double tap, same ID with different quantities, expired session and reconnect. Exactly one effect and one receipt for a successful command. |
| Old clients | A pre-release open client attempts stage, packing, butter and generic snapshot saves before/after activation and after frontend rollback. The active authority cannot be overwritten. |
| Workflows | Login; receipt → paneer start → cream → coagulation → pressing → cooling → cutting/cloth → after-cutting/trays → partial packing → mixed case → transfer/return; butter output/blending/loss → ghee; Halloumi/HCP; crumbing; naan; checklist/CIP. Existing unit and SQL suites plus authenticated browser tests. |
| Layout and errors | Current phone cards and desktop table at their supported widths; form opens in visible viewport; console, terminal and server errors reviewed. No QC preview or recipe-editor rollout. |
| Latency | Report browser end-to-end p50/p95/p99, sample count and errors for each action at current and doubled data size, 1/5/10 clients. Proposed release gates: visible saving feedback ≤100 ms, p95 confirmed save ≤2 s, p99 ≤5 s, p95 login ≤5 s and no unexplained timeouts in the rehearsal. These are acceptance targets, not measured results or guarantees. |
| Production verification | Confirm deployed SHA/Edge/migrations, run live read-only total/permission checks and inspect real save latency/error metrics after rollout. No test production quantities. Staff are asked to assess usability only after technical gates pass. |

Keep a results ledger listing each check as passed, failed or not run, with command/log artifact and timestamp. Local demo speed, static inspection, and unit tests cannot substitute for authenticated database and browser verification.

## Release gates

Do not call the problem fixed until authenticated production-size tests show reliable saves, no duplicate records, no unexplained quantity changes, and acceptable login/save latency. A fast local demo or passing unit tests alone is insufficient.

## Access limitation

Supabase installation and granted connection scopes were confirmed on 12 December. The connector tools remain unavailable, but the owner completed CLI sign-in and live read-only PostgreSQL and Management API log diagnosis was subsequently executed. The findings and exact limits are in the revised plan linked at the top. Browser control remains unavailable. No candidate repair, migration, service restart or production-data write was executed during diagnosis.

The unrelated `src/components/AuthGate.tsx` edit in the main worktree remains untouched. This plan does not validate or authorize publishing it with the recovery release. The isolated candidate commit `1a3b084` remains undeployed and is not the complete recovery.

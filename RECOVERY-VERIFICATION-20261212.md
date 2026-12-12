# Production save recovery — verification and controlled release

**Activation update:** The owner approved rollout. Recovery commit `c407fdb` is pushed to `main` and deployed on `vejoy-dairy.vercel.app`. Migration `20261212122308` alone was applied and recorded; Edge version 9 is active with JWT verification retained. The migration's atomic checks proved application rows unchanged, and the 14:56 UTC post-release snapshot matched all original source records and receipts. Existing trigger definitions and modes were preserved.

Live verification found successful real saves, but the first eleven full Edge requests had a median of 3.718 seconds and maximum/p95 of 4.480 seconds. The eight corresponding v2 database-API calls were successful, with median 586 ms and maximum 1,043 ms. **The two-second end-to-end acceptance target is not yet met.** Remaining regional/network overhead is being investigated; no untested follow-up has been activated. Signed-in browser inspection remains unavailable because the browser host cannot connect.

The sections below retain the original 12 December 2026, 16:25 SAST pre-activation verification and approved release procedure. See `RECOVERY-ACTIVATION-20261212.md` for the deployment record.

## Diagnosis addressed

The live evidence and unchanged local baseline reproduced: opposing rounds/milk-lot locks; Halloumi reconciliation running for unrelated paneer writes; six-collection version conflicts; a global paneer command lock; and a roughly 1.99 MB response assembled inside the locked transaction. These defects cause retries and queueing even for a simple stage change. The original findings and evidence windows are in `LIVE-DIAGNOSIS-AND-APPROVAL-PLAN-20261212.md`.

The candidate does not introduce record tables or a second writable source. Existing `app_state` collections remain authoritative. The client sends changed records/fields; SQL applies them to the latest locked document. The underlying JSON collection row is still rewritten once, so future unbounded growth is not claimed solved forever.

## Changes prepared

- `20261212122308_production_save_recovery_v2.sql`: canonical dependency lock order; avoid unrelated Halloumi projection work; per-operation receipts instead of a global v2 lock; exact source comparisons; recursive conflict-safe generic field deltas; compact confirmations. Existing audit, authorization, overdraw, source and stale-client guards remain active.
- Trace command preparation, Edge handler and transport: narrow real dependencies; two bounded conflict attempts; compact negotiated replies; older-client response rebuilt after commit; same operation ID after an unknown response. Existing v1 RPC remains compatible with old and new receipts.
- `useSupabaseState.ts`, `persistStateRecords.ts`, `stateRecordPatch.ts`: acknowledged rejecting Promises; no production collection serialization to browser cache; safe incomplete-Realtime handling; background gap recovery after confirmation; bounded rejection refresh; unknown operations retained for same-ID retry.
- Operational form handlers await saves and retain forms on error. Butter blending/packing, Halloumi weight/vacuum allocation and ghee packing save their linked source/counter records in one transaction. Lost replies and repeated taps do not consume twice.
- No mobile-card redesign, CSS changes, recipe editing or QC rollout. The separate dirty `AuthGate.tsx` in the main working directory is excluded. The deployed gate already defers its profile lookup out of the auth callback; it is not bypassed.

## Verification completed

The restricted local copy contains 430 actual source rounds, 340 stock records, 15 collections, the installed functions/triggers and approved-profile metadata. It contains no copied passwords, sessions or access tokens. All test writes ran on new loopback-only PostgreSQL 17.11 databases, never the live project.

| Local scenario | Samples | Concurrent clients | Median | p95 | p99 | Maximum |
|---|---:|---:|---:|---:|---:|---:|
| Current 430-round volume | 100 | 10 | 456 ms | 898 ms | 941 ms | 1,002 ms |
| Doubled 860-round volume | 100 | 10 | 904 ms | 1,875 ms | 1,982 ms | 2,078 ms |
| 430 rounds plus 6,128 synthetic history entries / 2.95 GB audit storage | 100 | 10 | 464 ms | 925 ms | 979 ms | 1,023 ms |

These measure local command preparation, SQL transport and confirmation, **not live auth/HTTP latency**. The history test uses the live per-collection history row counts and current documents as synthetic history; it is larger than the live approximately 1.08 GB history. No additional real history bodies were exported.

- 518 unit/component tests; TypeScript check; production build passed. Existing large bundle warning remains.
- 11 existing SQL business suites passed: paneer/ghee arithmetic and transactions, losses, Halloumi/HCP accounting and stale clients, AF oil, late internal butter, output confirmation and daily checklists.
- Actual paneer domain + SQL workflow: vat/recipe issue → stages → cutting/cloth → after cutting → partial trays → packing → mixed-case assembly → handover → return. 72 kg gross − 2 kg cloth = 70 kg net. Thirteen plus two loose packets create one 15-packet case, with nine loose remaining. Original unrelated records compared unchanged.
- Actual React butter forms + SQL: 33 kg butter + 10 kg replacer + 0.290 kg salt = 43.29 kg; 80 × 0.5 kg bricks + 6 × 0.5 kg balls leave 0.29 kg. Lost reply, rejected transaction, repeated tap and form acknowledgement tested.
- Actual React Halloumi forms + SQL: 26.5 kg output and 26.5 kg vacuum packing enter the derived pool once. Lost-response retry does not double it.
- Actual React ghee packing + SQL: 48 × 0.4 kg + 6 × 1.5 kg = 28.2 kg, preserving both packing entries and pool totals.
- Actual Edge request handler + local SQL: v2 compact response, old response shape, replay, post-commit read failure and sign-in/approval refusal tested. Auth is stubbed in this harness; this is not a real signed-in browser test.
- Same-round conflict, separate-round concurrency, all-or-nothing grouped rollback, receipt reuse rejection, old-client guard and v1/v2 replay tested. Failed group saves change neither records, versions, audit nor receipts.
- Optimized guard decisions match original decisions in 72 malformed/legacy/normal comparisons.
- Countdown ticks do not rerender the whole paneer board; inactive responsive tree initially unmounted; desktop/mobile drafts survive resizing. No stylesheet/layout redesign.
- Supabase security advisors: four findings on unchanged baseline, the same four on candidate; **zero new findings**. Existing findings were not silently fixed in this operational release.
- App started disconnected at `127.0.0.1:4318`; page and production-board module returned HTTP 200. No browser console or visual-device check is claimed: Chrome access reports “The browser access host is unavailable.”

One legacy packing test was found incomplete: it copied the installed wrapper but left its delegated mutation pointing at the original table. Its TEMP-copy setup now copies both functions and resets the transaction-local RPC flag before simulating a separate old-client HTTP transaction. Production logic was not changed to make that test pass.

## Additional live read-only checks

At 16:06 SAST: no blocked application requests; 24 sessions against a 60-connection maximum. This is a quiet snapshot, not proof of healthy peak traffic.

The preceding one-hour gateway sample still included auth/profile 5xx responses: five auth-user 522 responses around 19.7 seconds; profile 503/521/522 responses; seven successful old paneer commits with p95 about 6.13 seconds. No corresponding selected PostgreSQL error events appeared in that hour. Therefore the earlier SQL defects do not yet explain every later upstream failure.

Nine small public health/settings/zero-row profile reads subsequently returned 200 (approximately 0.47–3.08 seconds). The Management API at 16:24 SAST reports Auth, REST and DB `ACTIVE_HEALTHY`. These spot checks do not erase the recorded intermittent failures. No restart, plan upgrade or configuration change was performed.

## Approved controlled release procedure

1. Keep baseline tag `baseline/production-before-save-recovery-20261212` (de25fcd). Use only the isolated recovery commit, never the dirty main directory. Archive the exact current deployed Edge version, migration metadata and a restricted fresh source/receipt snapshot immediately before activation. That snapshot is for exact-target recovery, never a whole-collection restore.
2. Apply **only** `20261212122308_production_save_recovery_v2.sql` in its short transaction with a three-second lock timeout. Do not run `db push` across pending migrations, and do not deploy the earlier narrow candidate alone. This migration changes definitions, not production data values. Abort on lock contention; do not keep a migration transaction open waiting on staff.
3. Deploy the exact tested Edge artifact, retaining v1 and old response compatibility, then the exact tested frontend. The Halloumi/HCP source lock guard refuses an old unsafe whole-document source change; the staff must refresh before recording that workflow through the new client. Ordinary legacy paneer activity remains compatible. **This refresh impact must be included in activation approval; do not promise zero possible interruption or force-reload unsaved forms.**
4. Recheck deployed asset/function hash and schema privileges. Verify signed-in read-only access and server receipts. Observe real login/profile timings and naturally occurring staff saves without creating duplicate test production entries. Compare source IDs/counts and receipt/audit continuity against the fresh snapshot plus legitimate intervening staff work.
5. Acceptance: ordinary live save p95 ≤2 seconds and p99 ≤5 seconds under meaningful traffic, no new lost/duplicate/partial operations, no 40001 retry storm/deadlock/unknown-array render crash, and login p95 ≤5 seconds. Local tests support the candidate but do not satisfy these live gates.
6. If gates fail, preserve the compatible backend/receipt protections and inspect the exact failing layer. Do not restore old collection data or deploy an older unsafe writer. A rollback build must retain current transport/guards; the old baseline is an audit/code reference, not an automatic database restore. Auth/profile upstream failures need further provider/API diagnosis if they persist after write contention is removed. Do not bypass approval to make login appear faster.

## Limits retained explicitly

Other historical multi-step workflows were not all redesigned into transactions; this release primarily repairs the common save path and the linked butter/Halloumi/ghee operations listed above. The individual generic save is confirmed and conflict-safe. Do not describe every pre-existing multi-step workflow as newly atomic. Existing array-row storage and full audit documents remain future growth constraints. The shared JSON traceability document still has real shared dependencies. Browser and live performance verification remain outstanding until controlled activation/access permits them.

## Reproduce locally

Start `scripts/recovery-local-db.mjs` if PostgreSQL is stopped. `recovery_baseline` is the unchanged restricted fixture. Each recovery check creates its own disposable clone and applies only the candidate SQL.

- `npm run typecheck`, `npm test -- --run`, `npm run build`, `npm run test:paneer-render`
- `node scripts/recovery-check-database.mjs`
- `node scripts/recovery-check-guards.mjs`
- `node scripts/recovery-check-transactions.mjs`
- `node scripts/recovery-check-workflow.mjs`
- `node scripts/recovery-check-components.mjs`
- `node scripts/recovery-check-edge.mjs`
- `node scripts/recovery-check-existing-sql.mjs`
- `node scripts/check-recovery-save.mjs`
- `node scripts/recovery-check-load.mjs` and `node scripts/recovery-check-load.mjs --history`

Do not substitute older `check-*` production CLI wrappers for these explicit localhost scripts. All restricted evidence/runtime/live-copy files stay ignored under this worktree and must not be pushed or published.

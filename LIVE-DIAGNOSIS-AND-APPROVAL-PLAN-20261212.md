# Live diagnosis and proposed recovery — 12 December 2026

Status: owner approved isolated implementation on 12 December 2026. Recovery code and a candidate migration are being tested locally. No recovery migration, deployment or production-data correction has been executed. See RECOVERY-CHECKPOINT-20261212.md for measured progress.

## What was actually inspected

- Live project `pgvoixprzecvdrueaxgk`, confirmed against the deployed public application URL/key fingerprint and the linked project.
- Current PostgreSQL activity, connection counts, relation sizes, normalized query statistics, live function definitions, role timeout settings and migration history.
- Six hours of retained PostgreSQL, PostgREST, auth, API gateway and Edge logs. Each evidence file records its exact UTC window and SQL. The principal error window is 04:26:32–10:26:32 UTC (06:26:32–12:26:32 SAST); the latency window is 04:31:07–10:31:07 UTC.
- A separate read-only copy of the deployed paneer Edge function: version 8, last updated 27 November. The deployed frontend asset is `index-DWK5xb-p.js`, SHA256 `157623ee0d80f6831d1972bb452ad4af4a2a033d3ad9c8cd9720cc170572427c`.

No synthetic round, stage, cutting, packing or stock write was made. Production continued during inspection: source counts advanced from 424 to 429 rounds and 334 to 338 finished-stock records between read snapshots. Those ongoing changes were not restored or overwritten. Supabase CLI's temporary diagnostic login-role failures are excluded from the application findings.

## Confirmed findings

| Finding | Live evidence | Consequence |
| --- | --- | --- |
| Opposing lock order | Two deadlocks at 08:06:48 and 08:07:17 UTC. `create_production_round` holds the rounds row; `refresh_halloumi_pool_from_sources` then tries to update milk lots. `commit_paneer_traceability` acquires milk lots before rounds. The deadlock graphs name both operations. | Concurrent saves can wait on each other and one transaction is aborted. |
| Halloumi work runs for unrelated rounds | The deployed Halloumi refresh trigger reacts to any changed production-round collection, including paneer, and attempts a milk-lot update. | A paneer-only action acquires a hidden milk-lot dependency and does unrelated reconciliation work. |
| Broad comparison and retry loop | Deployed Edge code reads and version-checks six collections for every paneer command, seven for assembly, and immediately retries conflicts up to five times. The log window contains 1,646 `40001` errors raised at the collection-version comparison. | Changes to unrelated stock/lot collections can invalidate a simple stage save, repeating reads, preparation and commit requests. These are attempt counts, not 1,646 distinct user entries. |
| Shared paneer command lock | The deployed commit function has one advisory lock for all commands. 87 `55P03` errors occurred specifically at that advisory lock. | A slow command queues unrelated paneer actions behind it. |
| Full response is built before transaction ends | 226 paneer `57014` timeouts occurred at the SQL statement aggregating all six collections into the return value. The six collection documents currently total about 2.07 MB of JSON text. | Even a small edit can hold the transaction open while a large, unrelated response is built. Edge response compaction happens afterwards and cannot remove this database work. |
| Other paths also fail | 74 `app_state` statement timeouts and 33 round-creation statement timeouts occurred in the same error window. | An activity-only patch cannot be called an all-forms repair. |
| API connections queue | PostgREST explicitly logged `PGRST003`: timed out acquiring a connection from its pool. Its configured acquisition timeout is 10 seconds. | Small reads and login profile requests can wait before useful SQL runs. |
| Edge workers exhaust wall time | In the 04:34:34–10:34:34 UTC window, 92 worker shutdowns report `WallClockTime`. Edge request logs include 206 status-546 responses with p95 duration about 150.7 seconds. Observed wall-clock shutdown CPU maximum was 1.249 seconds. | Repeated downstream waits/retries can consume the worker's lifetime; the form receives an error or no confirmation. The logs do not identify CPU exhaustion as this shutdown reason. |

The six-hour latency sample confirms the reported delay:

| Endpoint, successful requests only | Requests | Median | p95 |
| --- | ---: | ---: | ---: |
| Profile lookup through API | 909 | 6.55 s | 73.19 s |
| Shared state through API | 1,339 | 1.22 s | 44.42 s |
| Paneer commit RPC through API | 77 | 5.13 s | 23.76 s |
| Auth user check | 953 | 1.12 s | 19.20 s |

Failed requests are excluded from that table and make the overall experience worse. For example, the same paneer commit sample contains 177 HTTP 500, 17 HTTP 504 and two HTTP 520 requests. These include internal attempts/retries and must not be interpreted as a count of separately lost staff entries.

## What the evidence does and does not establish

The lock-order defect, unnecessary Halloumi coupling, global lock contention, broad comparison conflicts and full-response timeout location are confirmed by the deployed code and live logs. They are specific repair targets.

API queueing is confirmed. Its exact contribution to every auth delay is not independently isolated: profile SQL itself averages below 4 ms in the cumulative PostgreSQL statistics, while API response times are much longer. The auth callback deadlock fix is already present in the deployed bundle; replacing `AuthGate.tsx` again is not justified by this inspection.

At the 10:11 UTC snapshot there were no blocked application queries, 25 database connections and a maximum of 60. That quiet snapshot does not contradict the recorded failures during production. Query statistics date from September and include successful completed calls; their average/max values are not the six-hour gateway percentiles and do not describe aborted statements fully.

The audit history is approximately 1.04 GB and whole-document writes create growth. That is a scalability concern, but table size alone is not a proven reason to rewrite the database immediately. Realtime has substantial cumulative workload; its causal contribution to this incident is not established. No persistent platform pool-leak diagnosis or compute-upgrade recommendation is justified by the inspected evidence.

Git history places the broad Halloumi refresh in `b435291` (29 October), the six-collection traceability lock/check path in `171ee2c` (15 November), and response compaction in `2fc999c` (27 November). The deployed function still compacts only after PostgreSQL builds the full result. These identify the code interaction; they do not establish that any one December frontend commit caused the first slowdown. Increasing data/concurrency is a plausible trigger for the existing defect, not a measured historical conclusion.

## Revised plan for approval

Keep the current collections as the source of truth for the first recovery release. Defer the earlier record-table migration. Build the following repair in an isolated environment only after approval:

1. **Correct the lock graph and hidden trigger dependency.** Use one documented lock order for every affected RPC, including round creation, packing, butter/ghee and trace commands. Make the Halloumi refresh react only to changes in source fields actually used by Halloumi/HCP accounting. Preserve its source reconciliation and all protection/audit triggers. Route genuine cross-collection Halloumi/HCP edits through the ordered atomic path; reject stale legacy cross-source writes that cannot obey it with a clear refresh instruction. An old paneer-only edit must not start a Halloumi milk-lot write.
2. **Make paneer commands precise within existing storage.** Preserve the current command validation/recipe/trace rules. Identify the target record and real dependencies for each action. For ordinary stage/cutting/tray edits, validate the expected target record/fields and merge only the prepared change into the latest locked collection. A change to another round or unrelated finished stock must not invalidate it. Production start/bag allocation, mixed-case assembly and transfers retain all genuine shared-source preconditions; do not simply drop version checks. Replace the global all-command lock with operation-ID replay protection plus the necessary ordered source locks. Same-source disputes must still fail safely.
3. **Return a small confirmed result from PostgreSQL.** Return the receipt, changed records and their versions instead of constructing six full collection documents while locks are held. Update Edge and client consumers together. A replay returns the original confirmed receipt without a second effect. Keep the initial read/realtime source authoritative. Introduce an explicit compatible protocol and a tested old-client gate; do not silently feed a new record-shaped response into clients expecting whole arrays.
4. **Make operational save outcomes visible and reliable.** Convert the affected background `void` setters to awaited, rejecting saves. Keep form values and operation ID during a pending/unknown result; suppress duplicate taps; close/reset/show success only after confirmation. Use bounded retries only for genuine transient conflicts, with a total deadline and the same operation ID. Never restart a logical save with a new ID after an uncertain response. Cover generic butter/ghee, Halloumi/HCP and other forms, not only paneer activities. Keep authorization/profile approval checks intact.
5. **Reproduce and verify before a live release.** First reproduce the logged deadlock, unrelated-version conflict and excessive response path with the current deployed code on a separate local production-sized copy. Then test the proposed repair against the same workload. If login/API queueing remains after these causes are removed, stop rollout and investigate the remaining service bottleneck; do not declare the application fixed or raise timeouts to conceal it.

## Files and definitions expected to change after approval

| Location | Scope |
| --- | --- |
| One new reviewed recovery migration | The relevant RPC lock order, Halloumi trigger relevance checks, exact-record preconditions, compact commit response and legacy-writer safeguards. Preserve prior applied migrations and all audit history. |
| `supabase/functions/paneer-traceability/index.ts` | Actual dependency reads, bounded retries, compatible small-result protocol and replay. |
| `src/traceability/server/commands.ts` and generated `_shared/paneerCommands.js` | Reuse existing transition rules and make command dependencies/changed records explicit; one generated source, no divergent copy of business arithmetic. |
| `src/traceability/transport.ts`, `src/hooks/useSupabaseState.ts`, `src/store/AppContext.tsx` | Confirmed-result application, record/version handling, acknowledgement and errors without a second snapshot write. |
| Affected handlers in `ProductionBoard.tsx`, `ButterTab.tsx`, `GheeTab.tsx`, `HalloumiTab.tsx`, `CrumbingTab.tsx`, receiving/distribution and related forms | Await the save contract and preserve form data on rejection/unknown result. Enumerate each call site before implementation; preserve layouts and workflow choices. |
| Existing unit, SQL and browser test files plus focused regressions | Deadlock/old-client/duplicate/lost-response tests and product accounting checks. |

The undeployed `1a3b084` narrow candidate is not this complete repair. The unrelated dirty AuthGate, recipe work, exports and local QC preview are excluded.

## Acceptance, release and rollback

- Reproduce the two live lock orders concurrently; verify the repaired path has no cycle. Test two devices editing different rounds, the same round, ingredient bags and the same stock source. Include older direct-snapshot clients and concurrent round creation/HCP updates.
- Check initial weighing/cloth and after-cutting, tray reuse/release, partial packing, mixed cases, corrections, returns, handovers, internal/external butter, blending, late ghee allocation, Halloumi pool balances, CIP and milk-lot isolation. Compare source IDs/counts/checksums and accounting totals. Preserve explicit historical adjustments.
- Test lost successful response, duplicate click, replay, changed request with reused ID, denied permissions, token expiry, incomplete realtime payload, backend rejection and reconnect. No duplicate quantity/audit effect; no success message before confirmation.
- Run the exact candidate's full existing tests, SQL regressions and authenticated browser workflows at current and doubled data volume with 1/5/10 clients. Target p95 confirmed save ≤2 s, p99 ≤5 s and p95 login ≤5 s, with no unexplained timeouts/deadlocks. These are proposed acceptance gates, not claimed results.
- Establish a restricted current recovery snapshot and exact compatible baseline before any authorized live migration. Rehearse old/new Edge/frontend protocol combinations before activation. A rollback keeps current records, idempotency/audit protections and a compatible writer; never restore a whole old collection or blindly deploy a baseline that reintroduces the observed defects.
- Publish only the tested, approved release. Verify deployed versions, live read-only totals and real error/latency metrics before asking staff to evaluate usability. No production reset, trigger disabling, broad timeout increase, service restart or paid compute change is included in this plan.

## Evidence and remaining verification

Restricted evidence is under `supabase/diagnostics/evidence-20261212/`: live function definitions/role settings/migrations; collection response sizes; timestamped log queries/results; deadlock graphs; API latency; Edge shutdown reasons; and the deployed public frontend snapshot. The read-only deployed Edge source copy is in `supabase/diagnostics/deployed-edge-20261212/`.

This diagnosis verifies the repair targets. It does not prove an unbuilt fix will pass the acceptance gates. No candidate fix was implemented or load-tested during this diagnosis; no application workflow was deliberately saved in production. Isolated implementation has since been approved; release verification remains in progress.

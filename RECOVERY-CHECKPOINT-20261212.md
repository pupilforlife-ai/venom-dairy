# Recovery checkpoint — 12 December 2026, regional follow-up

**The reviewed primary recovery is deployed and pushed as c407fdb.** Owner approved controlled activation. Exact migration, Edge/frontend identities and preserved source snapshot checks are in `RECOVERY-ACTIVATION-20261212.md`. No production data correction was performed. Continue in `tmp/auth-session-stall-20261211`, branch `fix/auth-session-stall-20261211`. Main directory has unrelated dirty recipe/QC/artifact/AuthGate work; leave it alone.

Full measured results, exact files, outstanding limits and proposed controlled activation: `RECOVERY-VERIFICATION-20261212.md`. Earlier live diagnosis: `LIVE-DIAGNOSIS-AND-APPROVAL-PLAN-20261212.md`.

## Completed

- Actual deadlock/version conflict/full-response issue reproduced on unchanged restricted production-size local baseline.
- Candidate ordered source locks, narrow record/field deltas, compact receipts, idempotent retries, acknowledged forms, Halloumi trigger filtering and guard optimization implemented.
- Butter blend/packing, Halloumi output/vacuum and ghee packing linked updates atomic; real React handler/SQL tests passed, including lost replies and repeated taps.
- Complete paneer start → stages → cloth/cut/trays → pack → mixed cases → handover/return SQL/domain test passed; original unrelated records unchanged.
- Old/new Edge/receipt compatibility, actual authenticated/pending/anonymous role checks, all-or-nothing rollback and 72 original/optimized guard comparisons passed.
- 518 unit/component tests; typecheck/build/render checks passed. Eleven existing SQL business suites passed. One outdated TEMP packing test was repaired without changing production semantics.
- Repeated 10-client load: 100 current-size saves p95 898 ms; 100 doubled-size saves p95 1,875 ms. Another 100 current-size saves with 6,128 synthetic audit entries / 2.95 GB history p95 925 ms. Local SQL/command measurements, not live HTTP/auth.
- Security advisors: four pre-existing findings in both baseline/candidate, zero new ones.
- App served disconnected on localhost 4318. Browser host remains unavailable; no visual/browser-console check claimed.
- Fresh read-only live check shows intermittent upstream auth/profile 5xx even during a quiet DB window. Auth/REST/DB health checks later healthy. Further live verification is mandatory; do not claim the local code fixed every login failure.

## Next

The primary live save RPC is faster, but full Edge saves still run in Paris while the database is in Mumbai. The measured 80 successful requests have median 2.864 seconds and p95 5.004 seconds. Do not claim the two-second live gate passed.

A narrow regional follow-up is prepared: Mumbai invocation, normal-routing fallback with the same operation ID, unchanged seventeen-second total deadline, and browser CORS support for x-region. 521 unit/component tests, typecheck, production build and the actual client/Edge/local-SQL lost-response replay test pass. Deploy the compatible Edge CORS change before the frontend; no additional migration is needed. Verify the deployed source and inspect naturally occurring positive staff saves afterward. Preserve c407fdb as the pre-regional code baseline.

Browser host remains unavailable; no visual/browser-console or genuine signed-in GUI check is claimed. Do not fabricate production entries for timing tests. Any remaining upstream auth failure requires separate evidence; never bypass approval or restore old source snapshots.

Local PostgreSQL: 17.11, `127.0.0.1:54329`, loopback-only test credential in scripts. `scripts/recovery-local-db.mjs` starts it. Runtime/data/log evidence remains ignored and restricted in `tmp/recovery-runtime/` and `supabase/diagnostics/evidence-20261212/`. Existing Supabase CLI credential works; do not ask the owner to log in again. No production sessions/passwords were copied.

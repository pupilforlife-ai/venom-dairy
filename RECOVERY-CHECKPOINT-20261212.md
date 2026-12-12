# Recovery checkpoint — 12 December 2026, 16:25 SAST

**No live deployment, migration or data correction has occurred.** Owner approved isolated implementation/testing. Continue in `tmp/auth-session-stall-20261211`, branch `fix/auth-session-stall-20261211`. Main directory has unrelated dirty recipe/QC/artifact/AuthGate work; leave it alone.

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

1. Commit this isolated verified candidate/checkpoint without restricted runtime/evidence files. Test the exact commit. No push to main or live activation until the concrete rollout/refresh impact is reviewed.
2. Review activation sequence in verification document: exact single migration, compatible Edge/frontend, fresh restricted snapshot, old-client source-change gate and live timing/receipt checks. Never apply all pending migrations or blindly restore baseline data.
3. If live auth failures persist, correlate those failures separately; do not bypass profile approval, restart production or buy compute without evidence/authorization.

Local PostgreSQL: 17.11, `127.0.0.1:54329`, loopback-only test credential in scripts. `scripts/recovery-local-db.mjs` starts it. Runtime/data/log evidence remains ignored and restricted in `tmp/recovery-runtime/` and `supabase/diagnostics/evidence-20261212/`. Existing Supabase CLI credential works; do not ask the owner to log in again. No production sessions/passwords were copied.

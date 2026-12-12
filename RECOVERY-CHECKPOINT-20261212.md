# Recovery checkpoint — 12 December 2026

Owner approved isolated implementation. **Nothing has been deployed or applied to production.** Do not use the main dirty worktree as a release source. Current worktree: `tmp/auth-session-stall-20261211`, branch `fix/auth-session-stall-20261211`.

## Verified so far

- Restricted read-only copy of 15 live collections, 430 rounds, 340 stock rows, 51 function definitions, 16 triggers and table permissions. All test data and the PostgreSQL 17.11 runtime are under ignored, restricted `tmp/recovery-runtime/`. No production sessions/passwords copied. Do not commit/upload that directory or diagnostic evidence.
- Local baseline reproduces the actual round/milk-lot deadlock (`40P01`), unrelated-version failure (`40001`) and 1,990,162-byte no-change RPC response. Source values/versions unchanged after rolled-back reproduction.
- Candidate removes irrelevant Halloumi coupling, introduces ordered real-source locks and a record-patch commit protocol, and retains existing sources and safety/audit guards.
- Local candidate: 1/5/10 concurrent distinct-round saves succeeded without version retries; competing same-round save rejected; receipt replay changed no source/audit rows; reused ID with changed request rejected; unrelated records/counts/lot balances unchanged.
- First current-size ten-client p95: 1,297 ms; largest reply 1,298 bytes versus 1,990,162 bytes (99.93% smaller). This is local SQL plus transport overhead, not production API latency.
- Doubled-size 860-round test initially reached 2,611 ms. Profiling identified unchanged butter/ghee guard scans. Optimized guards match original decisions in 72 comparisons, including malformed and invalid historical records. Latest doubled-size ten-client p95/max: 1,980 ms. Ten requests are not enough for a statistically strong p99 claim; repeated-load testing remains.
- Actual React save hook against actual local SQL: waits for reply, propagates guard rejection, replays a lost reply once, retains another device's missed record and handles incomplete realtime. No production localStorage cache writes.
- Existing SQL temporary-table regressions passed (paneer atomic packing/cloth, labels, rejection history, stale writes, owner corrections, late-butter validation, replay and lot isolation). These tests ran on localhost only.
- 476 unit tests, TypeScript check, production build and the paneer countdown/responsive render regression passed. No stylesheet or desktop/mobile layout redesign is included.

## In-progress implementation

`20261212122308_production_save_recovery_v2.sql` is a candidate only. Existing v1 commit remains for expansion compatibility. New Edge handler negotiates v2 records; older response shapes are rebuilt outside the commit transaction. Generic forms now use record deltas and acknowledged Promises. Consumer handlers were updated to await them, preserve forms on errors and guard repeated submissions. This broad consumer change requires remaining workflow review before release.

## Required next checks before release

1. Full paneer workflow against actual local functions: production start/ingredient snapshot, stages, cutting/cloth, after cutting, trays, packing, mixed-case assembly/return/handover; source counts and untouched-lot comparisons.
2. Butter/ghee/Halloumi/HCP transactional workflows and multi-write handlers. Review partial-success/retry behaviour; do not pretend sequential writes are atomic.
3. Compatibility: old receipt replay via v2, new receipt replay via v1 (requires receipt-result unwrapping), old/new Edge/frontend combinations, generic unknown-response retries and authorization. No unsafe v1 rollback.
4. Repeated current/doubled volume concurrency, real errors/timeouts and deadline tests. Login/API latency is not yet verified by the local SQL tests.
5. Browser connection was retried: CUA reports **“The browser access host is unavailable.”** Do not keep asking for permissions or claim a browser workflow passed. Continue code/component/SQL testing; GUI verification remains an explicit limitation until the host is available.
6. Test the exact committed release; restricted fresh snapshot and compatible rollback before any approved live migration. Do not apply unrelated pending migrations or the older narrow candidate by itself. Keep recipe/QC/main-worktree edits excluded.

## Local runtime

PostgreSQL listens only on `127.0.0.1:54329`. `scripts/recovery-local-db.mjs` starts it; `scripts/recovery-bootstrap.mjs` prepares the unchanged baseline. Scripts named `recovery-*` and `check-recovery-save.mjs` use explicit localhost configuration, never linked production writes. Diagnostic CLI access already works; do not ask the owner to log in again.

The previous automatic-review quota failure prevented one local profiling command from running. The owner's “continue” was followed by a successful retry. It was not an unsafe-action rejection.

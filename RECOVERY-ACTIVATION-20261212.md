# Recovery activation — 12 December 2026

The owner explicitly approved the reviewed controlled rollout. The following actions were completed against the existing live project; no unrelated pending migration, recipe/QC work or dirty main-worktree AuthGate edit was included.

- Recovery code `c407fdb2686dc5216a2b1b3e2b403063b94d73a0` and baseline tag `baseline/production-before-save-recovery-20261212` are pushed. Main was advanced by fast-forward from `de25fcd`; no force push or local dirty-worktree overwrite.
- The fresh restricted consistent pre-activation snapshot was captured at 14:47:36 UTC. All 51 original function definitions matched the tested baseline. Sources, 778 command receipts, migration metadata and deployed Edge v8 source were archived under ignored, restricted `tmp/recovery-runtime/activation-20261212/`.
- Only `20261212122308_production_save_recovery_v2.sql` was applied, with a three-second lock timeout and additional assertions in the same transaction. The assertions verified every `app_state` row byte-for-byte unchanged and every pre-existing app-state trigger's enablement mode unchanged. Migration SHA256: `fca8fe1b1c5c01eeb446a5adc19ea9295dab73c683eaf7de4190fd059421dee5`. The activation wrapper was rehearsed on a fresh local clone before use.
- Only migration version `20261212122308` was marked applied. Neither `db push` nor another pending migration was run.
- Paneer Edge function v9 is active, `verify_jwt=true`. Read-back `index.ts` and `_shared/paneerCommands.js` match the exact tested source bytes.
- The exact frontend was built without moving the live domain, then promoted. The subsequent main-branch Git build is READY on the same live domain: `dpl_4NbN6QYRk1afQSym39yNunZpsxJ9`. Vercel metadata confirms commit `c407fdb...`, branch `main`, existing project `prj_Ft3ORPEy93YqDRwx2Sm1wcGszbDf`.
- The live HTML and bundle returned 200. Bundle `/assets/index-B_7H9ixl.js`, SHA256 `ee7d23ae4ae0ed475592718feb9d619622426009385c0260a94c266b021021e6`, contains v2 record saving and the correct Supabase project URL.
- Post-release consistent snapshot at 14:56:29 UTC showed no source-record differences from the pre-release snapshot, all original receipts unchanged and no added receipts yet. All sixteen original public trigger definitions were retained; the new source lock trigger brings the total to seventeen. Fourteen original triggers belong to `app_state`; its new total is fifteen, all in their retained origin modes. No trigger was disabled or reset.
- Read-only privilege checks confirm RLS, service-only paneer commit, approved-user generic save with no anonymous access, and unexposed private merge helpers.

## First live observations

After release, naturally occurring requests succeeded: eight v2 commit RPCs returned 200 (median 586 ms; maximum/p95 1,043 ms), and eleven full Edge requests returned 200 (median 3,718 ms; maximum/p95 4,480 ms). Token, user, profile and state requests in that sample returned 200 as well. These are small early samples and include no agent-created production entry.

The full save duration still exceeds the reviewed p95 target of two seconds. Do not present the faster SQL component as end-to-end performance. Investigate transport/region overhead without restoring old unsafe writers or production snapshots. Supabase metadata confirms the database is in Mumbai (`ap-south-1`). Diagnostic anonymous pings were deliberately rejected before profile/data access; they are not failed staff saves.

Chrome browser host remains unavailable. No authenticated visual workflow/browser-console pass is claimed. The successful real API mutations and local workflow tests do not remove that limitation.

## Current operating guidance

Staff should finish open entries before refreshing to the deployed version. No force reload was applied. Old unsafe Halloumi/HCP source updates are refused until refreshed; ordinary legacy paneer activity remains compatible. Do not repeat uncertain physical entries as new records.

The safety baseline is a code/audit reference. Never restore an entire pre-release collection over subsequent staff work. All private snapshots/runtime files remain ignored and must not be pushed or published.

## Regional follow-up

The extended post-activation sample contains 80 successful v9 requests in Paris (`eu-west-3`), median 2,864 ms, p95 5,004 ms and maximum 8,749 ms. Three 400 responses need to be distinguished from service failure/unknown saves; deliberately rejected diagnostic pings are counted separately as 401. The project database is in Mumbai (`ap-south-1`). This explains an avoidable network path: each authenticated save performs multiple sequential Auth/profile/receipt/state/commit requests back to the database region.

The prepared follow-up invokes only paneer saves in Mumbai. It retains an eight-second first-attempt deadline and a fallback through normal routing of at most nine seconds, bounded by the original seventeen-second total. Both attempts carry the exact same command ID/body; SQL receipts prevent a second source/audit effect if the first reply was lost after commit. Authentication refusals and definitive validation conflicts are not automatically rerouted. The backend additionally allows the SDK's `x-region` header in browser preflight. No SQL, source quantities, permissions, recipe or layout changes are included.

521 unit/component tests, TypeScript checks and an actual client → Edge → local SQL test passed, including a deliberately lost committed reply followed by cross-region retry. The latter asserts one source-history effect and one receipt. The actual OPTIONS handler also passes the regional browser preflight check. See [Supabase regional invocation guidance](https://supabase.com/docs/guides/functions/regional-invocation); its explicit-region outage caveat is why normal-routing fallback is retained. Live positive-save timings must still be measured after this follow-up; anonymous pings do not establish its end-to-end performance.

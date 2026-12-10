# Compose child observation proposal (source only)

Reason: public artifact16464682328 for source da711f98/run48659918500 showed compose-version attempt1 TIMEOUT with closed=true and settled=UNKNOWN, but no child stream snapshot or startup errno. This proposal targets exact private29b2a5604762713adb9e4339c89d28584cf8ed79/tree4f287563767a12726b57cba88f551434ef412ef2. It is diagnostic implementation, not a timeout remedy.

Existing events already report compose-spawn, compose-first-stdout, compose-first-stderr, compose-exit and compose-close with phase/attempt clocks. They are reused unchanged, including private PID-only stage files. The enclosing process's existing public six fields keep their meanings; the optional strict child field adds only:

- fixed requested command and executable-operand classes (never raw argv/path/env);
- allowlisted pre-spawn startup errno ENOENT/EACCES/OTHER/null;
- per-stream observed byte count capped at its existing stream limit+1, with an explicit capped flag;
- individual readable-end and stream-close callback-observed booleans at the existing finish boundary;
- resolvedImage and selectedPlugin fixed UNKNOWN.

No output content, digest of private output, raw stderr, PID, pathname, credential, header or environment is added to the public journal. Existing stdout stays in the same bounded in-memory result path; stderr bytes are counted but never retained. No executable lookup, OS process inspection or plugin discovery is added. Requested BARE_DOCKER is not OS-selected executable identity. First-byte timestamps come from the existing event journal. False end/close flags mean not observed at this boundary, not an absence assertion. Zero bytes plus end/close observations distinguishes completed empty direct streams; zero without completion remains incomplete observation. Neither proves plugin quiescence or changes settlement.

The process launch, argv, exact child environment, shell/detached/windowsHide/stdio options, timeout/output limits, abort/kill/escalation/settlement timers, process-owner uncertainty, all target assertions and preparation logic are preserved. The new snapshot is carried through the existing public journal/schema/finalizer; old six-field journals remain readable and missing observations are not backfilled. Invalid/extra child fields refuse.

## Precise next discriminator

On a separately authorised future selected invocation (none granted here):
1. No spawn event + STARTUP/ENOENT or EACCES locates an observed OS launch-resolution refusal; no spawn event without that receipt stays UNKNOWN.
2. Spawn observed + first-byte event/count>0 identifies an emitting client. End/close flags show whether each direct stream completed; no raw content is published.
3. Spawn observed + both counts0 + both end/close flags true shows completed empty direct capture at the timeout/exit boundary. Missing stream completions is a different incomplete-capture boundary.
4. Existing exit/close phase events and errorCategory/signal/settled stay authoritative. closed=true never upgrades Windows forced-termination settlement UNKNOWN.

Actual OS-selected image and plugin remain UNKNOWN without separately approved evidence; this change cannot establish why Compose stalled. No retry, timer increase, environment expansion or expected-refusal run is authorised. The prior b066 source analysis and failed artifacts stay separate.

## Handoff and verification

Three changed existing files, one small pure metadata helper, one new eight-definition pure regression file and this note. Exact whole preimages and Git blob identities are retained. All parser/import/test/type/QA/runtime/proc/Compose/container/network probes are NOT_EXECUTED. Only text/byte authoring and static comparisons occurred. Root owns independent source review, path/ledger registration, finite new-test/syntax/semantic appointments and integration. No tracked source or Git ref/index was modified.

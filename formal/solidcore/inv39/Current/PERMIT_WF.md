# Current REP permit storage-map preservation

`Rep039PermitWfProved.lean` derives well-formed physical and transient storage
through the complete current public permit call. It combines that result with
the [exact nonce update](PERMIT_EXACT.md), retaining every original input,
context and initial-state premise. It adds no per-step readiness witness.

## Approval, signature prefix and public result

Fresh approval helpers follow the already checked current private bodies and
add an explicit transient-storage frame. Event emission preserves transient
storage; allowance writes normalize storage and preserve transient storage.
Both rejected and normal helper branches remain covered. No historical or
current source body, binding or earlier theorem is changed.

The signature-prefix proof uses the existing world-echo relation. A direct
write preserves well-formed maps; a world adoption constructs them by folding
normalized keys and values. The proof carries both invariants from the
initial state through nonce execution, actual hashing/recovery and the
framed approval call. It does not replace the precompile with a mock or
assume that signature execution succeeds.

`actualPermitWf` derives well-formed storage and transient maps from an
observed complete successful public call. `actualPermitExactWf` combines
that result with the exact ordered nonce/allowance writes and the derived
checked-mode no-overflow condition. `twinReadBound` consequently derives word
bounds for all reads from both maps. The original well-formedness premises
remain necessary to the existing echo/readback proof and are retained; they
are not replaced with separately supplied post-state invariants.

This completes a preservation component used by the later
[six-method history](PERMIT_HISTORY.md). That additive root also derives
transient preservation for the other five normal token methods. The later
[cancellation/history refinement](CANCELLATION.md) adds signed cancellation
and its composition with those methods. The storage effects retain
ordered writes and explicit key separation for framed account/supply/nonce
reads, without asserting arbitrary hash injectivity.

## Cases and replay

Five native selector cases retain transient sentinels through actual
signature/approval execution and complete-call failures: zero sentinels,
nonzero and maximum-word values, invalid `v` after the nonce prefix, and
signature replay. Observations include both supply counters, physical holder
balance, nonce, allowance, persistent sentinel, transient sentinels and events.
They use the existing real `Reputation`-domain public-test-key signature and
the actual precompile. All sixty-five prior selector cases, twenty-six mixed
history groups and six nonce-expression cases remain unchanged, for seventy
selector cases in total.

Use the exact pinned environment in [BURN.md](BURN.md):

```sh
python3 -B formal/solidcore/inv39/Current/replay_burn.py "$MODELS" "$SOLIDCORE" --with-permit-wf
```

This selects permit map preservation and every earlier current REP root.
Default and prior options are unchanged. `--dry-run` authenticates and stages
sources but checks no Lean proof. Twenty-five runner tests retain previous
rejection cases and check additive closure/CLI precedence. Recursive axiom
audits allow only the existing standard axioms and checked native Boolean
decisions.

The later [signed-transfer/nine-method refinement](SIGNED.md) also covers
both ERC-3009 transfer entrypoints and their history composition.

General cryptographic unforgeability/replay
arguments, initialization, canonical
lifecycle, complete abstract allowance-map history and coordinator/world
correspondence remain open. No entire UNI-03/06/08/09 claim is added;
coverage stays **52/74**. Existing pins, tests, counterexamples and earlier
proof statements are unchanged.

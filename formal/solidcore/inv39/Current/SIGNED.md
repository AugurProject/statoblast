# Current REP signed transfers and token histories

`Rep039SignedHistoryProved.lean` adds complete current public
`transferWithAuthorization` and `receiveWithAuthorization` execution to the
earlier seven methods. The proof uses the actual generated private helper,
type-hash wrappers, signature library and recovery precompile. No protocol
body, earlier theorem or source pin is changed.

## Physical payment and map invariants

The additive current `actualPayment` retains the historical statement and
premises. A complete observed normal signed call derives sufficient debit,
the physical balance-ledger move and an unchanged theoretical-supply counter.
Its ABI widths, initial map invariants, admitted accounts, ledger/flag-key
separation, total word bound, zero call value and matching storage/event
context remain explicit. It assumes no signature success, supplied balance
readback or intermediate execution witness.

Fresh current imports use the already verified private transfer/rejection
layer. They avoid the obsolete historical public-transfer and mint-event
bindings. The current signature-prefix allowlist remains unchanged.

`actualPaymentWf` additionally derives well-formed physical/transient maps
under those same premises. The map proof follows actual authorization-flag
storage, hashing/recovery and the framed private transfer. Transfer readiness
is obtained from the flagged state; no post-state or per-step map invariant
is supplied. The original narrower payment theorem remains unchanged.

## Used-flag refusal

`actualPaymentUsedNoNormal` follows both complete public wrappers and rules
out a normal result when the physical authorization flag is already one.
It retains the decoded ABI-width and zero-value domain and requires no valid
signature, funded ledger or cryptographic premise. The proof follows the
window/recipient checks and then the original used-flag guard before hashing
or recovery.

`cancelledPaymentNoNormal` combines a successful actual cancellation's exact
flag readback with that guard for either signed-transfer entrypoint. This is
a control-flow result about the supplied flag or adjacent cancellation and
payment calls. It does not claim cryptographic unforgeability, total execution
for every input/fuel, one universal error string, or flag persistence through
arbitrary intervening writers. Physical key separation is retained where
movement must frame the flag and admitted ledger.

## Nine-method histories

The new history embeds every earlier seven-method execution. It adds both
actual signed-transfer entrypoints, keeping the original ABI, context,
participation and authorization-flag footprint premises. Source success
derives funded debit and the physical ledger move. The existing balance-sum
law then derives unchanged circulation, while the actual helper preserves
the cap.

One initial physical ledger, solvent word-sized cap and well-formed physical
and transient maps derive every prefix's ledger/map invariants, both maps'
word-read bounds, the exact accounting fold and the original mint budget.
Per-call mint/burn authorization and the fixed allowance/nonce/flag separation
footprints remain explicit. The later [owner-guard refinement](OWNER_CALLER.md)
derives caller equality from complete source success with a bounded stored
owner; it does not remove those premises from this history. No arbitrary hash injectivity is asserted.

The recorder executes actual calls before checking only the stated decoded
ABI, compatible context and finite-footprint domain. Reverted calls enter
the unchanged full rollback rule. It checks no signature validity,
affordability, supplied readback or intermediate map invariant.

This covers the nine stated normal mutation methods plus arbitrary reverted
calls. It does not include normal initialization/reinitialization, derive
canonical owner/deployment provenance, or provide a complete abstract
allowance/authorization map and coordinator/world history.

## Cases and replay

Twenty-four additional actual selector cases cover both signed methods,
strict window boundaries, recipient binding, altered fields/domains,
invalid `v`/`s`, nonpayable rollback, self/zero transfers, maximum amount,
replay and cancellation interaction. Valid signatures exercise low-balance
and zero-receiver failures after flag storage/event emission, checking full
rollback of that prefix. Three mixed traces interleave all nine methods,
second permit nonce, failed signed prefixes and cap exhaustion. All earlier
cases remain unchanged: 106 selector cases, 35 mixed-history groups and six
nonce-expression cases total.

Seven new signatures use public test key 1, stored name `Reputation`, version
1, chain 1 and self address 4. The existing exactly pinned Noble libraries
generate and verify them, first reproducing an existing permit vector. The
actual interpreter/precompile checks their use. Standalone fixture states
do not claim a canonical constructor/initialization history.

Use the exact pinned environment in [BURN.md](BURN.md):

```sh
python3 -B formal/solidcore/inv39/Current/replay_burn.py "$MODELS" "$SOLIDCORE" --with-signed-history
```

This selects both signed transfers and the nine-method history plus all
earlier REP roots. Defaults and earlier options are unchanged. `--dry-run`
authenticates and stages sources but checks no Lean proof. Twenty-eight
runner tests retain prior rejection cases and check additive closure/CLI
precedence. Recursive axiom audits retain the existing
standard/native-decision allowlist.

General cryptographic arguments, initialization, canonical lifecycle,
complete abstract allowance/authorization maps and coordinator/world
correspondence remain open. No entire UNI claim is added; coverage remains
**52/74**. Existing pins, tests, counterexamples and proof statements are
unchanged.

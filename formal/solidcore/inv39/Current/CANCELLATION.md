# Current REP cancellation and token histories

`Rep039CancellationHistoryProved.lean` adds complete current public
`cancelAuthorization` execution and its composition with the six earlier
methods. It retains the exact pinned REP model, signature helpers and real
recovery precompile. No protocol body or earlier theorem is changed.

## Exact flag write and framing

`actualCancellation` retains the historical theorem's statement: an observed
complete successful cancellation has the reads of exactly one normalized
write of one to the author's authorization-flag key. Its initial physical
and transient map well-formedness and zero-value premises are unchanged.
The signature prefix is certified against the actual current bodies, rather
than replaced by a success assumption or a mocked recovery result.

`cancellationReadback` derives the physical used flag and every foreign-slot
read. `cancellationBooks` preserves the admitted physical balance ledger and
both supply counters under one explicit separation footprint for the flag
key. It needs no initial cap solvency or balance sufficiency premise.
`actualCancellationWf` derives well-formed physical/transient maps under the
same initial/public-call premises. The map proof follows actual flag storage,
world echo and event emission; it supplies no post-state invariant witness.

## Adjacent cancellation refusal

The flag expression reads the canonical value one after a successful
cancellation. `unusedReject` follows the source's used-authorization guard.
`actualCancelUsedNoNormal` rules out a complete normal cancellation when that
physical flag is one. `cancellationCannotRepeat` composes the first call's
exact readback and derived map invariants with that guard, ruling out a second
normal cancellation for the same authorizer and nonce. The second call may
use a different compatible context, relayer or signature values.

This is a control-flow result about adjacent calls. It does not assert
cryptographic unforgeability, total execution for every input/fuel, the exact
error of every possible second call, or preservation of a used flag through
arbitrary intervening writers. The standalone selector fixtures retain the
original already-used error and full-call rollback behavior.

## Seven-method history

The new history embeds every earlier six-method execution. It adds normal
actual cancellations with decoded ABI widths, zero sent value and membership
in a fixed authorization-flag footprint. That footprint is explicitly
separated from the admitted balance and supply slots, alongside the earlier
allowance and permit-nonce footprints. No arbitrary hash injectivity is
assumed, and no new separation between independent authorization namespaces
is silently supplied.

One initial physical ledger, solvent word-sized cap and well-formed physical
and transient maps derive every prefix's ledger/map invariants, both maps'
word-read bounds, the exact existing accounting fold and the mint budget.
Per-call mint/burn authorization remains explicit. Cancellations preserve
supply accounting; only successful mints consume initial unused mint capacity.
The proof does not turn the concrete authorization slots into a complete
abstract authorization-map history or derive canonical deployment/world
provenance.

The recorder executes actual calls before checking only the stated ABI,
zero-value and fixed-footprint domain. Reverted calls use the unchanged full
rollback rule. It checks no signature validity, intermediate map invariant,
affordability or supplied readback.

## Cases and replay

Twelve additional actual selector cases cover real-signature success,
already-used replay, invalid `v`/`s`, wrong signer/nonce/domain, changed stored
name, nonpayable rollback, maximum bytes32 nonce and cancellation at a later
timestamp. The already-used guard is also tested with invalid `v`. They observe
both supply counters, physical holder balance, authorization flags, permit
nonce, allowance, persistent/transient sentinels and events. Two actual mixed
traces interleave cancellation with all six earlier methods and rejected
signature prefixes. All earlier cases remain unchanged: eighty-two selector
cases, thirty-two mixed-history groups and six nonce-expression cases total.

The two new signatures use public test key 1, the stored `Reputation` name,
version 1, chain 1 and self address 4. They were generated with the existing
exactly pinned Noble libraries, independently verified there and checked by
the actual interpreter/precompile. The generator first reproduces an existing
permit vector. These standalone fixture states do not claim a canonical
constructor/initialization history.

Use the exact pinned environment in [BURN.md](BURN.md):

```sh
python3 -B formal/solidcore/inv39/Current/replay_burn.py "$MODELS" "$SOLIDCORE" --with-cancellation-history
```

This selects cancellation and the seven-method history plus all earlier REP
roots. Defaults and earlier options are unchanged. `--dry-run` authenticates
and stages sources but checks no Lean proof. Twenty-seven runner tests retain
the prior rejection cases and check additive closure/CLI precedence.
Recursive axiom audits retain the existing standard/native-decision
allowlist.

The later [signed-transfer/nine-method refinement](SIGNED.md) adds both
ERC-3009 signed-transfer entrypoints and used-flag refusal through their
complete wrappers. General cryptographic arguments, initialization, canonical lifecycle, complete abstract allowance/authorization
maps and coordinator/world correspondence remain open. No entire UNI claim
is added; coverage remains **52/74**. Existing pins, tests, counterexamples and
proof statements are unchanged.

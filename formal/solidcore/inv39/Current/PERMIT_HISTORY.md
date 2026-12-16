# Current REP permit and token histories

`Rep039PermitHistoryProved.lean` extends the existing five-method history
with actual successful current `permit` calls. One initial physical ledger,
solvent word-sized supply cap and well-formed physical/transient maps derive
all later ledger and word-read invariants. No step supplies an intermediate
well-formedness or nonce/allowance readback witness.

## Normal calls and rollback

Fresh additive movement and allowance helpers preserve transient storage
through the current private update, events, public mint, burn, transfer,
approve and transferFrom bodies. These frame the transient map exactly;
their existing endpoint, balance and allowance conditions are derived from
observed complete successful calls, as in the earlier five-method proof.

`Rep039.TokenHistory.Call.transient` composes those results with the existing
arbitrary-revert rule. `Rep039.PermitHistory.Call.linked` combines the unchanged
five-method ledger result with the transient frame, or uses the complete
public permit ledger and map-preservation theorems. The permit constructor
retains decoded ABI widths, zero call value, matching storage/event context
and participation in the fixed allowance/nonce footprints. Its execution
premise is the actual full call, not a separately supplied signature result.

The execution theorem derives physical books, cap solvency, both map
invariants, all physical/transient word-read bounds and the exact existing
`Change.apply` accounting fold. The mint-budget corollary keeps the original
consumption rule: only actual successful mints consume initial unused mint
capacity; burns do not replenish it. Permits preserve supply accounting.

Storage separation remains explicit. The participating allowance pairs and
nonce owners must be separated from admitted balance slots and supply
counters. The result asserts no arbitrary hash injectivity. Mint and burn
retain their per-call immutable-owner authorization premises; the history
does not derive canonical deployment or external coordinator provenance.

## Recorder and cases

The recorder executes actual current calls before domain checks. Reverted
calls enter the existing full rollback constructor. Normal permits check
only the stated ABI, zero-value and finite-footprint domain. It checks no
signature validity, affordability, intermediate map invariant or readback.
Permit contexts can vary sender, self, chain and timestamp; the source itself
continues to enforce its domain/signature/deadline guards.

Four additional native mixed traces use the real public-test-key signatures
and actual recovery precompile. They cover all six methods, a second nonce,
signature replay, expiry, charged-prefix failure, maximum allowance and a
persistent transient sentinel. Every earlier selector, nonce-expression and
mixed-history case remains unchanged.

## Replay

Use the exact pinned environment in [BURN.md](BURN.md):

```sh
python3 -B formal/solidcore/inv39/Current/replay_burn.py "$MODELS" "$SOLIDCORE" --with-permit-history
```

This selects the six-method history and every earlier current REP root.
Default and prior options remain unchanged. `--dry-run` authenticates and
stages sources but checks no Lean proof. Twenty-six runner tests retain the
previous rejection cases and check additive closure/CLI precedence. Recursive
axiom audits retain the existing standard/native-decision allowlist. Seventy
selector cases, thirty mixed-history groups and six nonce-expression cases
are included.

The later [cancellation/history refinement](CANCELLATION.md) adds signed
cancellation, adjacent cancellation refusal and seven-method histories.

The later [signed-transfer/nine-method refinement](SIGNED.md) adds both
ERC-3009 signed-transfer entrypoints and their history composition.

This is a conditional token-history component. General cryptographic replay
or unforgeability arguments,
initialization, canonical lifecycle, abstract allowance-map history and
coordinator/world correspondence remain open. No entire UNI claim is added;
coverage remains **52/74**. Source pins and existing counterexamples remain
unchanged.

# Current REP five-method histories

`Rep039TokenHistoryProved.lean` interleaves actual complete current REP public
mint, burn, ordinary transfer, approval and delegated transfer calls, together
with arbitrary observed reverted calls. It derives intermediate physical
books, bounded supply and normalized storage from one initial state and a
fixed explicit account/allowance-key separation footprint.

## Derived readiness and capacity

The new mint/burn effects and public-call well-formedness theorems follow the
actual existing source evaluations and normalized writes. The direct-transfer
proof additionally exposes exact complete post-storage. They preserve all
existing endpoint, cap and debit guard derivations; their observed-call
results derive those guards rather than assuming them. Earlier theorem
statements and proof roots remain unchanged.

The combined history embeds the earlier mint/burn/transfer history and the
approval/delegated history. Its one initial state supplies physical balance
books, circulation bounded by the theoretical word, a word-sized theoretical
supply and normalized storage. Fixed key separation remains explicit. The
existing decoded input, participation and per-call mint/burn owner-equality
conditions are retained. The theorem does not derive canonical owner
provenance or assert arbitrary storage-hash injectivity.

Induction derives each prefix's physical balance ledger, circulation at most
the theoretical supply, bounded theoretical supply, normalized storage and
bounds for all storage reads. Consequently the delegated branch no longer
needs a separately supplied bounded old allowance at each step. Successful
approvals and both transfer kinds leave the supply counters unchanged;
mint consumes capacity and burn decrements both counters equally. Reverted
calls restore their full original states, including charged allowance prefixes.

The exact existing `Change.apply` accounting folds over the actual calls.
`mintBudget` proves that final unused capacity is initial unused capacity
minus all successful minted amounts, and their sum cannot exceed the initial
capacity. Burns do not replenish it. This reuses the unchanged arithmetic
accounting theorem with the complete-call correspondence derived by induction.

The recorder composes the earlier proof-carrying recorders. It executes each
actual call, retains the decoded-domain checks and constructs the appropriate
history step; it adds no affordability or per-step readback test.

## Cases and replay

Five mixed traces combine all five normal methods with cap exhaustion,
charged-prefix balance failure, insufficient allowance, nonpayable rollback,
unauthorized mint, zero endpoints/amounts and maximum-word exhaustion.
Observations retain physical supply and balances, the addressed allowance,
sentinel storage, events, abstract balances and successful mint/burn totals.
All prior selector and mixed-trace cases remain unchanged.

Use the exact pinned environment in [BURN.md](BURN.md):

```sh
python3 -B formal/solidcore/inv39/Current/replay_burn.py "$MODELS" "$SOLIDCORE" --with-token-history
```

This selects the five-method history and every earlier current REP root.
Default and earlier options are unchanged. `--dry-run` authenticates and
stages sources but checks no Lean proof. Recursive axiom audits retain only
the existing standard axioms and checked native Boolean decisions.

Permit, signed-transfer/authorization, initialization and canonical
creation-to-call histories remain open, as do complete abstract allowance-map
history and coordinator/world correspondence. This conditional standalone
history does not discharge an entire UNI-03/06/08/09 claim. Coverage stays
**52/74**; exact pins, tests, counterexamples and earlier evidence are retained.

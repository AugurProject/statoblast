# Current REP exact permit nonce update

`Rep039PermitExactProved.lean` strengthens the complete current public permit
storage effect without changing the existing [permit framing](PERMIT.md)
statement or any earlier proof root. Its original input, context and
well-formed-storage premises are unchanged.

## Exact ordered writes

`actualPermitExact` derives final reads equal to the initial state with its
owner nonce written to `old + 1`, followed by the addressed allowance write.
`State.storeSlot` normalizes values, so this statement also describes the
interpreter's unchecked wrap mode precisely. The proof derives the exact
nonce write from the actual increment expression, carries it through actual
hash/signature execution and approval, then lifts through the complete public
entrypoint. It assumes no valid-signature or per-step execution-readiness witness.

The result additionally derives `context.checked = true → old + 1 < 2^256`
from successful execution. It does not impose checked mode as a new premise
on the general theorem. The normal public contexts used by the existing
recorders and selector cases retain the model's checked mode.

`nonceReadExact` derives the actual physical nonce read as normalized
`old + 1` when the allowance key is distinct from the nonce key.
`checkedNonceRead` then derives both the unwrapped physical increment and
its word bound in checked mode. This finite key-separation obligation is
explicit; no mapping/hash injectivity is assumed. The more general ordered
write result retains aliasing and does not require that separation.

`exactToCoarse` proves the strengthened effect implies the earlier existential
nonce effect, with witness `old + 1`. Earlier balance/supply framing and
all original premises remain available unchanged.

## Boundaries and replay

Six native cases execute the actual nonce increment statement at zero,
maximum-minus-one and maximum in both interpreter checking modes. Checked
maximum panics before its write; unchecked maximum wraps to zero. These are
expression-level interpreter cases, not a claim that a normal Solidity public
permit call can select unchecked mode. The previous eleven complete permit
selector cases retain checked maximum rejection and all real-signature tests.
All sixty-five selector cases and twenty-six mixed history groups remain
unchanged.

Use the exact pinned environment in [BURN.md](BURN.md):

```sh
python3 -B formal/solidcore/inv39/Current/replay_burn.py "$MODELS" "$SOLIDCORE" --with-permit-exact
```

This selects the exact nonce refinement and all earlier current REP roots.
Default and prior options are unchanged. `--dry-run` authenticates and stages
sources but checks no Lean proof. Twenty-four runner tests retain the previous
rejection cases and check additive closure/CLI precedence. Recursive axiom
audits retain only the existing standard axioms and checked native Boolean
decisions.

The later [signed-transfer/nine-method refinement](SIGNED.md) additionally
covers both ERC-3009 transfer entrypoints and their history composition.

The [map-preservation refinement](PERMIT_WF.md) now carries well-formed
storage and transient maps through permit. The [six-method history](PERMIT_HISTORY.md)
now derives prefix invariants through interleaved permits and token methods.
The [cancellation/history refinement](CANCELLATION.md) additionally covers
signed cancellation and adjacent cancellation refusal. General cryptographic
unforgeability/replay arguments,
initialization, canonical lifecycle,
complete abstract allowance-map history and coordinator/world correspondence
remain open. No entire UNI-03/06/08/09 claim is added; coverage stays **52/74**.
Existing pins, tests, counterexamples and earlier proof statements are unchanged.

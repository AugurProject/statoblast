# Current REP public permit framing

`Rep039PermitProved.lean` refines the complete current REP public
`permit(address,address,uint256,uint256,uint8,bytes32,bytes32)` by name and
selector `0xd505accf`. It follows actual parameter cleanup, deadline guard,
authorization-storage pointer, nonce write, typed-data hashing, signature
recovery/guard and the current three-argument approval helper. No signature
success or intermediate execution-readiness premise replaces those source steps.

## Storage effect and physical books

`actualPermit` retains the historical result's exact shape: for an observed
complete successful call, final reads equal an ordered nonce-slot write
followed by the addressed allowance write. The nonce write value is existential.
This result does **not** prove an equation saying that it is the old nonce
plus one, or a general cryptographic unforgeability/replay theorem. The native
cases below check concrete nonce increments and rejection boundaries.

Initial premises retain address/amount/deadline/byte bounds, well-formed
physical and transient storage, zero sent value and the current storage/event
context. There is no initial physical balance ledger, theoretical-supply
bound, solvency, immutable-owner equality or assumed valid signature in this
storage-effect theorem. The semantic guard proofs include the actual signature
helper calls and their precompile/world echo; successful execution is observed
at the complete public entrypoint.

`actualPermitBooks` adds initial physical books and explicit separation of the
addressed allowance key and nonce key from tracked balances and both supply
words. It derives unchanged physical balance books and unchanged circulating
and theoretical supply counters. It assumes no arbitrary mapping/hash
injectivity and needs no separation between the nonce and allowance keys for
this balance/supply framing result; the ordered-write statement retains any
such aliasing explicitly.

The current proof uses a fresh set of generic authorization helpers. Their
historical source files remain unchanged. The new dependency closure uses the
already verified current allowance/approval helpers and public-call resolver,
so it does not pull in the obsolete historical mint-event binding. Its leaf
list omits the removed `_msgSender()` helper. The checked current bodies must
still satisfy the same sound guard grammar and certified-call restrictions;
there is no permissive replacement for a missing helper.

## Real-signature cases and replay

Eleven native cases execute the actual selector with deterministic secp256k1
public test-key signatures for name `Reputation`, version `1`, chain `1`,
contract address `4`, spender `3` and deadline `100`. The physical seed stores
that name in the current token's name field; it is an explicit standalone
state, not a claimed canonical deployment-to-permit history. Signatures were
generated with the repository's already installed `@noble/curves` and
`@noble/hashes` dependencies and are checked by the interpreter's actual
precompile, with no crypto mock.

The cases cover success, replay, expiry, altered owner, maximum and zero
amounts, maximum nonce overflow, invalid signature `s` and `v`, nonpayable
rollback and a changed stored domain name. Observations retain physical
balance, both supply counters, nonce, allowance, sentinel storage and event
count. All fifty-four earlier selector cases and twenty-six earlier mixed
history groups remain unchanged, for sixty-five selector cases total.

Use the exact pinned environment in [BURN.md](BURN.md):

```sh
python3 -B formal/solidcore/inv39/Current/replay_burn.py "$MODELS" "$SOLIDCORE" --with-permit
```

This selects current permit plus every earlier current REP root. Default and
prior options remain unchanged. `--dry-run` authenticates and stages sources
but checks no Lean proof. Twenty-three runner tests retain the previous
rejection cases and check additive closure/CLI precedence. Recursive axiom
audits allow only the existing standard axioms and checked native Boolean
decisions.

The [additive exact-nonce refinement](PERMIT_EXACT.md) now strengthens this
root's existential write result and derives the checked-mode nonce increment.
The [map-preservation refinement](PERMIT_WF.md) also derives well-formed
storage and transient maps through permit. The [six-method history](PERMIT_HISTORY.md)
now interleaves normal permits with the five methods. The
[cancellation/history refinement](CANCELLATION.md) adds signed cancellation.
The [signed-transfer/nine-method refinement](SIGNED.md) adds both ERC-3009
transfer methods. General cryptographic arguments, initialization,
canonical lifecycle, complete abstract allowance-map history and
coordinator/world correspondence remain open.
No entire UNI-03/06/08/09 claim is added; coverage remains **52/74**. Existing
pins, tests, counterexamples and earlier proof statements are unchanged.

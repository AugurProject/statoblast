# Current REP owner guards from source success

`Rep039OwnerProved.lean` derives the immediate caller of complete normal
current `mint`, `burn` and `initialize` calls from the stored immutable owner.
It retains the existing word/key bounds and exact pinned model. No protocol
body, earlier theorem or historical evidence is changed.

## Mint and burn

`publicWrongCaller` follows the complete current public bodies. With a
word-bounded caller and stored immutable-owner word, a different caller
reverts with the original Zoltar-only error and the entire input state. The
proof follows parameter cleanup and the authority modifier before the
movement/cap suffix, so it needs no balance, cap-solvency, endpoint or
signature premise.

`callerFromSuccess` inverts that result: a complete observed normal mint or
burn has caller equal to the stored owner. `authorizationFromSuccess`
therefore derives the exact immutable lookup equality required by the
existing mint/burn theorems. Those earlier statements and their premises
remain unchanged. This additive result does not silently remove per-call
authorization from the existing history constructors.

The local input domain keeps `sender < 2^256`, `owner < 2^256` and
`value < 2^256`. It does not derive constructor provenance, a nonzero owner,
or a canonical factory address. The stored owner is an explicit initial
state observation.

## Initializer prefix

The initializer binding checks its actual current ABI and complete cleanup/
authority prefix, capturing the remaining metadata body without imposing an
unrelated metadata postcondition. `initializerWrongCaller` executes the
uint248 key cleanup and both uint256 cleanups, then follows the original
owner rejection before entering that captured suffix.

`initializerCallerFromSuccess` consequently derives caller equality from a
complete observed normal initializer. It retains the historical uint248 key,
caller-word and owner-word bounds. Cap and REP-number inputs may be arbitrary
naturals: their actual cleanup normalizes them, and no new raw range premise
is added. These source-level word inputs do not assert that external EVM ABI
decoding accepts malformed calldata.

This is a caller-authority refinement. It does not prove metadata effects,
constructor installation, one-time initialization, factory reachability or
coordinator/world correspondence. The source token still permits repeated
initialization by its authorized owner; excluding a later canonical reset
requires the factory/lifecycle argument.

## Cases and replay

Ten additional actual named-call cases exercise owner mint/burn success,
wrong-caller rejection before oversized/zero-endpoint movement, nonpayable
precedence and both retained word-bound boundaries. Two of those are raw
source-model counterexamples: an owner or caller outside the word domain
can compare equal after normalization while the natural numbers differ.
They are not deployment-admitted protocol counterexamples, and the proof's
word bounds remain explicit.

Four initializer cases cover owner/non-owner calls and oversized raw uint256
cap/number cleanup, observing both supply counters, balance, sentinel, events
and identifiers. All earlier selector, nonce-expression and mixed-history
cases remain unchanged; these fifteen additional cases are named-call
owner/domain observations rather than additional selector classifications.

An additional raw source-model trace initializes twice under the authorized
owner and then mints 300 despite the starting unused capacity of 100. This
keeps the normal-initialization boundary explicit. It is not a canonical
factory-history or deployment-admitted protocol counterexample; the
nine-method budget theorem excludes those returning initializer calls.

Use the exact pinned environment in [BURN.md](BURN.md):

```sh
python3 -B formal/solidcore/inv39/Current/replay_burn.py "$MODELS" "$SOLIDCORE" --with-owner-caller
```

This selects owner guards and all earlier current REP roots. Defaults and
earlier options are unchanged. `--dry-run` authenticates and stages sources
but checks no Lean proof. Twenty-nine runner tests retain the previous
rejection cases and check additive closure/CLI precedence. Recursive axiom
audits retain the existing standard/native-decision allowlist.

Canonical owner/deployment and lifecycle/world correspondence remain open.
The nine-method history still has its stated per-call authorization and
footprint premises, and excludes normal initialization. No entire UNI claim
is added; coverage remains **52/74**. Existing pins, tests, counterexamples and
proof statements are unchanged.

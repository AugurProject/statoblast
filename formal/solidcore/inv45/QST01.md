# QST-01: current creation-clock, classifier and name refinements

[Catalogue claim](../../../docs/reference/invariants.html#qst-01) · [Boundary replay](Qst01CreationBoundary.lean)

The current source interpreter admits timestamp zero. `createQuestion` uses a
zero creation timestamp as its freshness sentinel, then stores `block.timestamp`.
The checked witness executes the complete current public creation call twice
with identical scalar question data. Both calls succeed at timestamp zero,
return the same ID, and leave the public question count at two and the recorded
creation timestamp at zero. At timestamp one, the second call instead reverts
with `Question already exists and cannot be created twice`, retaining count one
and creation timestamp one.

The fixture uses empty title, description and unit bytes, start/end time zero,
one tick, bounds zero and one, and no categorical labels. It queries the actual
public `getQuestionCount` and observes the physical creation-time mapping. No
foreign interaction responder or replacement helper is supplied. The recursive
audit permits only standard Lean axioms and Boolean native-evaluator facts.

This records a source-interpreter clock boundary, not a counterexample to a
deployment-admitted clock history. QST-01 remains open: a full proof must connect
actual deployment and creation clocks to the registry history, establish
append/immutability correspondence, and link stored-question classification to
answer names. No positive-clock assumption is silently added to a completed
claim. Existing INV-45 scalar-label statements, premises, pins and fixtures are
unchanged. Catalogue coverage remains 52/74.

The generated scalar classifier now has generic word-read lemmas and a complete
reserved-bit execution proof. For any valid 256-bit answer with a nonzero bit
in positions 240–254, the actual private call returns `(true, false, 0)`.
The [public selector proof](Qst01ReservedSelector.lean) executes the complete
`getAnswerOptionName` entrypoint and returns `Malformed`, preserving storage.
It requires the actual zero outcome-label count, current storage layout and
zero call value; it requires no tick count, display bounds, unit bytes or
unbounded-memory premise. Thus it also covers unregistered scalar-shaped
storage. Four further actual public-call fixtures exercise the lowest and
highest reserved bits, both invalid-flag settings and the maximum word, check
the public malformed flag, and retain an unrelated storage sentinel.
The [recursive axiom audit](Qst01ReservedProved.lean) covers the generic reads,
complete reserved classifier/call, getter body, selector and fixtures.

The complete scalar `isMalformedAnswerOption` selector now also has an
[all-word theorem](Qst01MalformedSelectors.lean). It derives every private
classifier branch and the public named Boolean return from current execution:
reserved bits force malformed; a clear high bit is malformed exactly when
one of the two uint120 parts is nonzero; a set high bit is malformed exactly
when the actual packed tick count is zero or differs from the sum of those
parts. The theorem requires valid input words, zero outcome-label count,
current storage fields and zero call value. It preserves storage and requires
no positive tick count, creation timestamp, display bounds, unit bytes, memory
cap or per-step execution/readiness premise. The packed count's word bound
is derived from its physical read.

Seven further actual selector fixtures cover zero ticks, matching and
mismatching sums, the maximum uint120 tick count, canonical Invalid, a nonzero
invalid payload and a reserved bit. They check the unrelated storage sentinel
and packed tick count after the call. The [extended recursive
audit](Qst01ClassifierProved.lean) checks all new execution and public selector
lemmas and fixtures; all earlier fixtures and the INV-45 theorem are unchanged.
The [complete classifier theorem](Qst01CompleteClassifier.lean) adds the
categorical branch. For any valid question and answer words, current storage
layout, zero call value and a word-sized physical outcome-label count, the
actual public selector returns the exact scalar rule when that count is zero,
or `answer > labelCount` otherwise. It preserves storage and requires no
stored-label contents or per-step execution premise. The count bound is
explicit; this theorem does not establish a registry history or assume that
an arbitrary interpreter map contains only valid word values.

The [decoder bridge](Qst01ClassifierCanonical.lean) reconstructs canonical
Invalid or the encoded scalar tick from a well-formed scalar classification.
Its bit-layout and reserved-slice proofs use ordinary Lean arithmetic.
The [zero-tick selector theorem](Qst01ClassifierDecoded.lean) proves that a
zero-label, zero-tick record accepts only canonical Invalid and rejects every
nonzero answer word. It assumes neither creation time nor a claimed registry
status. Eight additional [actual selector fixtures](Qst01CompleteFixtures.lean)
cover categorical endpoints, out-of-range answers, maximum word answer/count
and zero-tick controls, preserving the label count and unrelated sentinel.
The [complete recursive audit](Qst01CompleteProved.lean) covers these theorems
and fixtures, retaining all prior audits and fixtures.

The [early name-selector proofs](Qst01GetterEarlySelectors.lean) now execute
`getAnswerOptionName` for every malformed scalar word and for canonical Invalid,
preserving storage. They require neither display bounds, unit bytes, positive
ticks nor a memory cap. The zero-tick name theorem returns `Invalid` for zero
and `Malformed` for every other valid answer word. Eight further [paired public
selector fixtures](Qst01GetterEarlyFixtures.lean) check these names against the
actual malformed flag, physical ticks and sentinel; one uses a zero memory cap.
The [early-name audit](Qst01GetterEarlyProved.lean) checks the generic call
preparation, complete early executions, public specializations and fixtures.

The [scalar name correspondence](Qst01ScalarNameCall.lean) composes the decoder
with the unchanged existing full formatter. It derives the positive tick
premise for the valid nonzero branch, then proves both actual public selectors
agree on whether the name is `Malformed` for every valid scalar answer word.
This default-context theorem retains the existing formatter's exact physical
scalar storage, signed-range, increasing-bound, unit-length and byte premises.
It is a value-correspondence theorem; it does not add a whole-state preservation
claim for the formatter path. A [pure text lemma](Qst01ScalarNameSpec.lean)
proves a numeric scalar label cannot equal `Malformed`, even with arbitrary
unit bytes. The [combined recursive audit](Qst01ScalarNameProved.lean) retains
all earlier theorem statements, premises, pins, audits and fixtures.

The [categorical name selector](Qst01CategoricalNameSelectors.lean) now covers
all valid answer words and nonzero word-sized label counts. It returns
`Invalid` for zero, `Malformed` above the count, and the actual stored string
at index `answer - 1` otherwise. The [storage proof](Qst01CategoricalStorage.lean)
resolves the current dynamic string-array slot and loads the physical bytes;
no replacement label reader or per-step execution premise is supplied.
Both actual public selectors agree on `Malformed` when the selected stored
label excludes that reserved literal. The conditional physical-byte read and
reserved-name exclusion are explicit initial-state premises, and storage is
preserved. These paths require no memory-cap or scalar-formatter premise.

Five [creation-backed fixtures](Qst01CategoricalNameFixtures.lean) execute the
actual public `createQuestion` at timestamp one with `Yes` and `No`, then
compare both actual selectors for Invalid, each valid index, an out-of-range
index and the maximum answer word. They retain the label count and registry
count after the name call. The [categorical recursive
audit](Qst01CategoricalNameProved.lean) covers physical reads, both complete
public entrypoints, coherence and fixtures.

The [classifier-history theorem](Qst01ClassifierHistory.lean) now realizes any
finite sequence of complete public malformed-selector calls from one initial
physical label-count word bounds for the queried questions. Questions, answers, compatible contexts
and sufficient execution budgets may vary. Every result equals the exact
scalar/categorical rule for the original record, and final storage equals
initial storage. Intermediate readbacks, word bounds and call success are
derived, rather than supplied as per-step premises. The [recursive
audit](Qst01ClassifierHistoryProved.lean) retains the existing allowed axioms.

The [registry-history certificate](Qst01RegistryHistory.lean) executes a
positive-clock categorical creation followed by a scalar append, reads the
actual paginated ID registry, and rejects a repeated categorical creation.
It checks deterministic ID agreement, full and tail order, an empty end page,
count two, both creation timestamps, six physical prior-question words,
prior label/name/end-date/classifier readbacks, unchanged storage and event
count on rejection, and a sentinel. Six further complete creation calls
reject the reserved labels `Malformed`, `mAlFoRmEd`, `Mal formed`, `Invalid`,
`iNvAlId` and `In valid` before any registry write. These are concrete generated
execution certificates, not a proof over arbitrary creation histories or all
accepted label strings. Both additions are mandatory imports of the existing
`--with-labels` public endpoint; earlier statements and fixtures are retained.

The registry module now also derives the exact physical premises from two
successful complete public creations (categorical `Yes`/`No`, then scalar
one tick with bounds zero and one and an empty unit), followed by an actual
rejected duplicate. `createdPremises` excludes the executable extraction's
fallback and reads both label strings, label counts, packed ticks, signed
bounds and unit bytes from that final state. `createdScalarCoherence` and
`createdCategoricalCoherence` then cover **every word-sized answer**, with
arbitrary execution-budget slack, using those derived premises. No stored
label, reserved-name exclusion or formatter bound is supplied by the caller.
`createdQueryHistory` composes that successful-creation/rejection prefix with
any finite compatible classifier-query history on its two records, deriving
all intermediate label-count bounds and final storage preservation. Its only
query premises are the existing word/context domain and membership in the
two created IDs. The scalar coherence theorem retains the existing formatter's
value correspondence; it does not claim whole-state preservation for names.
These are universal-answer/query continuations of a **specific** creation
prefix, not arbitrary-input creation or arbitrary interleaving theorems.

Clock-domain classification is unresolved, rather than a new proof assumption.
The catalogue's QST-01 entry states no clock domain. The contract has no
constructor clock guard and `createQuestion` writes `block.timestamp` without
a positivity check. Repository `README.md` documents mainnet, Sepolia and a
local node with Sepolia's chain ID. `testnetwork/Dockerfile` selects Osaka and
one-second blocks but sets no explicit initial timestamp. The generic testnet
deployer (`tooling/contracts/deployment-command-line.mts`,
`tooling/contracts/deploy-testnet.mts`) accepts other positive non-mainnet chain
IDs, checks EVM opcode/base-fee compatibility, and does not check timestamp
positivity. Those sources do not establish that timestamp zero is admitted
**after deployment**, nor that all supported deployment histories exclude it.
A chain-specific deployment/header-history bridge is still required. The
positive clocks one/two/three in these certificates are explicit examples,
not a silently imposed restriction on the catalogue.

There is also a wording distinction: “every successful question creation
appends its deterministic ID exactly once” can mean one append per successful
call, which two zero-clock calls do not refute. Global uniqueness of the
registry, or successful creation at most once per ID, is a stronger reading
not stated explicitly there. Classify that reading as an unresolved claim
interpretation; the witness alone is neither a deployed-network counterexample
nor a refutation of per-call append cardinality. Prior-record immutability
and classifier/name coherence still need arbitrary accepted-input histories.

Complete registry history, deployment-clock admissibility and derivation of
scalar/categorical premises for **arbitrary** successful creation histories
remain open. This is partial QST-01 progress, not an additional completed
catalogue claim.

The source baseline remains main `4e35331bcc`, native solc
`0.8.39+commit.ce47f2c8`, SolidCore
`e35dfa436c3855f16a9ed15d251ec5c640dd4399` and Lean 4.36.0.
The existing [source checker](Current/check.py) pins the complete four-file
question-data closure. These are source-interpreter executions; no calldata
byte-codec, compiler/EVM or gas theorem is claimed.

The recovered current question model has SHA-256
`e53fae3ca00a5699e48df9ec56e5662eedb23ee76874929f3020d84ad997ea50`.
It was regenerated from the four hash-checked pinned-main sources with the
pinned native compiler and SolidCore frontend. The shared `Inv32Division`
import reaches the recovered trading harness model
`8a2a2cb6c5aa1cad7b3a2eb24e38cd7ce6466fc103af4e2a93fedba55b3d5eeb`,
which includes the already committed post-baseline `conditionalYesBps` helper.
The unextended pinned-main harness instead hashes to
`ff9d4b68318370272d92d74676654448e458c26325f71c6d2c5c264164f96a94`.
No production source or historical expected hash was changed. Recovery staging,
serial-lock details and receipt/log locations are recorded outside the checkout
in `/opt/serial-proof-recovery/QUESTION_PROVENANCE.md`.

```sh
python3 -B formal/solidcore/prove_inv32.py "$MODELS" "$SOLIDCORE" --with-labels
python3 -B formal/solidcore/inv45/Current/check.py "$PWD/solidity/contracts" "$SOLC_039"
```

## Universal append primitive and the public-entry gap

`Qst01CreationAppend.lean` checks the real public generated body's common final
push/event/return suffix. `pushAccepted` proves for every runtime and ID that a
successful actual interpreter push derives its overflow bound and the exact two
physical storage writes. `generatedPushStatement` includes the generated uint256
cleanup. `count` proves exactly one length increment, without a clock restriction.
`last`, `untouched`, `prior` and `priorIndex` give explicit physical frame results.
`registryAppend` proves equality of the whole projected list with the old list
followed by exactly one normalized ID, under header separation.
Distinct prior/next array indices are proved separate by modular translation;
no hash-injectivity assumption is used. Header separation remains explicit.
`emitAccepted` proves accepted event emission preserves all storage and appends
exactly one event.

`rawStateAlias` executes a normally returning actual public creation from a raw
store whose next array cell aliases the length header. The final length write
overwrites the new ID. This is not a deployment-reachable witness. It rules out
an unconditional logical-append theorem over arbitrary raw interpreter stores.
It does not refute append for reachable registry states or require a hash collision.

The full public theorem is still open. Its exact unresolved bridge must derive,
from normal public return and an initial reachable-registry invariant: the
localized deterministic-ID result and its unchanged local binding; normal
completion of the scalar/categorical validation prefix; the frame of the
question/label/timestamp writes against the registry; the append overflow and
header-separation premises; and storage preservation through argument evaluation,
event encoding/emission and final return. The checked body shape and universal
push theorem do not assume that bridge as a proved result. Arbitrary accepted
question/label inputs and arbitrary creation/rejection/query histories remain open.
Coverage stays 52/74.

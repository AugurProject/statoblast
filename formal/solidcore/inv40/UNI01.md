# UNI-01: actual public refork histories

The exact catalogue claim remains: “An initialized universe records at most one
fork time and one fork question.” It is not yet closed.

`Uni01PublicHistory.lean` advances the history obligation using complete current
public selector executions, without adding endpoint fixtures:

- `publicForkRejectedTree` proves that the complete selector returns a pure
  revert before any external query, for every incoming value.
- `successfulForkWasUnforked` derives a zero initial physical fork time from any
  successful public fork call under any scripted responder, with any incoming
  value. It uses the actual
  selector and rollback theorem, not an assumed guard observation.
- `reforkAttemptsPreserve` covers an arbitrary finite history of actual public
  fork attempts for one universe. From one positive initial physical fork time,
  every result is a revert carrying the entire initial state. Senders, clocks,
  questions, ceilings, incoming values and scripted responders may vary.
  Intermediate fork-time,
  readback, rollback and storage-preservation premises are not supplied.

The history admits both successful and reverted result constructors; the proof
eliminates the successful constructor. The positive initial fork time is still
an explicit premise, not a fact derived from canonical deployment. This does not
establish histories interleaving the other public methods. These are source
function-entry calls; byte-calldata decoding and full EVM transaction/world
correspondence are not claimed. A scripted responder is not authenticated as the
canonical question or REP world by these theorems.

## Constructor continuation

The mandatory public-history import now includes four additional modules:

- `Uni01ConstructorSource.lean` checks the **entire** translated production
  constructor and its parameter list, including its exact divisor/code guards,
  four immutable assignments, five-field genesis assignment, supply STATICCALL,
  nonzero/maximum-supply guards, and final event. Its structural matcher has a
  kernel-checked soundness proof. This is source correspondence, not an execution
  or authentication assumption.
- `Uni01ConstructorGuards.lean` evaluates the actual two divisor guards and proves
  `constructorBodyRejectsInvalidBounds` for the complete generated body. Invalid
  bounds fail before code reads, immutable/storage writes, or external queries;
  the unchanged production suffix remains in the evaluated body.
- `Uni01ConstructorPublic.lean` lifts rejection through
  `constructWithContextTree`, including incoming-value rejection and enclosing
  rollback. `successfulConstructionBounds` derives `1 < threshold` and
  `5 ≤ burn` from any successful **complete** construction under any scripted
  responder. Only the two uint256 input representation bounds are supplied;
  neither divisor bound, normal guard execution, external response, nor final
  immutable observation is supplied. The theorem does not establish readback
  of those immutable values after successful construction.
- `Uni01GenesisStorage.lean` proves the actual
  `Runtime.storeStorageIndexWithDeepClear` genesis assignment and its physical
  fork-time/question-zero and REP-address readback. The latter requires the
  supplied address to fit 160 bits, and does not assume it is nonzero. These
  results hold even for dirty incoming storage. Separation of the relevant
  concrete genesis slots is checked by computation; no arbitrary-ID or Keccak
  injectivity premise is added. They describe the initialization write before
  the external query, rather than a complete constructor postcondition.

Every new theorem is recursively audited with the existing standard-axiom and
Boolean native-decision certificate policy. The runner test requires all four
modules; the new requirement was observed failing before adding their imports.
No production code, generated model, historical hash, original claim, or axiom
whitelist changed.

### Why canonical initialization remains open

The external boundary is concrete: `Source.adoptWorld` in the pinned SolidCore
interpreter replaces the coordinator's entire storage with the self account in
an external answer's `postWorld`. An absent self account supplies empty storage.
`emitLowLevelCall` adopts that world even for a STATICCALL response; an arbitrary
scripted answer is not an authenticated EVM static-call execution. Consequently,
source-level initialization followed by a successful supply answer does not by
itself prove final genesis readback. This is also a boundary for successful
forks and for public methods that call external contracts. The new results do
not assume that the returned world preserves the desired record.

The constructor's two code-length guards establish neither code identity nor,
for arbitrary interpreter environments, a nonzero address. Canonical deployment
must authenticate both provider addresses and their code, plus the execution
and returned world of `getTotalTheoreticalSupply`. Mainnet's externally supplied
REPv2 interface and the repository's `GenesisReputationToken` testnet stand-in
are distinct deployment domains; the latter's source pin is not evidence that a
mainnet address runs that code. A full theorem must name the admitted domain and
prove its world correspondence. No such canonical-world bridge is established
by the recovered UNI modules or by this continuation.

The remaining obligations below therefore retain their original scope and are
still open, in order:

1. Combine the proved constructor bounds and actual genesis write with fresh
   deployment, authenticated provider execution, immutable readback and commit.
   The current successful-construction theorem proves the input bounds only.
2. Traverse the successful production fork prefix, external supply/REP operation,
   accounting and commit. Question existence gives a positive **creation** clock;
   `getQuestionEndDate` alone cannot supply positivity: creation accepts
   `endTime = startTime = 0`. Relate the authenticated creation observation to
   the same admitted nondecreasing header history to derive a positive current
   clock. Neither that history correspondence nor a per-call positivity premise
   is added here.
3. Prove complete public transition frames across external responses. The finite
   footprint must separate every protected record's two physical cells from
   scalar supply/count cells, snapshot/migration cells, child struct writes and
   deployed-child array headers/elements actually touched by that history. It
   must also justify protected token-field reads and canonical child freshness
   through the existing-token guard, CREATE2 and token initialization. The
   concrete genesis separation check proves none of these arbitrary-history
   separations.
4. Compose those complete refinements over successful/reverted interleavings.
   The existing actual refork-attempt history and the new constructor necessity
   theorem cannot replace the missing initialization and preservation bridges.

No declaration named `canonicalGenesisInitialization`,
`successfulForkRecordsClockQuestion`, `publicTransitionsPreserveForkRecord` or
`canonicalUniverseHistory` is claimed proved. No new UNI catalogue claim is closed;
coverage remains 52/74.

## Adoption and public-return boundary

`Uni01GenesisStorage` now also proves `adoptionStorageReadback`,
`adoptionImmutableReadback`, `genesisRecordAfterAdoption` and
`normalReturnCommit`. These use the actual interpreter definitions and its
storage-conversion round-trip law. Given well-formed coordinator storage and a
returned self account carrying that storage, adoption preserves physical reads
up to word normalization; in particular both initialized genesis fork cells
remain zero. Adoption preserves immutables for every returned world. A
successful normal `FunctionDef.callBodyResult` commits the runtime's storage
and immutables unchanged. None of these lemmas assumes a final slot value.

The self-account correspondence is explicit and **not discharged** by these
lemmas. Nor do they prove that the complete generated constructor reaches the
normal runtime, that its suffix preserves the initialization, or that its four
immutable assignments reach public return. They are local bridges, not the
requested final-state theorem for an actual successful canonical construction.

The distinction is observable in the complete generated entrypoint. An external
validation experiment starts from `State.empty`, uses constructor arguments
`[400, 300, 20, 5]`, and supplies nonempty code at both address arguments. A
successful scripted supply STATICCALL returning ABI word `1`, with a post-world
write of `7` to the genesis fork-time cell, permits a successful constructor
return with that cell equal to `7`. All four constructor immutables still read
back their supplied values. This is a counterexample to removing external-world
authentication, not an admitted canonical execution or a catalogue counterexample.
The experiment and its unchanged-policy recursive axiom audit are retained
outside the repository in `/opt/serial-proof-recovery/uni-return-boundary.log`.
No endpoint fixture or responder assumption was added to the production proof.

The available `constructWithContextTree` semantics invokes the generated
constructor against its supplied context/state and leaves external queries open.
The shared `OpenWorld` contains code bytes and account data, without source
provenance. `ScriptedResponder.answerCall?` applies supplied world deltas without
turning the STATICCALL tag into authenticated execution. Repository deployment
code sends initcode through the proxy deployer; it is not itself a Lean proof
binding those transactions to this open-world interpreter. Consequently neither
that code nor code-length guards supply the missing canonical deployment-world
refinement. The externally deployed REPv2 interface remains distinct from the
pinned testnet stand-in. No source pin or claim has changed, and all four UNI-01
obligations below remain open. Coverage remains 52/74.

## Exact remaining correspondence lemmas

The following are open obligations, not Lean declarations or admitted axioms:

1. `canonicalGenesisInitialization`: every admitted successful canonical Zoltar
   construction, starting with fresh coordinator storage and the canonical
   question/REP deployment world, yields genesis fork time and fork question
   zero, the configured nonzero REP token, and the constructor's immutable bounds.
2. `successfulForkRecordsClockQuestion`: every successful complete public fork
   transaction from the represented initialized world stores its admitted
   positive block timestamp and its question in the selected universe, retaining
   them through the question/supply calls, actual genesis transfer or child burn,
   accounting suffix and enclosing commit. Derive clock positivity from the
   admitted header/question history; do not assume it at each call.
3. `publicTransitionsPreserveForkRecord`: complete public burn, migration,
   split/child-deployment and query transactions preserve each already-forked
   universe's clock and question. Derive child initialization freshness from the
   actual existing-token guard and canonical token initialization. State any
   finite physical-slot separation footprint explicitly; no general Keccak
   injectivity is available.
4. `canonicalUniverseHistory`: compose the preceding initialization and complete
   transition refinements over arbitrary successful/reverted public interleavings
   to derive at most one recorded fork pair for every initialized universe.

These obligations are required before counting UNI-01 complete. The separate
UNI-03/08 obligations still include the successful public prefix, authenticated
external canonical REP burn, coordinator/callee world correspondence, complete
supply history and physical readback separation. Existing accounting and genesis
fragment histories do not discharge those obligations. UNI-02's catalogue/source
registration conflict and QST's raw-store witness outside established
reachability remain unchanged. Catalogue coverage remains 52/74.

The proof is imported by `Uni02PublicProved`, hence by the existing
`prove_inv32.py --with-fork-guards` entrypoint and its recursive audits. The runner
unit test requires that dependency. Source/compiler/frontend pins are unchanged:
main `4e35331bccf864d51559617cd82986ab517b20bc`, solc
`0.8.39+commit.ce47f2c8`, SolidCore
`e35dfa436c3855f16a9ed15d251ec5c640dd4399`, Lean 4.36.0.

import Uni02ForkSelector
import Uni01ConstructorPublic
import Uni01GenesisStorage
open SolidCore.Solidity SolidCore.Solidity.Source Inv32Division
namespace Uni01

/-- The complete public selector rejects before emitting any external query,
    independently of the responder that would service later interactions. -/
theorem publicForkRejectedTree (c : Context) (s : State) (uid question maximum : Nat)
    (fields : c.storageFields=Uni04.model.core.context.storageFields)
    (U : uid<2^248) (Q : question<R) (M : maximum<R)
    (positive : 0<Uni02.forkTimeAt s uid) :
    ∃ err,Uni04.model.callTargetWithContextTree 5000 (.selector Uni02.selector) c s
      [.word uid,.word question,.word maximum]=some (pure (.reverted s err)) := by
  let r := CheckedWordCall.initial c s
  obtain ⟨rest,sourceBody⟩ := Uni02.sourcePrefix
  obtain ⟨q,failed⟩ := Uni02.forkProgramRejected 4995 c r rest uid question maximum
    (Uni02.forkTimeAt s uid) U Q M positive (Uni02.forkTimeFits s uid) fields rfl
  have actualBody : Stmt.eval 5000 Uni04.model.core.table c (Uni02.forkEntry r uid question maximum) Uni02.fn.body=
      pure (.reverted q (.error "Universe already forked")) := by
    rw [sourceBody]
    exact failed
  have entryAccepted (allowed : Uni02.fn.acceptsValue c.value=true) :
      Uni02.fn.evalBodyEntry 5000 Uni04.model.core.table c s [.word uid,.word question,.word maximum]=
        some (Stmt.eval 5000 Uni04.model.core.table c (Uni02.forkEntry r uid question maximum) Uni02.fn.body) := by
    unfold FunctionDef.evalBodyEntry
    rw [ite_eq_left allowed,Uni02.forkInitialFrame]
    rfl
  unfold TypeCheck.CheckedContract.callTargetWithContextTree
  change ∃ err,(match Uni04.model.core.resolveCallFunction? (.selector Uni02.selector)
      [.word uid,.word question,.word maximum] with
    | some f => f.call 5000 Uni04.model.core.table c s [.word uid,.word question,.word maximum]
    | none => none)=some (pure (.reverted s err))
  have resolveSelector : Uni04.model.core.resolveCallFunction? (.selector Uni02.selector)
      [.word uid,.word question,.word maximum]=some Uni02.fn := Uni02.forkSelectorFound
  rw [resolveSelector]
  change ∃ err,Uni02.fn.call 5000 Uni04.model.core.table c s [.word uid,.word question,.word maximum]=
    some (pure (.reverted s err))
  unfold FunctionDef.call
  cases accepted : Uni02.fn.acceptsValue c.value with
  | false =>
    refine ⟨.empty,?_⟩
    unfold FunctionDef.evalBodyEntry
    rw [accepted]
    rfl
  | true =>
    refine ⟨.error "Universe already forked",?_⟩
    rw [entryAccepted accepted,actualBody]
    rfl

def observeFork (c : Context) (s : State) (uid question maximum : Nat)
    (responder : ScriptedResponder) : Option CallResult := do
  let tree ← Uni04.model.callTargetWithContextTree 5000 (.selector Uni02.selector) c s
    [.word uid,.word question,.word maximum]
  (SolI.runWith responder tree).toOption

theorem publicForkRejected (c : Context) (s : State) (uid question maximum : Nat)
    (responder : ScriptedResponder)
    (fields : c.storageFields=Uni04.model.core.context.storageFields)
    (U : uid<2^248) (Q : question<R) (M : maximum<R)
    (positive : 0<Uni02.forkTimeAt s uid) :
    ∃ err,observeFork c s uid question maximum responder=some (.reverted s err) := by
  obtain ⟨err,rejected⟩ := publicForkRejectedTree c s uid question maximum fields U Q M positive
  refine ⟨err,?_⟩
  unfold observeFork
  rw [rejected]
  rfl

/-- A successful complete public fork call necessarily entered with no fork
    time. This is a necessity theorem, not a successful-fork effect theorem. -/
theorem successfulForkWasUnforked (c : Context) (before after : State)
    (uid question maximum : Nat) (values : List Value) (responder : ScriptedResponder)
    (fields : c.storageFields=Uni04.model.core.context.storageFields)
    (U : uid<2^248) (Q : question<R) (M : maximum<R)
    (accepted : observeFork c before uid question maximum responder=some (.returned after values)) :
    Uni02.forkTimeAt before uid=0 := by
  by_contra nonzero
  obtain ⟨err,rejected⟩ := publicForkRejected c before uid question maximum responder
    fields U Q M (Nat.pos_of_ne_zero nonzero)
  rw [accepted] at rejected
  cases rejected

/-- All input bounds and layout compatibility belong to each external call;
    sender, timestamp, question, maximum and incoming value may vary. -/
structure Attempt where
  context : Context
  responder : ScriptedResponder
  question : Nat
  maximum : Nat
  fields : context.storageFields=Uni04.model.core.context.storageFields
  questionFit : question<R
  maximumFit : maximum<R

def execute (uid : Nat) (attempt : Attempt) (s : State) :=
  observeFork attempt.context s uid attempt.question attempt.maximum attempt.responder

/-- Actual complete public calls, including both returned and reverted results.
    No intermediate fork-time or storage-preservation premise is supplied. -/
inductive Attempts (uid : Nat) : State → List Attempt → List CallResult → State → Prop
  | nil (s : State) : Attempts uid s [] [] s
  | cons {s final : State} {attempt : Attempt} {result : CallResult}
      {rest : List Attempt} {results : List CallResult}
      (called : execute uid attempt s=some result)
      (later : Attempts uid result.resultState rest results final) :
      Attempts uid s (attempt::rest) (result::results) final

/-- Once a positive physical fork time is established, arbitrary finite actual
    attempts to refork that universe all revert and preserve the entire original
    state, including its question and prior events. Positivity is required only
    at the start, not separately at each attempted transition.
    Canonical initialization, the first successful fork, and interleaving other
    public methods remain separate correspondence obligations. -/
theorem reforkAttemptsPreserve {uid : Nat} {initial final : State}
    {calls : List Attempt} {results : List CallResult}
    (U : uid<2^248) (history : Attempts uid initial calls results final) :
    0<Uni02.forkTimeAt initial uid →
      final=initial ∧ ∀ result∈results,∃ err,result=.reverted initial err := by
  induction history with
  | nil s => exact fun _ => ⟨rfl,by simp⟩
  | @cons s final attempt result rest results called later ih =>
    intro positive
    obtain ⟨err,rejected⟩ := publicForkRejected attempt.context s uid
      attempt.question attempt.maximum attempt.responder attempt.fields U attempt.questionFit attempt.maximumFit positive
    have same : result=.reverted s err := Option.some.inj (called.symm.trans rejected)
    subst result
    obtain ⟨unchanged,failures⟩ := ih positive
    refine ⟨unchanged,?_⟩
    intro result member
    rcases List.mem_cons.mp member with same | member
    · exact ⟨err,same⟩
    · exact failures result member

end Uni01

open Lean in
run_cmd
  for name in #[``Uni01.publicForkRejectedTree,``Uni01.publicForkRejected,``Uni01.successfulForkWasUnforked,``Uni01.reforkAttemptsPreserve] do
    for dep in ← collectAxioms name do
      unless #[``propext,``Classical.choice,``Quot.sound].contains dep ||
          (dep.components.contains `_native && dep.components.contains `native_decide &&
            match (← getEnv).find? dep with
            | some (.axiomInfo info) => info.type.isAppOfArity ``Eq 3 &&
                info.type.getArg! 0 == .const ``Bool [] && info.type.getArg! 2 == .const ``Bool.true []
            | _ => false) do
        throwError "Unexpected public refork-history axiom {dep}"
#print axioms Uni01.successfulForkWasUnforked
#print axioms Uni01.reforkAttemptsPreserve

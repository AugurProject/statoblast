import Qst01CategoricalNameSelectors
import Qst01ClassifierHistory
open SolidCore.Solidity SolidCore.Solidity.Source
namespace Qst01.Registry
private def context (timestamp : Nat) : Context :=
  {Inv45.model.core.context with sender:=2,self:=4,value:=0,blockEnv:={Inv45.model.core.context.blockEnv with timestamp:=timestamp}}
private def categorical : Value :=
  .tuple [.bytes [],.bytes [],.word 0,.word 7,.word 0,.int 0,.int 0,.bytes []]
private def scalar : Value :=
  .tuple [.bytes [],.bytes [],.word 0,.word 11,.word 1,.int 0,.int 1,.bytes []]
private def labels : Value := .dynamicArray [.bytes [89,101,115],.bytes [78,111]]
private def call (timestamp : Nat) (s : State) (name : String) (args : List Value) : Option CallResult := do
  let tree ← Inv45.model.callTargetWithContextTree 50000 (.name name) (context timestamp) s args
  match SolI.runWith [] tree with
  | .ok r => some r
  | .error _ => none
private def query (timestamp : Nat) (s : State) (name : String) (args : List Value) : Option (List Nat) := do
  let .returned _ values ← call timestamp s name args | none
  match values with
  | [.word n] => return [n]
  | [.bytes bs] => return bs
  | [.dynamicArray xs] => xs.mapM fun v => match v with
    | .word n => some n
    | _ => none
  | _ => none
private def snapshot (s : State) (q : Nat) : Option (List (List Nat)) := do
  let .returned _ [.dynamicArray [.bytes yes,.bytes no]] ←
    call 3 s "getOutcomeLabels" [.word q,.word 0,.word 10] | none
  return [(List.range 6).map (fun i => s.loadSlot ((mappingStorageSlot 2 q+i)%2^256)),yes,no,← query 3 s "getQuestionEndDate" [.word q],
    ← query 3 s "getAnswerOptionName" [.word q,.word 1],
    ← query 3 s "isMalformedAnswerOption" [.word q,.word 1],
    ← query 3 s "getAnswerOptionName" [.word q,.word 3]]

/-- Actual creations, pagination and a rejected duplicate, with no supplied
    foreign responder or replacement registry/classifier implementation. -/
private def history : Option (Bool × Bool × Bool × Bool × Bool × Bool × Bool × Bool) := do
  let initial := State.empty.storeSlot 987654321 73
  let .returned first [.word q] ← call 1 initial "createQuestion" [categorical,labels] | none
  let .returned second [.word r] ← call 2 first "createQuestion" [scalar,.dynamicArray []] | none
  let .reverted rejected (.error reason) ← call 3 second "createQuestion" [categorical,labels] | none
  let old ← snapshot first q
  let current ← snapshot second q
  let final ← snapshot rejected q
  let page ← query 3 rejected "getQuestions" [.word 0,.word 10]
  let tail ← query 3 rejected "getQuestions" [.word 1,.word 10]
  let empty ← query 3 rejected "getQuestions" [.word 2,.word 10]
  let size ← query 3 rejected "getQuestionCount" []
  let deterministic ← query 3 initial "getQuestionId" [categorical,labels]
  return (q != r,
    old==current && current==final && old.drop 1==[[89,101,115],[78,111],[7],[89,101,115],[0],[77,97,108,102,111,114,109,101,100]],
    page==[q,r],
    tail==[r] && empty==[],
    size==[2] && deterministic==[q],
    reason=="Question already exists and cannot be created twice" && rejected.storage.toList==second.storage.toList && rejected.events.length==second.events.length,
    rejected.loadSlot (mappingStorageSlot 0 q)==1 && rejected.loadSlot (mappingStorageSlot 0 r)==2,
    rejected.loadSlot 987654321==73)

set_option synthInstance.maxSize 1024 in
set_option maxHeartbeats 6000000 in
theorem appendPreservesPriorQuestion : history=some (true,true,true,true,true,true,true,true) := by
  native_decide
private def reservedRejected (label : String) : Option Bool := do
  let initial := State.empty.storeSlot 987654321 73
  let .reverted post (.error reason) ← call 1 initial "createQuestion"
    [categorical,.dynamicArray [.bytes (label.toUTF8.toList.map UInt8.toNat)]] | none
  return reason=="Reserved protocol outcome label" &&
    post.storage.toList==initial.storage.toList && post.events.length==0 && post.loadSlot 3==0

set_option maxHeartbeats 6000000 in
/-- Actual positive-clock creation rejects reserved names before registry writes,
    including mixed case and interior spaces handled by the production validator. -/
theorem reservedCreationBoundaries :
    reservedRejected "Malformed"=some true ∧ reservedRejected "mAlFoRmEd"=some true ∧
    reservedRejected "Mal formed"=some true ∧ reservedRejected "Invalid"=some true ∧
    reservedRejected "iNvAlId"=some true ∧ reservedRejected "In valid"=some true := by
  refine ⟨?_,?_,?_,?_,?_,?_⟩ <;> native_decide
/-- The state is obtained only by executing the complete public creation and
    rejection sequence. The fallback is excluded by `createdPremises`. -/
private def created : Option (State × Nat × Nat) := do
  let .returned first [.word q] ← call 1 State.empty "createQuestion" [categorical,labels] | none
  let .returned second [.word r] ← call 2 first "createQuestion" [scalar,.dynamicArray []] | none
  let .reverted final (.error reason) ← call 3 second "createQuestion" [categorical,labels] | none
  if reason=="Question already exists and cannot be created twice" then
    some (final,q,r)
  else none
private def record : State × Nat × Nat := created.getD (State.empty,0,0)

set_option synthInstance.maxSize 4096 in
set_option maxHeartbeats 6000000 in
/-- All formatter/label premises below are read from successful actual creation,
    rather than supplied as assumptions about arbitrary interpreter storage. -/
theorem createdPremises :
    created.isSome=true ∧ record.2.1<2^256 ∧ record.2.2<2^256 ∧
    record.1.loadSlot (Inv45.Public.labelsSlot record.2.1)=2 ∧
    record.1.loadStorageBytesAt (Inv45.CategoricalName.labelSlot record.2.1 0)=.ok [89,101,115] ∧
    record.1.loadStorageBytesAt (Inv45.CategoricalName.labelSlot record.2.1 1)=.ok [78,111] ∧
    record.1.loadSlot (Inv45.Public.labelsSlot record.2.2)=0 ∧
    wordBitRange 96 120 (record.1.loadSlot (Inv45.Public.questionMemberSlot record.2.2 2))=1 ∧
    wordBitRange 0 256 (record.1.loadSlot (Inv45.Public.questionMemberSlot record.2.2 3))=Inv45.Signed.word 0 ∧
    wordBitRange 0 256 (record.1.loadSlot (Inv45.Public.questionMemberSlot record.2.2 4))=Inv45.Signed.word 1 ∧
    record.1.loadStorageBytesAt (Inv45.Public.questionMemberSlot record.2.2 5)=.ok [] := by
  have loaded (value : Except RevertData (List Nat)) (bs : List Nat)
      (checked : value.toOption=some bs) : value=.ok bs := by
    cases value <;> simp_all [Except.toOption]
  have checked :
    created.isSome=true ∧ record.2.1<2^256 ∧ record.2.2<2^256 ∧
    record.1.loadSlot (Inv45.Public.labelsSlot record.2.1)=2 ∧
    (record.1.loadStorageBytesAt (Inv45.CategoricalName.labelSlot record.2.1 0)).toOption=some [89,101,115] ∧
    (record.1.loadStorageBytesAt (Inv45.CategoricalName.labelSlot record.2.1 1)).toOption=some [78,111] ∧
    record.1.loadSlot (Inv45.Public.labelsSlot record.2.2)=0 ∧
    wordBitRange 96 120 (record.1.loadSlot (Inv45.Public.questionMemberSlot record.2.2 2))=1 ∧
    wordBitRange 0 256 (record.1.loadSlot (Inv45.Public.questionMemberSlot record.2.2 3))=Inv45.Signed.word 0 ∧
    wordBitRange 0 256 (record.1.loadSlot (Inv45.Public.questionMemberSlot record.2.2 4))=Inv45.Signed.word 1 ∧
    (record.1.loadStorageBytesAt (Inv45.Public.questionMemberSlot record.2.2 5)).toOption=some [] := by native_decide
  obtain ⟨success,Q,R,count,yes,no,scalarStored,ticks,low,high,unit⟩ := checked
  exact ⟨success,Q,R,count,loaded _ _ yes,loaded _ _ no,scalarStored,ticks,low,high,loaded _ _ unit⟩

/-- Every word-sized answer, with no supplied physical scalar premise. This is
    universal in answers and budgets, but specific to the certified history. -/
theorem createdScalarCoherence (fuel answer : Nat) (A : answer<2^256) :
    ∃ named classified bs flag,
      Inv45.model.callTree (fuel+116) (.selector 2895153088) record.1 [.word record.2.2,.word answer]=
        some (pure (.returned named [.bytes bs])) ∧
      Inv45.model.callTree (fuel+116) (.selector 0x29d637e6) record.1 [.word record.2.2,.word answer]=
        some (pure (.returned classified [.word flag])) ∧
      (bs=Inv45.GetterEarly.malformedBytes ↔ flag=1) := by
  obtain ⟨_,_,Q,_,_,_,scalarStored,ticks,low,high,bytes⟩ := createdPremises
  exact Inv45.NameSpec.scalarPublicCoherence fuel record.1 record.2.2 answer 1 0 1 [] Q A
    scalarStored ticks low high bytes (by decide) (by norm_num [Inv45.Signed.inRange,Inv45.Signed.H])
    (by norm_num [Inv45.Signed.inRange,Inv45.Signed.H]) (by decide)
    (by decide) (by simp)

/-- All categorical answer words derive their selected physical bytes and
    reserved-name exclusion from actual successful creation. -/
theorem createdCategoricalCoherence (fuel answer : Nat) (A : answer<2^256) :
    ∃ named classified out flag, named.storage=record.1.storage ∧ classified.storage=record.1.storage ∧
      Inv45.model.callTargetWithContextTree (fuel+8) (.selector 2895153088) (context 3) record.1
        [.word record.2.1,.word answer]=some (pure (.returned named [.bytes out])) ∧
      Inv45.model.callTargetWithContextTree (fuel+8) (.selector 0x29d637e6) (context 3) record.1
        [.word record.2.1,.word answer]=some (pure (.returned classified [.word flag])) ∧
      (out=Inv45.GetterEarly.malformedBytes ↔ flag=1) := by
  obtain ⟨_,Q,_,stored,yes,no,_⟩ := createdPremises
  let bs : List Nat := if answer=1 then [89,101,115] else [78,111]
  apply Inv45.CategoricalName.publicCoherence fuel (context 3) record.1 record.2.1 answer 2 bs
    Q A (by decide) (by decide) rfl rfl stored
  · intro positive valid
    have cases : answer=1 ∨ answer=2 := by omega
    rcases cases with one|two
    · simpa [bs,one] using yes
    · simpa [bs,two] using no
  · intro _ _
    simp only [bs]
    split <;> decide

/-- Arbitrary finite classifier query histories following the certified public
    creations and duplicate rejection. Only query-domain premises remain. -/
theorem createdQueryHistory (queries : List Inv45.MalformedPublic.Query)
    (valid : ∀ query∈queries, query.valid)
    (registered : ∀ query∈queries, query.question=record.2.1 ∨ query.question=record.2.2) :
    ∃ final, Inv45.MalformedPublic.QueryHistory record.1 queries
      (queries.map (fun query => query.resultAt record.1)) final ∧ final.storage=record.1.storage := by
  apply Inv45.MalformedPublic.classifierHistory record.1 queries ?_ valid
  intro query member
  obtain ⟨_,_,_,categoricalStored,_,_,scalarStored,_⟩ := createdPremises
  rcases registered query member with categoricalQuestion|scalarQuestion
  · rw [categoricalQuestion,categoricalStored]
    decide
  · rw [scalarQuestion,scalarStored]
    decide
end Qst01.Registry

private def nativeDecideAxiom (env : Lean.Environment) (name : Lean.Name) : Bool :=
  name.components.contains `_native &&
    (name.components.contains `native_decide || name.components.contains `bv_decide) &&
    match env.find? name with
    | some (.axiomInfo info) => info.type.isAppOfArity ``Eq 3 &&
        info.type.getArg! 0 == .const ``Bool [] && info.type.getArg! 2 == .const ``Bool.true []
    | _ => false
open Lean in
run_cmd
  for name in #[``Qst01.Registry.appendPreservesPriorQuestion,``Qst01.Registry.reservedCreationBoundaries,
    ``Qst01.Registry.createdPremises,``Qst01.Registry.createdScalarCoherence,
    ``Qst01.Registry.createdCategoricalCoherence,``Qst01.Registry.createdQueryHistory] do
   for dep in ← collectAxioms name do
    unless #[``propext,``Classical.choice,``Quot.sound].contains dep || nativeDecideAxiom (← getEnv) dep do
      throwError "Unexpected current registry-history axiom {dep}"
#print axioms Qst01.Registry.appendPreservesPriorQuestion

import Qst01CompleteClassifier
open SolidCore.Solidity SolidCore.Solidity.Source Inv32Division
namespace Inv45.MalformedPublic

/-- Context and budget may vary between public queries. -/
structure Query where
  context : Context
  fuel : Nat
  question : Nat
  answer : Nat

def Query.valid (query : Query) : Prop :=
  query.question<R ∧ query.answer<R ∧
  query.context.storageFields=model.core.storageFields ∧ query.context.value=0

def Query.resultAt (query : Query) (initial : State) : Nat :=
  malformedFor (initial.loadSlot (Public.labelsSlot query.question))
    (wordBitRange 96 120 (initial.loadSlot (Public.questionMemberSlot query.question 2))) query.answer

/-- Every step is the complete actual public selector, rather than a replacement
    classifier or an abstract storage-preservation transition. -/
inductive QueryHistory : State → List Query → List Nat → State → Prop
  | nil (s : State) : QueryHistory s [] [] s
  | cons (s next final : State) (query : Query) (rest : List Query) (flag : Nat) (flags : List Nat)
      (call : model.callTargetWithContextTree (query.fuel+12) (.selector 0x29d637e6)
        query.context s [.word query.question,.word query.answer]=
          some (pure (.returned next [.word flag])))
      (tail : QueryHistory next rest flags final) :
      QueryHistory s (query::rest) (flag::flags) final

/-- One initial physical word invariant suffices for arbitrary finite classifier
    query histories. No intermediate slot read, map bound or execution premise
    is supplied. Every output is the classification of the original record. -/
theorem classifierHistory (initial : State) (queries : List Query)
    (words : ∀ query∈queries, initial.loadSlot (Public.labelsSlot query.question)<R)
    (valid : ∀ query∈queries, query.valid) :
    ∃ final, QueryHistory initial queries (queries.map (fun query => query.resultAt initial)) final ∧
      final.storage=initial.storage := by
  induction queries generalizing initial with
  | nil => exact ⟨initial,.nil initial,rfl⟩
  | cons query rest ih =>
    obtain ⟨Q,A,fields,zeroValue⟩ := valid query (by simp)
    obtain ⟨next,preserved,call⟩ := completeSelector query.fuel query.context initial
      query.question query.answer Q A fields zeroValue (words query (by simp))
    have slots (key : Nat) : next.loadSlot key=initial.loadSlot key := by
      simp [State.loadSlot,preserved]
    obtain ⟨final,tail,finalPreserved⟩ := ih next
      (fun item member => by rw [slots]; exact words item (by simp [member]))
      (fun item member => valid item (by simp [member]))
    have results : rest.map (fun item => item.resultAt next)=
        rest.map (fun item => item.resultAt initial) := by
      apply List.map_congr_left
      intro item _
      simp only [Query.resultAt,slots]
    rw [results] at tail
    refine ⟨final,?_,finalPreserved.trans preserved⟩
    change QueryHistory initial (query::rest)
      (query.resultAt initial :: rest.map (fun item => Query.resultAt item initial)) final
    exact QueryHistory.cons initial next final query rest (query.resultAt initial)
      (rest.map (fun item => Query.resultAt item initial)) call tail
end Inv45.MalformedPublic

import SolidCore.Solidity.Interpreter
open SolidCore.Solidity.Source
namespace Uni03
/-- The actual interpreter emitter used by the accounting suffix appends one
    UniverseForked event and preserves all storage, for every accepted payload. -/
theorem forkEmissionCount (c : Context) (r post : Runtime) (values : List Value)
    (emitted : r.emitEvent c "UniverseForked" values=.ok post) :
    post.state.storage=r.state.storage ∧ post.state.events.length=r.state.events.length+1 := by
  unfold Runtime.emitEvent at emitted
  dsimp only at emitted
  split at emitted
  · injection emitted with same
    subst post
    constructor
    · rfl
    · change (r.state.events++[_]).length=r.state.events.length+1
      simp
  · contradiction

/-- A finite history of actual successful accounting-event emissions. This
    does not assume or establish a complete public fork-transaction history. -/
inductive ForkEmissions : Runtime → List (Context × List Value) → Runtime → Prop
  | nil (r : Runtime) : ForkEmissions r [] r
  | cons {r next final : Runtime} {c : Context} {values : List Value}
      {rest : List (Context × List Value)}
      (emitted : r.emitEvent c "UniverseForked" values=.ok next)
      (later : ForkEmissions next rest final) : ForkEmissions r ((c,values)::rest) final

/-- Arbitrary accepted emission histories have exact event multiplicity and
    preserve prior physical question/universe records without slot assumptions. -/
theorem forkEmissionHistory {r final : Runtime} {calls : List (Context × List Value)}
    (history : ForkEmissions r calls final) :
    final.state.storage=r.state.storage ∧ final.state.events.length=r.state.events.length+calls.length := by
  induction history with
  | nil => exact ⟨rfl,by simp⟩
  | cons emitted later ih =>
    obtain ⟨storage,count⟩ := forkEmissionCount _ _ _ _ emitted
    exact ⟨ih.1.trans storage,by simp only [List.length_cons]; omega⟩
end Uni03
open Lean in
run_cmd
  for name in #[``Uni03.forkEmissionCount,``Uni03.forkEmissionHistory] do
    for dep in ← collectAxioms name do
      unless #[``propext,``Classical.choice,``Quot.sound].contains dep do
        throwError "Unexpected fork-emission history axiom {dep}"
#print axioms Uni03.forkEmissionHistory

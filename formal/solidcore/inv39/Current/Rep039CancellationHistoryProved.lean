import Rep039CancelProved
import Rep039CancellationHistoryFixtures

private def nativeDecideAxiom (env : Lean.Environment) (name : Lean.Name) : Bool :=
  name.components.contains `_native &&
    (name.components.contains `native_decide || name.components.contains `bv_decide) &&
    match env.find? name with
    | some (.axiomInfo info) => info.type.isAppOfArity ``Eq 3 &&
        info.type.getArg! 0 == .const ``Bool [] && info.type.getArg! 2 == .const ``Bool.true []
    | _ => false

open Lean in
run_cmd
  let allowed := #[``propext,``Classical.choice,``Quot.sound]
  for name in #[``Rep039.CancellationHistory.Call.linked,``Rep039.CancellationHistory.Execution.ofPrior,``Rep039.CancellationHistory.Execution.linked,``Rep039.CancellationHistory.mintBudget,``Rep039.CancellationHistory.fixtures] do
    for dep in ← collectAxioms name do
      unless allowed.contains dep || nativeDecideAxiom (← getEnv) dep do
        throwError "Unexpected current REP cancellation-history axiom {dep}"

#print axioms Rep039.CancellationHistory.Execution.linked
#print axioms Rep039.CancellationHistory.mintBudget
#print axioms Rep039.CancellationHistory.fixtures

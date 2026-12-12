import Rep039CancelReplay
import Rep039CancelFixtures
import Rep039PermitHistoryProved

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
  for name in #[``Rep039.Auth.usedFlag,``Rep039.Auth.cancelExecution,``Rep039.Auth.actualCancellation,``Rep039.Auth.cancellationReadback,``Rep039.Auth.cancellationBooks,``Rep039.Auth.emitFramed,``Rep039.Auth.usedFlagWf,``Rep039.Auth.cancelExecutionWf,``Rep039.Auth.actualCancellationWf,``Rep039.Auth.flagValueOne,``Rep039.Auth.unusedReject,``Rep039.Auth.cancelExecutionUsed,``Rep039.Auth.actualCancelUsedNoNormal,``Rep039.Auth.cancellationCannotRepeat,``Rep039.CancelSelector.selectorFound,``Rep039.CancelSelector.selectorEqualsName,``Rep039.CancelSelector.fixtures] do
    for dep in ← collectAxioms name do
      unless allowed.contains dep || nativeDecideAxiom (← getEnv) dep do
        throwError "Unexpected current REP cancellation axiom {dep}"

#print axioms Rep039.Auth.actualCancellation
#print axioms Rep039.Auth.actualCancellationWf
#print axioms Rep039.CancelSelector.fixtures

#print axioms Rep039.Auth.cancellationCannotRepeat

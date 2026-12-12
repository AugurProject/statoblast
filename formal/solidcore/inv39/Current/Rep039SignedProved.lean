import Rep039SignedFixtures
import Rep039SignedEntryUsed
import Rep039CancellationHistoryProved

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
  for name in #[``Rep039.Auth.moved,``Rep039.Auth.signedExecution,``Rep039.Auth.signedHelper,``Rep039.Auth.wrappedPayment,``Rep039.Auth.publicPayment,``Rep039.Auth.actualPayment,``Rep039.Auth.movedWf,``Rep039.Auth.signedExecutionWf,``Rep039.Auth.signedHelperWf,``Rep039.Auth.publicPaymentWf,``Rep039.Auth.actualPaymentWf,``Rep039.Auth.signedExecutionUsed,``Rep039.Auth.signedHelperUsed,``Rep039.Auth.publicPaymentUsed,``Rep039.Auth.actualPaymentUsedNoNormal,``Rep039.Auth.cancelledPaymentNoNormal,``Rep039.SignedSelector.selectorFound,``Rep039.SignedSelector.selectorEqualsName,``Rep039.SignedSelector.fixtures] do
    for dep in ← collectAxioms name do
      unless allowed.contains dep || nativeDecideAxiom (← getEnv) dep do
        throwError "Unexpected current REP signed-transfer axiom {dep}"

#print axioms Rep039.Auth.actualPayment
#print axioms Rep039.Auth.actualPaymentWf
#print axioms Rep039.Auth.cancelledPaymentNoNormal
#print axioms Rep039.SignedSelector.fixtures

import Rep039PermitHistoryFixtures
import Rep039PermitWfProved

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
  for name in #[``Rep039.UpdateTransient.updateCallTransient,``Rep039.MotionTransient.invokeUpdateTransient,``Rep039.MotionTransient.movementTransient,``Rep039.MotionTransient.callTransient,``Rep039.Transfer.transferCallTransient,``Rep039.Transfer.actualTransferTransient,``Rep039.Mint.actualMintTransient,``Rep039.Burn.actualBurnTransient,``Rep039.Allowance.actualApprovalTransient,``Rep039.Allowance.actualDelegateTransient,``Rep039.TokenHistory.priorTransient,``Rep039.TokenHistory.Call.transient,``Rep039.PermitHistory.Call.linked,``Rep039.PermitHistory.Execution.linked,``Rep039.PermitHistory.mintBudget,``Rep039.PermitHistory.fixtures] do
    for dep in ← collectAxioms name do
      unless allowed.contains dep || nativeDecideAxiom (← getEnv) dep do
        throwError "Unexpected current REP permit-history axiom {dep}"

#print axioms Rep039.PermitHistory.Execution.linked
#print axioms Rep039.PermitHistory.mintBudget
#print axioms Rep039.PermitHistory.fixtures

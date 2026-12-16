import Rep039PermitWfFixtures
import Rep039PermitExactProved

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
  for name in #[``Rep039.Auth.logPreservesTransient,``Rep039.Auth.emitTransient,
      ``Rep039.Allowance.approveBodyTransient,``Rep039.Allowance.approveCallTransient,
      ``Rep039.Allowance.hoistApproveTransient,``Rep039.Allowance.approve3BodyTransient,
      ``Rep039.Allowance.approve3CallTransient,``Rep039.Auth.grantsFramed,
      ``Rep039.Auth.adoptedWf,``Rep039.Auth.echoWf,``Rep039.Auth.permitExecutionWf,
      ``Rep039.Auth.actualPermitWf,``Rep039.Auth.actualPermitExactWf,
      ``Rep039.Auth.twinReadBound,``Rep039.PermitWfFixtures.fixtures] do
    for dep in ← collectAxioms name do
      unless allowed.contains dep || nativeDecideAxiom (← getEnv) dep do
        throwError "Unexpected current REP permit-map axiom {dep}"

#print axioms Rep039.Auth.actualPermitWf
#print axioms Rep039.PermitWfFixtures.fixtures

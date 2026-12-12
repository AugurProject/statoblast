import Rep039PermitFixtures
import Rep039TokenHistoryProved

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
  for name in #[``Rep039.Auth.permitEvidence,``Rep039.Auth.permitLinked,
      ``Rep039.Auth.permitExecution,``Rep039.Auth.actualPermit,
      ``Rep039.Auth.permitBooks,``Rep039.Auth.actualPermitBooks,
      ``Rep039.PermitSelector.selectorFound,``Rep039.PermitSelector.selectorEqualsName,
      ``Rep039.PermitSelector.fixtures] do
    for dep in ← collectAxioms name do
      unless allowed.contains dep || nativeDecideAxiom (← getEnv) dep do
        throwError "Unexpected current REP permit axiom {dep}"

#print axioms Rep039.Auth.actualPermit
#print axioms Rep039.Auth.actualPermitBooks
#print axioms Rep039.PermitSelector.selectorEqualsName
#print axioms Rep039.PermitSelector.fixtures

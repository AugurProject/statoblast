import Rep039OwnerFixtures
import Rep039SignedHistoryProved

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
  for name in #[``Rep039.Ownership.notAuthorized,``Rep039.Ownership.wrapperDenied,``Rep039.Ownership.methodLinked,``Rep039.Ownership.publicWrongCaller,``Rep039.Ownership.callerFromSuccess,``Rep039.Ownership.authorizationFromSuccess,``Rep039.Ownership.initializerWrongCaller,``Rep039.Ownership.initializerCallerFromSuccess,``Rep039.Ownership.fixtures,``Rep039.Ownership.initializerFixtures,``Rep039.Ownership.resetFixture] do
    for dep in ← collectAxioms name do
      unless allowed.contains dep || nativeDecideAxiom (← getEnv) dep do
        throwError "Unexpected current REP owner-guard axiom {dep}"

#print axioms Rep039.Ownership.callerFromSuccess
#print axioms Rep039.Ownership.authorizationFromSuccess
#print axioms Rep039.Ownership.fixtures

#print axioms Rep039.Ownership.initializerCallerFromSuccess
#print axioms Rep039.Ownership.initializerFixtures

#print axioms Rep039.Ownership.resetFixture

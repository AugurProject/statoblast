import Rep039NonceExactFixtures
import Rep039PermitProved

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
  for name in #[``Rep039.Auth.nonceAddExact,``Rep039.Auth.storeNorm,
      ``Rep039.Auth.bumpExact,``Rep039.Auth.bumpDeclExact,
      ``Rep039.Auth.permitExecutionExact,``Rep039.Auth.actualPermitExact,
      ``Rep039.Auth.exactToCoarse,``Rep039.Auth.nonceReadExact,
      ``Rep039.Auth.checkedNonceRead,``Rep039.NonceExactFixtures.fixtures] do
    for dep in ← collectAxioms name do
      unless allowed.contains dep || nativeDecideAxiom (← getEnv) dep do
        throwError "Unexpected current REP exact-permit axiom {dep}"

#print axioms Rep039.Auth.actualPermitExact
#print axioms Rep039.Auth.exactToCoarse
#print axioms Rep039.NonceExactFixtures.fixtures

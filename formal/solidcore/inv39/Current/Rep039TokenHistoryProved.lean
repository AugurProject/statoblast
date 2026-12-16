import Rep039TokenHistoryFixtures
import Rep039AllowanceHistoryProved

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
  for name in #[``Rep039.StorageWords.afterFromWf,``Rep039.StorageWords.afterToWf,
      ``Rep039.Mint.mintEffectsWf,``Rep039.Mint.publicMintWf,``Rep039.Mint.actualMintWf,
      ``Rep039.Burn.burnEffectsWf,``Rep039.Burn.publicBurnWf,``Rep039.Burn.actualBurnWf,
      ``Rep039.Transfer.goRunFramed,``Rep039.Transfer.bodyFramed,
      ``Rep039.Transfer.publicTransferFramed,``Rep039.Transfer.actualTransferWf,
      ``Rep039.TokenHistory.priorWf,``Rep039.TokenHistory.Call.linked,
      ``Rep039.TokenHistory.Execution.ofPrior,``Rep039.TokenHistory.Execution.ofAllowance,
      ``Rep039.TokenHistory.Execution.linked,``Rep039.TokenHistory.mintBudget,
      ``Rep039.TokenHistory.Trace.ledger,``Rep039.TokenHistory.Trace.budget,
      ``Rep039.TokenHistory.fixtures] do
    for dep in ← collectAxioms name do
      unless allowed.contains dep || nativeDecideAxiom (← getEnv) dep do
        throwError "Unexpected current REP token-history axiom {dep}"

#print axioms Rep039.TokenHistory.Execution.linked
#print axioms Rep039.TokenHistory.mintBudget
#print axioms Rep039.TokenHistory.Trace.ledger
#print axioms Rep039.TokenHistory.Trace.budget
#print axioms Rep039.TokenHistory.fixtures

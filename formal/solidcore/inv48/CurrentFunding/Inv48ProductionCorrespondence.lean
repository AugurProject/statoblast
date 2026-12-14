import Inv48CeilingExecution

/- Successful checking and raw lowering are connected by kernel proofs. This
module does not assert that a computed PASS marker proves translation or sites.
The remaining raw-table lookup authentication can be decomposed independently
of the typechecker's complete computation. -/
open SolidCore.Solidity.TypeCheck
namespace Inv48.MainExecution
set_option maxRecDepth 65536
set_option maxHeartbeats 2000000
theorem checked_source_preserved (evm source checked)
    (run : SourceUnit.checkWithEvmVersion evm source = .ok checked) :
    checked.source = source := by
  unfold SourceUnit.checkWithEvmVersion at run
  simp only [Bind.bind, Except.bind] at run
  repeat' first | (split at run) | (cases run) | rfl
theorem source_check_preserved (source checked)
    (run : TypecheckedInput.checkedSourceUnit source = .ok checked) :
    checked.source = source := by
  exact checked_source_preserved _ source checked run

theorem program_source_preserved (source program)
    (run : CheckedInput.program source = .ok program) :
    program.checked.source = source := by
  change (do
    let checked ← TypecheckedInput.checkedSourceUnit source
    CheckedProgram.fromChecked checked) = .ok program at run
  cases check : TypecheckedInput.checkedSourceUnit source with
  | error err => simp only [check] at run; contradiction
  | ok checked =>
    simp only [check] at run
    have preserved := source_check_preserved source checked check
    unfold CheckedProgram.fromChecked CheckedProgram.fromChecked? optionToExcept at run
    simp only [Bind.bind, Except.bind] at run
    cases resolved : SolidCore.Solidity.Executable.SourceUnit.resolveSourceTypesContextual? checked.source with
    | none => simp only [resolved, Option.bind] at run; contradiction
    | some resolved =>
      simp only [resolved, Option.bind] at run
      cases run
      exact preserved
theorem contract_source_and_core (source : SolidCore.Solidity.SourceUnit) (name model)
    (run : CheckedInput.contract source name = .ok model) :
    model.program.checked.source = source ∧ model.decl.name = name ∧
      CheckedProgram.toCoreContractFor? model.program model.decl = some model.core := by
  unfold CheckedInput.contract at run
  cases programRun : CheckedInput.program source with
  | error err => simp only [programRun, Bind.bind, Except.bind] at run; contradiction
  | ok program =>
    simp only [programRun, Bind.bind, Except.bind] at run
    have preserved := program_source_preserved source program programRun
    unfold CheckedProgram.contract CheckedProgram.contract? optionToExcept at run
    cases found : CheckedProgram.findSourceContract? program name with
    | none => simp only [found, Bind.bind, Option.bind] at run; contradiction
    | some decl =>
      simp only [found, Bind.bind, Option.bind] at run
      cases lowered : CheckedProgram.toCoreContractFor? program decl with
      | none => simp only [lowered] at run; contradiction
      | some core =>
        simp only [lowered] at run
        cases run
        have named : decl.name = name := by
          have valid := List.find?_some (p := fun d : SolidCore.Solidity.ContractDecl => d.name == name) found
          exact beq_iff_eq.mp valid
        exact ⟨preserved, named, lowered⟩
theorem contract_raw_lowering (source : SolidCore.Solidity.SourceUnit) (name model)
    (run : CheckedInput.contract source name = .ok model) :
    SolidCore.Solidity.Executable.SourceUnit.toCoreContract? source name = some model.core := by
  obtain ⟨preserved, named, lowered⟩ := contract_source_and_core source name model run
  change SolidCore.Solidity.Executable.SourceUnit.toCoreContract?
    model.program.checked.source model.decl.name = some model.core at lowered
  rwa [preserved, named] at lowered
theorem production_raw_lowering (model)
    (run : SolidCore.Solidity.TypeCheck.CheckedInput.contract
      SolidCore.Solidity.Target77_2.importedSourceUnit "SharedPoolPriceFeed" = .ok model) :
    SolidCore.Solidity.Executable.SourceUnit.toCoreContract?
      SolidCore.Solidity.Target77_2.importedSourceUnit "SharedPoolPriceFeed" = some model.core :=
  contract_raw_lowering _ _ _ run
#print axioms checked_source_preserved
#print axioms source_check_preserved
#print axioms program_source_preserved
#print axioms contract_source_and_core
#print axioms contract_raw_lowering
#print axioms production_raw_lowering
end Inv48.MainExecution

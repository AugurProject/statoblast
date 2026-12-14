import SolidCore.Solidity.Interpreter
import Inv48Minimum

open SolidCore.Solidity.Source
namespace Inv48.MainExecution

/-- Invert the actual interpreter primitive, rather than assuming a quote's
arithmetic side conditions. Operands are normalized exactly as in the runtime. -/
theorem add_normal (a b out : Word) (run : checkedAdd true a b = .ok out) :
    SolidCore.Solidity.Shared.norm a + SolidCore.Solidity.Shared.norm b < wordModulus := by
  unfold checkedAdd at run
  dsimp only at run
  split at run
  · contradiction
  · rename_i h
    simpa using h

theorem mul_normal (a b out : Word) (run : checkedMul true a b = .ok out) :
    SolidCore.Solidity.Shared.norm a * SolidCore.Solidity.Shared.norm b < wordModulus := by
  unfold checkedMul at run
  dsimp only at run
  split at run
  · contradiction
  · rename_i h
    simpa using h

theorem sub_normal (a b out : Word) (run : checkedSub true a b = .ok out) :
    SolidCore.Solidity.Shared.norm b ≤ SolidCore.Solidity.Shared.norm a := by
  unfold checkedSub at run
  split at run
  · contradiction
  · rename_i h
    simpa using h

theorem div_normal (checked : Bool) (a b out : Word)
    (run : checkedDiv checked a b = .ok out) :
    SolidCore.Solidity.Shared.norm b ≠ 0 := by
  unfold checkedDiv at run
  split at run
  · contradiction
  · assumption

/-- A normal require checkpoint on the observed transcript excludes a false
condition. The expression premise must still be recovered from the enclosing
execution; it is not a premise that the require itself succeeds abstractly. -/
theorem require_normal (fuel : Nat) (table : FunctionTable) (context : Context)
    (runtime evaluated final : Runtime) (cond : Expr) (reason : Option String)
    (condition : Bool) (trace : EvmCompiler.Simulation.Interaction.Transcript)
    (expression : Expr.eval context runtime cond = pure (.word (boolWord condition), evaluated))
    (run : EvmCompiler.Simulation.Interaction.Executes
      (Stmt.eval (fuel + 1) table context runtime (.requireStmt cond reason))
      trace (.ok (.normal final))) : condition = true := by
  cases condition with
  | true => rfl
  | false =>
    cases reason with
    | none =>
      have fail : Stmt.eval (fuel + 1) table context runtime (.requireStmt cond none) =
          pure (.reverted evaluated .empty) := by
        rw [Stmt.eval]; dsimp only; rw [expression]; rfl
      rw [fail] at run
      cases run
    | some message =>
      have fail : Stmt.eval (fuel + 1) table context runtime (.requireStmt cond (some message)) =
          pure (.reverted evaluated (.error message)) := by
        rw [Stmt.eval]; dsimp only; rw [expression]; rfl
      rw [fail] at run
      cases run

/-- Width and minimum guards are the same comparison checkpoint after the
operand reads are recovered. This theorem uses the actual successful require
on its transcript; it does not take the numeric inequality as a hypothesis. -/
theorem bound_normal (fuel : Nat) (table : FunctionTable) (context : Context)
    (runtime evaluated final : Runtime) (cond : Expr) (reason : Option String)
    (lower upper : Nat) (trace : EvmCompiler.Simulation.Interaction.Transcript)
    (expression : Expr.eval context runtime cond =
      pure (.word (boolWord (decide (lower ≤ upper))), evaluated))
    (run : EvmCompiler.Simulation.Interaction.Executes
      (Stmt.eval (fuel + 1) table context runtime (.requireStmt cond reason))
      trace (.ok (.normal final))) : lower ≤ upper := by
  exact of_decide_eq_true (require_normal fuel table context runtime evaluated final
    cond reason (decide (lower ≤ upper)) trace expression run)

/-- Arithmetic closure once execution extraction has identified the minimum,
ceiling result and successful width comparisons. This deliberately does not
assume QuoteSuccess or assert that those checkpoints have been reached. -/
theorem funding_from_checkpoints (floor minimumRep price supplied amount : Nat)
    (positive : 0 < price)
    (minimumGuard : Inv48.minimum floor minimumRep price ≤ supplied)
    (rounded : amount = Inv03.ceilQuot (supplied * price) (10^18))
    (width : amount ≤ 2^128 - 1) :
    floor ≤ supplied ∧ minimumRep ≤ amount ∧
      supplied * price ≤ (2^128 - 1) * 10^18 := by
  obtain ⟨floorBound, backing⟩ := (Inv48.sufficient _ _ _ _ positive).mp minimumGuard
  subst amount
  refine ⟨floorBound, ?_, (Inv48.initialRep _ _ _).mp width⟩
  apply (Nat.le_div_iff_mul_le (by decide : 0 < 10^18)).mpr
  omega

#print axioms bound_normal
#print axioms require_normal
#print axioms add_normal
#print axioms mul_normal
#print axioms sub_normal
#print axioms div_normal
#print axioms funding_from_checkpoints
end Inv48.MainExecution

import Inv39Authority
import Inv32Revert
open SolidCore.Solidity SolidCore.Solidity.Source Inv32Division Inv32FloorStart Inv32FloorFastPath
namespace Rep039.Ownership
open Inv39
theorem notAuthorized (c : Context) (t : FunctionTable) (r : Runtime) (n : Nat)
    (layout : c.immutableFields=model.core.context.immutableFields) (word : c.sender<R)
    (owner : Nat) (ownerFit : owner<R) (neq : c.sender≠owner) (holds : r.state.immutable? "zoltar"=some (.word owner)) :
    Stmt.eval (n+1) t c r authorityGuard = pure (.reverted r (.error "ReputationToken caller must be the Zoltar contract")) := by
  have fields : c.immutableField? "zoltar"=some ⟨"zoltar",.address⟩ := by
    change c.immutableFields.find? _ = _
    rw [layout]; exact immutableLayout
  have read : Expr.evalFuel 3 c r (.immutable "zoltar") = pure (.word owner,r) := by
    rw [Expr.evalFuel]
    simp [Runtime.loadImmutableField,fields,holds,Ty.coerceValue?]
    rfl
  have equal := Inv32WideGuards.eqWord c.checked c.sender owner word ownerFit
  simp only [ite_eq_right neq] at equal
  have cond : authorityCheck.eval c r = pure (.word (boolWord false),r) :=
    Inv32Eval.binary 3 c r .eq (by intro h; cases h) (by intro h; cases h) .caller (.immutable "zoltar") (.word c.sender) (.word owner) (.word (boolWord false))
      (by rw [Expr.evalFuel]) read equal
  exact Inv32QuoteGuard.requireEval _ _ _ _ _ false _ cond
end Rep039.Ownership

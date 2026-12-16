import Rep039OwnerGuard
import Rep039BurnPublic
import Rep039MintPublic
open SolidCore.Solidity SolidCore.Solidity.Source Inv32Division Inv32FloorStart Inv32FloorFastPath
namespace Rep039.Ownership
open Inv39

def guarded (body : Source.Stmt) : Source.Stmt :=
  .block [.skip,.assign (.var "valueAttoRep") (.castOp .uintCleanup 256 (.var "valueAttoRep")),
    .block [.block [authorityGuard,.captureReturn [] body]]]
def entry (r : Runtime) (addr val : Nat) := r.withFrame [("account",.word addr),("valueAttoRep",.word val)]

theorem wrapperDenied (fuel : Nat) (c : Context) (r : Runtime) (addr val owner : Nat) (body : Source.Stmt)
    (fit : val<R) (senderFit : c.sender<R) (fields : c.immutableFields=model.core.context.immutableFields)
    (ownerFit : owner<R) (neq : c.sender≠owner) (stored : r.state.immutable? "zoltar"=some (.word owner)) :
    Stmt.eval (fuel+5) model.core.table c (entry r addr val) (guarded body)=
      pure (.reverted (entry r addr val) (.error "ReputationToken caller must be the Zoltar contract")) := by
  let t := model.core.table
  let start := entry r addr val
  let outer := start.pushScope
  let middle := outer.pushScope
  let inner := middle.pushScope
  let err := RevertData.error "ReputationToken caller must be the Zoltar contract"
  have guard := notAuthorized c t inner (fuel+1) fields senderFit owner ownerFit neq stored
  have modBlock := Inv32Revert.blockRevert (fuel+2) t c middle inner _ err
    (Inv32Revert.stop _ _ _ _ _ _ [Stmt.captureReturn [] body] _ guard)
  have group := Inv32Revert.blockRevert (fuel+3) t c outer inner.popScope _ err
    (Inv32Revert.stop _ _ _ _ _ _ [] _ modBlock)
  have sk : Stmt.eval (fuel+4) t c outer .skip=pure (.normal outer) := by rw [Stmt.eval]
  have param := cleanParamExec (fuel+3) t c outer "valueAttoRep" val fit rfl (by dsimp [outer,start,entry];write_param)
  exact Inv32Revert.blockRevert (fuel+4) t c start inner.popScope.popScope _ err
    ((seqStep _ _ _ _ _ _ _ sk).trans ((seqStep _ _ _ _ _ _ _ param).trans (Inv32Revert.stop _ _ _ _ _ _ [] _ group)))
end Rep039.Ownership

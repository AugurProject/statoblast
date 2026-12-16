import Rep039SignedBody
import Rep039CancelReplay
open SolidCore.Solidity SolidCore.Solidity.Source Inv32Division Inv32FloorStart
namespace Rep039.Auth
open Inv39 Inv39.Auth
theorem signedExecutionUsed (n : Nat) (c : Context) (r : Runtime) (p : Payment) (early late : Source.Expr) (hash sig : Source.Stmt)
    (w : Widths p) (looks : Seen p r) (used : r.state.loadSlot (flagSlot p.from_ p.nonce)=1)
    (checkedEarly : pureExpr early) (checkedLate : pureExpr late) :
    Fold.Ensures (Stmt.eval (n+17) model.core.table c r (signedInner early late hash sig))
      (normal fun _=>False) := by
  let t := model.core.table
  let out := r.pushScope
  let inn := out.pushScope
  let init := boundRoot inn
  let P := fun _ : Runtime=>False
  have sk : Stmt.eval (n+16) t c out .skip=pure (.normal out) := by rw [Stmt.eval]
  unfold signedInner; apply inBlock (P:=P)
  · rw [seqStep _ _ _ _ _ _ _ sk,signedParameters (n+15) c t out p _ w (seenPush looks)]
    apply endWith; apply inBlock (P:=P)
    · apply pass (requireOnly (n+14) c t inn early _ (readSound _ checkedEarly))
      intro a eq; subst a
      apply pass (requireOnly (n+14) c t inn late _ (readSound _ checkedLate))
      intro a eq; subst a
      rw [bindThen (n+10) c inn]
      have keep (k : String) (tn : target≠k) (rn : result≠k) : init.lookupLocal? k=r.lookupLocal? k := by
        unfold init boundRoot; rw [otherDeclared _ _ _ _ tn,otherDeclared _ _ _ _ rn]; rfl
      have reject := unusedReject (n+14) p.from_ p.nonce c t init "from" (justDeclared _ _ _)
        ((keep _ (by decide) (by decide)).trans looks.from_) ((keep _ (by decide) (by decide)).trans looks.nonce) used
      rw [Inv32Revert.stop _ _ _ _ _ _ [hash,sig,declFlag "from",logFlag "from" "AuthorizationUsed",motionTail.value] _ reject]
      exact Fold.pureValue _ _ trivial
    · exact fun _ h=>h
  · exact fun _ h=>h
end Rep039.Auth

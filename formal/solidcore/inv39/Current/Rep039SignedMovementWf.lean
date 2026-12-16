import Rep039SignedMovement
import Rep039TransferCoreTransient
import Rep039MovementWf
import Rep039PermitExecutionWf
open SolidCore.Solidity SolidCore.Solidity.Source Inv32Division
namespace Rep039.Auth
open Inv39 Inv39.Auth
theorem movedWf (n : Nat) (c : Context) (r : Runtime) (A : Nat→Prop) (b : Balances) (x y v : Nat)
    (X : r.lookupLocal? "from"=some (.word x)) (Y : r.lookupLocal? "to"=some (.word y)) (V : r.lookupLocal? "value"=some (.word v))
    (xw : x<2^160) (yw : y<2^160) (vf : v<R) (S : A x) (D : A y) (sep : SlotSeparation A) (book : Books A r.state b) (fit : total b<R) (wf : StorageMap.WF r.state.storage) (tf : StorageMap.WF r.state.transient)
    (fields : c.storageFields=model.core.context.storageFields) (events : c.eventDecls=model.core.context.eventDecls) :
    Fold.Ensures (Stmt.eval (n+15) model.core.table c r motionTail.value) (normal (fun q=>Moved A b x y v (r.state.loadSlot theoretical.slot) q.state ∧ TwinWf q.state)) := by
  let ready := Allowance.three r x y v
  let key := Motion.key .transfer
  let call := Source.Stmt.internalCall [] key [.var "_ic_arg_0",.var "_ic_arg_1",.var "_ic_arg_2"]
  have yTemp : (r.pushScope.declareLocal "_ic_arg_0" (.word x)).lookupLocal? "to"=some (.word y) := Y
  have failed (next : Runtime) (e : RevertData) (no : Stmt.eval (n+13) model.core.table c ready call=pure (.reverted next e)) :
      Fold.Ensures (Stmt.eval (n+15) model.core.table c r motionTail.value)
        (normal (fun q=>Moved A b x y v (r.state.loadSlot theoretical.slot) q.state ∧ TwinWf q.state)) := by
    change Fold.Ensures (Stmt.eval _ _ _ _ (Allowance.prep "from" "to" key).value) _
    rw [Allowance.prepDenied (n+13) c r _ _ _ x y v X yTemp V vf next e no]; exact Fold.pureValue (Result.reverted _ _) _ trivial
  by_cases bad : Motion.invalidEndpoint .transfer x y
  · obtain ⟨q,err⟩ := Motion.zeroCall n c ready .transfer x y v "_ic_arg_0" "_ic_arg_1" "_ic_arg_2" rfl (fun _=>rfl) rfl xw vf bad
    exact failed q _ err
  · have xn : x≠0 := fun zx=>bad (.inl zx)
    have yn : y≠0 := fun zy=>bad (.inr ⟨rfl,zy⟩)
    by_cases enough : v≤balance x b
    · obtain ⟨q,ok,_,books,cap,stored,transient⟩ := Rep039.Transfer.transferCallTransient n c ready A b x y v "_ic_arg_0" "_ic_arg_1" "_ic_arg_2"
        rfl rfl rfl xw yw xn yn S D sep book enough fit fields events
      change Fold.Ensures (Stmt.eval _ _ _ _ (Allowance.prep "from" "to" key).value) _
      rw [Allowance.prepOK (n+13) c r _ _ _ x y v X yTemp V vf q ok]
      have postWf : StorageMap.WF q.state.storage := by
        rw [stored]
        exact Rep039.StorageWords.afterToWf _ y v (Rep039.StorageWords.afterFromWf r.state x v wf)
      have postTf : StorageMap.WF q.state.transient := by rw [transient]; exact tf
      exact Fold.pureValue (Result.normal q.popScope) (normal (fun q=>Moved A b x y v (r.state.loadSlot theoretical.slot) q.state ∧ TwinWf q.state)) ⟨⟨enough,books,cap⟩,postWf,postTf⟩
    · have low : ready.state.loadSlot (balanceSlot x)<v := by simpa only [show ready.state=r.state from rfl,book.balances x S] using Nat.lt_of_not_ge enough
      obtain ⟨q,err⟩ := Rep039.RejectedMotion.rejectedCall n c ready .transfer x y v "_ic_arg_0" "_ic_arg_1" "_ic_arg_2" rfl (fun _=>rfl) rfl xw yw vf xn (fun _=>yn) (by decide) low fields
      exact failed q _ err
end Rep039.Auth

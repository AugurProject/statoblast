import Rep039DelegateBodyTransient
import Rep039PublicDelegate
import Rep039DelegateWf
open SolidCore.Solidity SolidCore.Solidity.Source Inv32Division
namespace Rep039.Allowance
open Inv39
theorem publicTransferFromTransient (s : State) (A : Nat → Prop) (b : Balances) (src dst val caller self old : Nat)
    (sv : src<2^160) (dv : dst<2^160) (cv : caller<2^160) (sn : src≠0) (dn : dst≠0) (cn : old<R-1 → caller≠0) (S : A src) (D : A dst)
    (atSlot : s.loadSlot (slot src caller)=old) (oldFit : old<R) (allowed : old<R-1 → val≤old) (separate : old<R-1 → Separate A src caller)
    (sep : SlotSeparation A) (book : Books A s b) (enough : val≤balance src b) (fit : total b<R) :
    ∃ post, TypeCheck.CheckedContract.callTargetWithContext? 50000 model (.name "transferFrom") (Rep039.Burn.callContext caller self) s [.word src,.word dst,.word val] =
      some (.returned post [.word 1]) ∧ Books A post (move src dst val b) ∧ post.loadSlot theoretical.slot=s.loadSlot theoretical.slot ∧
      post.storage=(ERC20.afterTo (ERC20.afterFrom (afterSpend s src caller old val) src val) dst val).storage ∧ post.transient=s.transient := by
  obtain ⟨f,found,ps,rs,bd⟩ := delegateLink
  let c := Rep039.Burn.callContext caller self
  let r := CheckedWordCall.initial c s
  have frame : f.initialFrame? [.word src,.word dst,.word val] = some [("from",.word src),("to",.word dst),("value",.word val),("_ret0",.word 0)] := by
    unfold FunctionDef.initialFrame? FunctionDef.returnDefaultBindings
    rw [ps,rs]; simp [BindingDecl.bindArgs?,BindingDecl.bindArg?,Ty.coerceValue?,BindingDecl.defaultBinding,Ty.defaultValue]
  have ok : f.acceptsValue c.value=true := by simp [c,Rep039.Burn.callContext,FunctionDef.acceptsValue,Contract.context,wordEq]
  have beginCall : f.evalBodyEntry 50000 model.core.table c s [.word src,.word dst,.word val] =
      some (Stmt.eval 50000 model.core.table c (delegateStart r src dst val) f.body) := by
    unfold FunctionDef.evalBodyEntry
    rw [ite_eq_left ok,frame]; rfl
  obtain ⟨out,ev,books,cap,stored,transient⟩ := delegateBodyTransient 49981 c r A b src dst val old S D sv dv cv sn dn cn atSlot oldFit allowed separate (Books.ofStorageEq (s:=s) rfl book) sep enough fit rfl rfl
  let post := {out.state with constructorOutput? := none, rawReturnData? := none}
  have exactStore : post.storage=(ERC20.afterTo (ERC20.afterFrom (afterSpend s src caller old val) src val) dst val).storage := by
    by_cases finite : old<R-1 <;>
      simpa only [ERC20.afterTo,ERC20.afterFrom,afterSpend,finite,sn,dn,ite_true,ite_false,State.loadSlot,State.storeSlot,r,CheckedWordCall.initial,c,Rep039.Burn.callContext,post] using stored
  refine ⟨post,?_,Books.ofStorageEq (s:=out.state) rfl books,cap,exactStore,transient⟩
  unfold TypeCheck.CheckedContract.callTargetWithContext?
  rw [Rep039.Burn.resolve _ _ _ _ _ found frame]
  change f.call? 50000 model.core.table c s [.word src,.word dst,.word val] = _
  unfold FunctionDef.call? FunctionDef.call
  rw [beginCall,bd,ev]
  change some (f.callBodyResult s (.returned out [.word 1]))=_
  simp [FunctionDef.callBodyResult,FunctionDef.coerceReturnValues,coerceReturnBindings,coerceReturnBindings.coerce,
    rs,Runtime.derefMemoryValueDeep,Runtime.derefMemoryValueWithFuel,Ty.coerceValue?,Bind.bind,Except.bind,Value.untagFixedBytes,wordEq,post]
theorem actualDelegateTransient (s post : State) (A : Nat → Prop) (b : Balances) (src dst caller self v : Nat) (out : List Source.Value)
    (xw : src<2^160) (yw : dst<2^160) (sw : caller<2^160) (vf : v<R) (X : A src) (Y : A dst)
    (separate : s.loadSlot (slot src caller)<R-1 → Separate A src caller)
    (sep : SlotSeparation A) (book : Books A s b) (fit : total b<R) (wf : StorageMap.WF s.storage)
    (actual : TypeCheck.CheckedContract.callTargetWithContext? 50000 model (.name "transferFrom") (Rep039.Burn.callContext caller self) s [.word src,.word dst,.word v]=some (.returned post out)) :
    post.transient=s.transient := by
  have oldFit := Rep039.StorageWords.readBound s wf (slot src caller)
  let old := s.loadSlot (slot src caller)
  have succeeds : ∀ e, ¬Failure s src dst caller old v e := by
    intro e fail
    have denied := publicDenied s src dst caller self old v xw yw sw vf rfl oldFit _ fail
    rw [actual] at denied; cases denied
  have allowed (bounded : old<R-1) : v≤old := by
    by_contra! low
    exact succeeds _ (.charge bounded (.short low))
  have both (bounded : old<R-1) : src≠0 ∧ caller≠0 := by
    have bad : ¬(src=0 ∨ caller=0) := fun z => succeeds _ (.charge bounded (.zero (allowed bounded) z))
    exact ⟨fun z => bad (.inl z),fun z => bad (.inr z)⟩
  have moveOk : ∀ err, ¬Rep039.Transfer.Rejection (afterSpend s src caller old v) src dst v err := by
    intro err rejected
    exact succeeds _ (.move allowed (fun b => (both b).1) (fun b => (both b).2) rejected)
  have xn : src≠0 := fun z => moveOk _ (.zero (.inl z))
  have yn : dst≠0 := fun z => moveOk _ (.zero (.inr ⟨rfl,z⟩))
  have same := framed s A b src caller old v book separate
  have enough : v≤balance src b := by
    by_contra! low
    exact moveOk _ (.low xn yn (by simpa only [same.1.balances src X] using low))
  obtain ⟨q,success,_,_,_,transient⟩ := publicTransferFromTransient s A b src dst v caller self old xw yw sw xn yn (fun b => (both b).2) X Y rfl oldFit allowed separate sep book enough fit
  rw [actual] at success
  cases success
  exact transient
end Rep039.Allowance

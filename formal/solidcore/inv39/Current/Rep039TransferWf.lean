import Rep039TransferBodyFramed
import Rep039TransferSuccess
import Rep039MovementWf
import Rep039BurnPublic
open SolidCore.Solidity SolidCore.Solidity.Source Inv32Division
namespace Rep039.Transfer
open Inv39
theorem publicTransferFramed (s : State) (A : Nat → Prop) (b : Balances) (src dst val self : Nat)
    (sv : src<2^160) (dv : dst<2^160) (sn : src≠0) (dn : dst≠0) (S : A src) (D : A dst)
    (sep : SlotSeparation A) (book : Books A s b) (enough : val≤balance src b) (fit : total b<R) :
    ∃ post, TypeCheck.CheckedContract.callTargetWithContext? 50000 model (.name "transfer") (Rep039.Burn.callContext src self) s [.word dst,.word val] =
      some (.returned post [.word 1]) ∧ Books A post (move src dst val b) ∧ post.loadSlot theoretical.slot=s.loadSlot theoretical.slot ∧
      post.storage=(ERC20.afterTo (ERC20.afterFrom s src val) dst val).storage := by
  obtain ⟨f,found,ps,rs,bd⟩ := publicLink
  let c := Rep039.Burn.callContext src self
  let r := CheckedWordCall.initial c s
  have frame : f.initialFrame? [.word dst,.word val] = some [("to",.word dst),("value",.word val),("_ret0",.word 0)] := by
    unfold FunctionDef.initialFrame? FunctionDef.returnDefaultBindings
    rw [ps,rs]; simp [BindingDecl.bindArgs?,BindingDecl.bindArg?,Ty.coerceValue?,BindingDecl.defaultBinding,Ty.defaultValue]
  have ok : f.acceptsValue c.value=true := by simp [c,Rep039.Burn.callContext,FunctionDef.acceptsValue,Contract.context,wordEq]
  have beginCall : f.evalBodyEntry 50000 model.core.table c s [.word dst,.word val] =
      some (Stmt.eval 50000 model.core.table c (start r dst val) f.body) := by
    unfold FunctionDef.evalBodyEntry
    rw [ite_eq_left ok,frame]; rfl
  obtain ⟨out,ev,books,cap,stored⟩ := bodyFramed 49983 c r A b dst val sv dv sn dn S D sep (Books.ofStorageEq (s:=s) rfl book) enough fit rfl rfl
  let post := {out.state with constructorOutput? := none, rawReturnData? := none}
  have exactStore : post.storage=(ERC20.afterTo (ERC20.afterFrom s src val) dst val).storage := by
    simpa only [ERC20.afterTo,ERC20.afterFrom,sn,dn,ite_false,State.storeSlot,State.loadSlot,r,CheckedWordCall.initial,c,Rep039.Burn.callContext,post] using stored
  refine ⟨post,?_,Books.ofStorageEq (s:=out.state) rfl books,cap,exactStore⟩
  unfold TypeCheck.CheckedContract.callTargetWithContext?
  rw [Rep039.Burn.resolve _ _ _ _ _ found frame]
  change f.call? 50000 model.core.table c s [.word dst,.word val] = _
  unfold FunctionDef.call? FunctionDef.call
  rw [beginCall,bd,ev]
  change some (f.callBodyResult s (.returned out [.word 1]))=_
  simp [FunctionDef.callBodyResult,FunctionDef.coerceReturnValues,coerceReturnBindings,coerceReturnBindings.coerce,
    rs,Runtime.derefMemoryValueDeep,Runtime.derefMemoryValueWithFuel,Ty.coerceValue?,Bind.bind,Except.bind,Value.untagFixedBytes,wordEq,post]

theorem actualTransferWf (s post : State) (A : Nat → Prop) (b : Balances) (src dst amount self : Nat)
    (out : List Source.Value) (sv : src<2^160) (dv : dst<2^160) (amountFit : amount<R)
    (S : A src) (D : A dst) (sep : SlotSeparation A) (book : Books A s b) (fit : total b<R)
    (wf : StorageMap.WF s.storage)
    (actual : TypeCheck.CheckedContract.callTargetWithContext? 50000 model (.name "transfer")
      (Rep039.Burn.callContext src self) s [.word dst,.word amount]=some (.returned post out)) : StorageMap.WF post.storage := by
  have endpoints : ¬Motion.invalidEndpoint .transfer src dst := by
    intro invalid
    have failed := transferRejected s src dst amount self sv dv amountFit _ (.zero invalid)
    rw [actual] at failed
    cases failed
  have sn : src≠0 := by intro zero;exact endpoints (.inl zero)
  have dn : dst≠0 := by intro zero;exact endpoints (.inr ⟨rfl,zero⟩)
  obtain ⟨_,_,enough,_,_⟩ := successfulTransfer s post A b src dst amount self out sv dv amountFit S D sep book fit actual
  obtain ⟨_,run,_,_,stored⟩ := publicTransferFramed s A b src dst amount self sv dv sn dn S D sep book enough fit
  rw [actual] at run
  cases run
  rw [stored]
  exact Rep039.StorageWords.afterToWf _ _ _ (Rep039.StorageWords.afterFromWf _ _ _ wf)
end Rep039.Transfer

import Rep039SignedEntry
import Rep039SignedCallUsed
open SolidCore.Solidity SolidCore.Solidity.Source Inv32Division
namespace Rep039.Auth
open Inv39 Inv39.Auth
theorem wrappedPaymentUsed (n : Nat) (c : Context) (rt : Runtime) (bs : List Source.Byte) (p : Payment)
    (widths : Widths p) (seen : Seen p rt) (used : rt.state.loadSlot (flagSlot p.from_ p.nonce)=1) :
    Fold.Ensures (Stmt.eval (n+20) model.core.table c rt (wrap bs)) (normal (fun _=>False)) := by
  unfold wrap; apply inBlock (P:=fun _ : Runtime=>False)
  · rw [temporaries (n+18) c rt.pushScope p bs _ widths (seenPush seen)]
    apply endWith; exact captureOnly _ (signedHelperUsed n c rt bs p widths used)
  · exact fun _ h=>h
theorem publicPaymentUsed (n : Nat) (receive_ : Bool) (c : Context) (r : Runtime) (bs : List Source.Byte) (p : Payment)
    (widths : Widths p) (seen : Seen p r) (used : r.state.loadSlot (flagSlot p.from_ p.nonce)=1) :
    Fold.Ensures (Stmt.eval (n+22) model.core.table c r (publicShape receive_ bs)) (normal (fun _=>False)) := by
  unfold publicShape; apply inBlock (P:=fun _ : Runtime=>False)
  · rw [signedParameters (n+20) c model.core.table r.pushScope p _ widths (seenPush seen)]
    apply endWith; apply inBlock (P:=fun _ : Runtime=>False)
    · have receipt := endWith _ _ _ _ _ (wrappedPaymentUsed n c r.pushScope.pushScope bs p widths (seenPush (seenPush seen)) used)
      cases receive_ with
      | false=>exact receipt
      | true=>
        apply pass (requireOnly (n+19) c _ r.pushScope.pushScope _ _ (readSound (.binary .eq (.var "to") .caller) rfl))
        intro q h; subst q; exact receipt
    · exact fun _ h=>h
  · exact fun _ h=>h
theorem actualPaymentUsedNoNormal (receive_ : Bool) (c : Context) (s post : State) (p : Payment) (out : List Source.Value)
    (widths : Widths p) (noValue : c.value=0) (used : s.loadSlot (flagSlot p.from_ p.nonce)=1)
    (run : TypeCheck.CheckedContract.callTargetWithContext? 50000 model (.name (publicName receive_)) c s (signedArgs p)=some (.returned post out)) : False := by
  obtain ⟨f,found,ps,rs,bs,body⟩ := wrapperLinked receive_
  let rt := (CheckedWordCall.initial c s).withFrame (signedFrame p)
  have frame : f.initialFrame? (signedArgs p)=some (signedFrame p) := by
    unfold FunctionDef.initialFrame? FunctionDef.returnDefaultBindings
    rw [ps,rs]; simp [signedArgs,signedFrame,signedParams,BindingDecl.bindArgs?,BindingDecl.bindArg?,Ty.coerceValue?]
  have seen : Seen p rt := by constructor <;> rfl
  apply entryStorage (fun _=>False) s post c f (publicName receive_) _ out _ 50000 found frame (by simp [FunctionDef.acceptsValue,noValue,wordEq]) _ run
  rw [body]
  exact publicPaymentUsed 49978 receive_ c rt bs p widths seen used
theorem cancelledPaymentNoNormal (receive_ : Bool) (firstContext nextContext : Context) (s mid post : State)
    (p : Payment) (v rr ss : Nat) (firstOut nextOut : List Source.Value) (widths : Widths p)
    (wf : StorageMap.WF s.storage) (tf : StorageMap.WF s.transient)
    (firstValue : firstContext.value=0) (nextValue : nextContext.value=0)
    (first : TypeCheck.CheckedContract.callTargetWithContext? 50000 model (.name "cancelAuthorization") firstContext s
      (cancelArgs p.from_ p.nonce v rr ss)=some (.returned mid firstOut))
    (second : TypeCheck.CheckedContract.callTargetWithContext? 50000 model (.name (publicName receive_)) nextContext mid
      (signedArgs p)=some (.returned post nextOut)) : False := by
  have used := (cancellationReadback firstContext s mid p.from_ p.nonce v rr ss firstOut wf tf firstValue first).1
  exact actualPaymentUsedNoNormal receive_ nextContext mid post p nextOut widths nextValue used second
end Rep039.Auth

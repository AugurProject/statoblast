import Rep039SignedEntry
import Rep039SignedCallWf
import Rep039WfEntry
open SolidCore.Solidity SolidCore.Solidity.Source Inv32Division
namespace Rep039.Auth
open Inv39 Inv39.Auth
theorem wrappedPaymentWf (n : Nat) (c : Context) (rt : Runtime) (bs : List Source.Byte) (p : Payment) (A : Nat→Prop) (b : Balances)
    (widths : Widths p) (seen : Seen p rt) (ledger : ChildAccounts A p b rt.state)
    (fields : c.storageFields=model.core.context.storageFields) (events : c.eventDecls=model.core.context.eventDecls) :
    Fold.Ensures (Stmt.eval (n+20) model.core.table c rt (wrap bs)) (normal (paidWf A b p rt.state)) := by
  unfold wrap; apply inBlock (P:=paidWf A b p rt.state)
  · rw [temporaries (n+18) c rt.pushScope p bs _ widths (seenPush seen)]
    apply endWith; exact captureOnly _ (signedHelperWf n c rt bs p A b widths ledger fields events)
  · exact fun _ h=>h
theorem publicPaymentWf (n : Nat) (receive_ : Bool) (c : Context) (r : Runtime) (bs : List Source.Byte) (p : Payment) (A : Nat→Prop) (b : Balances)
    (widths : Widths p) (seen : Seen p r) (ledger : ChildAccounts A p b r.state)
    (fields : c.storageFields=model.core.context.storageFields) (events : c.eventDecls=model.core.context.eventDecls) :
    Fold.Ensures (Stmt.eval (n+22) model.core.table c r (publicShape receive_ bs)) (normal (paidWf A b p r.state)) := by
  unfold publicShape; apply inBlock (P:=paidWf A b p r.state)
  · rw [signedParameters (n+20) c model.core.table r.pushScope p _ widths (seenPush seen)]
    apply endWith; apply inBlock (P:=paidWf A b p r.state)
    · have receipt := endWith _ _ _ _ _ (wrappedPaymentWf n c r.pushScope.pushScope bs p A b widths (seenPush (seenPush seen)) ledger fields events)
      cases receive_ with
      | false=>exact receipt
      | true=>
        apply pass (requireOnly (n+19) c _ r.pushScope.pushScope _ _ (readSound (.binary .eq (.var "to") .caller) rfl))
        intro q h; subst q; exact receipt
    · exact fun _ h=>h
  · exact fun _ h=>h
theorem actualPaymentWf (receive_ : Bool) (c : Context) (s post : State) (p : Payment) (out : List Source.Value) (A : Nat→Prop) (b : Balances)
    (widths : Widths p) (wf : StorageMap.WF s.storage) (tf : StorageMap.WF s.transient) (noValue : c.value=0)
    (S : A p.from_) (D : A p.to_) (sep : SlotSeparation A) (flag : Separate A (flagSlot p.from_ p.nonce)) (book : Books A s b) (fit : total b<R)
    (fields : c.storageFields=model.core.context.storageFields) (events : c.eventDecls=model.core.context.eventDecls)
    (run : TypeCheck.CheckedContract.callTargetWithContext? 50000 model (.name (publicName receive_)) c s (signedArgs p)=some (.returned post out)) :
    TwinWf post := by
  obtain ⟨f,found,ps,rs,bs,body⟩ := wrapperLinked receive_
  let rt := (CheckedWordCall.initial c s).withFrame (signedFrame p)
  have frame : f.initialFrame? (signedArgs p)=some (signedFrame p) := by
    unfold FunctionDef.initialFrame? FunctionDef.returnDefaultBindings
    rw [ps,rs]; simp [signedArgs,signedFrame,signedParams,BindingDecl.bindArgs?,BindingDecl.bindArg?,Ty.coerceValue?]
  have seen : Seen p rt := by constructor <;> rfl
  have ledger : ChildAccounts A p b rt.state := ⟨wf,tf,.inr rfl,S,D,sep,flag,Books.ofStorageEq (s:=s) rfl book,fit⟩
  apply entryWf s post c f (publicName receive_) _ out _ 50000 found frame (by simp [FunctionDef.acceptsValue,noValue,wordEq]) _ run
  rw [body]
  apply Fold.weaken (publicPaymentWf 49978 receive_ c rt bs p A b widths seen ledger fields events)
  intro res paidOk
  cases res with
  | normal q=>exact paidOk.2
  | _=>exact paidOk
end Rep039.Auth

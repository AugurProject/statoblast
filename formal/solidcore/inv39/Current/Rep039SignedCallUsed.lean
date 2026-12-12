import Rep039SignedCall
import Rep039SignedBodyUsed
open SolidCore.Solidity SolidCore.Solidity.Source Inv32Division
namespace Rep039.Auth
open Inv39 Inv39.Auth
theorem signedHelperUsed (n : Nat) (c : Context) (r : Runtime) (bs : List Source.Byte) (p : Payment)
    (widths : Widths p) (used : r.state.loadSlot (flagSlot p.from_ p.nonce)=1) :
    Fold.Ensures (Stmt.eval (n+18) model.core.table c (temps r.pushScope bs p) signedCall) (normal (fun _=>False)) := by
  obtain ⟨fn,found,ps,rs,early,late,hash,sig,body,ce,cl,_,_⟩ := signedLink
  let rt := temps r.pushScope bs p
  let start := {rt with locals:=[innerFrame (hashOf bs) p]}
  let P := normal (fun _=>False)
  have enter := signedEnter fn rt (hashOf bs) p widths (Nat.mod_mod _ _) ps rs
  have inner := signedExecutionUsed n {c with checked:=true} start p early late hash sig widths (innerSeen _ _ _) used ce cl
  rw [←body] at inner
  unfold signedCall; rw [Stmt.eval]; dsimp only
  change Fold.Ensures (do match ← (Expr.evalRefArgList c rt tempNames).caught with
    | .error e=>pure (.reverted rt e)
    | .ok (vs,q)=>match model.core.table.lookup? signedKey with
      | none=>pure (.reverted q RevertData.typeMismatch)
      | some f=>match internalCallEnter? f vs q with
        | none=>pure (.reverted q RevertData.typeMismatch)
        | some (st,ls)=>Stmt.eval (n+17) model.core.table {c with checked:=true} st f.body >>= internalCallFinish f [] ls) P
  rw [actualArgs c r bs p]
  change Fold.Ensures (match model.core.table.lookup? signedKey with
    | none=>pure (Result.reverted rt RevertData.typeMismatch)
    | some f=>match internalCallEnter? f (tempValues (hashOf bs) p) rt with
      | none=>pure (Result.reverted rt RevertData.typeMismatch)
      | some (st,ls)=>Stmt.eval (n+17) model.core.table {c with checked:=true} st f.body >>= internalCallFinish f [] ls) P
  simp only [found,enter]; apply Fold.bind (Q:=P) inner
  intro res ok; cases res with
  | normal q=>simp [internalCallFinish,rs,collectReturnBindingsRef,collectReturnBindingsRef.collect,internalCallAssign]; exact Fold.pureValue (Result.normal _) P ok
  | reverted q err=>exact Fold.pureValue (Result.reverted q err) P trivial
  | _=>contradiction

end Rep039.Auth

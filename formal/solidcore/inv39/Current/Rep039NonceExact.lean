import Rep039AuthNonce
import Rep039StorageWords
import Inv32MainWords
import Inv32CompareValues
open SolidCore.Solidity SolidCore.Solidity.Source Inv32Division
namespace Rep039.Auth
open Inv39 Inv39.Auth

theorem nonceAddExact (checked : Bool) (old : Nat) (fit : old<R) (value : Source.Value)
    (run : BinaryOp.apply checked .add (.word old) (.word 1)=.ok value) :
    value=.word ((old+1)%R) ∧ (checked=true → old+1<R) := by
  cases checked with
  | false =>
    rw [Inv32CompareValues.addWord old 1 fit (by decide)] at run
    cases run
    exact ⟨rfl,by intro h; cases h⟩
  | true =>
    by_cases small : old+1<R
    · rw [Inv32MainWords.addC true old 1 fit (by decide) small] at run
      cases run
      exact ⟨by rw [Nat.mod_eq_of_lt small],fun _=>small⟩
    · have raw : checkedAdd true old 1=.error .overflow := by
        simp only [checkedAdd,show Shared.norm old=old from Nat.mod_eq_of_lt fit,
          show Shared.norm 1=1 from Nat.mod_eq_of_lt (by decide : 1<R)]
        rw [ite_eq_left (by
          simp only [Bool.true_and,decide_eq_true_eq]
          change R≤old+1
          exact Nat.le_of_not_gt small)]
      have failed : BinaryOp.apply true .add (.word old) (.word 1)=.error .overflow := by
        simp [BinaryOp.apply,Value.forceAbiLazy,BinaryOp.preservesFixedBytesWidth,BinaryOp.applyWord,raw,Bind.bind,Except.bind]
      rw [failed] at run
      cases run

theorem storeNorm (s : State) (key value : Nat) : s.storeSlot key (value%R)=s.storeSlot key value := by
  have modulus : Shared.wordModulus=R := rfl
  simp only [State.storeSlot,StorageMap.insertLoop,Shared.norm,modulus,Nat.mod_mod]

theorem bumpExact (c : Context) (r : Runtime) (owner : Nat) (output : Source.Value × Runtime)
    (wf : StorageMap.WF r.state.storage)
    (ran : (nonceL owner).applyIncDecCleanup c r .add true (.uint 256)=.ok output) :
    output=(.word (r.state.loadSlot (nonceSlot owner)),
      {r with state:=r.state.storeSlot (nonceSlot owner) (r.state.loadSlot (nonceSlot owner)+1)}) ∧
      (c.checked=true → r.state.loadSlot (nonceSlot owner)+1<R) := by
  unfold ResolvedLValue.applyIncDecCleanup at ran
  simp only [nonceRead,Bind.bind,Except.bind,Value.oneLike?] at ran
  cases added : BinaryOp.apply c.checked .add (.word (r.state.loadSlot (nonceSlot owner))) (.word 1) with
  | error err => simp [added] at ran
  | ok value =>
    obtain ⟨rfl,bounded⟩ := nonceAddExact c.checked _ (Rep039.StorageWords.readBound r.state wf _) value added
    have clean : ValueCleanup.apply c.checked (.uint 256) (.word ((r.state.loadSlot (nonceSlot owner)+1)%R))=
        .ok (.word ((r.state.loadSlot (nonceSlot owner)+1)%R)) :=
      Inv32Guards.cleanupWord c.checked _ (Nat.mod_lt _ (by decide))
    simp only [added,clean,nonceWrite,ite_true] at ran
    cases ran
    refine ⟨?_,bounded⟩
    simp only [show Shared.norm ((r.state.loadSlot (nonceSlot owner)+1)%R)=(r.state.loadSlot (nonceSlot owner)+1)%R from Nat.mod_mod _ _,storeNorm]

def afterNonce (r : Runtime) (owner : Nat) :=
  ({r with state:=r.state.storeSlot (nonceSlot owner) (r.state.loadSlot (nonceSlot owner)+1)} : Runtime).declareLocal "nonce" (.word (r.state.loadSlot (nonceSlot owner)))

theorem bumpDeclExact (n owner : Nat) (c : Context) (r : Runtime) (t : FunctionTable)
    (ref : r.lookupLocal? target=some ptr) (O : r.lookupLocal? "owner"=some (.word owner))
    (wf : StorageMap.WF r.state.storage) :
    Fold.Ensures (Stmt.eval (n+1) t c r bumpStmt) (normal fun q=>
      q=afterNonce r owner ∧
      (c.checked=true → r.state.loadSlot (nonceSlot owner)+1<R)) := by
  let P := normal fun q=>q=afterNonce r owner ∧ (c.checked=true → r.state.loadSlot (nonceSlot owner)+1<R)
  have rhs : bump.eval c r=(liftM ((nonceL owner).applyIncDecCleanup c r .add true (.uint 256)) : SolI (Source.Value × Runtime)) := by
    change Expr.evalFuel (6+1) c r (.incDec .add true (some (.uint 256)) (mapExpr 0 "owner"))=_
    rw [Expr.evalFuel,mapPlace 3 0 owner c r "owner" ref O]
    rfl
  unfold bumpStmt
  rw [Stmt.eval]
  dsimp only
  rw [rhs]
  cases ran : (nonceL owner).applyIncDecCleanup c r .add true (.uint 256) with
  | error err => exact Fold.pureValue (Result.reverted r err) P trivial
  | ok pair =>
    obtain ⟨rfl,bounded⟩ := bumpExact c r owner pair wf ran
    exact Fold.pureValue (Result.normal _) P ⟨rfl,bounded⟩
end Rep039.Auth

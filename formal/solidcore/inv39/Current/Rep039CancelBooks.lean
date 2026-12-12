import Rep039PublicCancel
import Rep039DelegatedBooks
open SolidCore.Solidity SolidCore.Solidity.Source Inv32Division
namespace Rep039.Auth
open Inv39 Inv39.Auth

structure FlagSeparate (A : Nat → Prop) (owner nonce : Nat) : Prop where
  balances : ∀ a,A a → Shared.norm (flagSlot owner nonce)≠Shared.norm (balanceSlot a)
  issued : Shared.norm (flagSlot owner nonce)≠Shared.norm circulating.slot
  ceiling : Shared.norm (flagSlot owner nonce)≠Shared.norm theoretical.slot

theorem cancellationReadback (c : Context) (s post : State) (owner nonce v rr ss : Nat) (out : List Source.Value)
    (wf : StorageMap.WF s.storage) (tf : StorageMap.WF s.transient) (noValue : c.value=0)
    (actual : TypeCheck.CheckedContract.callTargetWithContext? 50000 model (.name "cancelAuthorization") c s
      (cancelArgs owner nonce v rr ss)=some (.returned post out)) :
    post.loadSlot (flagSlot owner nonce)=1 ∧
      ∀ key,Shared.norm (flagSlot owner nonce)≠Shared.norm key → post.loadSlot key=s.loadSlot key := by
  have reads := actualCancellation c s post owner nonce v rr ss out wf tf noValue actual
  refine ⟨(reads _).trans (loadChanged _ _ _ (by decide : 1<R)),?_⟩
  intro key distinct
  exact (reads key).trans (loadUnchanged _ _ _ _ distinct)

theorem cancellationBooks (c : Context) (s post : State) (A : Nat → Prop) (b : Balances)
    (owner nonce v rr ss : Nat) (out : List Source.Value)
    (wf : StorageMap.WF s.storage) (tf : StorageMap.WF s.transient) (noValue : c.value=0)
    (book : Books A s b) (separate : FlagSeparate A owner nonce)
    (actual : TypeCheck.CheckedContract.callTargetWithContext? 50000 model (.name "cancelAuthorization") c s
      (cancelArgs owner nonce v rr ss)=some (.returned post out)) :
    Books A post b ∧ post.loadSlot theoretical.slot=s.loadSlot theoretical.slot ∧ post.loadSlot circulating.slot=s.loadSlot circulating.slot := by
  have reads := actualCancellation c s post owner nonce v rr ss out wf tf noValue actual
  have after : Books A (s.storeSlot (flagSlot owner nonce) 1) b :=
    ⟨writeOutsideBalances _ _ _ _ _ _ book.balances separate.balances,
      (loadUnchanged _ _ _ _ separate.issued).trans book.issued⟩
  refine ⟨⟨fun a seen=>(reads _).trans (after.balances a seen),(reads _).trans after.issued⟩,?_,?_⟩
  · exact (reads _).trans (loadUnchanged _ _ _ _ separate.ceiling)
  · exact (reads _).trans (loadUnchanged _ _ _ _ separate.issued)
end Rep039.Auth

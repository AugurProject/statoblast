import Rep039PublicPermit
import Rep039ApprovalFrame
open SolidCore.Solidity SolidCore.Solidity.Source Inv32Division
namespace Rep039.Auth
open Inv39 Inv39.Auth

/-- The nonce write is explicitly foreign to the admitted balance and supply footprint. -/
structure NonceSeparate (A : Nat → Prop) (owner : Nat) : Prop where
  balances : ∀ a,A a → Shared.norm (nonceSlot owner)≠Shared.norm (balanceSlot a)
  issued : Shared.norm (nonceSlot owner)≠Shared.norm circulating.slot
  ceiling : Shared.norm (nonceSlot owner)≠Shared.norm theoretical.slot

theorem permitBooks (s post : State) (A : Nat → Prop) (b : Balances) (owner spender value : Nat)
    (book : Books A s b) (nonceSep : NonceSeparate A owner) (pairSep : Rep039.Allowance.Separate A owner spender)
    (effects : permittedSlots s owner spender value post) :
    Books A post b ∧ post.loadSlot theoretical.slot=s.loadSlot theoretical.slot ∧ post.loadSlot circulating.slot=s.loadSlot circulating.slot := by
  obtain ⟨n,reads⟩ := effects
  let first := s.storeSlot (nonceSlot owner) n
  have firstBook : Books A first b :=
    ⟨writeOutsideBalances _ _ _ _ _ _ book.balances nonceSep.balances,
      (loadUnchanged _ _ _ _ nonceSep.issued).trans book.issued⟩
  have afterBook : Books A (first.storeSlot (Rep039.Allowance.slot owner spender) value) b :=
    ⟨writeOutsideBalances _ _ _ _ _ _ firstBook.balances pairSep.balances,
      (loadUnchanged _ _ _ _ pairSep.issued).trans firstBook.issued⟩
  have books : Books A post b :=
    ⟨fun a seen=>(reads (balanceSlot a)).trans (afterBook.balances a seen),(reads circulating.slot).trans afterBook.issued⟩
  refine ⟨books,?_,?_⟩
  · exact (reads theoretical.slot).trans ((loadUnchanged _ _ _ _ pairSep.ceiling).trans (loadUnchanged _ _ _ _ nonceSep.ceiling))
  · exact books.issued.trans book.issued.symm

theorem actualPermitBooks (c : Context) (s post : State) (A : Nat → Prop) (b : Balances)
    (owner spender value deadline vv rr ss : Nat) (out : List Source.Value)
    (ow : owner<2^160) (sw : spender<2^160) (vf : value<R) (df : deadline<R) (byte : vv<256)
    (wf : StorageMap.WF s.storage) (tf : StorageMap.WF s.transient) (noValue : c.value=0)
    (fields : c.storageFields=model.core.context.storageFields) (events : c.eventDecls=model.core.context.eventDecls)
    (book : Books A s b) (nonceSep : NonceSeparate A owner) (pairSep : Rep039.Allowance.Separate A owner spender)
    (actual : TypeCheck.CheckedContract.callTargetWithContext? 50000 model (.name "permit") c s
      (permitArgs owner spender value deadline vv rr ss)=some (.returned post out)) :
    Books A post b ∧ post.loadSlot theoretical.slot=s.loadSlot theoretical.slot ∧ post.loadSlot circulating.slot=s.loadSlot circulating.slot :=
  permitBooks s post A b owner spender value book nonceSep pairSep
    (actualPermit c s post owner spender value deadline vv rr ss out ow sw vf df byte wf tf noValue fields events actual)
end Rep039.Auth

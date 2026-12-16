import Rep039AuthSeq
import Rep039DelegatedBooks
open SolidCore.Solidity SolidCore.Solidity.Source Inv32Division
namespace Rep039.Auth
open Inv39 Inv39.Auth
structure Separate (A : Nat→Prop) (i : Nat) : Prop where
  balances : ∀ a,A a→Shared.norm i≠Shared.norm (balanceSlot a)
  issued : Shared.norm i≠Shared.norm circulating.slot
  ceiling : Shared.norm i≠Shared.norm theoretical.slot
theorem outside (s : State) (A : Nat→Prop) (b : Balances) (i val : Nat) (sep : Separate A i) (book : Books A s b) :
    Books A (s.storeSlot i val) b ∧ (s.storeSlot i val).loadSlot theoretical.slot=s.loadSlot theoretical.slot :=
  ⟨⟨writeOutsideBalances _ _ _ _ _ _ book.balances sep.balances,(loadUnchanged _ _ _ _ sep.issued).trans book.issued⟩,loadUnchanged _ _ _ _ sep.ceiling⟩
theorem booksEqual {s q : State} {A : Nat→Prop} {b : Balances} (same : ∀k,q.loadSlot k=s.loadSlot k) (book : Books A s b) : Books A q b :=
  ⟨fun _ ha=>(same _).trans (book.balances _ ha),(same _).trans book.issued⟩
end Rep039.Auth

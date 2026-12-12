import Rep039MintEffectsTransient
import Rep039MintWf
open SolidCore.Solidity SolidCore.Solidity.Source Inv32Division
namespace Rep039.Mint
open Inv39

theorem publicMintTransient (s : State) (A : Nat → Prop) (b : Balances) (sender self addr val : Nat)
    (senderFit : sender<R) (authorized : s.immutable? "zoltar"=some (.word sender))
    (valid : addr<2^160) (nonzero : addr≠0) (seen : A addr) (sep : SlotSeparation A) (book : Books A s b)
    (allowed : total b+val≤s.loadSlot theoretical.slot) (fit : s.loadSlot theoretical.slot<R) :
    ∃ post,TypeCheck.CheckedContract.callTargetWithContext? 50000 model (.name "mint") (callContext sender self) s [.word addr,.word val]=
        some (.returned post []) ∧ Books A post (setBalance addr (balance addr b+val) b) ∧
        post.loadSlot theoretical.slot=s.loadSlot theoretical.slot ∧ post.transient=s.transient := by
  let c := callContext sender self
  let base := CheckedWordCall.initial c s
  let start := (enter base addr val).pushScope.pushScope.pushScope
  have bound : val<R := lt_of_le_of_lt (le_trans (Nat.le_add_left _ _) allowed) fit
  obtain ⟨out,evaluated,books,observed,transient⟩ := mintEffectsTransient 49980 c start A b addr val rfl rfl valid nonzero seen sep
    (Books.ofStorageEq (s:=s) rfl book) allowed fit rfl rfl
  have run := wrapAuthorized 49995 c base addr val bound senderFit rfl authorized out evaluated
  exact ⟨_,dispatch _ _ _ _ _ _ run,Books.ofStorageEq (s:=out.state) rfl books,observed,transient⟩

theorem actualMintTransient (s post : State) (A : Nat → Prop) (b : Balances) (sender self account amount : Nat)
    (out : List Source.Value) (senderFit : sender<R) (authorized : s.immutable? "zoltar"=some (.word sender))
    (valid : account<2^160) (seen : A account) (amountFit : amount<R) (sep : SlotSeparation A) (book : Books A s b)
    (solvent : total b≤s.loadSlot theoretical.slot) (fit : s.loadSlot theoretical.slot<R)
    (actual : TypeCheck.CheckedContract.callTargetWithContext? 50000 model (.name "mint") (callContext sender self) s
      [.word account,.word amount]=some (.returned post out)) : post.transient=s.transient := by
  have issuedFit : s.loadSlot circulating.slot<R := by rw [book.issued];exact lt_of_le_of_lt solvent fit
  have allowed := capGuardNecessary s post sender self account amount out senderFit authorized amountFit issuedFit fit actual
  have nz : account≠0 := by
    intro zero
    subst account
    have failed := zeroRejected s sender self amount senderFit authorized amountFit allowed fit
    rw [actual] at failed
    cases failed
  have allowedBook : total b+amount≤s.loadSlot theoretical.slot := by simpa only [book.issued] using allowed
  obtain ⟨_,run,_,_,transient⟩ := publicMintTransient s A b sender self account amount senderFit authorized valid nz seen sep book allowedBook fit
  rw [actual] at run
  cases run
  exact transient
end Rep039.Mint

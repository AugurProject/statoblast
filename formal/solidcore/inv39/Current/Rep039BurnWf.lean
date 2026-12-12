import Rep039BurnEffectsWf
import Rep039BurnRejection
open SolidCore.Solidity SolidCore.Solidity.Source Inv32Division
namespace Rep039.Burn
open Inv39

theorem publicBurnWf (s : State) (A : Nat → Prop) (b : Balances) (sender self addr val : Nat)
    (senderFit : sender<R) (authorized : s.immutable? "zoltar"=some (.word sender))
    (valid : addr<2^160) (nonzero : addr≠0) (seen : A addr) (sep : SlotSeparation A) (book : Books A s b)
    (enough : val≤balance addr b) (solvent : total b≤s.loadSlot theoretical.slot) (fit : s.loadSlot theoretical.slot<R) (wf : StorageMap.WF s.storage) :
    ∃ post,TypeCheck.CheckedContract.callTargetWithContext? 50000 model (.name "burn") (callContext sender self) s [.word addr,.word val]=
        some (.returned post []) ∧ Books A post (setBalance addr (balance addr b-val) b) ∧
        post.loadSlot theoretical.slot=s.loadSlot theoretical.slot-val ∧ StorageMap.WF post.storage := by
  let c := callContext sender self
  let base := CheckedWordCall.initial c s
  let start := (enter base addr val).pushScope.pushScope.pushScope
  have bound := lt_of_le_of_lt (le_trans (le_trans enough (balanceLE addr b)) solvent) fit
  obtain ⟨out,evaluated,_,books,observed,outWf⟩ := burnEffectsWf 49980 c start A b addr val rfl rfl valid nonzero seen sep
    (Books.ofStorageEq (s:=s) rfl book) enough solvent fit wf rfl rfl
  have run := wrapAuthorized 49995 c base addr val bound senderFit rfl authorized out evaluated
  exact ⟨_,dispatch _ _ _ _ _ _ run,Books.ofStorageEq (s:=out.state) rfl books,observed,outWf⟩

theorem actualBurnWf (s post : State) (A : Nat → Prop) (b : Balances) (sender self account amount : Nat)
    (out : List Source.Value) (senderFit : sender<R) (authorized : s.immutable? "zoltar"=some (.word sender))
    (valid : account<2^160) (seen : A account) (amountFit : amount<R) (sep : SlotSeparation A) (book : Books A s b)
    (solvent : total b≤s.loadSlot theoretical.slot) (fit : s.loadSlot theoretical.slot<R)
    (wf : StorageMap.WF s.storage)
    (actual : TypeCheck.CheckedContract.callTargetWithContext? 50000 model (.name "burn") (callContext sender self) s
      [.word account,.word amount]=some (.returned post out)) : StorageMap.WF post.storage := by
  have nz : account≠0 := by
    intro zero
    have failed := rejectedBurn s sender self account amount senderFit authorized valid amountFit _ (.zero zero)
    rw [actual] at failed
    cases failed
  have enough : amount≤balance account b := by
    by_contra! low
    have insufficient : s.loadSlot (balanceSlot account)<amount := by rw [book.balances account seen];exact low
    have failed := rejectedBurn s sender self account amount senderFit authorized valid amountFit _ (.low nz insufficient)
    rw [actual] at failed
    cases failed
  obtain ⟨_,run,_,_,ready⟩ := publicBurnWf s A b sender self account amount senderFit authorized valid nz seen sep book enough solvent fit wf
  rw [actual] at run
  cases run
  exact ready
end Rep039.Burn

import Rep039TokenHistory
import Rep039PublicMintTransient
import Rep039PublicBurnTransient
import Rep039PublicTransferTransient
import Rep039PublicApproveTransient
import Rep039PublicDelegateTransient
open SolidCore.Solidity SolidCore.Solidity.Source Inv32Division
namespace Rep039.TokenHistory
open Inv39

theorem priorTransient {A : Nat → Prop} {s post : State} {b next : Balances} {change : Change}
    (step : Rep039.TransferHistory.Call A s b change post next) (sep : SlotSeparation A)
    (book : Books A s b) (solvent : total b≤s.loadSlot theoretical.slot) (fit : s.loadSlot theoretical.slot<R) :
    post.transient=s.transient := by
  cases step with
  | prior actual =>
    cases actual with
    | mint sender self account amount post out senderFit authorized valid seen amountFit actual =>
      exact Rep039.Mint.actualMintTransient s post A b sender self account amount out senderFit authorized valid seen amountFit sep book solvent fit actual
    | burn sender self account amount post out senderFit authorized valid seen amountFit actual =>
      exact Rep039.Burn.actualBurnTransient s post A b sender self account amount out senderFit authorized valid seen amountFit sep book solvent fit actual
    | reverted fuel target c args post err actual =>
      have same := Rep039.Rollback.call Rep039.History.model fuel target c s post args err actual
      subst post
      rfl
  | transfer src dst amount self post out sv dv amountFit S D actual =>
    exact Rep039.Transfer.actualTransferTransient s post A b src dst amount self out sv dv amountFit S D sep book (lt_of_le_of_lt solvent fit) actual

theorem Call.transient {A : Nat → Prop} {P : Nat → Nat → Prop} {s post : State} {b next : Balances} {change : Change}
    (step : Call A P s b change post next) (sep : SlotSeparation A)
    (apart : ∀ owner spender,P owner spender → Rep039.Allowance.Separate A owner spender)
    (book : Books A s b) (solvent : total b≤s.loadSlot theoretical.slot) (fit : s.loadSlot theoretical.slot<R)
    (wf : StorageMap.WF s.storage) : post.transient=s.transient := by
  cases step with
  | prior actual => exact priorTransient actual sep book solvent fit
  | allowance actual =>
    cases actual with
    | approve sender self spender amount post out senderFit spenderFit amountFit pair actual =>
      exact (Rep039.Allowance.actualApprovalTransient s post sender self spender amount out senderFit spenderFit amountFit actual).2.2
    | delegate src dst caller self amount post out srcFit dstFit callerFit amountFit S D pair actual =>
      exact Rep039.Allowance.actualDelegateTransient s post A b src dst caller self amount out srcFit dstFit callerFit amountFit S D (fun _=>apart _ _ pair) sep book (lt_of_le_of_lt solvent fit) wf actual
    | reverted fuel target c post args err actual =>
      have same := Rep039.Rollback.call Rep039.History.model fuel target c s post args err actual
      subst post
      rfl
end Rep039.TokenHistory

import Rep039AllowanceHistory
import Rep039MintWf
import Rep039BurnWf
import Rep039TransferWf
import Rep039TransferHistory
open SolidCore.Solidity SolidCore.Solidity.Source Inv32Division
namespace Rep039.TokenHistory
open Inv39
abbrev observed := Rep039.History.observed

theorem priorWf {A : Nat → Prop} {s post : State} {b next : Balances} {change : Change}
    (step : Rep039.TransferHistory.Call A s b change post next) (sep : SlotSeparation A)
    (book : Books A s b) (solvent : total b≤s.loadSlot theoretical.slot) (fit : s.loadSlot theoretical.slot<R)
    (wf : StorageMap.WF s.storage) : StorageMap.WF post.storage := by
  cases step with
  | prior actual =>
    cases actual with
    | mint sender self account amount post out senderFit authorized valid seen amountFit actual =>
      exact Rep039.Mint.actualMintWf s post A b sender self account amount out senderFit authorized valid seen amountFit sep book solvent fit wf actual
    | burn sender self account amount post out senderFit authorized valid seen amountFit actual =>
      exact Rep039.Burn.actualBurnWf s post A b sender self account amount out senderFit authorized valid seen amountFit sep book solvent fit wf actual
    | reverted fuel target c args post err actual =>
      have same := Rep039.Rollback.call Rep039.History.model fuel target c s post args err actual
      subst post
      exact wf
  | transfer src dst amount self post out sv dv amountFit S D actual =>
    exact Rep039.Transfer.actualTransferWf s post A b src dst amount self out sv dv amountFit S D sep book (lt_of_le_of_lt solvent fit) wf actual

inductive Call (A : Nat → Prop) (P : Nat → Nat → Prop) (s : State) (b : Balances) : Change → State → Balances → Prop where
  | prior {change : Change} {post : State} {next : Balances}
      (actual : Rep039.TransferHistory.Call A s b change post next) : Call A P s b change post next
  | allowance {post : State} {next : Balances}
      (actual : Rep039.AllowanceHistory.Call A P s b post next) : Call A P s b .unchanged post next

theorem Call.linked {A : Nat → Prop} {P : Nat → Nat → Prop} {s post : State} {b next : Balances} {change : Change}
    (step : Call A P s b change post next) (sep : SlotSeparation A)
    (apart : ∀ owner spender,P owner spender → Rep039.Allowance.Separate A owner spender)
    (book : Books A s b) (solvent : total b≤s.loadSlot theoretical.slot) (fit : s.loadSlot theoretical.slot<R)
    (wf : StorageMap.WF s.storage) :
    Books A post next ∧ total next≤post.loadSlot theoretical.slot ∧ post.loadSlot theoretical.slot<R ∧
      StorageMap.WF post.storage ∧ change.apply (observed s)=some (observed post) := by
  cases step with
  | prior actual =>
    obtain ⟨books,solventAfter,fitAfter,accounting⟩ := actual.linked sep book solvent fit
    exact ⟨books,solventAfter,fitAfter,priorWf actual sep book solvent fit wf,accounting⟩
  | allowance actual =>
    obtain ⟨books,wfAfter,totalEq,cap,circ⟩ := actual.linked sep apart book wf (lt_of_le_of_lt solvent fit)
    refine ⟨books,?_,?_,wfAfter,?_⟩
    · rw [totalEq,cap]
      exact solvent
    · rw [cap]
      exact fit
    · simp [Change.apply,observed,Rep039.History.observed,cap,circ]

inductive Execution (A : Nat → Prop) (P : Nat → Nat → Prop) : State → Balances → List Change → State → Balances → Prop where
  | nil (s : State) (b : Balances) : Execution A P s b [] s b
  | cons {s mid post : State} {b next final : Balances} {change : Change} {tail : List Change}
      (first : Call A P s b change mid next) (rest : Execution A P mid next tail post final) :
      Execution A P s b (change::tail) post final

theorem Execution.ofPrior {A : Nat → Prop} {P : Nat → Nat → Prop} {s post : State} {b final : Balances} {changes : List Change}
    (execution : Rep039.TransferHistory.Execution A s b changes post final) : Execution A P s b changes post final := by
  induction execution with
  | nil s b => exact .nil s b
  | cons first _ ih => exact .cons (.prior first) ih

theorem Execution.ofAllowance {A : Nat → Prop} {P : Nat → Nat → Prop} {s post : State} {b final : Balances}
    (execution : Rep039.AllowanceHistory.Execution A P s b post final) : ∃ changes,Execution A P s b changes post final := by
  induction execution with
  | nil s b => exact ⟨[],.nil s b⟩
  | cons first _ ih =>
    obtain ⟨changes,rest⟩ := ih
    exact ⟨.unchanged::changes,.cons (.allowance first) rest⟩

/-- Five actual public methods share one initial ledger/storage invariant and derive all prefix readiness. -/
theorem Execution.linked {A : Nat → Prop} {P : Nat → Nat → Prop} {s post : State} {b final : Balances} {changes : List Change}
    (execution : Execution A P s b changes post final) (sep : SlotSeparation A)
    (apart : ∀ owner spender,P owner spender → Rep039.Allowance.Separate A owner spender) :
    Books A s b → total b≤s.loadSlot theoretical.slot → s.loadSlot theoretical.slot<R → StorageMap.WF s.storage →
      Books A post final ∧ total final≤post.loadSlot theoretical.slot ∧ post.loadSlot theoretical.slot<R ∧
        StorageMap.WF post.storage ∧ changes.foldlM (fun acc change=>change.apply acc) (observed s)=some (observed post) ∧
        ∀ key,post.loadSlot key<R := by
  induction execution with
  | nil s b =>
    intro book solvent fit wf
    exact ⟨book,solvent,fit,wf,rfl,Rep039.StorageWords.readBound s wf⟩
  | cons first _ ih =>
    intro book solvent fit wf
    obtain ⟨midBooks,midSolvent,midFit,midWf,one⟩ := first.linked sep apart book solvent fit wf
    obtain ⟨books,solventAfter,fitAfter,wfAfter,run,words⟩ := ih midBooks midSolvent midFit midWf
    refine ⟨books,solventAfter,fitAfter,wfAfter,?_,words⟩
    simpa [List.foldlM,one] using run

theorem mintBudget {A : Nat → Prop} {P : Nat → Nat → Prop} {s post : State} {b final : Balances} {changes : List Change}
    (execution : Execution A P s b changes post final) (sep : SlotSeparation A)
    (apart : ∀ owner spender,P owner spender → Rep039.Allowance.Separate A owner spender)
    (book : Books A s b) (solvent : total b≤s.loadSlot theoretical.slot) (fit : s.loadSlot theoretical.slot<R)
    (wf : StorageMap.WF s.storage) :
    post.loadSlot theoretical.slot-post.loadSlot circulating.slot=
        (s.loadSlot theoretical.slot-s.loadSlot circulating.slot)-(changes.map Change.minted).sum ∧
      (changes.map Change.minted).sum≤s.loadSlot theoretical.slot-s.loadSlot circulating.slot := by
  obtain ⟨_,_,_,_,run,_⟩ := execution.linked sep apart book solvent fit wf
  have observedSolvent : (observed s).circulating≤(observed s).theoretical := by
    change s.loadSlot circulating.slot≤s.loadSlot theoretical.slot
    rw [book.issued]
    exact solvent
  have start : (observed s).theoretical+0=
      ((observed s).theoretical-(observed s).circulating)+(observed s).circulating := by
    simpa only [Nat.add_zero] using (Nat.sub_add_cancel observedSolvent).symm
  simpa only [observed,Rep039.History.observed,Nat.zero_add] using accountingHistory _ 0 (observed s) (observed post) changes start observedSolvent run
end Rep039.TokenHistory

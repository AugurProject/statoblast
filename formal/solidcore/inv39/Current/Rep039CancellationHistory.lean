import Rep039PermitHistory
import Rep039CancelBooks
import Rep039PublicCancelWf
open SolidCore.Solidity SolidCore.Solidity.Source Inv32Division
namespace Rep039.CancellationHistory
open Inv39
abbrev observed := Rep039.PermitHistory.observed

inductive Call (A : Nat → Prop) (P : Nat → Nat → Prop) (N : Nat → Prop) (F : Nat → Nat → Prop) (s : State) (b : Balances) : Change → State → Balances → Prop where
  | prior {change : Change} {post : State} {next : Balances}
      (actual : Rep039.PermitHistory.Call A P N s b change post next) : Call A P N F s b change post next
  | cancel (c : Context) (owner nonce vv rr ss : Nat) (post : State) (out : List Source.Value)
      (ownerFit : owner<2^160) (nonceFit : nonce<R) (byte : vv<256) (flag : F owner nonce) (noValue : c.value=0)
      (actual : TypeCheck.CheckedContract.callTargetWithContext? 50000 model (.name "cancelAuthorization") c s
        (Rep039.Auth.cancelArgs owner nonce vv rr ss)=some (.returned post out)) : Call A P N F s b .unchanged post b

theorem Call.linked {A : Nat → Prop} {P : Nat → Nat → Prop} {N : Nat → Prop} {F : Nat → Nat → Prop}
    {s post : State} {b next : Balances} {change : Change}
    (step : Call A P N F s b change post next) (sep : SlotSeparation A)
    (apart : ∀ owner spender,P owner spender → Rep039.Allowance.Separate A owner spender)
    (nonceApart : ∀ owner,N owner → Rep039.Auth.NonceSeparate A owner)
    (flagApart : ∀ owner nonce,F owner nonce → Rep039.Auth.FlagSeparate A owner nonce)
    (book : Books A s b) (solvent : total b≤s.loadSlot theoretical.slot) (fit : s.loadSlot theoretical.slot<R)
    (wf : Rep039.Auth.TwinWf s) :
    Books A post next ∧ total next≤post.loadSlot theoretical.slot ∧ post.loadSlot theoretical.slot<R ∧
      Rep039.Auth.TwinWf post ∧ change.apply (observed s)=some (observed post) := by
  cases step with
  | prior actual => exact actual.linked sep apart nonceApart book solvent fit wf
  | cancel c owner nonce vv rr ss post out _ _ _ flag noValue actual =>
    obtain ⟨books,cap,circ⟩ := Rep039.Auth.cancellationBooks c s post A b owner nonce vv rr ss out wf.1 wf.2 noValue book (flagApart _ _ flag) actual
    have afterWf := Rep039.Auth.actualCancellationWf c s post owner nonce vv rr ss out wf.1 wf.2 noValue actual
    refine ⟨books,?_,?_,afterWf,?_⟩
    · rw [cap]; exact solvent
    · rw [cap]; exact fit
    · simp [Change.apply,observed,Rep039.PermitHistory.observed,Rep039.TokenHistory.observed,Rep039.History.observed,cap,circ]

inductive Execution (A : Nat → Prop) (P : Nat → Nat → Prop) (N : Nat → Prop) (F : Nat → Nat → Prop) : State → Balances → List Change → State → Balances → Prop where
  | nil (s : State) (b : Balances) : Execution A P N F s b [] s b
  | cons {s mid post : State} {b next final : Balances} {change : Change} {tail : List Change}
      (first : Call A P N F s b change mid next) (rest : Execution A P N F mid next tail post final) :
      Execution A P N F s b (change::tail) post final

/-- Actual cancellation and the prior six methods derive prefix invariants from one initial state. -/
theorem Execution.linked {A : Nat → Prop} {P : Nat → Nat → Prop} {N : Nat → Prop} {F : Nat → Nat → Prop}
    {s post : State} {b final : Balances} {changes : List Change}
    (execution : Execution A P N F s b changes post final) (sep : SlotSeparation A)
    (apart : ∀ owner spender,P owner spender → Rep039.Allowance.Separate A owner spender)
    (nonceApart : ∀ owner,N owner → Rep039.Auth.NonceSeparate A owner)
    (flagApart : ∀ owner nonce,F owner nonce → Rep039.Auth.FlagSeparate A owner nonce) :
    Books A s b → total b≤s.loadSlot theoretical.slot → s.loadSlot theoretical.slot<R → Rep039.Auth.TwinWf s →
      Books A post final ∧ total final≤post.loadSlot theoretical.slot ∧ post.loadSlot theoretical.slot<R ∧
        Rep039.Auth.TwinWf post ∧ changes.foldlM (fun acc change=>change.apply acc) (observed s)=some (observed post) ∧
        ∀ key,post.loadSlot key<R ∧ post.loadTransientSlot key<R := by
  induction execution with
  | nil s b =>
    intro book solvent fit wf
    exact ⟨book,solvent,fit,wf,rfl,Rep039.Auth.twinReadBound s wf⟩
  | cons first _ ih =>
    intro book solvent fit wf
    obtain ⟨midBooks,midSolvent,midFit,midWf,one⟩ := first.linked sep apart nonceApart flagApart book solvent fit wf
    obtain ⟨books,solventAfter,fitAfter,wfAfter,run,words⟩ := ih midBooks midSolvent midFit midWf
    refine ⟨books,solventAfter,fitAfter,wfAfter,?_,words⟩
    simpa [List.foldlM,one] using run
theorem Execution.ofPrior {A : Nat → Prop} {P : Nat → Nat → Prop} {N : Nat → Prop} {F : Nat → Nat → Prop}
    {s post : State} {b final : Balances} {changes : List Change}
    (execution : Rep039.PermitHistory.Execution A P N s b changes post final) : Execution A P N F s b changes post final := by
  induction execution with
  | nil s b => exact .nil s b
  | cons first _ ih => exact .cons (.prior first) ih

theorem mintBudget {A : Nat → Prop} {P : Nat → Nat → Prop} {N : Nat → Prop} {F : Nat → Nat → Prop} {s post : State} {b final : Balances} {changes : List Change}
    (execution : Execution A P N F s b changes post final) (sep : SlotSeparation A)
    (apart : ∀ owner spender,P owner spender → Rep039.Allowance.Separate A owner spender)
    (nonceApart : ∀ owner,N owner → Rep039.Auth.NonceSeparate A owner)
    (flagApart : ∀ owner nonce,F owner nonce → Rep039.Auth.FlagSeparate A owner nonce)
    (book : Books A s b) (solvent : total b≤s.loadSlot theoretical.slot) (fit : s.loadSlot theoretical.slot<R)
    (wf : Rep039.Auth.TwinWf s) :
    post.loadSlot theoretical.slot-post.loadSlot circulating.slot=
        (s.loadSlot theoretical.slot-s.loadSlot circulating.slot)-(changes.map Change.minted).sum ∧
      (changes.map Change.minted).sum≤s.loadSlot theoretical.slot-s.loadSlot circulating.slot := by
  obtain ⟨_,_,_,_,run,_⟩ := execution.linked sep apart nonceApart flagApart book solvent fit wf
  have observedSolvent : (observed s).circulating≤(observed s).theoretical := by
    change s.loadSlot circulating.slot≤s.loadSlot theoretical.slot
    rw [book.issued]
    exact solvent
  have start : (observed s).theoretical+0=
      ((observed s).theoretical-(observed s).circulating)+(observed s).circulating := by
    simpa only [Nat.add_zero] using (Nat.sub_add_cancel observedSolvent).symm
  simpa only [observed,Rep039.History.observed,Nat.zero_add] using accountingHistory _ 0 (observed s) (observed post) changes start observedSolvent run
end Rep039.CancellationHistory

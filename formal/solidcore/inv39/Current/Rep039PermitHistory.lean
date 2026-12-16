import Rep039TokenTransient
import Rep039PermitBooks
import Rep039PublicPermitWf
open SolidCore.Solidity SolidCore.Solidity.Source Inv32Division
namespace Rep039.PermitHistory
open Inv39
abbrev observed := Rep039.TokenHistory.observed

inductive Call (A : Nat → Prop) (P : Nat → Nat → Prop) (N : Nat → Prop) (s : State) (b : Balances) : Change → State → Balances → Prop where
  | prior {change : Change} {post : State} {next : Balances}
      (actual : Rep039.TokenHistory.Call A P s b change post next) : Call A P N s b change post next
  | permit (c : Context) (owner spender value deadline vv rr ss : Nat) (post : State) (out : List Source.Value)
      (ownerFit : owner<2^160) (spenderFit : spender<2^160) (valueFit : value<R) (deadlineFit : deadline<R) (byte : vv<256)
      (pair : P owner spender) (nonce : N owner) (noValue : c.value=0)
      (fields : c.storageFields=Inv39.model.core.context.storageFields)
      (events : c.eventDecls=Inv39.model.core.context.eventDecls)
      (actual : TypeCheck.CheckedContract.callTargetWithContext? 50000 Inv39.model (.name "permit") c s
        (Rep039.Auth.permitArgs owner spender value deadline vv rr ss)=some (.returned post out)) : Call A P N s b .unchanged post b

theorem Call.linked {A : Nat → Prop} {P : Nat → Nat → Prop} {N : Nat → Prop} {s post : State} {b next : Balances} {change : Change}
    (step : Call A P N s b change post next) (sep : SlotSeparation A)
    (apart : ∀ owner spender,P owner spender → Rep039.Allowance.Separate A owner spender)
    (nonceApart : ∀ owner,N owner → Rep039.Auth.NonceSeparate A owner)
    (book : Books A s b) (solvent : total b≤s.loadSlot theoretical.slot) (fit : s.loadSlot theoretical.slot<R)
    (wf : Rep039.Auth.TwinWf s) :
    Books A post next ∧ total next≤post.loadSlot theoretical.slot ∧ post.loadSlot theoretical.slot<R ∧
      Rep039.Auth.TwinWf post ∧ change.apply (observed s)=some (observed post) := by
  cases step with
  | prior actual =>
    obtain ⟨books,solventAfter,fitAfter,wfAfter,accounting⟩ := actual.linked sep apart book solvent fit wf.1
    have transient := actual.transient sep apart book solvent fit wf.1
    have tf : StorageMap.WF post.transient := by rw [transient]; exact wf.2
    exact ⟨books,solventAfter,fitAfter,⟨wfAfter,tf⟩,accounting⟩
  | permit c owner spender value deadline vv rr ss post out ow sw vf df byte pair nonce noValue fields events actual =>
    obtain ⟨books,cap,circ⟩ := Rep039.Auth.actualPermitBooks c s post A b owner spender value deadline vv rr ss out ow sw vf df byte wf.1 wf.2 noValue fields events book (nonceApart _ nonce) (apart _ _ pair) actual
    have wfAfter := Rep039.Auth.actualPermitWf c s post owner spender value deadline vv rr ss out ow sw vf df byte wf.1 wf.2 noValue fields events actual
    refine ⟨books,?_,?_,wfAfter,?_⟩
    · rw [cap]; exact solvent
    · rw [cap]; exact fit
    · simp [Change.apply,observed,Rep039.TokenHistory.observed,Rep039.History.observed,cap,circ]

inductive Execution (A : Nat → Prop) (P : Nat → Nat → Prop) (N : Nat → Prop) : State → Balances → List Change → State → Balances → Prop where
  | nil (s : State) (b : Balances) : Execution A P N s b [] s b
  | cons {s mid post : State} {b next final : Balances} {change : Change} {tail : List Change}
      (first : Call A P N s b change mid next) (rest : Execution A P N mid next tail post final) :
      Execution A P N s b (change::tail) post final

/-- Actual permits and the five existing methods derive all prefix readiness from one initial state. -/
theorem Execution.linked {A : Nat → Prop} {P : Nat → Nat → Prop} {N : Nat → Prop} {s post : State} {b final : Balances} {changes : List Change}
    (execution : Execution A P N s b changes post final) (sep : SlotSeparation A)
    (apart : ∀ owner spender,P owner spender → Rep039.Allowance.Separate A owner spender)
    (nonceApart : ∀ owner,N owner → Rep039.Auth.NonceSeparate A owner) :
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
    obtain ⟨midBooks,midSolvent,midFit,midWf,one⟩ := first.linked sep apart nonceApart book solvent fit wf
    obtain ⟨books,solventAfter,fitAfter,wfAfter,run,words⟩ := ih midBooks midSolvent midFit midWf
    refine ⟨books,solventAfter,fitAfter,wfAfter,?_,words⟩
    simpa [List.foldlM,one] using run
theorem mintBudget {A : Nat → Prop} {P : Nat → Nat → Prop} {N : Nat → Prop} {s post : State} {b final : Balances} {changes : List Change}
    (execution : Execution A P N s b changes post final) (sep : SlotSeparation A)
    (apart : ∀ owner spender,P owner spender → Rep039.Allowance.Separate A owner spender)
    (nonceApart : ∀ owner,N owner → Rep039.Auth.NonceSeparate A owner)
    (book : Books A s b) (solvent : total b≤s.loadSlot theoretical.slot) (fit : s.loadSlot theoretical.slot<R)
    (wf : Rep039.Auth.TwinWf s) :
    post.loadSlot theoretical.slot-post.loadSlot circulating.slot=
        (s.loadSlot theoretical.slot-s.loadSlot circulating.slot)-(changes.map Change.minted).sum ∧
      (changes.map Change.minted).sum≤s.loadSlot theoretical.slot-s.loadSlot circulating.slot := by
  obtain ⟨_,_,_,_,run,_⟩ := execution.linked sep apart nonceApart book solvent fit wf
  have observedSolvent : (observed s).circulating≤(observed s).theoretical := by
    change s.loadSlot circulating.slot≤s.loadSlot theoretical.slot
    rw [book.issued]
    exact solvent
  have start : (observed s).theoretical+0=
      ((observed s).theoretical-(observed s).circulating)+(observed s).circulating := by
    simpa only [Nat.add_zero] using (Nat.sub_add_cancel observedSolvent).symm
  simpa only [observed,Rep039.History.observed,Nat.zero_add] using accountingHistory _ 0 (observed s) (observed post) changes start observedSolvent run
end Rep039.PermitHistory

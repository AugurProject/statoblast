import Rep039TokenHistory
import Rep039RecordTransferHistory
import Rep039RecordAllowanceHistory
open SolidCore.Solidity SolidCore.Solidity.Source Inv32Division
namespace Rep039.TokenHistory
open Inv39

inductive Input where
  | prior (input : Rep039.TransferHistory.Input)
  | allowance (input : Rep039.AllowanceHistory.Input)

structure Recorded (A : Nat → Prop) (P : Nat → Nat → Prop) (s : State) (b : Balances) where
  change : Change
  state : State
  balances : Balances
  actual : Call A P s b change state balances

def record (A : Nat → Prop) (P : Nat → Nat → Prop) [DecidablePred A] [DecidableRel P]
    (s : State) (b : Balances) : Input → Option (Recorded A P s b)
  | .prior input => do
    let run ← Rep039.TransferHistory.record A s b input
    return ⟨run.change,run.state,run.balances,.prior run.actual⟩
  | .allowance input => do
    let run ← Rep039.AllowanceHistory.record A P s b input
    return ⟨.unchanged,run.state,run.balances,.allowance run.actual⟩

structure Trace (A : Nat → Prop) (P : Nat → Nat → Prop) (s : State) (b : Balances) where
  changes : List Change
  state : State
  balances : Balances
  execution : Execution A P s b changes state balances

def trace (A : Nat → Prop) (P : Nat → Nat → Prop) [DecidablePred A] [DecidableRel P]
    (s : State) (b : Balances) : List Input → Option (Trace A P s b)
  | [] => some ⟨[],s,b,.nil s b⟩
  | input::inputs => do
    let first ← record A P s b input
    let rest ← trace A P first.state first.balances inputs
    return ⟨first.change::rest.changes,rest.state,rest.balances,.cons first.actual rest.execution⟩

theorem Trace.ledger {A : Nat → Prop} {P : Nat → Nat → Prop} {s : State} {b : Balances} (run : Trace A P s b)
    (sep : SlotSeparation A) (apart : ∀ owner spender,P owner spender → Rep039.Allowance.Separate A owner spender)
    (book : Books A s b) (solvent : total b≤s.loadSlot theoretical.slot) (fit : s.loadSlot theoretical.slot<R)
    (wf : StorageMap.WF s.storage) :
    Books A run.state run.balances ∧ total run.balances≤run.state.loadSlot theoretical.slot ∧ run.state.loadSlot theoretical.slot<R ∧
      StorageMap.WF run.state.storage ∧ ∀ key,run.state.loadSlot key<R := by
  obtain ⟨books,solventAfter,fitAfter,wfAfter,_,words⟩ := run.execution.linked sep apart book solvent fit wf
  exact ⟨books,solventAfter,fitAfter,wfAfter,words⟩

theorem Trace.budget {A : Nat → Prop} {P : Nat → Nat → Prop} {s : State} {b : Balances} (run : Trace A P s b)
    (sep : SlotSeparation A) (apart : ∀ owner spender,P owner spender → Rep039.Allowance.Separate A owner spender)
    (book : Books A s b) (solvent : total b≤s.loadSlot theoretical.slot) (fit : s.loadSlot theoretical.slot<R)
    (wf : StorageMap.WF s.storage) :
    run.state.loadSlot theoretical.slot-run.state.loadSlot circulating.slot=
        (s.loadSlot theoretical.slot-s.loadSlot circulating.slot)-(run.changes.map Change.minted).sum ∧
      (run.changes.map Change.minted).sum≤s.loadSlot theoretical.slot-s.loadSlot circulating.slot :=
  mintBudget run.execution sep apart book solvent fit wf
end Rep039.TokenHistory

import Rep039SignedHistory
import Rep039RecordCancellationHistory
open SolidCore.Solidity SolidCore.Solidity.Source Inv32Division
namespace Rep039.SignedHistory
open Inv39

inductive Input where
  | prior (input : Rep039.CancellationHistory.Input)
  | payment (receive_ : Bool) (p : Rep039.Auth.Payment) (sender self chain time sent : Nat)

structure Recorded (A : Nat → Prop) (P : Nat → Nat → Prop) (N : Nat → Prop) (F : Nat → Nat → Prop) (s : State) (b : Balances) where
  change : Change
  state : State
  balances : Balances
  actual : Call A P N F s b change state balances

def record (A : Nat → Prop) (P : Nat → Nat → Prop) (N : Nat → Prop) (F : Nat → Nat → Prop)
    [DecidablePred A] [DecidableRel P] [DecidablePred N] [DecidableRel F]
    (s : State) (b : Balances) : Input → Option (Recorded A P N F s b)
  | .prior input => do
    let run ← Rep039.CancellationHistory.record A P N F s b input
    return ⟨run.change,run.state,run.balances,.prior run.actual⟩
  | .payment receive_ p sender self chain time sent =>
    let target := CallTarget.name (Rep039.Auth.publicName receive_)
    let c := Rep039.PermitHistory.permitContext sender self chain time sent
    let args := Rep039.Auth.signedArgs p
    match actual : TypeCheck.CheckedContract.callTargetWithContext? 50000 model target c s args with
    | some (.reverted post err) =>
      some ⟨.unchanged,post,b,.prior (.prior (.prior (.prior (.prior (.reverted 50000 target c args post err actual)))))⟩
    | some (.returned post out) =>
      if widths : p.from_<2^160 ∧ p.to_<2^160 ∧ p.value<R ∧ p.validAfter<R ∧ p.validBefore<R ∧ p.nonce<R ∧ p.v<256 ∧ p.r<R ∧ p.s<R then
        have w : Rep039.Auth.Widths p := ⟨widths.1,widths.2.1,widths.2.2.1,widths.2.2.2.1,widths.2.2.2.2.1,widths.2.2.2.2.2.1,widths.2.2.2.2.2.2.1,widths.2.2.2.2.2.2.2.1,widths.2.2.2.2.2.2.2.2⟩
        if S : A p.from_ then
          if D : A p.to_ then
            if flag : F p.from_ p.nonce then
              if noValue : sent=0 then
                some ⟨.unchanged,post,move p.from_ p.to_ p.value b,.payment receive_ c p post out w S D flag noValue rfl rfl actual⟩
              else none
            else none
          else none
        else none
      else none
    | none => none

structure Trace (A : Nat → Prop) (P : Nat → Nat → Prop) (N : Nat → Prop) (F : Nat → Nat → Prop) (s : State) (b : Balances) where
  changes : List Change
  state : State
  balances : Balances
  execution : Execution A P N F s b changes state balances

def trace (A : Nat → Prop) (P : Nat → Nat → Prop) (N : Nat → Prop) (F : Nat → Nat → Prop)
    [DecidablePred A] [DecidableRel P] [DecidablePred N] [DecidableRel F]
    (s : State) (b : Balances) : List Input → Option (Trace A P N F s b)
  | [] => some ⟨[],s,b,.nil s b⟩
  | input::inputs => do
    let first ← record A P N F s b input
    let rest ← trace A P N F first.state first.balances inputs
    return ⟨first.change::rest.changes,rest.state,rest.balances,.cons first.actual rest.execution⟩
end Rep039.SignedHistory

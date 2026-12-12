import Rep039CancellationHistory
import Rep039RecordPermitHistory
open SolidCore.Solidity SolidCore.Solidity.Source Inv32Division
namespace Rep039.CancellationHistory
open Inv39

inductive Input where
  | prior (input : Rep039.PermitHistory.Input)
  | cancel (owner nonce vv rr ss sender self chain time sent : Nat)

structure Recorded (A : Nat → Prop) (P : Nat → Nat → Prop) (N : Nat → Prop) (F : Nat → Nat → Prop) (s : State) (b : Balances) where
  change : Change
  state : State
  balances : Balances
  actual : Call A P N F s b change state balances

def record (A : Nat → Prop) (P : Nat → Nat → Prop) (N : Nat → Prop) (F : Nat → Nat → Prop)
    [DecidablePred A] [DecidableRel P] [DecidablePred N] [DecidableRel F]
    (s : State) (b : Balances) : Input → Option (Recorded A P N F s b)
  | .prior input => do
    let run ← Rep039.PermitHistory.record A P N s b input
    return ⟨run.change,run.state,run.balances,.prior run.actual⟩
  | .cancel owner nonce vv rr ss sender self chain time sent =>
    let target := CallTarget.name "cancelAuthorization"
    let c := Rep039.PermitHistory.permitContext sender self chain time sent
    let args := Rep039.Auth.cancelArgs owner nonce vv rr ss
    match actual : TypeCheck.CheckedContract.callTargetWithContext? 50000 model target c s args with
    | some (.reverted post err) =>
      some ⟨.unchanged,post,b,.prior (.prior (.prior (.prior (.reverted 50000 target c args post err actual))))⟩
    | some (.returned post out) =>
      if ow : owner<2^160 then
        if nf : nonce<R then
          if byte : vv<256 then
            if flag : F owner nonce then
              if noValue : sent=0 then
                some ⟨.unchanged,post,b,.cancel c owner nonce vv rr ss post out ow nf byte flag noValue actual⟩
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
end Rep039.CancellationHistory

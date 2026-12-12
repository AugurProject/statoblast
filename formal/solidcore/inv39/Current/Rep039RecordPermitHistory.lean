import Rep039PermitHistory
import Rep039RecordTokenHistory
open SolidCore.Solidity SolidCore.Solidity.Source Inv32Division
namespace Rep039.PermitHistory
open Inv39

inductive Input where
  | prior (input : Rep039.TokenHistory.Input)
  | permit (owner spender value deadline vv rr ss sender self chain time sent : Nat)

structure Recorded (A : Nat → Prop) (P : Nat → Nat → Prop) (N : Nat → Prop) (s : State) (b : Balances) where
  change : Change
  state : State
  balances : Balances
  actual : Call A P N s b change state balances

def permitContext (sender self chain time sent : Nat) : Context :=
  {Inv39.model.core.context with sender:=sender,self:=self,value:=sent,blockEnv:={Inv39.model.core.context.blockEnv with chainid:=chain,timestamp:=time}}

def record (A : Nat → Prop) (P : Nat → Nat → Prop) (N : Nat → Prop)
    [DecidablePred A] [DecidableRel P] [DecidablePred N]
    (s : State) (b : Balances) : Input → Option (Recorded A P N s b)
  | .prior input => do
    let run ← Rep039.TokenHistory.record A P s b input
    return ⟨run.change,run.state,run.balances,.prior run.actual⟩
  | .permit owner spender value deadline vv rr ss sender self chain time sent =>
    let target := CallTarget.name "permit"
    let c := permitContext sender self chain time sent
    let args := Rep039.Auth.permitArgs owner spender value deadline vv rr ss
    match actual : TypeCheck.CheckedContract.callTargetWithContext? 50000 Inv39.model target c s args with
    | some (.reverted post err) =>
      some ⟨.unchanged,post,b,.prior (.prior (.prior (.reverted 50000 target c args post err actual)))⟩
    | some (.returned post out) =>
      if ow : owner<2^160 then
        if sw : spender<2^160 then
          if vf : value<R then
            if df : deadline<R then
              if byte : vv<256 then
                if pair : P owner spender then
                  if nonce : N owner then
                    if noValue : sent=0 then
                      some ⟨.unchanged,post,b,.permit c owner spender value deadline vv rr ss post out ow sw vf df byte pair nonce noValue rfl rfl actual⟩
                    else none
                  else none
                else none
              else none
            else none
          else none
        else none
      else none
    | none => none

structure Trace (A : Nat → Prop) (P : Nat → Nat → Prop) (N : Nat → Prop) (s : State) (b : Balances) where
  changes : List Change
  state : State
  balances : Balances
  execution : Execution A P N s b changes state balances

def trace (A : Nat → Prop) (P : Nat → Nat → Prop) (N : Nat → Prop)
    [DecidablePred A] [DecidableRel P] [DecidablePred N]
    (s : State) (b : Balances) : List Input → Option (Trace A P N s b)
  | [] => some ⟨[],s,b,.nil s b⟩
  | input::inputs => do
    let first ← record A P N s b input
    let rest ← trace A P N first.state first.balances inputs
    return ⟨first.change::rest.changes,rest.state,rest.balances,.cons first.actual rest.execution⟩
end Rep039.PermitHistory

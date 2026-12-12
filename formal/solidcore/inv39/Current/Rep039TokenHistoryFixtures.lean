import Rep039RecordTokenHistory
open SolidCore.Solidity.Source Inv32Division
namespace Rep039.TokenHistory
open Inv39
private def accounts (a : Nat) := a=1 ∨ a=2
private instance : DecidablePred accounts := fun a=>inferInstanceAs (Decidable (a=1 ∨ a=2))
private def pairs (owner spender : Nat) := owner=1 ∧ spender=3
private instance : DecidableRel pairs := fun owner spender=>inferInstanceAs (Decidable (owner=1 ∧ spender=3))
private def initial (cap supply holder : Nat) :=
  ((((State.empty.storeSlot theoretical.slot cap).storeSlot circulating.slot supply).storeSlot (balanceSlot 1) holder).storeSlot 42 123).storeImmutable "zoltar" (.word 9)
private def mint (account amount : Nat) : Input := .prior (.prior ⟨.mint,account,amount,9,100,0⟩)
private def burn (account amount : Nat) : Input := .prior (.prior ⟨.burn,account,amount,9,100,0⟩)
private def transfer (src dst amount : Nat) : Input := .prior (.transfer src dst amount 100 0)
private def approve (amount : Nat) : Input := .allowance (.approve 1 3 amount 100 0)
private def delegate (amount : Nat) : Input := .allowance (.delegate 1 2 3 amount 100 0)
private def burned : Change → Nat | .burn amount=>amount | _=>0
private def observe (cap supply holder : Nat) (inputs : List Input) : Option (List Nat) := do
  let run ← trace accounts pairs (initial cap supply holder) [(1,holder)] inputs
  return [run.state.loadSlot theoretical.slot,run.state.loadSlot circulating.slot,
    run.state.loadSlot (balanceSlot 1),run.state.loadSlot (balanceSlot 2),run.state.loadSlot (Rep039.Allowance.slot 1 3),
    run.state.loadSlot 42,run.state.events.length,balance 1 run.balances,balance 2 run.balances,
    (run.changes.map Change.minted).sum,(run.changes.map burned).sum,run.changes.length]

set_option maxHeartbeats 0 in
/-- Five-method actual histories preserve cap consumption, charged-prefix rollback and maximum-word boundaries. -/
theorem fixtures :
    [observe 200 100 100 [approve 50,delegate 20,mint 2 30,transfer 2 1 10,burn 1 20,delegate 10],
      observe 200 100 100 [approve (R-1),mint 2 100,transfer 2 1 100,burn 1 50,mint 2 1,delegate 20],
      observe 200 100 100 [approve 150,delegate 101,burn 1 100,mint 2 100,delegate 1,transfer 2 1 40,delegate 30],
      observe 200 100 100 [approve 0,.prior (.transfer 1 2 1 100 1),.prior (.prior ⟨.mint,2,1,1,100,0⟩),delegate 1,burn 0 0,mint 0 0,transfer 1 2 0],
      observe (R-1) (R-1) (R-1) [approve (R-1),delegate (R-1),burn 2 (R-1),mint 1 0,transfer 1 2 0]]=
    [some [180,110,60,50,20,123,7,60,50,30,20,6],some [150,150,130,20,R-1,123,6,130,20,100,50,6],
      some [100,100,10,90,120,123,6,10,90,100,100,7],some [200,100,100,0,0,123,2,100,0,0,0,7],
      some [0,0,0,0,R-1,123,6,0,0,0,R-1,5]] := by native_decide
end Rep039.TokenHistory

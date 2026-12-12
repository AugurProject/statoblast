import Rep039RecordPermitHistory
open SolidCore.Solidity.Source Inv32Division
namespace Rep039.PermitHistory
open Inv39
private def signer : Nat := 721457446580647751014191829380889690493307935711
private def accounts (a : Nat) := a=signer ∨ a=2
private instance : DecidablePred accounts := fun a=>inferInstanceAs (Decidable (a=signer ∨ a=2))
private def pairs (owner spender : Nat) := owner=signer ∧ spender=3
private instance : DecidableRel pairs := fun owner spender=>inferInstanceAs (Decidable (owner=signer ∧ spender=3))
private def nonces (owner : Nat) := owner=signer
private instance : DecidablePred nonces := fun owner=>inferInstanceAs (Decidable (owner=signer))
private def initial :=
  let base := ((((State.empty.storeSlot theoretical.slot 200).storeSlot circulating.slot 100).storeSlot (balanceSlot signer) 100).storeSlot 42 123).storeImmutable "zoltar" (.word 9)
  (base.storeStorageBytesAt 3 [82,101,112,117,116,97,116,105,111,110]).storeTransientSlot 42 777
private def mint (account amount : Nat) : Input := .prior (.prior (.prior ⟨.mint,account,amount,9,4,0⟩))
private def burn (account amount : Nat) : Input := .prior (.prior (.prior ⟨.burn,account,amount,9,4,0⟩))
private def transfer (src dst amount : Nat) : Input := .prior (.prior (.transfer src dst amount 4 0))
private def approve (amount : Nat) : Input := .prior (.allowance (.approve signer 3 amount 4 0))
private def delegate (amount : Nat) : Input := .prior (.allowance (.delegate signer 2 3 amount 4 0))
private def seven (time : Nat) : Input := .permit signer 3 7 100 27 1973075900756245213599879321165199939967402936954493026355962588936054201338 18439708582312637313527233415379758288040587529260722513559109220485237601745 2 4 1 time 0
private def zero (time : Nat) : Input := .permit signer 3 0 100 28 89851863827697432271768749421357920156846347958624202520235747037150104525319 41763519200136068334726113915687605664081507484711495621449959102798552098918 2 4 1 time 0
private def maximum (time : Nat) : Input := .permit signer 3 (R-1) 100 27 74460589666877825102317575402407971243629884120281861202275232519224423684724 32771981650174818582752216345677658860804272974017045503421303097397375818314 2 4 1 time 0
private def nine (time : Nat) : Input := .permit signer 3 9 100 28 47678697648011322679968901522201483805063890552578938344189531053331749790506 1435174459685768676807448296148749365507068117830943013988097043148472263500 2 4 1 time 0
private def observe (inputs : List Input) : Option (List Nat) := do
  let run ← trace accounts pairs nonces initial [(signer,100)] inputs
  return [run.state.loadSlot theoretical.slot,run.state.loadSlot circulating.slot,
    run.state.loadSlot (balanceSlot signer),run.state.loadSlot (balanceSlot 2),run.state.loadSlot (Rep039.Allowance.slot signer 3),
    run.state.loadSlot (Inv39.Auth.nonceSlot signer),run.state.loadTransientSlot 42,run.state.events.length,
    balance signer run.balances,balance 2 run.balances,(run.changes.map Change.minted).sum,run.changes.length]

set_option maxHeartbeats 0 in
/-- Actual permits interleave with all five methods, preserving transient sentinels and failed-call prefixes. -/
theorem fixtures :
    [observe [seven 100,delegate 3,mint 2 10,transfer 2 signer 4,burn signer 5,nine 100,delegate 2,seven 100],
      observe [seven 101,seven 100,delegate 101,approve 12,delegate 10],
      observe [seven 100,seven 100,zero 100,delegate 1],
      observe [maximum 100,delegate 20,burn signer 10,mint 2 100,delegate 1]]=
    [some [195,105,94,11,7,2,777,8,94,11,10,8],
      some [200,100,90,10,2,1,777,3,90,10,0,5],
      some [200,100,99,1,6,1,777,2,99,1,0,4],
      some [190,190,69,121,R-1,1,777,6,69,121,100,5]] := by native_decide
end Rep039.PermitHistory

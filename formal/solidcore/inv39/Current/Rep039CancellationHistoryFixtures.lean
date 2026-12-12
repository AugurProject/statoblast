import Rep039RecordCancellationHistory
open SolidCore.Solidity.Source Inv32Division
namespace Rep039.CancellationHistory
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
private def mint (account amount : Nat) : Input := .prior (.prior (.prior (.prior ⟨.mint,account,amount,9,4,0⟩)))
private def burn (account amount : Nat) : Input := .prior (.prior (.prior (.prior ⟨.burn,account,amount,9,4,0⟩)))
private def transfer (src dst amount : Nat) : Input := .prior (.prior (.prior (.transfer src dst amount 4 0)))
private def approve (amount : Nat) : Input := .prior (.prior (.allowance (.approve signer 3 amount 4 0)))
private def delegate (amount : Nat) : Input := .prior (.prior (.allowance (.delegate signer 2 3 amount 4 0)))
private def seven (time : Nat) : Input := .prior (.permit signer 3 7 100 27 1973075900756245213599879321165199939967402936954493026355962588936054201338 18439708582312637313527233415379758288040587529260722513559109220485237601745 2 4 1 time 0)
private def nine (time : Nat) : Input := .prior (.permit signer 3 9 100 28 47678697648011322679968901522201483805063890552578938344189531053331749790506 1435174459685768676807448296148749365507068117830943013988097043148472263500 2 4 1 time 0)
private def flags (owner nonce : Nat) := owner=signer ∧ (nonce=123 ∨ nonce=R-1)
private instance : DecidableRel flags := fun owner nonce=>inferInstanceAs (Decidable (owner=signer ∧ (nonce=123 ∨ nonce=R-1)))
private def cancelOrdinary : Input := .cancel signer 123 27 2223422526329625776952104772034686097279556717370391755982189565545469934542 12158744560163448431066056473363762742042370478519810736990602388329924412608 2 4 1 100 0
private def cancelMaximum : Input := .cancel signer (R-1) 28 98404519663163610123923184124016751586973428375903656731374116867473395448678 39341061685163504422065029329005289840097696768488620879278866849959623752794 2 4 1 100 0
private def observe (inputs : List Input) : Option (List Nat) := do
  let run ← trace accounts pairs nonces flags initial [(signer,100)] inputs
  return [run.state.loadSlot theoretical.slot,run.state.loadSlot circulating.slot,
    run.state.loadSlot (balanceSlot signer),run.state.loadSlot (balanceSlot 2),run.state.loadSlot (Rep039.Allowance.slot signer 3),
    run.state.loadSlot (Inv39.Auth.nonceSlot signer),run.state.loadSlot (Inv39.Auth.flagSlot signer 123),
    run.state.loadSlot (Inv39.Auth.flagSlot signer (R-1)),run.state.loadTransientSlot 42,run.state.events.length,
    balance signer run.balances,balance 2 run.balances,(run.changes.map Change.minted).sum,run.changes.length]

set_option maxHeartbeats 0 in
/-- Actual cancellation interleaves with all six earlier methods and retains rejected signature prefixes. -/
theorem fixtures :
    [observe [cancelOrdinary,seven 100,delegate 3,mint 2 10,transfer 2 signer 4,burn signer 5,nine 100,delegate 2,cancelOrdinary],
      observe [seven 100,cancelOrdinary,seven 100,delegate 1,cancelMaximum,approve 2,delegate 1]]=
    [some [195,105,94,11,7,2,1,0,777,9,94,11,10,9],
      some [200,100,98,2,1,1,1,1,777,6,98,2,0,7]] := by native_decide
end Rep039.CancellationHistory

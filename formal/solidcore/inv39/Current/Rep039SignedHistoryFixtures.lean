import Rep039RecordSignedHistory
open SolidCore.Solidity.Source Inv32Division
namespace Rep039.SignedHistory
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
private def mint (account amount : Nat) : Input := .prior (.prior (.prior (.prior (.prior ⟨.mint,account,amount,9,4,0⟩))))
private def burn (account amount : Nat) : Input := .prior (.prior (.prior (.prior (.prior ⟨.burn,account,amount,9,4,0⟩))))
private def transfer (src dst amount : Nat) : Input := .prior (.prior (.prior (.prior (.transfer src dst amount 4 0))))
private def approve (amount : Nat) : Input := .prior (.prior (.prior (.allowance (.approve signer 3 amount 4 0))))
private def delegate (amount : Nat) : Input := .prior (.prior (.prior (.allowance (.delegate signer 2 3 amount 4 0))))
private def seven (time : Nat) : Input := .prior (.prior (.permit signer 3 7 100 27 1973075900756245213599879321165199939967402936954493026355962588936054201338 18439708582312637313527233415379758288040587529260722513559109220485237601745 2 4 1 time 0))
private def nine (time : Nat) : Input := .prior (.prior (.permit signer 3 9 100 28 47678697648011322679968901522201483805063890552578938344189531053331749790506 1435174459685768676807448296148749365507068117830943013988097043148472263500 2 4 1 time 0))
private def flags (owner nonce : Nat) := owner=signer ∧ (nonce=123 ∨ nonce=124 ∨ nonce=125 ∨ nonce=126 ∨ nonce=127 ∨ nonce=128 ∨ nonce=129 ∨ nonce=R-1)
private instance : DecidableRel flags := fun owner nonce=>inferInstanceAs (Decidable (owner=signer ∧ (nonce=123 ∨ nonce=124 ∨ nonce=125 ∨ nonce=126 ∨ nonce=127 ∨ nonce=128 ∨ nonce=129 ∨ nonce=R-1)))
private def cancelOrdinary : Input := .prior (.cancel signer 123 27 2223422526329625776952104772034686097279556717370391755982189565545469934542 12158744560163448431066056473363762742042370478519810736990602388329924412608 2 4 1 100 0)
private def cancelMaximum : Input := .prior (.cancel signer (R-1) 28 98404519663163610123923184124016751586973428375903656731374116867473395448678 39341061685163504422065029329005289840097696768488620879278866849959623752794 2 4 1 100 0)
private def transferPayment : Rep039.Auth.Payment := ⟨signer,2,7,99,101,123,28,88949016547322130259654751253002044120467123596158982557933378977520950924269,22221592531638419196808282730087967603034987333769318038606931593658295515011⟩
private def receivePayment : Rep039.Auth.Payment := ⟨signer,2,7,99,101,125,27,44585687988673854047441906631840786784911523918072901169521607722819007943819,45145162822594133368649197462022096103684831549799512879405265757735819685482⟩
private def lowPayment : Rep039.Auth.Payment := ⟨signer,2,101,99,101,124,27,98788500589805507094558444570376465712412507142801222769238461953588250790374,3923171532606940789637923626671134292684021861364307102423120314188674455889⟩
private def zeroToPayment : Rep039.Auth.Payment := ⟨signer,0,7,99,101,126,27,62599550493488409707602734917550483666723419484951895400477393609199060142738,691583474000476672528304809935723392931978472681971156809131172220315724743⟩
private def selfPayment : Rep039.Auth.Payment := ⟨signer,signer,7,99,101,127,28,111883861166256245557900291328075265397038693722433546635003527497812716544728,26827703501151480281935856024010089403929169198348100867065096901815503120132⟩
private def maximumPayment : Rep039.Auth.Payment := ⟨signer,2,(R-1),99,101,128,27,34113899662267475220424819679147454447322520311918801053343485447884315625580,45610376324162021266860294036617592219233434024877795422320073568968649708686⟩
private def zeroPayment : Rep039.Auth.Payment := ⟨signer,2,0,99,101,129,27,57811640243897330625348260664887663780142703221075542571212822406584502783965,34776152200832202323488981336658884030759640733773428623335671628916777047179⟩
private def tx : Input := .payment false transferPayment 3 4 1 100 0
private def rx (sender := 2) (time := 100) : Input := .payment true receivePayment sender 4 1 time 0
private def low : Input := .payment false lowPayment 3 4 1 100 0
private def zeroTo : Input := .payment false zeroToPayment 3 4 1 100 0
private def self : Input := .payment false selfPayment 3 4 1 100 0
private def maximum : Input := .payment false maximumPayment 3 4 1 100 0
private def zero : Input := .payment false zeroPayment 3 4 1 100 0
private def observe (inputs : List Input) : Option (List Nat) := do
  let run ← trace accounts pairs nonces flags initial [(signer,100)] inputs
  return [run.state.loadSlot theoretical.slot,run.state.loadSlot circulating.slot,
    run.state.loadSlot (balanceSlot signer),run.state.loadSlot (balanceSlot 2),run.state.loadSlot (Rep039.Allowance.slot signer 3),
    run.state.loadSlot (Inv39.Auth.nonceSlot signer),run.state.loadSlot (Inv39.Auth.flagSlot signer 123),
    run.state.loadSlot (Inv39.Auth.flagSlot signer 124),run.state.loadSlot (Inv39.Auth.flagSlot signer 125),
    run.state.loadSlot (Inv39.Auth.flagSlot signer 126),run.state.loadSlot (Inv39.Auth.flagSlot signer 127),
    run.state.loadSlot (Inv39.Auth.flagSlot signer 128),run.state.loadSlot (Inv39.Auth.flagSlot signer 129),
    run.state.loadSlot (Inv39.Auth.flagSlot signer (R-1)),run.state.loadTransientSlot 42,run.state.events.length,
    balance signer run.balances,balance 2 run.balances,(run.changes.map Change.minted).sum,run.changes.length]

set_option maxHeartbeats 0 in
/-- Actual nine-method traces retain prefix rollback, shared authorization flags and the original mint budget. -/
theorem fixtures :
    [observe [seven 100,delegate 3,low,tx,cancelOrdinary,rx,mint 2 10,transfer 2 signer 4,burn signer 5,nine 100,cancelMaximum,approve 8,delegate 2],
      observe [cancelOrdinary,tx,rx 3,rx 2 101,rx,rx,seven 100,zero,self,zeroTo,delegate 8],
      observe [approve (R-1),mint 2 100,maximum,burn signer 50,delegate 20,rx,tx,mint 2 1,cancelMaximum,tx]]=
    [some [195,105,80,25,6,2,1,0,1,0,0,0,0,1,777,14,80,25,10,13],
      some [200,100,93,7,7,1,1,0,1,0,1,0,1,0,777,8,93,7,0,11],
      some [150,150,16,134,R-1,0,1,0,1,0,0,0,0,1,777,10,16,134,100,10]] := by native_decide
end Rep039.SignedHistory

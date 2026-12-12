import Rep039PublicPermitWf
import Rep039PermitSelector
open SolidCore.Solidity SolidCore.Solidity.Source Inv32Division
namespace Rep039.PermitWfFixtures
open Inv39 Inv39.Auth Rep039.Auth
private def signer : Nat := 721457446580647751014191829380889690493307935711
private def context := {model.core.context with sender:=2,self:=4,blockEnv:={model.core.context.blockEnv with chainid:=1,timestamp:=100}}
private def seed (a b : Nat) :=
  let base := (((State.empty.storeSlot theoretical.slot 200).storeSlot circulating.slot 100).storeSlot (balanceSlot signer) 100).storeSlot 42 123
  ((base.storeStorageBytesAt 3 [82,101,112,117,116,97,116,105,111,110]).storeTransientSlot 42 a).storeTransientSlot 7 b
private def snapshot (tag : Nat) (s : State) :=
  [tag,s.loadSlot theoretical.slot,s.loadSlot circulating.slot,s.loadSlot (balanceSlot signer),s.loadSlot (nonceSlot signer),
    s.loadSlot (Rep039.Allowance.slot signer 3),s.loadSlot 42,s.loadTransientSlot 42,s.loadTransientSlot 7,s.events.length]
private def signature : Nat × Nat × Nat := ⟨27,1973075900756245213599879321165199939967402936954493026355962588936054201338,18439708582312637313527233415379758288040587529260722513559109220485237601745⟩
private def invoke (s : State) (vv : Nat) :=
  model.callTargetWithContextTree 50000 (.selector Rep039.PermitSelector.selector) context s
    (permitArgs signer 3 7 100 vv signature.2.1 signature.2.2)
private def observe (s : State) (vv : Nat) : Option (List Nat) := do
  let tree ← invoke s vv
  match SolI.runWith [] tree with
  | .ok (.returned post []) => some (snapshot 0 post)
  | .ok (.reverted post (.error "Authorization signature has invalid v")) => some (snapshot 1 post)
  | .ok (.reverted post (.error "ERC2612 invalid signer")) => some (snapshot 2 post)
  | _ => none
private def replay : Option (List Nat) := do
  let tree ← invoke (seed 77 (R-1)) signature.1
  let .ok (.returned post []) := SolI.runWith [] tree | none
  observe post signature.1

set_option maxHeartbeats 0 in
/-- Actual precompile/approval execution and full-call failures retain canonical transient sentinels. -/
theorem fixtures :
    [observe (seed 0 0) signature.1,observe (seed 77 (R-1)) signature.1,
      observe (seed (R-1) (R-1)) signature.1,observe (seed 77 (R-1)) 0,replay]=
    [some [0,200,100,100,1,7,123,0,0,1],some [0,200,100,100,1,7,123,77,R-1,1],
      some [0,200,100,100,1,7,123,R-1,R-1,1],some [1,200,100,100,0,0,123,77,R-1,0],
      some [2,200,100,100,1,7,123,77,R-1,1]] := by native_decide
end Rep039.PermitWfFixtures

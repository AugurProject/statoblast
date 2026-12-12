import Rep039PermitSelector
open SolidCore.Solidity SolidCore.Solidity.Source Inv32Division
namespace Rep039.PermitSelector
open Inv39 Inv39.Auth Rep039.Auth
private def signer : Nat := 721457446580647751014191829380889690493307935711
private def snapshot (tag : Nat) (s : State) : List Nat :=
  [tag,s.loadSlot theoretical.slot,s.loadSlot circulating.slot,s.loadSlot (balanceSlot signer),
    s.loadSlot (nonceSlot signer),s.loadSlot (Rep039.Allowance.slot signer 3),s.loadSlot 42,s.events.length]
private def context (time sent : Nat) :=
  {model.core.context with sender:=2,self:=4,value:=sent,blockEnv:={model.core.context.blockEnv with chainid:=1,timestamp:=time}}
private def observe (tree : Option (SolI CallResult)) : Option (List Nat) := do
  let tree ← tree
  match SolI.runWith [] tree with
  | .ok (.returned s []) => some (snapshot 0 s)
  | .ok (.reverted s (.error "ERC2612 permit expired")) => some (snapshot 1 s)
  | .ok (.reverted s (.error "ERC2612 invalid signer")) => some (snapshot 2 s)
  | .ok (.reverted s (.error "Authorization signature has invalid s")) => some (snapshot 3 s)
  | .ok (.reverted s (.error "Authorization signature has invalid v")) => some (snapshot 4 s)
  | .ok (.reverted s (.panic 17)) => some (snapshot 5 s)
  | .ok (.reverted s .empty) => some (snapshot 6 s)
  | _ => none
private def seed :=
  let base := (((State.empty.storeSlot theoretical.slot 200).storeSlot circulating.slot 100).storeSlot (balanceSlot signer) 100).storeSlot 42 123
  base.storeStorageBytesAt 3 [82,101,112,117,116,97,116,105,111,110]
private def invoke (s : State) (owner value vv rr ss time sent : Nat) :=
  model.callTargetWithContextTree 50000 (.selector selector) (context time sent) s (permitArgs owner 3 value 100 vv rr ss)
private def seven : Nat × Nat × Nat := ⟨27,1973075900756245213599879321165199939967402936954493026355962588936054201338,18439708582312637313527233415379758288040587529260722513559109220485237601745⟩
private def zero : Nat × Nat × Nat := ⟨28,89851863827697432271768749421357920156846347958624202520235747037150104525319,41763519200136068334726113915687605664081507484711495621449959102798552098918⟩
private def maximum : Nat × Nat × Nat := ⟨27,74460589666877825102317575402407971243629884120281861202275232519224423684724,32771981650174818582752216345677658860804272974017045503421303097397375818314⟩
private def callSigned (s : State) (value : Nat) (signature : Nat × Nat × Nat) (time := 100) (sent := 0) :=
  invoke s signer value signature.1 signature.2.1 signature.2.2 time sent
private def replay : Option (List Nat) := do
  let tree ← callSigned seed 7 seven
  let .ok (.returned post []) := SolI.runWith [] tree | none
  observe (callSigned post 7 seven)

set_option maxHeartbeats 0 in
/-- Actual current permit selectors use real Reputation-domain signatures and the built-in precompile. -/
theorem fixtures :
    [observe (callSigned seed 7 seven),replay,observe (callSigned seed 7 seven 101),
      observe (invoke seed (signer+1) 7 seven.1 seven.2.1 seven.2.2 100 0),
      observe (callSigned seed (R-1) maximum),observe (callSigned (seed.storeSlot (nonceSlot signer) (R-1)) 7 seven),
      observe (callSigned seed 0 zero),observe (invoke seed signer 7 seven.1 seven.2.1 (R-1) 100 0),
      observe (invoke seed signer 7 0 seven.2.1 seven.2.2 100 0),observe (callSigned seed 7 seven 100 1),
      observe (callSigned (seed.storeStorageBytesAt 3 [82]) 7 seven)]=
    [some [0,200,100,100,1,7,123,1],some [2,200,100,100,1,7,123,1],some [1,200,100,100,0,0,123,0],
      some [2,200,100,100,0,0,123,0],some [0,200,100,100,1,R-1,123,1],some [5,200,100,100,R-1,0,123,0],
      some [0,200,100,100,1,0,123,1],some [3,200,100,100,0,0,123,0],some [4,200,100,100,0,0,123,0],
      some [6,200,100,100,0,0,123,0],some [2,200,100,100,0,0,123,0]] := by native_decide
end Rep039.PermitSelector

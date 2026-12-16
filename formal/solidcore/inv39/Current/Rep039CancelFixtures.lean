import Rep039CancelSelector
open SolidCore.Solidity SolidCore.Solidity.Source Inv32Division
namespace Rep039.CancelSelector
open Inv39 Inv39.Auth Rep039.Auth
private def signer : Nat := 721457446580647751014191829380889690493307935711
private def context (time sent chain : Nat) :=
  {model.core.context with sender:=2,self:=4,value:=sent,blockEnv:={model.core.context.blockEnv with chainid:=chain,timestamp:=time}}
private def seed :=
  let base := ((((State.empty.storeSlot theoretical.slot 200).storeSlot circulating.slot 100).storeSlot (balanceSlot signer) 100).storeSlot 42 123).storeTransientSlot 42 777
  base.storeStorageBytesAt 3 [82,101,112,117,116,97,116,105,111,110]
private def snapshot (tag : Nat) (s : State) : List Nat :=
  [tag,s.loadSlot theoretical.slot,s.loadSlot circulating.slot,s.loadSlot (balanceSlot signer),
    s.loadSlot (flagSlot signer 123),s.loadSlot (flagSlot signer (R-1)),s.loadSlot (nonceSlot signer),
    s.loadSlot (Rep039.Allowance.slot signer 3),s.loadSlot 42,s.loadTransientSlot 42,s.events.length]
private def observe (tree : Option (SolI CallResult)) : Option (List Nat) := do
  let tree ← tree
  match SolI.runWith [] tree with
  | .ok (.returned s []) => some (snapshot 0 s)
  | .ok (.reverted s (.error "ERC3009 authorization already used")) => some (snapshot 1 s)
  | .ok (.reverted s (.error "ERC3009 invalid signer")) => some (snapshot 2 s)
  | .ok (.reverted s (.error "Authorization signature has invalid s")) => some (snapshot 3 s)
  | .ok (.reverted s (.error "Authorization signature has invalid v")) => some (snapshot 4 s)
  | .ok (.reverted s .empty) => some (snapshot 5 s)
  | _ => none
private def ordinary : Nat × Nat × Nat := ⟨27,2223422526329625776952104772034686097279556717370391755982189565545469934542,12158744560163448431066056473363762742042370478519810736990602388329924412608⟩
private def maximum : Nat × Nat × Nat := ⟨28,98404519663163610123923184124016751586973428375903656731374116867473395448678,39341061685163504422065029329005289840097696768488620879278866849959623752794⟩
private def invoke (s : State) (owner nonce vv rr ss : Nat) (time := 100) (sent := 0) (chain := 1) :=
  model.callTargetWithContextTree 50000 (.selector selector) (context time sent chain) s (cancelArgs owner nonce vv rr ss)
private def cancel (s : State) (nonce : Nat) (sig : Nat × Nat × Nat) (time := 100) (sent := 0) (chain := 1) :=
  invoke s signer nonce sig.1 sig.2.1 sig.2.2 time sent chain
private def replay : Option (List Nat) := do
  let tree ← cancel seed 123 ordinary
  let .ok (.returned post []) := SolI.runWith [] tree | none
  observe (cancel post 123 ordinary)

set_option maxHeartbeats 0 in
/-- Actual cancellation selectors frame token books, permit nonces and transient sentinels. -/
theorem fixtures :
    [observe (cancel seed 123 ordinary),replay,
      observe (invoke seed signer 123 0 ordinary.2.1 ordinary.2.2),
      observe (invoke seed (signer+1) 123 ordinary.1 ordinary.2.1 ordinary.2.2),
      observe (cancel seed 123 ordinary 100 1),observe (cancel seed 124 ordinary),
      observe (cancel seed (R-1) maximum),observe (cancel (seed.storeStorageBytesAt 3 [82]) 123 ordinary),
      observe (cancel seed 123 ordinary 100 0 2),observe (cancel seed 123 ordinary 1000),
      observe (invoke seed signer 123 ordinary.1 ordinary.2.1 (R-1)),
      observe (invoke (seed.storeSlot (flagSlot signer 123) 1) signer 123 0 ordinary.2.1 ordinary.2.2)]=
    [some [0,200,100,100,1,0,0,0,123,777,1],some [1,200,100,100,1,0,0,0,123,777,1],
      some [4,200,100,100,0,0,0,0,123,777,0],some [2,200,100,100,0,0,0,0,123,777,0],
      some [5,200,100,100,0,0,0,0,123,777,0],some [2,200,100,100,0,0,0,0,123,777,0],
      some [0,200,100,100,0,1,0,0,123,777,1],some [2,200,100,100,0,0,0,0,123,777,0],
      some [2,200,100,100,0,0,0,0,123,777,0],some [0,200,100,100,1,0,0,0,123,777,1],
      some [3,200,100,100,0,0,0,0,123,777,0],some [1,200,100,100,1,0,0,0,123,777,0]] := by native_decide
end Rep039.CancelSelector

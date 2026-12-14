import Rep039OwnerInitCaller
open SolidCore.Solidity SolidCore.Solidity.Source Inv32Division
namespace Rep039.Ownership
open Inv39
private def initial (owner : Nat) :=
  ((((State.empty.storeSlot theoretical.slot 200).storeSlot circulating.slot 100).storeSlot (balanceSlot 1) 100).storeSlot 42 123).storeImmutable "zoltar" (.word owner)
private def context (sender sent : Nat) := {Rep039.Burn.callContext sender 4 with value:=sent}
private def observe (mint_ : Bool) (owner sender account value : Nat) (sent := 0) : Option (List Nat) := do
  let tree ← model.callTargetWithContextTree 50000 (.name (method mint_)) (context sender sent) (initial owner) [.word account,.word value]
  let snapshot (tag : Nat) (s : State) := do
    let some (.word stored) := s.immutable? "zoltar" | none
    some [tag,s.loadSlot theoretical.slot,s.loadSlot circulating.slot,s.loadSlot (balanceSlot 1),s.loadSlot 42,s.events.length,stored]
  match SolI.runWith [] tree with
  | .ok (.returned s [])=>snapshot 0 s
  | .ok (.reverted s (.error "ReputationToken caller must be the Zoltar contract"))=>snapshot 1 s
  | .ok (.reverted s .empty)=>snapshot 2 s
  | _=>none

private def observeInitializer (sender key cap number : Nat) : Option (List Nat) := do
  let tree ← model.callTargetWithContextTree 50000 (.name "initialize") (context sender 0) (initial 9) [.word key,.word cap,.word number]
  let snapshot (tag : Nat) (s : State) := some [tag,s.loadSlot theoretical.slot,s.loadSlot circulating.slot,s.loadSlot (balanceSlot 1),s.loadSlot 42,s.events.length,s.loadSlot 6,s.loadSlot 7]
  match SolI.runWith [] tree with
  | .ok (.returned s [])=>snapshot 0 s
  | .ok (.reverted s (.error "ReputationToken caller must be the Zoltar contract"))=>snapshot 1 s
  | _=>none

private def resetThenMint : Option (List Nat) := do
  let firstTree ← model.callTargetWithContextTree 50000 (.name "initialize") (context 9 0) (initial 9) [.word 1,.word 250,.word 3]
  let .ok (.returned first []) := SolI.runWith [] firstTree | none
  let secondTree ← model.callTargetWithContextTree 50000 (.name "initialize") (context 9 0) first [.word 2,.word 400,.word 4]
  let .ok (.returned second []) := SolI.runWith [] secondTree | none
  let mintTree ← model.callTargetWithContextTree 50000 (.name "mint") (context 9 0) second [.word 1,.word 300]
  let .ok (.returned post []) := SolI.runWith [] mintTree | none
  return [post.loadSlot theoretical.slot,post.loadSlot circulating.slot,post.loadSlot (balanceSlot 1),post.events.length,
    post.loadSlot 6,post.loadSlot 7,300,200-100]

set_option maxHeartbeats 0 in
/-- Actual owner guards reject before movement/cap checks; non-word raw states retain normalized equality. -/
theorem fixtures :
    [observe true 9 9 1 7,observe false 9 9 1 7,
      observe true 9 10 1 7,observe false 9 10 1 7,
      observe true 9 10 1 (R-1),observe false 9 10 1 (R-1),
      observe true 9 10 0 7,observe true 9 10 1 7 1,
      observe true (R+9) 9 1 7,observe true 9 (R+9) 1 7]=
    [some [0,200,107,107,123,1,9],some [0,193,93,93,123,2,9],
      some [1,200,100,100,123,0,9],some [1,200,100,100,123,0,9],
      some [1,200,100,100,123,0,9],some [1,200,100,100,123,0,9],
      some [1,200,100,100,123,0,9],some [2,200,100,100,123,0,9],
      some [0,200,107,107,123,1,R+9],some [0,200,107,107,123,1,9]] := by native_decide
set_option maxHeartbeats 0 in
/-- Initializer caller checks precede metadata execution; uint256 cleanup preserves the broad input domain. -/
theorem initializerFixtures :
    [observeInitializer 9 1 250 3,observeInitializer 10 1 250 3,
      observeInitializer 10 1 (R+250) (R+3),observeInitializer 9 1 (R+250) (R+3)]=
    [some [0,250,100,100,123,1,1,3],some [1,200,100,100,123,0,0,0],
      some [1,200,100,100,123,0,0,0],some [0,250,100,100,123,1,1,3]] := by native_decide
set_option maxHeartbeats 0 in
/-- A raw authorized-owner reset admits extra minting; this is outside the canonical factory/lifetime domain. -/
theorem resetFixture : resetThenMint=some [400,400,400,3,2,4,300,100] := by native_decide
end Rep039.Ownership

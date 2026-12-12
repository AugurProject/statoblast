import Rep039PermitExactPublic
open SolidCore.Solidity SolidCore.Solidity.Source Inv32Division
namespace Rep039.NonceExactFixtures
open Inv39 Inv39.Auth Rep039.Auth
private def fixture (checked : Bool) (old : Nat) : Option (List Nat) := do
  let c := {model.core.context with checked}
  let s := (State.empty.storeSlot (nonceSlot 1) old).storeSlot 42 123
  let r := (CheckedWordCall.initial c s).withFrame [(target,ptr),("owner",.word 1)]
  match SolI.runWith [] (Stmt.eval 40 model.core.table c r bumpStmt) with
  | .ok (.normal post) =>
    let some (.word previous) := post.lookupLocal? "nonce" | none
    some [0,post.state.loadSlot (nonceSlot 1),previous,post.state.loadSlot 42]
  | .ok (.reverted post (.panic 17)) => some [17,post.state.loadSlot (nonceSlot 1),old,post.state.loadSlot 42]
  | _ => none

set_option maxHeartbeats 0 in
/-- The actual nonce expression distinguishes checked overflow from the interpreter's unchecked wrap mode. -/
theorem fixtures :
    [fixture true 0,fixture false 0,fixture true (R-2),fixture false (R-2),fixture true (R-1),fixture false (R-1)]=
    [some [0,1,0,123],some [0,1,0,123],some [0,R-1,R-2,123],some [0,R-1,R-2,123],
      some [17,R-1,R-1,123],some [0,0,R-1,123]] := by native_decide
end Rep039.NonceExactFixtures

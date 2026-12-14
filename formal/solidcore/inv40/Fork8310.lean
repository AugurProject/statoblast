import Inv40Generated
import SolidCore.Solidity.Interpreter

open SolidCore.Solidity SolidCore.Solidity.Source
namespace Fork8310

-- Pre-existing children from the two fixed ABI/Keccak vectors in Uni04Fixtures.
private def a := 186460163502252061645808448354746827593118264769107673027056673929994729775
private def b := 20289805524454746938756130017610754263048464848390632679846014989158040288
private def credit := mappingStorageSlot (mappingStorageSlot 5 9) 1
private def minted (child : Nat) := mappingStorageSlot (credit + 1) child
private def seed :=
  let s := (State.empty.storeSlot (mappingStorageSlot 0 1) 77).storeSlot credit 10
  (s.storeSlot (mappingStorageSlot 0 a + 3) 101).storeSlot (mappingStorageSlot 0 b + 3) 102

private def mint (token amount : Nat) : OracleRow := .call {
  kind := .call, target := token, success := true, output := [],
  calldata := wordToBytesBE 4 0x40c10f19 ++ wordToBytesBE 32 9 ++ wordToBytesBE 32 amount}

private def call (m : TypeCheck.CheckedContract) (s : State) (target : CallTarget)
    (args : List Value) (rows : ScriptedResponder) : Option CallResult := do
  let c := {m.core.context with
    sender := 9, value := 0, accountCodes := [(101,[1]),(102,[1])],
    blockEnv := {m.core.context.blockEnv with timestamp := 123456}}
  let tree ← m.callTargetWithContextTree 5000 target c s args
  (tree.runWith rows).toOption

private def split (m : TypeCheck.CheckedContract) (s : State) (amount : Nat) (outcomes : List Nat)
    (rows : ScriptedResponder) :=
  call m s (.name "splitMigrationRep")
    [.word 1,.word amount,.dynamicArray (outcomes.map Value.word),.word 0] rows

private def books (s : State) : Nat × Nat × Nat :=
  (s.loadSlot credit,s.loadSlot (minted a),s.loadSlot (minted b))

#eval do
  let .ok m := TypeCheck.CheckedInput.contract Inv40Generated.importedSourceUnit "Zoltar"
    | throw (IO.userError "Zoltar translation")
  let fork := fun parent => call m seed (.selector 36460815)
    [.word parent,.word 17,.word (2^256-1)] []
  let some (.reverted u (.error "Unknown universe")) := fork 123456
    | throw (IO.userError "registration guard")
  let some (.reverted f (.error "Universe already forked")) := fork 1
    | throw (IO.userError "refork guard")
  unless books u == (10,0,0) && books f == (10,0,0) &&
      f.loadSlot (mappingStorageSlot 0 1) == 77 do throw (IO.userError "fork rollback")
  IO.println "PASS unknown and forked"
  let some (.returned both []) := split m seed 10 [1,2] [mint 101 10,mint 102 10]
    | throw (IO.userError "sibling mints")
  unless books both == (10,10,10) do throw (IO.userError "sibling readback")
  let some (.returned twice []) := split m seed 5 [1,1] [mint 101 5]
    | throw (IO.userError "duplicate at cap")
  unless books twice == (10,10,0) do throw (IO.userError "duplicate readback")
  let some (.reverted rolled (.error "Cannot migrate more than internal balance: requested child REP exceeds sender migration REP")) :=
    split m seed 6 [1,1] [mint 101 6] | throw (IO.userError "duplicate above cap")
  unless books rolled == (10,0,0) do throw (IO.userError "duplicate rollback")
  IO.println "PASS siblings, duplicates and rollback"

end Fork8310

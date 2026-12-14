import Inv48NormalEvidence
import SolidCore.Solidity.AdoptionLaws
import Std.Data.HashMap.Lemmas
open SolidCore.Solidity SolidCore.Solidity.Source EvmCompiler.Simulation Inv32Division
namespace Inv48.TokenCustody

/-- Canonical mapping keys remain explicit: REP balances/allowances use bases
0/1, whereas WETH9 balances/allowances use bases 3/4. -/
def balanceSlot (base owner : Nat) := mappingStorageSlot base (Shared.norm owner)
def allowanceSlot (base owner spender : Nat) :=
  mappingStorageSlot (mappingStorageSlot base (Shared.norm owner)) (Shared.norm spender)

theorem read_store (s : State) (slot value query : Nat) :
    (s.storeSlot slot value).loadSlot query =
      if Shared.norm slot=Shared.norm query then Shared.norm value else s.loadSlot query := by
  unfold State.storeSlot State.loadSlot StorageMap.lookup? StorageMap.insertLoop
  change (match (s.storage.insert (Shared.norm slot) (Shared.norm value))[Shared.norm query]? with
    | some v => v | none => 0) = _
  rw [Std.HashMap.getElem?_insert]
  by_cases same : Shared.norm slot=Shared.norm query <;> simp [same]
  cases s.storage[Shared.norm query]? <;> rfl

/-- Both implementations write the allowance before the debit and credit.
WETH9 skips spending when the caller is the source; REP does not. -/
def charge (s : State) (slot amount : Nat) (spend : Bool) : State :=
  if spend then s.storeSlot slot (s.loadSlot slot-amount) else s

def transfer (s : State) (allowance debit credit amount : Nat) (spend : Bool) : State :=
  let charged := charge s allowance amount spend
  let debited := charged.storeSlot debit (charged.loadSlot debit-amount)
  debited.storeSlot credit (debited.loadSlot credit+amount)

/-- Concrete storage effects, including sponsor debit and finite allowance
consumption, without assuming the desired balance equations. Caller/callee
execution correspondence is a separate obligation from these storage laws. -/
theorem transfer_effects (s : State) (allowance debit credit amount : Nat) (spend : Bool)
    (ad : Shared.norm allowance≠Shared.norm debit)
    (ac : Shared.norm allowance≠Shared.norm credit)
    (dc : Shared.norm debit≠Shared.norm credit)
    (funds : amount≤s.loadSlot debit) (debitFit : s.loadSlot debit<R)
    (creditFit : s.loadSlot credit+amount<R)
    (allowanceFit : s.loadSlot allowance<R) :
    (transfer s allowance debit credit amount spend).loadSlot credit=s.loadSlot credit+amount ∧
    (transfer s allowance debit credit amount spend).loadSlot debit+amount=s.loadSlot debit ∧
    (transfer s allowance debit credit amount spend).loadSlot allowance=
      if spend then s.loadSlot allowance-amount else s.loadSlot allowance := by
  have debitBound : s.loadSlot debit-amount<R := lt_of_le_of_lt (Nat.sub_le _ _) debitFit
  have allowanceBound : s.loadSlot allowance-amount<R := lt_of_le_of_lt (Nat.sub_le _ _) allowanceFit
  cases spend <;>
    simp [transfer,charge,read_store,ad,ac,dc,Ne.symm ad,Ne.symm ac,Ne.symm dc,
      show Shared.norm (s.loadSlot debit-amount)=s.loadSlot debit-amount from Nat.mod_eq_of_lt debitBound,
      show Shared.norm (s.loadSlot credit+amount)=s.loadSlot credit+amount from Nat.mod_eq_of_lt creditFit,
      show Shared.norm (s.loadSlot allowance-amount)=s.loadSlot allowance-amount from Nat.mod_eq_of_lt allowanceBound,
      Nat.sub_add_cancel funds]

/-- The REP branch spends every finite allowance; WETH9 additionally excludes
self-spending. Maximum allowances are preserved by both implementations. -/
def repSpends (old : Nat) : Bool := old<R-1
def wethSpends (sponsor caller old : Nat) : Bool := sponsor≠caller && old≠R-1

theorem maximum_unspent (sponsor caller : Nat) :
    repSpends (R-1)=false ∧ wethSpends sponsor caller (R-1)=false := by
  simp [repSpends,wethSpends]

theorem approval_effects (s : State) (slot amount : Nat) (fit : amount<R) :
    (s.storeSlot slot amount).loadSlot slot=amount ∧
      ∀ key, Shared.norm slot≠Shared.norm key →
        (s.storeSlot slot amount).loadSlot key=s.loadSlot key := by
  refine ⟨?_,?_⟩
  · simp [read_store,show Shared.norm amount=amount from Nat.mod_eq_of_lt fit]
  · intro key separate
    simp [read_store,separate]

/-- Actual interpreter storage-path assignment, not a token response fixture.
The path premise binds the token's authenticated mapping layout and keys. -/
theorem assignment_write (c : Context) (r : Runtime) (field : String)
    (keys : List Source.Value) (slot value : Nat)
    (path : r.resolveStorageBasePath c (.field field) keys=.ok (slot,.scalar .uint256)) :
    (ResolvedLValue.storagePath field keys).write c r (.word value)=
      .ok {r with state:=r.state.storeSlot slot (Shared.norm value)} := by
  have materialized : r.storageMaterializedValue (.word value)=.ok (.word value) := by
    simp [Runtime.storageMaterializedValue,Runtime.derefMemoryValueDeep,Runtime.derefMemoryValueWithFuel]
  simp only [ResolvedLValue.write,Runtime.storeStoragePathWithDeepClear,
    Runtime.storeStorageBasePathWithDeepClear,materialized,path,Bind.bind,Except.bind]
  rfl

/-- Adoption discharges the caller-side world projection. It does not create
an execution of the token callee or install code for an answered CREATE. -/
theorem adopted_token_word (c : Context) (s : State)
    (world : SolidCore.Solidity.Shared.OpenWorld) (token slot : Nat) :
    NormalCapture.tokenLedgerWord (snapshotWorld c (adoptWorld world c s)) token slot=
      NormalCapture.tokenLedgerWord world token slot := by
  rw [snapshotWorld_adoptWorld]

/-- Constructor immutable metadata cannot be installed by response-world
adoption: the source interpreter retains the caller's immutable map. -/
theorem adoption_preserves_immutables (c : Context) (s : State)
    (world : SolidCore.Solidity.Shared.OpenWorld) :
    (adoptWorld world c s).immutables=s.immutables := by
  rfl

end Inv48.TokenCustody
#print axioms Inv48.TokenCustody.read_store
#print axioms Inv48.TokenCustody.transfer_effects
#print axioms Inv48.TokenCustody.maximum_unspent
#print axioms Inv48.TokenCustody.approval_effects
#print axioms Inv48.TokenCustody.assignment_write
#print axioms Inv48.TokenCustody.adopted_token_word

#print axioms Inv48.TokenCustody.adoption_preserves_immutables

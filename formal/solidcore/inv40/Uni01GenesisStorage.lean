import Uni02Storage
import Inv08GenericReads
import SolidCore.Solidity.AdoptionLaws
open SolidCore.Solidity.Source Inv32Division
set_option maxRecDepth 8192
namespace Uni01.Genesis

def genesisSlot (offset : Nat) := normWord (SolidCore.Solidity.Shared.norm (Uni02.universeSlot 0)+offset)
def genesisWrite (s : State) (token : Nat) : State :=
  let a := s.storeSlot (genesisSlot 0) (wordReplaceBitRange 0 256 (s.loadSlot (genesisSlot 0)) 0)
  let b := a.storeSlot (genesisSlot 1) (wordReplaceBitRange 0 256 (a.loadSlot (genesisSlot 1)) 0)
  let c := b.storeSlot (genesisSlot 2) (wordReplaceBitRange 0 256 (b.loadSlot (genesisSlot 2)) 0)
  let d := c.storeSlot (genesisSlot 3) (wordReplaceBitRange 0 160 (c.loadSlot (genesisSlot 3)) token)
  d.storeSlot (genesisSlot 4) (wordReplaceBitRange 0 248 (d.loadSlot (genesisSlot 4)) 0)

/-- The actual five-field mapping assignment, for any incoming coordinator state.
    No general mapping-slot injectivity is used. This is the initialization write,
    before the constructor's external supply query and enclosing commit. -/
theorem genesisStorageAssignment (c : Context) (r : Runtime) (token : Nat)
    (tokenFit : token<2^160)
    (fields : c.storageFields=Uni04.model.core.context.storageFields) :
    r.storeStorageIndexWithDeepClear c "universes" (.word 0)
      (.tuple [.word 0,.word 0,.word 0,.word token,.word 0])=
      .ok {r with state:=genesisWrite r.state token} := by
  have field := Uni02.registered c fields
  unfold Runtime.storeStorageIndexWithDeepClear
  rw [field]
  simp only [List.length_cons,List.length_nil,List.zip_cons_cons,List.zip_nil_left,
    List.foldlM_cons,List.foldlM_nil,Nat.max_self,BEq.rfl,ite_true,Nat.zero_add,Nat.add_zero,
    Nat.reduceAdd,show SolidCore.Solidity.Shared.norm 0=0 from rfl,
    Runtime.storageMaterializedValue,Runtime.derefMemoryValueDeep,Runtime.derefMemoryValueWithFuel,Runtime.derefMemoryValuesWithFuel,
    Uni02.universeField,Uni02.universeLayout,mappingStorageSlotForKey,coerceMappingKeyWordAs,
    Value.forceAbiLazy,Ty.coerceValue?,Value.asStorageWord?,
    State.storeStorageLayoutAtWithDeepClear,State.storeStorageLayoutAtWithDeepClearFuelMode,
    StorageLayout.clearDepth,StorageLayouts.clearDepth,State.storeStorageLayoutAt,
    coerceStorageWordAs,StorageLayout.cursorStep,
    genesisWrite,genesisSlot,Uni02.universeSlot,
    Bind.bind,Except.bind,Pure.pure,Except.pure,wordBytes,
    show SolidCore.Solidity.Shared.norm token=token from Nat.mod_eq_of_lt (lt_trans tokenFit (by decide)) ]
  norm_num only
  rfl

private theorem replaceFullZero (old : Nat) : wordReplaceBitRange 0 256 old 0=0 := by
  have N : SolidCore.Solidity.Shared.norm old%R=SolidCore.Solidity.Shared.norm old :=
    Nat.mod_eq_of_lt (Nat.mod_lt _ (by decide))
  unfold wordReplaceBitRange
  change SolidCore.Solidity.Shared.norm (SolidCore.Solidity.Shared.norm old-
    (SolidCore.Solidity.Shared.norm old/1%R)*1+0)=0
  rw [Nat.div_one,Nat.mul_one,N,Nat.sub_self,Nat.zero_add]
  rfl

/-- Only the five concrete genesis slots are separated here. This finite check
    proves no injectivity property of Keccak or of arbitrary universe IDs. -/
theorem genesisRecordSeparation :
    SolidCore.Solidity.Shared.norm (genesisSlot 4)≠SolidCore.Solidity.Shared.norm (genesisSlot 0) ∧
    SolidCore.Solidity.Shared.norm (genesisSlot 3)≠SolidCore.Solidity.Shared.norm (genesisSlot 0) ∧
    SolidCore.Solidity.Shared.norm (genesisSlot 2)≠SolidCore.Solidity.Shared.norm (genesisSlot 0) ∧
    SolidCore.Solidity.Shared.norm (genesisSlot 1)≠SolidCore.Solidity.Shared.norm (genesisSlot 0) ∧
    SolidCore.Solidity.Shared.norm (genesisSlot 4)≠SolidCore.Solidity.Shared.norm (genesisSlot 1) ∧
    SolidCore.Solidity.Shared.norm (genesisSlot 3)≠SolidCore.Solidity.Shared.norm (genesisSlot 1) ∧
    SolidCore.Solidity.Shared.norm (genesisSlot 2)≠SolidCore.Solidity.Shared.norm (genesisSlot 1) := by native_decide

/-- Both fork cells read back zero after the actual initialization store, even
    for dirty incoming storage. Their separation from the other three fields
    is checked on concrete physical slots, not assumed. -/
theorem genesisRecordZero (s : State) (token : Nat) :
    (genesisWrite s token).loadSlot (genesisSlot 0)=0 ∧
    (genesisWrite s token).loadSlot (genesisSlot 1)=0 := by
  obtain ⟨s40,s30,s20,s10,s41,s31,s21⟩ := genesisRecordSeparation
  simp only [genesisWrite,Inv08.slotAfter,s40,s30,s20,s10,s41,s31,s21,
    ite_false,ite_true,replaceFullZero,show SolidCore.Solidity.Shared.norm 0=0 from rfl,eq_self, and_self]

private theorem packedReadback (w cur v : Nat) (positive : 0<w) (fits : v<2^w) (within : w≤256) :
    wordBitRange 0 w (SolidCore.Solidity.Shared.norm
      (wordReplaceBitRange 0 w cur (SolidCore.Solidity.Shared.norm v)))=v := by
  have divides : 2^w ∣ R := Nat.pow_dvd_pow 2 within
  have word : v<R := lt_of_lt_of_le fits (Nat.pow_le_pow_right (by decide) within)
  have nv : SolidCore.Solidity.Shared.norm v=v := Nat.mod_eq_of_lt word
  have n := Nat.mod_add_div (SolidCore.Solidity.Shared.norm cur) (2^w)
  have diff : SolidCore.Solidity.Shared.norm cur-SolidCore.Solidity.Shared.norm cur%(2^w)=
      2^w*(SolidCore.Solidity.Shared.norm cur/2^w) := by
    exact (congrArg (fun x=>x-SolidCore.Solidity.Shared.norm cur%(2^w)) n.symm).trans
      (Nat.add_sub_cancel_left _ _)
  simp only [wordBitRange,wordReplaceBitRange,show (w==0)=false by simp [Nat.ne_of_gt positive],
    Bool.false_eq_true,ite_false,Nat.pow_zero,Nat.div_one,Nat.mul_one,nv,Nat.mod_eq_of_lt fits,diff]
  unfold SolidCore.Solidity.Shared.norm
  change ((((((2^w*(cur%R/2^w)+v)%R)%R)%R)%(2^w))%R)=v
  simp [Nat.mod_mod_of_dvd _ divides,Nat.mul_add_mod_self_left,Nat.mod_eq_of_lt fits,Nat.mod_eq_of_lt word]

/-- The REP field contains the supplied ABI address after the actual write.
    Its nonzero value and code identity must come from deployment authentication;
    code length alone does not authenticate either. -/
theorem genesisTokenReadback (s : State) (token : Nat) (fits : token<2^160) :
    wordBitRange 0 160 ((genesisWrite s token).loadSlot (genesisSlot 3))=token := by
  have separate : SolidCore.Solidity.Shared.norm (genesisSlot 4)≠
      SolidCore.Solidity.Shared.norm (genesisSlot 3) := by native_decide
  unfold genesisWrite
  rw [Inv08.slotAfter,ite_eq_right separate,Inv08.slotAfter,ite_eq_left rfl]
  have normal : SolidCore.Solidity.Shared.norm token=token :=
    Nat.mod_eq_of_lt (lt_trans fits (by decide))
  simpa only [normal] using packedReadback 160 _ token (by decide) fits (by decide)

/-- Exact external-world bridge: only the returned self account's storage matters
    for coordinator slot reads. This is a correspondence obligation on an actual
    external execution, not a consequence of the STATICCALL query tag. -/
theorem adoptionStorageReadback (c : Context) (s : State)
    (world : SolidCore.Solidity.Shared.OpenWorld)
    (wellFormed : StorageMap.WF s.storage)
    (selfStorage : ((world.accounts.find? (wordToAddress c.self)).getD default).storage=
      wordMapToStorage s.storage) (slot : Nat) :
    (adoptWorld world c s).loadSlot slot=SolidCore.Solidity.Shared.norm (s.loadSlot slot) := by
  unfold State.loadSlot adoptWorld
  dsimp only
  rw [selfStorage,lookup?_roundtrip s.storage wellFormed]
  cases StorageMap.lookup? s.storage slot <;> rfl

/-- World adoption cannot overwrite constructor immutables, even when the answer
    changes coordinator storage. Authentication is still required for storage. -/
theorem adoptionImmutableReadback (c : Context) (s : State)
    (world : SolidCore.Solidity.Shared.OpenWorld) (name : String) :
    (adoptWorld world c s).immutable? name=s.immutable? name := rfl

/-- Both fork cells survive adoption when the actual external execution supplies
    the same self storage. No canonical execution or deployment is assumed proved
    by this local bridge. -/
theorem genesisRecordAfterAdoption (c : Context) (s : State) (token : Nat)
    (world : SolidCore.Solidity.Shared.OpenWorld)
    (wellFormed : StorageMap.WF (genesisWrite s token).storage)
    (selfStorage : ((world.accounts.find? (wordToAddress c.self)).getD default).storage=
      wordMapToStorage (genesisWrite s token).storage) :
    (adoptWorld world c (genesisWrite s token)).loadSlot (genesisSlot 0)=0 ∧
    (adoptWorld world c (genesisWrite s token)).loadSlot (genesisSlot 1)=0 := by
  rw [adoptionStorageReadback c _ world wellFormed selfStorage,
    adoptionStorageReadback c _ world wellFormed selfStorage]
  rw [(genesisRecordZero s token).1,(genesisRecordZero s token).2]
  exact ⟨rfl,rfl⟩

/-- Successful normal public return commits storage and immutables unchanged.
    This derives the enclosing commit effect from the interpreter; establishing
    the constructor body reaches the runtime remains a separate obligation. -/
theorem normalReturnCommit (fn : FunctionDef) (before after : State)
    (r : Runtime) (values : List Value)
    (success : fn.callBodyResult before (.normal r)=.returned after values) :
    after.storage=r.state.storage ∧ after.immutables=r.state.immutables := by
  unfold FunctionDef.callBodyResult at success
  dsimp only at success
  cases collected : fn.collectReturns r with
  | error err => rw [collected] at success; cases success
  | ok result =>
    rw [collected] at success
    cases success
    exact ⟨rfl,rfl⟩

end Uni01.Genesis

open Lean in
run_cmd
  for name in #[``Uni01.Genesis.genesisStorageAssignment,``Uni01.Genesis.genesisRecordSeparation,
      ``Uni01.Genesis.genesisRecordZero,``Uni01.Genesis.genesisTokenReadback,``Uni01.Genesis.adoptionStorageReadback,
      ``Uni01.Genesis.adoptionImmutableReadback,``Uni01.Genesis.genesisRecordAfterAdoption,
      ``Uni01.Genesis.normalReturnCommit] do
    for dep in ← collectAxioms name do
      unless #[``propext,``Classical.choice,``Quot.sound].contains dep ||
          (dep.components.contains `_native && dep.components.contains `native_decide &&
            match (← getEnv).find? dep with
            | some (.axiomInfo info) => info.type.isAppOfArity ``Eq 3 &&
                info.type.getArg! 0 == .const ``Bool [] && info.type.getArg! 2 == .const ``Bool.true []
            | _ => false) do
        throwError "Unexpected genesis-storage axiom {dep}"
#print axioms Uni01.Genesis.genesisRecordZero

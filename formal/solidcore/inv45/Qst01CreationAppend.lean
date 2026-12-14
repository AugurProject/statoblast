import Mathlib.Data.Nat.ModEq
import Inv45Model
import Inv32Guards
import Std.Data.HashMap.Lemmas
open SolidCore.Solidity SolidCore.Solidity.Source
namespace Qst01.Creation
/-- The physical append transformer used by the generated interpreter. -/
def appended (s : State) (id : Nat) : State :=
  (s.storeSlot (dynamicArrayStorageSlot 3 (s.loadSlot 3)) (Shared.norm id)).storeSlot 3
    (Shared.norm (s.loadSlot 3)+1)

private theorem registered (c : Context)
    (fields : c.storageFields=Inv45.model.core.context.storageFields) :
    c.storageField? "questionIds"=some
      {name:="questionIds",slot:=3,layout?:=some (.dynamicArray (.scalar .uint256))} := by
  have checked : (match Inv45.model.core.context.storageField? "questionIds" with
    | some ⟨"questionIds",3,none,some (.dynamicArray (.scalar .uint256)),false,0,32,false⟩ => true
    | _ => false)=true := by native_decide
  have lookup : Inv45.model.core.context.storageField? "questionIds"=some
      {name:="questionIds",slot:=3,layout?:=some (.dynamicArray (.scalar .uint256))} := by
    split at checked <;> simp_all [wordBytes]
  have field : c.storageField? "questionIds"=some
      {name:="questionIds",slot:=3,layout?:=some (.dynamicArray (.scalar .uint256))} := by
    simpa only [Context.storageField?,fields] using lookup
  exact field

set_option linter.unusedSimpArgs false in
/-- No timestamp, label, initial-state or hash-injectivity restriction. The only
    bound is the actual interpreter's checked array-length overflow boundary. -/
theorem push (c : Context) (r : Runtime) (id : Nat)
    (fields : c.storageFields=Inv45.model.core.context.storageFields)
    (room : Shared.norm (r.state.loadSlot 3)+1<2^256) :
    r.storageArrayPush c "questionIds" (some (.word id))=
      .ok {r with state:=appended r.state id} := by
  have field := registered c fields
  change r.state.loadSlot 3 % EvmYul.UInt256.size + 1 < EvmYul.UInt256.size at room
  simp [Runtime.storageArrayPush,field,
    dynamicArrayLayoutStorageSlotAndLayout?,StorageLayout.arrayElementOffsetAndLayout?,
    StorageLayout.slotSpan,Runtime.storageMaterializedValue,Runtime.derefMemoryValueDeep,
    Runtime.derefMemoryValueWithFuel,State.storeStorageLayoutAtWithDeepClear,
    StorageLayout.clearDepth,State.storeStorageLayoutAtWithDeepClearFuelMode,
    State.storeStorageLayoutAt,coerceStorageWordAs,Value.forceAbiLazy,Ty.coerceValue?,
    Value.asStorageWord?,Bind.bind,Except.bind,appended,
    wordModulus,Shared.wordModulus, dynamicArrayStorageSlot,
    normWord,Shared.norm,Pure.pure,Except.pure,not_le.mpr room]
  congr 2
  rw [Nat.add_mod (r.state.loadSlot 3) 1,show 1 % EvmYul.UInt256.size=1 from rfl]
  exact Nat.mod_eq_of_lt room
/-- Success itself derives the overflow bound and the exact physical writes. -/
theorem pushAccepted (c : Context) (r post : Runtime) (id : Nat)
    (fields : c.storageFields=Inv45.model.core.context.storageFields)
    (accepted : r.storageArrayPush c "questionIds" (some (.word id))=.ok post) :
    Shared.norm (r.state.loadSlot 3)+1<2^256 ∧
      post={r with state:=appended r.state id} := by
  by_cases room : Shared.norm (r.state.loadSlot 3)+1<2^256
  · rw [push c r id fields room] at accepted
    exact ⟨room,(Except.ok.inj accepted).symm⟩
  · have overflow : wordModulus≤Shared.norm (r.state.loadSlot 3)+1 := Nat.le_of_not_gt room
    have failed : r.storageArrayPush c "questionIds" (some (.word id))=.error RevertData.overflow := by
      simp [Runtime.storageArrayPush,registered c fields,overflow,Bind.bind,Except.bind]
    rw [failed] at accepted
    cases accepted

/-- Execute the actual lowered push statement for every local question ID. -/
theorem pushStatement (fuel : Nat) (t : FunctionTable) (c : Context) (r : Runtime) (id : Nat)
    (fields : c.storageFields=Inv45.model.core.context.storageFields)
    (localId : r.lookupLocal? "questionId"=some (.word id))
    (room : Shared.norm (r.state.loadSlot 3)+1<2^256) :
    Stmt.eval (fuel+1) t c r (.storageArrayPush "questionIds" (some (.var "questionId")))=
      pure (.normal {r with state:=appended r.state id}) := by
  have read : Expr.eval c r (.var "questionId")=pure (.word id,r) :=
    Inv32Guards.readWord _ _ _ _ _ localId
  rw [Stmt.eval]
  simp only [read]
  change (match r.storageArrayPush c "questionIds" (some (.word id)) with
    | .ok updated => (pure (.normal updated) : SolI Result)
    | .error err => pure (.reverted r err))=_
  rw [push c r id fields room]

/-- The cleanup present in the real generated statement is included. -/
theorem generatedPushStatement (fuel : Nat) (t : FunctionTable) (c : Context) (r : Runtime) (id : Nat)
    (fields : c.storageFields=Inv45.model.core.context.storageFields)
    (localId : r.lookupLocal? "questionId"=some (.word id)) (word : id<2^256)
    (room : Shared.norm (r.state.loadSlot 3)+1<2^256) :
    Stmt.eval (fuel+1) t c r
      (.storageArrayPush "questionIds" (some (.castOp .uintCleanup 256 (.var "questionId"))))=
      pure (.normal {r with state:=appended r.state id}) := by
  have read : Expr.eval c r (.var "questionId")=pure (.word id,r) :=
    Inv32Guards.readWord _ _ _ _ _ localId
  have cleaned : Expr.eval c r (.castOp .uintCleanup 256 (.var "questionId"))=pure (.word id,r) :=
    Inv32Guards.clean _ c r _ id word read
  rw [Stmt.eval]
  simp only [cleaned]
  change (match r.storageArrayPush c "questionIds" (some (.word id)) with
    | .ok updated => (pure (.normal updated) : SolI Result)
    | .error err => pure (.reverted r err))=_
  rw [push c r id fields room]

def suffix : List Source.Stmt := [
  .storageArrayPush "questionIds" (some (.castOp .uintCleanup 256 (.var "questionId"))),
  .emitEvent "QuestionCreated" [.var "questionId",.env .blockTimestamp,.var "questionData",.var "outcomeOptions"],
  .returnValues [.castOp .uintCleanup 256 (.var "questionId")]]
private def suffixCheck : Source.Stmt → Bool
  | .block [_,_,_,.block xs] => match xs.reverse with
    | .returnValues [.castOp .uintCleanup 256 (.var "questionId")] ::
      .emitEvent "QuestionCreated" [.var "questionId",.env .blockTimestamp,.var "questionData",.var "outcomeOptions"] ::
      .storageArrayPush "questionIds" (some (.castOp .uintCleanup 256 (.var "questionId"))) :: _ => true
    | _ => false
  | _ => false
private theorem suffixSound (body : Source.Stmt) (checked : suffixCheck body=true) :
    ∃ a b c pre, body=.block [a,b,c,.block (pre++suffix)] := by
  unfold suffixCheck at checked
  split at checked
  · split at checked
    · rename_i ignored a b c xs ignoredList rest equation
      refine ⟨a,b,c,rest.reverse,?_⟩
      have same : xs=rest.reverse++suffix := by
        simpa [suffix,List.reverse_cons,List.reverse_reverse] using congrArg List.reverse equation
      rw [same]
    · contradiction
  · contradiction
/-- The suffix is checked against the real public generated body, independently
    of any particular question, clock or initial storage. -/
theorem publicSuffix : ∃ fn, Inv45.model.core.findFunctionByName? "createQuestion"=some fn ∧
    ∃ a b c pre, fn.body=.block [a,b,c,.block (pre++suffix)] := by
  have present : (Inv45.model.core.findFunctionByName? "createQuestion").isSome=true := by native_decide
  let fn := (Inv45.model.core.findFunctionByName? "createQuestion").get present
  refine ⟨fn,?_,suffixSound fn.body (by native_decide +revert)⟩
  exact Option.some_get present |>.symm

private theorem slotAfter (s : State) (slot value query : Nat) :
    (s.storeSlot slot value).loadSlot query =
      if Shared.norm slot=Shared.norm query then Shared.norm value else s.loadSlot query := by
  unfold State.storeSlot State.loadSlot StorageMap.lookup? StorageMap.insertLoop
  change (match (s.storage.insert (Shared.norm slot) (Shared.norm value))[Shared.norm query]? with
    | some v => v | none => 0)=_
  rw [Std.HashMap.getElem?_insert]
  by_cases h : Shared.norm slot=Shared.norm query <;> simp [h]
  cases s.storage[Shared.norm query]? <;> rfl

/-- Exactly one increment, including clock zero. This does not claim global ID
    uniqueness or that the new ID has not appeared in an earlier call. -/
theorem count (s : State) (id : Nat)
    (room : Shared.norm (s.loadSlot 3)+1<2^256) :
    (appended s id).loadSlot 3=Shared.norm (s.loadSlot 3)+1 := by
  simp only [appended,slotAfter,ite_true]
  exact Nat.mod_eq_of_lt room

/-- The newly written cell, under explicit separation from the length header. -/
theorem last (s : State) (id : Nat)
    (separate : Shared.norm (dynamicArrayStorageSlot 3 (s.loadSlot 3))≠3) :
    (appended s id).loadSlot (dynamicArrayStorageSlot 3 (s.loadSlot 3))=Shared.norm id := by
  simp only [appended,slotAfter,show Shared.norm 3=3 from rfl]
  rw [ite_eq_right separate.symm]
  simp [Shared.norm]

/-- Every physical word outside the two actual append writes is preserved.
    No injectivity of mapping hashes or array-base hashes is assumed. -/
theorem untouched (s : State) (id query : Nat)
    (header : Shared.norm query≠3)
    (element : Shared.norm query≠Shared.norm (dynamicArrayStorageSlot 3 (s.loadSlot 3))) :
    (appended s id).loadSlot query=s.loadSlot query := by
  simp only [appended,slotAfter,show Shared.norm 3=3 from rfl,
    ite_eq_right header.symm,ite_eq_right element.symm]

/-- In particular, every prior registry cell with distinct physical addresses is
    preserved. The premises are physical separation, not hash injectivity. -/
theorem prior (s : State) (id index : Nat)
    (header : Shared.norm (dynamicArrayStorageSlot 3 index)≠3)
    (element : Shared.norm (dynamicArrayStorageSlot 3 index)≠
      Shared.norm (dynamicArrayStorageSlot 3 (s.loadSlot 3))) :
    (appended s id).loadSlot (dynamicArrayStorageSlot 3 index)=
      s.loadSlot (dynamicArrayStorageSlot 3 index) :=
  untouched s id _ header element
set_option maxRecDepth 16384 in
set_option maxHeartbeats 1000000 in
/-- Translation by the same array base is injective on word-sized indices.
    This is modular arithmetic and makes no hash-injectivity assumption. -/
theorem arrayIndexInjective (i j : Nat) (I : i<2^256) (J : j<2^256)
    (same : Shared.norm (dynamicArrayStorageSlot 3 i)=Shared.norm (dynamicArrayStorageSlot 3 j)) : i=j := by
  have reduced : (Shared.norm (dynamicArrayDataSlot 3)+i)%2^256=
      (Shared.norm (dynamicArrayDataSlot 3)+j)%2^256 := by
    change ((Shared.norm (dynamicArrayDataSlot 3)+Shared.norm i)%2^256)%2^256=
      ((Shared.norm (dynamicArrayDataSlot 3)+Shared.norm j)%2^256)%2^256 at same
    simpa only [Nat.mod_mod,show Shared.norm i=i from Nat.mod_eq_of_lt I,
      show Shared.norm j=j from Nat.mod_eq_of_lt J] using same
  have equal := Nat.ModEq.add_left_cancel' (Shared.norm (dynamicArrayDataSlot 3)) reduced
  simpa only [Nat.ModEq,Nat.mod_eq_of_lt I,Nat.mod_eq_of_lt J] using equal

/-- Prior array entries need only separation from the header; distinctness from
    the append cell follows from their index bounds, without a hash premise. -/
theorem priorIndex (s : State) (id index : Nat)
    (inside : index<Shared.norm (s.loadSlot 3))
    (header : Shared.norm (dynamicArrayStorageSlot 3 index)≠3) :
    (appended s id).loadSlot (dynamicArrayStorageSlot 3 index)=s.loadSlot (dynamicArrayStorageSlot 3 index) := by
  apply prior s id index header
  intro same
  have bounded : Shared.norm (s.loadSlot 3)<2^256 := Nat.mod_lt _ (by decide)
  have normIndex : Shared.norm (dynamicArrayStorageSlot 3 (s.loadSlot 3))=
      Shared.norm (dynamicArrayStorageSlot 3 (Shared.norm (s.loadSlot 3))) := by
    simp [dynamicArrayStorageSlot,Shared.norm]
  rw [normIndex] at same
  have equal := arrayIndexInjective index (Shared.norm (s.loadSlot 3)) (lt_trans inside bounded) bounded same
  omega

/-- The logical array projection, with its normalized source-word length. -/
def registryWords (s : State) (length : Nat) : List Nat :=
  (List.range length).map (fun i => s.loadSlot (dynamicArrayStorageSlot 3 i))

set_option maxRecDepth 16384 in
set_option maxHeartbeats 1000000 in
/-- Universal logical append at the shared primitive. All old entries occur in
    their original order, followed by exactly one normalized deterministic ID.
    Only separation of the occupied/next cells from the header is required. -/
theorem registryAppend (s : State) (id : Nat)
    (separate : ∀ i, i≤Shared.norm (s.loadSlot 3) → Shared.norm (dynamicArrayStorageSlot 3 i)≠3) :
    registryWords (appended s id) (Shared.norm (s.loadSlot 3)+1)=
      registryWords s (Shared.norm (s.loadSlot 3))++[Shared.norm id] := by
  have normalized : dynamicArrayStorageSlot 3 (Shared.norm (s.loadSlot 3))=
      dynamicArrayStorageSlot 3 (s.loadSlot 3) := by
    simp only [dynamicArrayStorageSlot,Shared.norm,Nat.mod_mod]
  have next := separate (Shared.norm (s.loadSlot 3)) (Nat.le_refl _)
  rw [normalized] at next
  have final := last s id next
  unfold registryWords
  rw [List.range_succ,List.map_append]
  simp only [List.map_cons,List.map_nil,normalized,final]
  apply congrArg (fun words : List Nat => words++[Shared.norm id])
  apply List.map_congr_left
  intro i member
  exact priorIndex s id i (List.mem_range.mp member) (separate i (Nat.le_of_lt (List.mem_range.mp member)))

/-- An accepted event emission cannot change the registry or any other storage
    word. It appends exactly one event, for arbitrary encodable event arguments. -/
theorem emitAccepted (c : Context) (r post : Runtime) (name : String) (values : List Value)
    (accepted : r.emitEvent c name values=.ok post) :
    post.state.storage=r.state.storage ∧ post.state.events.length=r.state.events.length+1 := by
  let tagged := values.map Value.untagFixedBytes
  let event? : Option Event := do
    if name=="#yul.log4" || name=="#yul.log2" then
      let data::indexed := tagged | none
      guard (indexed.length==(if name=="#yul.log2" then 2 else 4))
      let bytes ← data.asBytes?
      let topics ← indexed.mapM Value.asWord?
      return {name,indexed,data:=[data],topics,dataBytes:=bytes}
    let decl ← c.eventDecl? name
    if decl.fields.isEmpty && decl.topic?.isNone then
      return {name,indexed:=tagged.take decl.indexedCount,data:=tagged.drop decl.indexedCount}
    let encoded ← decl.encodeFields? tagged
    return {name,indexed:=encoded.indexedValues,data:=encoded.dataValues,topics:=encoded.topics,dataBytes:=encoded.dataBytes}
  change (match event? with
    | some event => Except.ok {r with state:={r.state with events:=r.state.events++[event],worldMutatedSinceAdoption:=true}}
    | none => Except.error RevertData.typeMismatch)=Except.ok post at accepted
  cases h : event? with
  | none => rw [h] at accepted; cases accepted
  | some event =>
    rw [h] at accepted
    cases accepted
    exact ⟨rfl,by simp⟩
/-- A raw prior-state boundary: the next physical array cell aliases its own
    header. This is not claimed reachable from deployment. -/
private def aliasIndex : Nat := (2^256+3-dynamicArrayDataSlot 3)%2^256
private def aliasWitness : Option Bool := do
  let c := {Inv45.model.core.context with sender:=2,self:=4,value:=0,blockEnv:={Inv45.model.core.context.blockEnv with timestamp:=1}}
  let s := State.empty.storeSlot 3 aliasIndex
  let question := Value.tuple [.bytes [],.bytes [],.word 0,.word 0,.word 1,.int 0,.int 1,.bytes []]
  let tree ← Inv45.model.callTargetWithContextTree 50000 (.name "createQuestion") c s
    [question,.dynamicArray []]
  let .ok (.returned post [.word id]) := SolI.runWith [] tree | none
  return dynamicArrayStorageSlot 3 aliasIndex==3 && post.loadSlot 3==aliasIndex+1 &&
    post.loadSlot (dynamicArrayStorageSlot 3 aliasIndex)!=id
set_option maxHeartbeats 6000000 in
/-- A normally returning real public call alone does not establish a logical
    append on arbitrary raw stores. A reachable registry invariant is necessary. -/
theorem rawStateAlias : aliasWitness=some true := by native_decide
end Qst01.Creation

private def nativeDecideAxiom (env : Lean.Environment) (name : Lean.Name) : Bool :=
  name.components.contains `_native &&
    (name.components.contains `native_decide || name.components.contains `bv_decide) &&
    match env.find? name with
    | some (.axiomInfo info) => info.type.isAppOfArity ``Eq 3 &&
        info.type.getArg! 0 == .const ``Bool [] && info.type.getArg! 2 == .const ``Bool.true []
    | _ => false
open Lean in
run_cmd
  for name in #[``Qst01.Creation.push,``Qst01.Creation.pushAccepted,
    ``Qst01.Creation.pushStatement,``Qst01.Creation.generatedPushStatement,
    ``Qst01.Creation.publicSuffix,``Qst01.Creation.count,``Qst01.Creation.last,
    ``Qst01.Creation.untouched,``Qst01.Creation.prior,``Qst01.Creation.emitAccepted,``Qst01.Creation.rawStateAlias,``Qst01.Creation.arrayIndexInjective,``Qst01.Creation.priorIndex,``Qst01.Creation.registryAppend] do
   for dep in ← collectAxioms name do
    unless #[``propext,``Classical.choice,``Quot.sound].contains dep || nativeDecideAxiom (← getEnv) dep do
      throwError "Unexpected current creation-append axiom {dep}"
#print axioms Qst01.Creation.pushAccepted
#print axioms Qst01.Creation.emitAccepted

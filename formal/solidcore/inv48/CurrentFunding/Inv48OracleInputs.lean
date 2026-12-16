import Inv48AggregateBody
open SolidCore.Solidity SolidCore.Solidity.Source EvmCompiler.Simulation Inv32Division
namespace Inv48.CurrentOracleInputs
open Inv08 CurrentClone CurrentAggregateBody
set_option maxRecDepth 65536
set_option maxHeartbeats 4000000

def wire (uid : Nat) : List Source.Byte :=
  wordToBytesBE selectorBytes 2603245787 ++ wordToBytesBE wordBytes uid

theorem target (c : Context) (r : Runtime) (pool : Nat)
    (read : r.lookupLocal? poolView=some (.word pool)) :
    (Source.Expr.var poolView).evalWithRuntimeByContext c r=.ok (.word pool,r) := by
  have E := localReads c r poolView pool read 2 (by decide)
  change Source.Expr.evalFuel 2 c r (.var poolView)=_ at E
  unfold Source.Expr.evalWithRuntimeByContext Source.Expr.eval
  change SolI.foldExpr 2 c (Source.Expr.evalFuel 2 c r (.var poolView)) = _
  rw [E]
  rfl

theorem calldata (c : Context) (r : Runtime) (uid : Nat)
    (fit : uid<2^248)
    (read : r.lookupLocal? universeView=some (.word uid)) :
    CurrentAggregate.oracleData.evalWithRuntimeByContext c r=.ok (.bytes (wire uid),r) := by
  have U := castBits (localReads c r universeView uid read) 248 (by decide) (by decide) fit
  unfold Source.Expr.evalWithRuntimeByContext Source.Expr.eval CurrentAggregate.oracleData
  change SolI.foldExpr 7 c (Source.Expr.evalFuel 7 c r (.encode .withSelector (some (.word 2603245787)) [] [.uint256] [.castOp .uintCast 248 (.var universeView)])) = _
  rw [Source.Expr.evalFuel]
  simp only [Source.Expr.evalListFuel]
  rw [Source.Expr.evalFuel]
  simp only [CurrentClone.bindPure]
  rw [U _ (by decide)]
  simp only [CurrentClone.bindPure]
  have M : r.materializeForValueUseList c [.word uid]=.ok [.word uid] := by
    simp only [Runtime.materializeForValueUseList,Runtime.materializeForValueUse,
      Runtime.materializeForValueUseFuel,Bind.bind,Except.bind]
  have A : abiEncodeValues? [.uint256] [.word uid]=some (wordToBytesBE wordBytes uid) := by
    simp only [abiEncodeValues?,Ty.listAbiHeadWords?,Ty.abiHeadWords?,Ty.isDynamicAbi,
      abiEncodeValuesAux?,abiEncodeStaticValue?,abiStaticBytes?,Ty.staticAbiHeadWords?,
      Bool.false_eq_true,ite_false,Bind.bind,Option.bind,
      List.append_nil]
  change SolI.foldExpr 7 c (do
    let args ← liftM (r.materializeForValueUseList c [.word uid])
    match abiEncodeValues? [.uint256] args with
    | some bs => pure (Value.bytes (wordToBytesBE selectorBytes 2603245787 ++ bs),r)
    | none => throw (SolidityFailure.revert RevertData.typeMismatch)) = _
  rw [M]
  simp only [CurrentClone.liftPure,CurrentClone.bindPure,A]
  rfl

/-- The actual getter checkpoints supply both oracle operands. -/
theorem inputs (c : Context) (r : Runtime) :
    let base := (oracleBase c r).declareLocal CurrentGetters.tmp (.word 0)
    (Source.Expr.var poolView).evalWithRuntimeByContext c base=
      .ok (.word (poolValue c (start r)),base) ∧
    CurrentAggregate.oracleData.evalWithRuntimeByContext c base=
      .ok (.bytes (wire (universeValue c (start r))),base) := by
  dsimp only
  constructor
  · apply target
    simp [oracleBase,prefixState,poolState,start,CurrentGetters.entry,CurrentClone.post,
        CurrentClone.bytes,Runtime.allocMemory,Runtime.declareLocal,Runtime.pushScope,
        Runtime.lookupLocal?,LocalEnv.declare,LocalEnv.lookup?,Frame.lookup?,
        poolView,universeView,CurrentGetters.tmp]
  · apply calldata _ _ _ (Nat.mod_lt _ (by decide))
    exact Inv48.MainExecution.lookup_declare_other _ _ _ _ (by decide)
      |>.trans (Inv48.MainExecution.lookup_declare_self _ _ _)

/-- Encoding always produces normalized bytes; no wire-cleanliness premise. -/
theorem word_clean (size value : Nat) :
    (wordToBytesBE size value).map normByte=wordToBytesBE size value := by
  induction size generalizing value with
  | zero => rfl
  | succ size ih =>
    simp only [wordToBytesBE,List.map_append,List.map_cons,List.map_nil,ih,
      normByte,Shared.Account.byte,Nat.mod_mod]

theorem wire_clean (uid : Nat) : (wire uid).map normByte=wire uid := by
  simp only [wire,List.map_append,word_clean]

/-- Whole aggregate execution with target and calldata computed from clone bytes.
Responder match, self-dispatch exclusion, reply success and decoding stay explicit. -/
theorem bodyRun (t : FunctionTable) (linked : Links t) (n : Nat) (c : Context) (r : Runtime)
    (size : (CurrentClone.bytes c r).length=141) (value : Nat) (rows : ScriptedResponder)
    (out : CallResponse) (fit : value<R)
    (away : wordEq (poolValue c (start r)) c.self=false)
    (ok : out.success=true)
    (ans : rows.answerCall? (snapshotWorld c r.state)
      (buildCallRequest c .staticcall (poolValue c (start r))
        (wire (universeValue c (start r))) 0 none)=some out)
    (decoded : abiDecodeValuesExcept? [.uint256]
      ((byteArrayToBytes out.returnData).map normByte)=.ok [.word value]) :
    (Stmt.eval (n+60) t c (CurrentGetters.entry r) CurrentAggregateBody.body).runWith rows=
      .ok (.returned (CurrentGetters.entry (CurrentAggregate.wordReply c
        (CurrentClone.post c (CurrentClone.post c r)) (poolValue c (start r))
        (wire (universeValue c (start r))) out)) [.word value]) := by
  obtain ⟨read,data⟩ := inputs c r
  exact CurrentAggregateBody.bodyRun t linked n c r size _ value rows out _ data
    (wire_clean _) read fit
    (lt_trans (Nat.mod_lt _ (by decide)) (by decide : 2^160<R)) away ok ans decoded
/-- The caller consumes the derived oracle operands at its own entered
runtime and checked context. The responder world is that actual caller's world. -/
theorem callerRun (t : FunctionTable) (linked : Links t) (fn : InternalFunction)
    (n : Nat) (c : Context) (r : Runtime) (targets : List String)
    (rows : ScriptedResponder) (value : Nat) (out : CallResponse)
    (found : t.lookup? key=some fn) (ps : fn.params=[])
    (rs : fn.returns=[⟨"_ret0",.uint256,false⟩]) (source : fn.body=body)
    (size : (CurrentClone.bytes {c with checked:=true} {r with locals:=[]}).length=141)
    (fit : value<R)
    (away : wordEq (poolValue {c with checked:=true} (start {r with locals:=[]})) c.self=false)
    (ok : out.success=true)
    (ans : rows.answerCall? (snapshotWorld {c with checked:=true} r.state)
      (buildCallRequest {c with checked:=true} .staticcall
        (poolValue {c with checked:=true} (start {r with locals:=[]}))
        (wire (universeValue {c with checked:=true} (start {r with locals:=[]}))) 0 none)=some out)
    (decoded : abiDecodeValuesExcept? [.uint256]
      ((byteArrayToBytes out.returnData).map normByte)=.ok [.word value]) :
    (Stmt.eval (n+61) t c r (.internalCall targets key [])).runWith rows=
      (internalCallAssign (CurrentAggregate.wordReply c (post c (post c r))
        (poolValue {c with checked:=true} (start {r with locals:=[]}))
        (wire (universeValue {c with checked:=true} (start {r with locals:=[]}))) out)
        targets [.word value]).runWith rows := by
  apply CurrentAggregateBody.callerRun t fn n c r targets rows _ value _ out found ps rs source
  exact bodyRun t linked n {c with checked:=true} {r with locals:=[]} size value rows out fit away ok ans decoded

/-- Keep the actual quote binding, cell and allocation frontier after the
aggregate, so later ceilDiv and field writes can consume them directly. The
adopted oracle response may change the world; no world identity is inferred. -/
theorem callerCell (c : Context) (caller after : Runtime) (rows : ScriptedResponder)
    (target : String) (old value root id a rep b d : Nat) (data : List Source.Byte) (out : CallResponse)
    (destination : caller.lookupLocal? target=some (.word old))
    (different : "quote"≠target) (binding : caller.lookupLocal? "quote"=some (.memoryRef id))
    (cell : caller.loadMemory? id=some (Inv48.MainExecution.quoteTuple a rep b d))
    (earlier : id<caller.nextMemory)
    (run : (internalCallAssign (CurrentAggregate.wordReply c (post c (post c caller)) root data out)
      [target] [.word value]).runWith rows=.ok (.normal after)) :
    after.lookupLocal? "quote"=some (.memoryRef id) ∧
      after.loadMemory? id=some (Inv48.MainExecution.quoteTuple a rep b d) ∧
      id<after.nextMemory := by
  let base := CurrentAggregate.wordReply c (post c (post c caller)) root data out
  have prior : base.lookupLocal? target=some (.word old) := destination
  have savedCell : base.loadMemory? id=some (Inv48.MainExecution.quoteTuple a rep b d) := by
    change (post c (post c caller)).loadMemory? id=_
    rw [CurrentCloneFrames.two_allocations c caller id earlier,cell]
  change (match base.assignNamedValuesRef? [target] [.word value] with
    | some updated => (pure (.normal updated) : SolI Result)
    | none => pure (.reverted base .typeMismatch)).runWith rows=.ok (.normal after) at run
  cases assigned : base.assignNamedValuesRef? [target] [.word value] with
  | none => rw [assigned] at run; cases run
  | some next =>
    rw [assigned] at run
    change (Except.ok (Result.normal next) : Except ResponderFailure Result)=Except.ok (Result.normal after) at run
    have same : next=after := Result.normal.inj (Except.ok.inj run)
    subst next
    obtain ⟨memory,locals⟩ := Inv48.MainExecution.single_word_return_frame base target old value after prior assigned
    have write : base.assignLocal? target (.word value)=some after := by
      simp only [Runtime.assignNamedValuesRef?,Runtime.assignLocalRefAware?] at assigned
      change (match base.assignLocal? target (.word value) with
        | some updated => some updated | none => none)=some after at assigned
      cases found : base.assignLocal? target (.word value) <;> simp_all
    refine ⟨(locals "quote" different).trans binding,?_,?_⟩
    · unfold Runtime.loadMemory? at savedCell ⊢
      rwa [memory]
    · rw [(Inv48.MainExecution.assign_word_allocation _ _ _ _ _ prior write).1]
      change id<caller.nextMemory+1+1
      omega
end Inv48.CurrentOracleInputs
#print axioms Inv48.CurrentOracleInputs.target
#print axioms Inv48.CurrentOracleInputs.calldata

#print axioms Inv48.CurrentOracleInputs.inputs
#print axioms Inv48.CurrentOracleInputs.word_clean
#print axioms Inv48.CurrentOracleInputs.wire_clean
#print axioms Inv48.CurrentOracleInputs.bodyRun
#print axioms Inv48.CurrentOracleInputs.callerRun
#print axioms Inv48.CurrentOracleInputs.callerCell

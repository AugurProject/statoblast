import Inv48MemoryExecution
open SolidCore.Solidity SolidCore.Solidity.Source EvmCompiler.Simulation
namespace Inv48.CurrentAggregate
set_option maxRecDepth 65536
set_option maxHeartbeats 5000000
theorem copyClean (n : Nat) (t : FunctionTable) (c : Context) (r next : Runtime)
    (dst src : String) (old v : Nat) (d : r.lookupLocal? dst = some (.word old))
    (fit : v<Inv32Division.R) (s : r.lookupLocal? src = some (.word v)) (u : r.assignLocal? dst (.word v) = some next) :
    Stmt.eval (n+1) t c r (.assign (.var dst) (.castOp .uintCleanup 256 (.var src))) = pure (.normal next) := by
  have ds : r.lookupMemoryRef? dst = none := by simp [Runtime.lookupMemoryRef?,d]
  have ss : r.lookupStorageBase? src = none := by simp [Runtime.lookupStorageBase?,s]
  have read : Expr.eval c r (.castOp .uintCleanup 256 (.var src)) = pure (.word v,r) :=
    Inv32Guards.clean _ _ _ _ _ fit (Inv32Guards.readWord _ _ _ _ _ s)
  have resolved := Inv32Writes.resolve c r dst old d
  have written : (ResolvedLValue.local dst).write c r (.word v) = .ok next := by simp [ResolvedLValue.write,u]
  rw [Stmt.eval]; dsimp only
  simp only [ds,LValue.wantsMemoryRefRhs,Option.isSome_none,ite_false,Bool.false_eq_true,read]
  change (do match ← ((LValue.var dst).resolveWithRuntime c r).caught with
    | .ok (target,r') => match target.write c r' (.word v) with
      | .ok updated => pure (Result.normal updated)
      | .error err => pure (Result.reverted r err)
    | .error err => pure (Result.reverted r err)) = _
  rw [resolved]
  change (match (ResolvedLValue.local dst).write c r (.word v) with
    | .ok updated => (pure (Result.normal updated) : SolI Result)
    | .error err => pure (Result.reverted r err)) = _
  rw [written]

/-- Static call through the evaluated target with calldata `data`, storing the
cleaned `uint256` reply in the generated temporary local. -/
def readWord (target data : Source.Expr) : Source.Stmt := .tryExternalCall .staticcall target data
  (.word 0) none false false [⟨"__ext0",.uint256,false⟩] [.uint 256]
  (.assign (.var "_sol_hoist_0") (.castOp .uintCleanup 256 (.var "__ext0"))) []

def wordReply (c : Context) (r : Runtime) (root : Nat) (bytes : List Source.Byte) (out : EvmCompiler.Simulation.CallResponse) :=
  ({ r with state := adoptWorld out.postWorld c r.state }).recordExternalInteraction
    (.lowLevelCall (decodeCallResponse out .staticcall root bytes 0 none))

theorem readWordRun (n : Nat) (t : FunctionTable) (c : Context) (r : Runtime) (root addr : Nat)
    (rows : ScriptedResponder) (out : EvmCompiler.Simulation.CallResponse)
    (target data : Source.Expr) (bytes : List Source.Byte) (E : data.evalWithRuntimeByContext c r=.ok (.bytes bytes,r))
    (clean : bytes.map normByte=bytes)
    (read : target.evalWithRuntimeByContext c r=.ok (.word root,r))
    (fit : addr<Inv32Division.R) (size : root<Inv32Division.R) (away : wordEq root c.self=false) (ok : out.success=true)
    (ans : rows.answerCall? (snapshotWorld c r.state) (buildCallRequest c .staticcall root bytes 0 none)=some out)
    (decoded : abiDecodeValuesExcept? [.uint256] ((byteArrayToBytes out.returnData).map normByte)=.ok [.word addr])
    (old : r.lookupLocal? "_sol_hoist_0"=some (.word 0)) (next : Runtime)
    (written : ((wordReply c r root bytes out).withFrame [("__ext0",.word addr)]).assignLocal? "_sol_hoist_0" (.word addr)=some next) :
    (Stmt.eval (n+2) t c r (readWord target data)).runWith rows=.ok (.normal next.popScope) := by
  let inner := (wordReply c r root bytes out).withFrame [("__ext0",.word addr)]
  have prior : inner.lookupLocal? "_sol_hoist_0"=some (.word 0) := old
  have copy := copyClean n t c inner next "_sol_hoist_0" "__ext0" 0 addr prior fit rfl written
  have Z : (Source.Expr.word 0).evalWithRuntimeByContext c r = .ok (.word 0,r) := rfl
  unfold readWord
  rw [Stmt.eval]
  simp only [read,Z,E,Value.expectWord,Value.asBytes?,show Shared.norm root=root from Nat.mod_eq_of_lt size,
    clean,show Shared.norm 0=0 by rfl,selfDispatchKindOk,away,Bool.false_and,
    Bool.not_false,Bool.and_false,Bool.false_or,Bool.false_eq_true,ite_false]
  unfold selfDispatchCall
  simp only [selfDispatchKindOk,away,Bool.and_false,Bool.false_eq_true,ite_false]
  unfold emitLowLevelCall
  simp only [Bind.bind,EvmCompiler.Simulation.Interaction.bind,SolI.runWith,ans]
  have success : (decodeCallResponse out .staticcall root bytes 0 none).success=true := ok
  have ret : abiDecodeValuesExcept? [.uint256] ((decodeCallResponse out .staticcall root bytes 0 none).output.map normByte)=.ok [.word addr] := decoded
  simp only [success,ite_true,List.map_cons,List.map_nil,ret]
  have accept : AbiCleanups.acceptOrUnspecified [.uint 256] [.word addr]=true := by
    simp [AbiCleanups.acceptOrUnspecified,AbiCleanups.accept,AbiCleanup.accepts,Shared.norm]
    exact decide_eq_true (Nat.mod_lt addr (by decide : 0 < Shared.wordModulus))
  have frame : BindingDecl.bindArgs? [⟨"__ext0",.uint256,false⟩] [.word addr]=some [("__ext0",.word addr)] := rfl
  simp only [accept,ite_true,frame]
  change SolI.runWith rows (Stmt.eval (n+1) t c inner (.assign (.var "_sol_hoist_0") (.castOp .uintCleanup 256 (.var "__ext0"))) >>= fun result =>
    pure (result.mapRuntime Runtime.popScope))=_
  rw [copy];rfl

/-- A failed external call can complete normally through a catch handler.
The current aggregate does not supply such a handler. -/
theorem caught_failure (n : Nat) (t : FunctionTable) (c : Context) (r : Runtime) (root : Nat)
    (rows : ScriptedResponder) (out : CallResponse) (target data : Source.Expr)
    (bytes : List Source.Byte)
    (E : data.evalWithRuntimeByContext c r = .ok (.bytes bytes,r))
    (clean : bytes.map normByte = bytes)
    (read : target.evalWithRuntimeByContext c r = .ok (.word root,r))
    (size : root < Inv32Division.R) (away : wordEq root c.self = false)
    (failed : out.success = false)
    (ans : rows.answerCall? (snapshotWorld c r.state)
      (buildCallRequest c .staticcall root bytes 0 none) = some out)
    (clauses : List TryCatchClause) (frame : Frame)
    (handler : TryCatchClause.findMatch? ((byteArrayToBytes out.returnData).map normByte)
      clauses = some (frame,.skip)) :
    (Stmt.eval (n+2) t c r (.tryExternalCall .staticcall target data (.word 0) none false false
      [⟨"__ext0",.uint256,false⟩] [.uint 256] .skip clauses)).runWith rows =
      .ok (.normal (wordReply c r root bytes out)) := by
  have Z : (Source.Expr.word 0).evalWithRuntimeByContext c r = .ok (.word 0,r) := rfl
  rw [Stmt.eval]
  simp only [read,Z,E,Value.expectWord,Value.asBytes?,show Shared.norm root=root from Nat.mod_eq_of_lt size,
    clean,show Shared.norm 0=0 by rfl,selfDispatchKindOk,away,Bool.false_and,
    Bool.not_false,Bool.and_false,Bool.false_or,Bool.false_eq_true,ite_false]
  unfold selfDispatchCall
  simp only [selfDispatchKindOk,away,Bool.and_false,Bool.false_eq_true,ite_false]
  unfold emitLowLevelCall
  simp only [Bind.bind,EvmCompiler.Simulation.Interaction.bind,SolI.runWith,ans]
  have fail : (decodeCallResponse out .staticcall root bytes 0 none).success = false := failed
  simp only [fail,Bool.false_eq_true,ite_false]
  simp only [show (decodeCallResponse out .staticcall root bytes 0 none).output =
    byteArrayToBytes out.returnData from rfl,handler]
  rw [Stmt.eval]
  rfl

/-- Adoption updates the world, not the caller's typed memory or local frame. -/
theorem reply_frame (c : Context) (r : Runtime) (root : Nat) (bytes : List Source.Byte)
    (out : CallResponse) :
    (wordReply c r root bytes out).memory = r.memory ∧
    (wordReply c r root bytes out).locals = r.locals ∧
    (wordReply c r root bytes out).nextMemory = r.nextMemory ∧
    (wordReply c r root bytes out).nextMemoryByte = r.nextMemoryByte := by
  exact ⟨rfl,rfl,rfl,rfl⟩

/-- The generated aggregate has no catch clauses. Revert classification cannot
manufacture a handler, even for Error(string) or Panic(uint256) payloads. -/
theorem no_catch (bytes : List Source.Byte) : TryCatchClause.findMatch? bytes [] = none := by
  unfold TryCatchClause.findMatch?
  cases revertClassify bytes <;> rfl

/-- The no-handler failure path of the actual oracle statement reverts;
it cannot proceed to the aggregate return or the REP guard. -/
theorem uncaught_failure (n : Nat) (t : FunctionTable) (c : Context) (r : Runtime) (root : Nat)
    (rows : ScriptedResponder) (out : CallResponse) (target data : Source.Expr)
    (bytes : List Source.Byte)
    (E : data.evalWithRuntimeByContext c r = .ok (.bytes bytes,r))
    (clean : bytes.map normByte = bytes)
    (read : target.evalWithRuntimeByContext c r = .ok (.word root,r))
    (size : root < Inv32Division.R) (away : wordEq root c.self = false)
    (failed : out.success = false)
    (ans : rows.answerCall? (snapshotWorld c r.state)
      (buildCallRequest c .staticcall root bytes 0 none) = some out)
 :
    (Stmt.eval (n+2) t c r (readWord target data)).runWith rows =
      .ok (.reverted (wordReply c r root bytes out)
        (RevertData.fromRawBytes ((byteArrayToBytes out.returnData).map normByte))) := by
  unfold readWord
  have Z : (Source.Expr.word 0).evalWithRuntimeByContext c r = .ok (.word 0,r) := rfl
  rw [Stmt.eval]
  simp only [read,Z,E,Value.expectWord,Value.asBytes?,show Shared.norm root=root from Nat.mod_eq_of_lt size,
    clean,show Shared.norm 0=0 by rfl,selfDispatchKindOk,away,Bool.false_and,
    Bool.not_false,Bool.and_false,Bool.false_or,Bool.false_eq_true,ite_false]
  unfold selfDispatchCall
  simp only [selfDispatchKindOk,away,Bool.and_false,Bool.false_eq_true,ite_false]
  unfold emitLowLevelCall
  simp only [Bind.bind,EvmCompiler.Simulation.Interaction.bind,SolI.runWith,ans]
  have fail : (decodeCallResponse out .staticcall root bytes 0 none).success = false := failed
  simp only [fail,Bool.false_eq_true,ite_false]
  rw [no_catch]
  rfl

/-- Concrete scalar success write. Unlike a checkpoint premise, the assignment
is computed from the declaration and the external-return frame. -/
theorem declared_write (c : Context) (r : Runtime) (root addr : Nat) (bytes : List Source.Byte)
    (out : CallResponse) :
    let before := wordReply c (r.declareLocal "_sol_hoist_0" (.word 0)) root bytes out
    (before.withFrame [("__ext0",.word addr)]).assignLocal? "_sol_hoist_0" (.word addr) =
      some ((wordReply c r root bytes out).declareLocal "_sol_hoist_0" (.word addr)
        |>.withFrame [("__ext0",.word addr)]) := by
  cases h : r.locals <;>
    simp [wordReply,Runtime.recordExternalInteraction,Runtime.declareLocal,Runtime.withFrame,
      Runtime.assignLocal?,Runtime.lookupLocal?,LocalEnv.lookup?,Frame.lookup?,
      LocalEnv.assign?,Frame.assign?,Value.coerceLike?,LocalEnv.declare,h]

/-- Execute the oracle segment from its actual scalar declaration. Both the
success write and the post-call local value are conclusions. -/
theorem declared_oracle (n : Nat) (t : FunctionTable) (c : Context) (base : Runtime)
    (root addr : Nat) (rows : ScriptedResponder) (out : CallResponse)
    (target data : Source.Expr) (bytes : List Source.Byte)
    (E : data.evalWithRuntimeByContext c (base.declareLocal "_sol_hoist_0" (.word 0)) =
      .ok (.bytes bytes,base.declareLocal "_sol_hoist_0" (.word 0)))
    (clean : bytes.map normByte = bytes)
    (read : target.evalWithRuntimeByContext c (base.declareLocal "_sol_hoist_0" (.word 0)) =
      .ok (.word root,base.declareLocal "_sol_hoist_0" (.word 0)))
    (fit : addr < Inv32Division.R) (size : root < Inv32Division.R)
    (away : wordEq root c.self = false) (ok : out.success = true)
    (ans : rows.answerCall? (snapshotWorld c base.state)
      (buildCallRequest c .staticcall root bytes 0 none) = some out)
    (decoded : abiDecodeValuesExcept? [.uint256]
      ((byteArrayToBytes out.returnData).map normByte) = .ok [.word addr]) :
    (Stmt.eval (n+2) t c (base.declareLocal "_sol_hoist_0" (.word 0))
      (readWord target data)).runWith rows =
      .ok (.normal ((wordReply c base root bytes out).declareLocal "_sol_hoist_0" (.word addr))) := by
  have run := readWordRun n t c (base.declareLocal "_sol_hoist_0" (.word 0)) root addr rows out
    target data bytes E clean read fit size away ok ans decoded
    (Inv48.MainExecution.lookup_declare_self _ _ _) _ (declared_write c base root addr bytes out)
  simpa only [Runtime.withFrame,Runtime.popScope,List.drop_succ_cons,List.drop_zero] using run

/-- The REP guard's cell and quote binding survive this executed oracle segment,
even when the responder supplies a different adopted world. -/
theorem oracle_quote_frame (c : Context) (base : Runtime) (root addr id a rep b d : Nat)
    (bytes : List Source.Byte) (out : CallResponse)
    (binding : base.lookupLocal? "quote" = some (.memoryRef id))
    (cell : base.loadMemory? id = some (Inv48.MainExecution.quoteTuple a rep b d)) :
    let after := (wordReply c base root bytes out).declareLocal "_sol_hoist_0" (.word addr)
    after.lookupLocal? "quote" = some (.memoryRef id) ∧
      after.loadMemory? id = some (Inv48.MainExecution.quoteTuple a rep b d) := by
  refine ⟨?_,cell⟩
  exact (Inv48.MainExecution.lookup_declare_other _ "_sol_hoist_0" "quote" _ (by decide)).trans binding

/-- The actual return epilogue restores the caller's frame before assigning its
scalar destination. Memory comes from the callee, not from its adopted world. -/
theorem returned_frame (fn : InternalFunction) (caller callee after : Runtime)
    (target : String) (old value : Nat) (trace : Interaction.Transcript)
    (returns : fn.returns = [⟨"_ret0",.uint256,false⟩])
    (destination : caller.lookupLocal? target = some (.word old))
    (run : Interaction.Executes (internalCallFinish fn [target] caller.locals
      (.returned callee [.word value])) trace (.ok (.normal after))) :
    trace = [] ∧ after.memory = callee.memory ∧
      after.lookupLocal? target = some (.word value) ∧
      ∀ other, other ≠ target → after.lookupLocal? other = caller.lookupLocal? other := by
  have coerce : coerceReturnBindingsRef fn.returns callee [.word value] = .ok [.word value] := by
    rw [returns]
    simp [coerceReturnBindingsRef,coerceReturnBindingsRef.coerce,
      Runtime.derefMemoryValueDeep,Runtime.derefMemoryValueWithFuel,Ty.coerceValue?,Bind.bind,Except.bind]
  simp only [internalCallFinish,List.isEmpty_cons,Bool.false_eq_true,ite_false,coerce] at run
  obtain ⟨empty,assigned⟩ := Inv48.MainExecution.assign_normal_writeback _ _ _ _ _ rfl run
  let restored := { callee with locals := caller.locals }
  have dst : restored.lookupLocal? target = some (.word old) := destination
  have framed := Inv48.MainExecution.single_word_return_frame restored target old value after dst assigned
  refine ⟨empty,framed.1,?_,framed.2⟩
  have write : restored.assignLocal? target (.word value) = some after := by
    simp only [Runtime.assignNamedValuesRef?,Runtime.assignLocalRefAware?] at assigned
    change (match restored.assignLocal? target (.word value) with
      | some updated => some updated | none => none) = some after at assigned
    cases found : restored.assignLocal? target (.word value) <;> simp_all
  exact Inv48.MainExecution.assign_word_lookup _ _ _ _ _ dst write

/-- The caller's actual REP guard interpretation follows through scalar
return coercion and assignment, provided the callee retained the quote cell.
That cell premise is intentionally not a whole-aggregate preservation proof. -/
theorem returned_rep_guard (fn : InternalFunction) (context : Context)
    (caller callee after : Runtime) (target : String) (old value id a rep b d : Nat)
    (trace : Interaction.Transcript)
    (returns : fn.returns = [⟨"_ret0",.uint256,false⟩])
    (destination : caller.lookupLocal? target = some (.word old))
    (different : "quote" ≠ target)
    (binding : caller.lookupLocal? "quote" = some (.memoryRef id))
    (cell : callee.loadMemory? id = some (Inv48.MainExecution.quoteTuple a rep b d))
    (repFit : rep < Inv32Division.R)
    (run : Interaction.Executes (internalCallFinish fn [target] caller.locals
      (.returned callee [.word value])) trace (.ok (.normal after))) :
    after.lookupLocal? target = some (.word value) ∧
      Inv48.MainExecution.AuthenticatesBound context after
        Inv48.MainExecution.pinnedRepCond rep (2^128-1) := by
  obtain ⟨_,memory,targetRead,others⟩ := returned_frame fn caller callee after target old value trace
    returns destination run
  refine ⟨targetRead,Inv48.MainExecution.rep_guard_from_cell context after id a rep b d
    ((others "quote" different).trans binding) ?_ repFit⟩
  unfold Runtime.loadMemory? at cell ⊢
  rwa [memory]

def oracleData : Source.Expr := .encode .withSelector (some (.word 2603245787)) []
  [.uint256] [.castOp .uintCast 248 (.var "#view42413")]

def oracleSite (body : Source.Stmt) : Bool :=
  match Inv48.MainExecution.atPath body [1,0,7] with
  | some (.tryExternalCall .staticcall (.var "#view42410")
      (.encode .withSelector (some (.word 2603245787)) [] [.uint256]
        [.castOp .uintCast 248 (.var "#view42413")])
      (.word 0) none false false [⟨"__ext0",.uint256,false⟩] [.uint 256]
      (.assign (.var "_sol_hoist_0") (.castOp .uintCleanup 256 (.var "__ext0"))) []) => true
  | _ => false

theorem oracle_site_sound (body : Source.Stmt) (valid : oracleSite body = true) :
    Inv48.MainExecution.atPath body [1,0,7] =
      some (readWord (.var "#view42410") oracleData) := by
  unfold oracleSite at valid
  split at valid
  · assumption
  · contradiction

#eval match SolidCore.Solidity.TypeCheck.CheckedInput.contract
    SolidCore.Solidity.Target77_2.importedSourceUnit "SharedPoolPriceFeed" with
  | .error _ => "FAIL aggregate translation"
  | .ok model => match model.core.table.lookup? "__internal_aggregateExposureAttoEth()#[]" with
    | none => "FAIL aggregate registration"
    | some fn => if oracleSite fn.body then "CURRENT_AGGREGATE_ORACLE_SITE_PASS"
        else "FAIL aggregate oracle site"

#print axioms oracle_site_sound
#print axioms copyClean
#print axioms readWordRun
#print axioms reply_frame
#print axioms caught_failure
#print axioms uncaught_failure
#print axioms no_catch
#print axioms declared_write
#print axioms declared_oracle
#print axioms oracle_quote_frame
#print axioms returned_rep_guard
#print axioms returned_frame
end Inv48.CurrentAggregate

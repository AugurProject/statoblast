import Inv48OracleInputs
import Inv48CloneSites
import Inv48CeilDivMemory
open SolidCore.Solidity SolidCore.Solidity.Source EvmCompiler.Simulation Inv32Division Inv32Shapes
namespace Inv48.CurrentRepMinimum
open Inv08 CurrentClone CurrentGetters
open CurrentAggregateBody (Links hoist hoistRun cleanup248 universeRet poolValue universeValue seqRun blockRun seqAppend runWithBind)
set_option maxRecDepth 65536
set_option maxHeartbeats 6000000
abbrev poolView := "#view42482"
abbrev universeView := "#view42485"
abbrev exposureView := "#view42486"
abbrev ceilRet := "_ret___library_Math_ceilDiv_0"
def key := "__internal_minimumToken2ReportAttoRep()#[]"
def getterPrefix : List Source.Stmt := [
  .varDecl .address tmp none,hoist .address CurrentAggregateBody.poolRet poolKey,
  .varDecl .address poolView (some (.var tmp)),
  .varDecl .uint256 tmp none,hoist .uint256 universeRet universeKey,
  .varDecl .uint256 universeView (some (.castOp .uintCleanup 248 (.var tmp)))]
def poolState (c : Context) (r : Runtime) :=
  ((post c r).declareLocal tmp (.word (poolValue c r))).declareLocal poolView (.word (poolValue c r))
def prefixState (c : Context) (r : Runtime) :=
  ((post c (poolState c r)).declareLocal tmp (.word (universeValue c r))).declareLocal universeView (.word (universeValue c r))
def oracleData : Source.Expr := .encode .withSelector (some (.word 2328446634)) []
  [.uint256] [.castOp .uintCast 248 (.var universeView)]
def ceilHoist (name : String) : Source.Stmt := .block [
  .varDecl .uint256 "_ic_arg_0" (some (.castOp .uintCleanup 256 (.var name))),
  .varDecl .uint256 "_ic_arg_1" (some (.ternary (.word 1) (.word 100) (.word 100))),
  .varDecl .uint256 ceilRet none,
  .captureReturn [ceilRet] (.internalCall [ceilRet] CurrentCeilDiv.ceilKey [.var "_ic_arg_0",.var "_ic_arg_1"]),
  .assign (.var tmp) (.var ceilRet)]
def tail : List Source.Stmt := [
  .varDecl .uint256 tmp none,CurrentAggregate.readWord (.var poolView) oracleData,
  .varDecl .uint256 exposureView (some (.castOp .uintCleanup 256 (.var tmp))),
  .varDecl .uint256 tmp none,ceilHoist exposureView,
  .returnValues [.castOp .uintCleanup 256 (.castOp .uintCast 256 (.var tmp))]]
def body : Source.Stmt := .block [.skip,.block [.block (getterPrefix ++ tail)]]
def start (r : Runtime) := (entry r).pushScope.pushScope.pushScope
def oracleBase (c : Context) (r : Runtime) := prefixState c (start r)
def afterOracle (c : Context) (r : Runtime) (root value : Nat) (wire : List Source.Byte) (out : CallResponse) :=
  (CurrentAggregate.wordReply c (oracleBase c r) root wire out).declareLocal tmp (.word value)

theorem prefixRun (t : FunctionTable) (linked : Links t) (n : Nat) (c : Context) (r : Runtime)
    (size : (bytes c r).length=141) :
    Stmt.evalList (n+57) t c r getterPrefix=pure (.normal (prefixState c r)) := by
  let p := poolValue c r
  let u := universeValue c r
  let p0 := r.declareLocal tmp (.word 0)
  let p1 := (post c r).declareLocal tmp (.word p)
  let pv := poolState c r
  let u1 := (post c pv).declareLocal tmp (.word u)
  obtain ⟨pf,pfound,pps,prs,pbody⟩ := linked.pool
  obtain ⟨uf,ufound,ups,urs,ubody⟩ := linked.universeGetter
  have PD : Stmt.eval (n+57) t c r (.varDecl .address tmp none)=pure (.normal p0) := by rw [Stmt.eval];dsimp only;rw [Source.Ty.defaultValue]
  have PC := hoistRun .address CurrentAggregateBody.poolRet poolKey n t c r p (by decide) (by rw [Source.Ty.defaultValue])
    (poolCall t linked.word linked.bound pf pfound pps prs pbody n c _ [CurrentAggregateBody.poolRet] size)
  have PV := Inv32Hoist.declEval (n+56) t c p1 poolView .address (.var tmp) p
    (localReads c p1 tmp p (Inv48.MainExecution.lookup_declare_self _ _ _) _ (Nat.le_succ _)) rfl
  have UD := Inv32FloorStart.zero (n+56) t c pv tmp
  have UC := hoistRun .uint256 universeRet universeKey n t c pv u (by decide) (by rw [Source.Ty.defaultValue])
    (universeCall t linked.word uf ufound ups urs ubody n c _ [universeRet] size)
  have UV := Inv32Hoist.declEval (n+56) t c u1 universeView .uint256 (.castOp .uintCleanup 248 (.var tmp)) u
    (cleanup248 c u1 tmp u (Nat.mod_lt _ (by decide)) (Inv48.MainExecution.lookup_declare_self _ _ _)) rfl
  unfold getterPrefix
  exact (Inv32FloorStart.seqStep _ _ _ _ _ _ _ PD).trans
    ((Inv32FloorStart.seqStep _ _ _ _ _ _ _ PC).trans ((Inv32FloorStart.seqStep _ _ _ _ _ _ _ PV).trans
    ((Inv32FloorStart.seqStep _ _ _ _ _ _ _ UD).trans ((Inv32FloorStart.seqStep _ _ _ _ _ _ _ UC).trans
    ((Inv32FloorStart.seqStep _ _ _ _ _ _ [] UV).trans (by rw [Stmt.evalList];rfl))))))

/-- The actual two-argument hoist computes its scalar; no premise supplies the
ceilDiv result. Its input is the observed exposure local. -/
theorem ceilHoistRun (t : FunctionTable)
    (ceilLinked : Inv32Library.LinkAt t CurrentCeilDiv.ceilKey [.word "a",.word "b"] [.word "_ret0"] CurrentCeilDiv.ceilShape.value)
    (uintLinked : Inv32Library.LinkAt t Inv32Bodies.ToUint.key [.flag "b"] [.word "u"] Inv32Bodies.ToUint.body)
    (n : Nat) (c : Context) (r : Runtime) (name : String) (x : Nat)
    (small : x<R) (read : r.lookupLocal? name=some (.word x))
    (different : name≠tmp) :
    Stmt.eval (n+17) t c (r.declareLocal tmp (.word 0)) (ceilHoist name)=
      pure (.normal (r.declareLocal tmp (.word (Inv03.ceilQuot x 100)))) := by
  let base := (r.declareLocal tmp (.word 0)).pushScope
  let a := base.declareLocal "_ic_arg_0" (.word x)
  let b := a.declareLocal "_ic_arg_1" (.word 100)
  let pre := b.declareLocal ceilRet (.word 0)
  let got := b.declareLocal ceilRet (.word (Inv03.ceilQuot x 100))
  let done := (((r.declareLocal tmp (.word (Inv03.ceilQuot x 100))).pushScope.declareLocal
    "_ic_arg_0" (.word x)).declareLocal "_ic_arg_1" (.word 100)).declareLocal ceilRet (.word (Inv03.ceilQuot x 100))
  have input : base.lookupLocal? name=some (.word x) := by
    exact (Inv48.MainExecution.lookup_push_scope _ _).trans
      ((Inv48.MainExecution.lookup_declare_other r tmp name (.word 0) different).trans read)
  have D0 := Inv32Hoist.declEval (n+15) t c base "_ic_arg_0" .uint256
    (.castOp .uintCleanup 256 (.var name)) x
    (Inv32Guards.clean _ _ _ _ _ small (Inv32Guards.readWord _ _ _ _ _ input)) rfl
  have D1 := Inv32Hoist.declEval (n+15) t c a "_ic_arg_1" .uint256
    (.ternary (.word 1) (.word 100) (.word 100)) 100 (by rfl) rfl
  have Z : Stmt.eval (n+16) t c b (.varDecl .uint256 ceilRet none)=pure (.normal pre) := by
    rw [Stmt.eval]; dsimp only; rw [Source.Ty.defaultValue]
  have call := CurrentCeilDiv.call t ceilLinked uintLinked (n+1) c pre x small
    "_ic_arg_0" "_ic_arg_1" ceilRet
    (by simp [ceilRet,pre,b,a,Inv48.MainExecution.lookup_declare_other,Inv48.MainExecution.lookup_declare_self])
    (by simp [ceilRet,pre,b,Inv48.MainExecution.lookup_declare_other,Inv48.MainExecution.lookup_declare_self])
  have store : pre.assignLocal? ceilRet (.word (Inv03.ceilQuot x 100))=some got := by
    cases eqn : r.locals <;> simp [ceilRet,tmp,pre,got,b,a,base,Runtime.declareLocal,Runtime.pushScope,
      Runtime.assignLocal?,Runtime.lookupLocal?,LocalEnv.declare,LocalEnv.lookup?,LocalEnv.assign?,
      Frame.lookup?,Frame.assign?,eqn,Value.coerceLike?]
  have C := Inv32Hoist.takeReturn _ _ _ _ _ _ _ _ _ call store
  have P := Inv32Temps.copy (n+15) t c got done tmp ceilRet 0 (Inv03.ceilQuot x 100)
    (by simp [ceilRet,tmp,got,b,a,base,Inv48.MainExecution.lookup_declare_other,
      Inv48.MainExecution.lookup_push_scope,Inv48.MainExecution.lookup_declare_self])
    (Inv48.MainExecution.lookup_declare_self _ _ _)
    (by cases eqn : r.locals <;> simp [ceilRet,tmp,got,done,b,a,base,Runtime.declareLocal,Runtime.pushScope,
      Runtime.assignLocal?,Runtime.lookupLocal?,LocalEnv.declare,LocalEnv.lookup?,LocalEnv.assign?,
      Frame.lookup?,Frame.assign?,eqn,Value.coerceLike?])
  exact Inv32Hoist.block _ _ _ _ done _ ((Inv32FloorStart.seqStep _ _ _ _ _ _ _ D0).trans
    ((Inv32FloorStart.seqStep _ _ _ _ _ _ _ D1).trans ((Inv32FloorStart.seqStep _ _ _ _ _ _ _ Z).trans
    ((Inv32FloorStart.seqStep _ _ _ _ _ _ _ C).trans ((Inv32FloorStart.seqStep _ _ _ _ _ _ [] P).trans
    (by rw [Stmt.evalList]))))))

#print axioms prefixRun
#print axioms ceilHoistRun

def wire (uid : Nat) : List Source.Byte :=
  wordToBytesBE selectorBytes 2328446634 ++ wordToBytesBE wordBytes uid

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
    oracleData.evalWithRuntimeByContext c r=.ok (.bytes (wire uid),r) := by
  have U := castBits (localReads c r universeView uid read) 248 (by decide) (by decide) fit
  unfold Source.Expr.evalWithRuntimeByContext Source.Expr.eval oracleData
  change SolI.foldExpr 7 c (Source.Expr.evalFuel 7 c r (.encode .withSelector (some (.word 2328446634)) [] [.uint256] [.castOp .uintCast 248 (.var universeView)])) = _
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
    | some bs => pure (Value.bytes (wordToBytesBE selectorBytes 2328446634 ++ bs),r)
    | none => throw (SolidityFailure.revert RevertData.typeMismatch)) = _
  rw [M]
  simp only [CurrentClone.liftPure,CurrentClone.bindPure,A]
  rfl

/-- The actual getter checkpoints supply both oracle operands. -/
theorem inputs (c : Context) (r : Runtime) :
    let base := (oracleBase c r).declareLocal CurrentGetters.tmp (.word 0)
    (Source.Expr.var poolView).evalWithRuntimeByContext c base=
      .ok (.word (poolValue c (start r)),base) ∧
    oracleData.evalWithRuntimeByContext c base=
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

theorem wire_clean (uid : Nat) : (wire uid).map normByte=wire uid := by
  simp only [wire,List.map_append,CurrentOracleInputs.word_clean]

def exposed (c : Context) (r : Runtime) (value : Nat) (out : CallResponse) :=
  (afterOracle c r (poolValue c (start r)) value (wire (universeValue c (start r))) out).declareLocal
    exposureView (.word value)
def finished (c : Context) (r : Runtime) (value : Nat) (out : CallResponse) :=
  (exposed c r value out).declareLocal tmp (.word (Inv03.ceilQuot value 100))

/-- The ceiling of an observed word divided by OPEN_INTEREST_DIVIDER fits,
including the unchecked zero-numerator path in the library body. -/
theorem ceilingFits (x : Nat) (small : x<R) : Inv03.ceilQuot x 100<R := by
  obtain ⟨bound,equal⟩ := Inv48.MinimaCeil.scaledFactor x small
  by_cases zero : x=0
  · subst x; decide
  · simp only [zero,ite_false,Nat.one_mul] at bound equal
    rwa [←equal]

/-- Execute the complete pinned REP-minimum body. Clone getters determine the
pool and universe, the separate oracleRepExposure response is ABI decoded,
and the actual ceilDiv hoist derives the returned scalar. Environmental
response identity is explicit; the numeric helper result is never assumed. -/
theorem bodyRun (t : FunctionTable) (linked : Links t)
    (ceilLinked : Inv32Library.LinkAt t CurrentCeilDiv.ceilKey [.word "a",.word "b"] [.word "_ret0"] CurrentCeilDiv.ceilShape.value)
    (uintLinked : Inv32Library.LinkAt t Inv32Bodies.ToUint.key [.flag "b"] [.word "u"] Inv32Bodies.ToUint.body)
    (n : Nat) (c : Context) (r : Runtime)
    (size : (bytes c r).length=141) (value : Nat) (rows : ScriptedResponder)
    (out : CallResponse) (fit : value<R)
    (away : wordEq (poolValue c (start r)) c.self=false)
    (ok : out.success=true)
    (ans : rows.answerCall? (snapshotWorld c r.state)
      (buildCallRequest c .staticcall (poolValue c (start r))
        (wire (universeValue c (start r))) 0 none)=some out)
    (decoded : abiDecodeValuesExcept? [.uint256] ((byteArrayToBytes out.returnData).map normByte)=.ok [.word value]) :
    (Stmt.eval (n+60) t c (entry r) body).runWith rows=
      .ok (.returned (finished c r value out).popScope.popScope.popScope
        [.word (Inv03.ceilQuot value 100)]) := by
  let base := oracleBase c r
  let oracle := afterOracle c r (poolValue c (start r)) value (wire (universeValue c (start r))) out
  let view := exposed c r value out
  let after := finished c r value out
  have pre := prefixRun t linked n c (start r) size
  have D := Inv32FloorStart.zero (n+56) t c base tmp
  obtain ⟨targetRead,dataRead⟩ := inputs c r
  have O := CurrentAggregate.declared_oracle (n+55) t c base (poolValue c (start r)) value rows out
    (.var poolView) oracleData (wire (universeValue c (start r))) dataRead
    (wire_clean _) targetRead fit
    (lt_trans (Nat.mod_lt _ (by decide : 0<2^160)) (by decide : 2^160<R)) away ok ans decoded
  have V := Inv32Hoist.declEval (n+56) t c oracle exposureView .uint256
    (.castOp .uintCleanup 256 (.var tmp)) value
    (ReleaseQuote.readClean (localReads c oracle tmp value
      (Inv48.MainExecution.lookup_declare_self _ _ _)) fit _ (Nat.le_succ _)) rfl
  have Z := Inv32FloorStart.zero (n+56) t c view tmp
  have H := ceilHoistRun t ceilLinked uintLinked (n+40) c view exposureView value fit
    (Inv48.MainExecution.lookup_declare_self _ _ _) (by decide)
  have rv := CurrentClone.castBits (localReads c after tmp (Inv03.ceilQuot value 100)
    (Inv48.MainExecution.lookup_declare_self _ _ _)) 256 (by decide) (by decide) (ceilingFits value fit)
  have clean := ReleaseQuote.readClean rv (ceilingFits value fit)
  have R := Inv32CompareValues.retOne (n+56) t c after
    (.castOp .uintCleanup 256 (.castOp .uintCast 256 (.var tmp))) (Inv03.ceilQuot value 100)
    (clean _ (by decide))
  have tailRun : (Stmt.evalList (n+57) t c base tail).runWith rows=
      .ok (.returned after [.word (Inv03.ceilQuot value 100)]) := by
    apply seqRun _ _ _ _ _ _ _ _ _ (by rw [D];rfl)
    apply seqRun _ _ _ _ _ _ _ _ _ O
    apply seqRun _ _ _ _ _ _ _ _ _ (by change (Stmt.eval (n+57) t c oracle _).runWith rows=_; rw [V];rfl)
    apply seqRun _ _ _ _ _ _ _ _ _ (by change (Stmt.eval (n+57) t c view _).runWith rows=_; rw [Z];rfl)
    apply seqRun _ _ _ _ _ _ _ _ _ (by rw [H];rfl)
    change (Stmt.evalList (n+57) t c after [.returnValues [.castOp .uintCleanup 256 (.castOp .uintCast 256 (.var tmp))]]).runWith rows=_
    rw [Stmt.evalList,R];rfl
  have inside := seqAppend (n+57) t c (start r) base getterPrefix tail pre
  have inner := blockRun (n+57) t c (entry r).pushScope.pushScope rows _ _ (inside ▸ tailRun)
  let ss := getterPrefix ++ tail
  have middle : (Stmt.eval (n+59) t c (entry r).pushScope (.block [.block ss])).runWith rows=
      .ok (.returned after.popScope.popScope [.word (Inv03.ceilQuot value 100)]) := by
    apply blockRun (n+58) t c (entry r).pushScope rows [.block ss]
      (.returned after.popScope [.word (Inv03.ceilQuot value 100)])
    rw [Stmt.evalList,runWithBind,inner];rfl
  apply blockRun (n+59) t c (entry r) rows [.skip,.block [.block ss]]
    (.returned after.popScope.popScope [.word (Inv03.ceilQuot value 100)])
  apply seqRun _ _ _ _ _ _ _ _ _ (by rw [Stmt.eval];rfl)
  rw [Stmt.evalList,runWithBind,middle];rfl

#print axioms target
#print axioms calldata
#print axioms inputs
#print axioms wire_clean
#print axioms ceilingFits
#print axioms bodyRun

open Inv03.Bodies CurrentCloneSites in
def ceilPattern (name : String) := block [
  decl "_ic_arg_0" (Option_some (wvar name)),
  decl "_ic_arg_1" (Option_some (Expr_ternary (num 1) (num 100) (num 100))),
  decl ceilRet Option_none,
  Stmt_captureReturn (seq [lit ceilRet]) (Stmt_internalCall (seq [lit ceilRet])
    (lit CurrentCeilDiv.ceilKey) (seq [varP "_ic_arg_0",varP "_ic_arg_1"])),
  assign CurrentGetters.tmp (varP ceilRet)]

def oraclePattern : Pattern Source.Stmt := ⟨
  CurrentAggregate.readWord (.var poolView) oracleData,
  fun
  | .tryExternalCall .staticcall (.var "#view42482")
      (.encode .withSelector (some (.word 2328446634)) [] [.uint256] [.castOp .uintCast 248 (.var "#view42485")])
      (.word 0) none false false [⟨"__ext0",.uint256,false⟩] [.uint 256]
      (.assign (.var "_sol_hoist_0") (.castOp .uintCleanup 256 (.var "__ext0"))) [] => true
  | _ => false,
  by intro v h;split at h <;> first | rfl | contradiction⟩

open Inv03.Bodies CurrentCloneSites in
def bodyPattern := block [Stmt_skip,block [block [
  Stmt_varDecl Inv08.MainClone.addressTy (lit CurrentGetters.tmp) Option_none,
  hoistPattern Inv08.MainClone.addressTy CurrentAggregateBody.poolRet poolKey,
  Stmt_varDecl Inv08.MainClone.addressTy (lit poolView) (Option_some (varP CurrentGetters.tmp)),
  decl CurrentGetters.tmp Option_none,hoistPattern Ty_uint256 universeRet universeKey,
  decl universeView (Option_some (Expr_castOp CastKind_uintCleanup (lit 248) (varP CurrentGetters.tmp))),
  decl CurrentGetters.tmp Option_none,oraclePattern,
  decl exposureView (Option_some (wvar CurrentGetters.tmp)),
  decl CurrentGetters.tmp Option_none,ceilPattern exposureView,
  ret (clean (Expr_castOp CastKind_uintCast (lit 256) (varP CurrentGetters.tmp)))]]]

def bodyCheck (fn : InternalFunction) : Bool :=
  match fn.params,fn.returns with
  | [],[⟨"_ret0",.uint256,false⟩] => bodyPattern.test fn.body
  | _,_ => false

theorem body_sound (fn : InternalFunction) (valid : bodyCheck fn=true) :
    fn.params=[] ∧ fn.returns=[⟨"_ret0",.uint256,false⟩] ∧ fn.body=body := by
  unfold bodyCheck at valid
  split at valid
  · exact ⟨by assumption,by assumption,bodyPattern.sound _ valid⟩
  · contradiction

#eval match SolidCore.Solidity.TypeCheck.CheckedInput.contract
    SolidCore.Solidity.Target77_2.importedSourceUnit "SharedPoolPriceFeed" with
  | .error _ => "FAIL REP minimum translation"
  | .ok model => match model.core.table.lookup? key with
    | none => "FAIL REP minimum registration"
    | some fn => if bodyCheck fn then "CURRENT_REP_MINIMUM_BODY_PASS"
        else "FAIL REP minimum body"

#print axioms body_sound

/-- A successful execution of the authenticated actual body has exactly this
numeric return. This compares the whole execution with the constructed run;
it does not hypothesize the numeric value of any internal helper. -/
theorem actualReturn (t : FunctionTable) (linked : Links t) (fn : InternalFunction) (checked : bodyCheck fn=true)
    (ceilLinked : Inv32Library.LinkAt t CurrentCeilDiv.ceilKey [.word "a",.word "b"] [.word "_ret0"] CurrentCeilDiv.ceilShape.value)
    (uintLinked : Inv32Library.LinkAt t Inv32Bodies.ToUint.key [.flag "b"] [.word "u"] Inv32Bodies.ToUint.body)
    (n : Nat) (c : Context) (r : Runtime)
    (size : (bytes c r).length=141) (value : Nat) (rows : ScriptedResponder)
    (out : CallResponse) (fit : value<R)
    (away : wordEq (poolValue c (start r)) c.self=false)
    (ok : out.success=true)
    (ans : rows.answerCall? (snapshotWorld c r.state)
      (buildCallRequest c .staticcall (poolValue c (start r))
        (wire (universeValue c (start r))) 0 none)=some out)
    (decoded : abiDecodeValuesExcept? [.uint256] ((byteArrayToBytes out.returnData).map normByte)=.ok [.word value])
    (final : Runtime) (raw : List Value)
    (successful : (Stmt.eval (n+60) t c (entry r) fn.body).runWith rows=.ok (.returned final raw)) :
    raw=[.word (Inv03.ceilQuot value 100)] := by
  obtain ⟨_,_,source⟩ := body_sound fn checked
  rw [source,bodyRun t linked ceilLinked uintLinked n c r size value rows out fit away ok ans decoded] at successful
  exact (Result.returned.inj (Except.ok.inj successful)).2.symm

#print axioms actualReturn

/-- ABI encoding of the raw scalar returned by this authenticated actual body.
This certifies the encoder result; public dispatcher extraction is separate. -/
theorem actualReturnAbi (t : FunctionTable) (linked : Links t) (fn : InternalFunction) (checked : bodyCheck fn=true)
    (ceilLinked : Inv32Library.LinkAt t CurrentCeilDiv.ceilKey [.word "a",.word "b"] [.word "_ret0"] CurrentCeilDiv.ceilShape.value)
    (uintLinked : Inv32Library.LinkAt t Inv32Bodies.ToUint.key [.flag "b"] [.word "u"] Inv32Bodies.ToUint.body)
    (n : Nat) (c : Context) (r : Runtime)
    (size : (bytes c r).length=141) (value : Nat) (rows : ScriptedResponder)
    (out : CallResponse) (fit : value<R)
    (away : wordEq (poolValue c (start r)) c.self=false)
    (ok : out.success=true)
    (ans : rows.answerCall? (snapshotWorld c r.state)
      (buildCallRequest c .staticcall (poolValue c (start r))
        (wire (universeValue c (start r))) 0 none)=some out)
    (decoded : abiDecodeValuesExcept? [.uint256] ((byteArrayToBytes out.returnData).map normByte)=.ok [.word value])
    (final : Runtime) (raw : List Value)
    (successful : (Stmt.eval (n+60) t c (entry r) fn.body).runWith rows=.ok (.returned final raw)) :
    abiEncodeValues? [.uint256] raw=some (wordToBytesBE wordBytes (Inv03.ceilQuot value 100)) := by
  rw [actualReturn t linked fn checked ceilLinked uintLinked n c r size value rows out fit away ok ans decoded final raw successful]
  simp only [abiEncodeValues?,Ty.listAbiHeadWords?,Ty.abiHeadWords?,Ty.isDynamicAbi,
    abiEncodeValuesAux?,abiEncodeStaticValue?,abiStaticBytes?,Ty.staticAbiHeadWords?,
    Bool.false_eq_true,ite_false,Bind.bind,Option.bind,List.append_nil]

#print axioms actualReturnAbi

end Inv48.CurrentRepMinimum

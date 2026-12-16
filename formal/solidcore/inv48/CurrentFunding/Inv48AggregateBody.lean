import Inv48CloneFrames
open SolidCore.Solidity SolidCore.Solidity.Source EvmCompiler.Simulation Inv32Division Inv32Shapes
namespace Inv48.CurrentAggregateBody
open Inv08 CurrentClone CurrentGetters
set_option maxRecDepth 65536
set_option maxHeartbeats 4000000
abbrev poolRet := "_ret_securityPool_0"
abbrev universeRet := "_ret_universeId_0"
abbrev poolView := "#view42410"
abbrev universeView := "#view42413"
def key := "__internal_aggregateExposureAttoEth()#[]"
def hoist (ty : Source.Ty) (ret key : String) : Source.Stmt := .block [
  .varDecl ty ret none,.captureReturn [ret] (.internalCall [ret] key []),.assign (.var tmp) (.var ret)]
def getterPrefix : List Source.Stmt := [
  .varDecl .address tmp none,hoist .address poolRet poolKey,
  .varDecl .address poolView (some (.var tmp)),
  .varDecl .uint256 tmp none,hoist .uint256 universeRet universeKey,
  .varDecl .uint256 universeView (some (.castOp .uintCleanup 248 (.var tmp)))]
def body : Source.Stmt := .block [.skip,.block [.block (getterPrefix ++ [
  .varDecl .uint256 tmp none,CurrentAggregate.readWord (.var poolView) CurrentAggregate.oracleData,
  .returnValues [.castOp .uintCleanup 256 (.var tmp)]])]]
def poolValue (c : Context) (r : Runtime) := prefixWord (bytes c r) 45 32 % 2^160
def universeValue (c : Context) (r : Runtime) := prefixWord (bytes c r) 77 32 % 2^248
def poolState (c : Context) (r : Runtime) :=
  ((post c r).declareLocal tmp (.word (poolValue c r))).declareLocal poolView (.word (poolValue c r))
def prefixState (c : Context) (r : Runtime) :=
  ((post c (poolState c r)).declareLocal tmp (.word (universeValue c r))).declareLocal universeView (.word (universeValue c r))
def temp (r : Runtime) (ret : String) (v : Nat) := r.pushScope.declareLocal ret (.word v)

structure Links (t : FunctionTable) : Prop where
  word : WordLinked t
  bound : BoundLinked t
  pool : ∃ fn, t.lookup? poolKey=some fn ∧ fn.params=[] ∧
    fn.returns=[⟨"_ret0",.address,false⟩] ∧ fn.body=CurrentGetters.poolBody.value
  universeGetter : ∃ fn, t.lookup? universeKey=some fn ∧ fn.params=[] ∧
    fn.returns=[⟨"_ret0",.uint256,false⟩] ∧ fn.body=CurrentGetters.universeBody.value

/-- The shared hoist wrapper retains the allocation made by a proved getter. -/
theorem hoistRun (ty : Source.Ty) (ret key : String) (n : Nat) (t : FunctionTable)
    (c : Context) (r : Runtime) (v : Nat) (different : ret≠tmp)
    (zero : ty.defaultValue=.word 0)
    (call : Stmt.eval (n+55) t c (temp (r.declareLocal tmp (.word 0)) ret 0)
      (.internalCall [ret] key [])=internalCallAssign (post c (temp (r.declareLocal tmp (.word 0)) ret 0)) [ret] [.word v]) :
    Stmt.eval (n+57) t c (r.declareLocal tmp (.word 0)) (hoist ty ret key)=
      pure (.normal ((post c r).declareLocal tmp (.word v))) := by
  let src := temp (r.declareLocal tmp (.word 0)) ret 0
  let quoted := temp ((post c r).declareLocal tmp (.word 0)) ret v
  let finish := temp ((post c r).declareLocal tmp (.word v)) ret v
  have Z : Stmt.eval (n+56) t c (r.declareLocal tmp (.word 0)).pushScope (.varDecl ty ret none)=pure (.normal src) := by
    rw [Stmt.eval];dsimp only;rw [zero];rfl
  have store : internalCallAssign (post c src) [ret] [.word v]=pure (.normal quoted) := by
    dsimp [src,quoted];cases eqn : r.locals <;> simp [temp,post,bytes,Runtime.allocMemory,Runtime.assignLocal?,Runtime.lookupLocal?,Runtime.declareLocal,Runtime.pushScope,LocalEnv.declare,LocalEnv.assign?,LocalEnv.lookup?,Frame.lookup?,Frame.assign?,eqn,Value.coerceLike?,internalCallAssign,Runtime.assignNamedValuesRef?,Runtime.assignLocalRefAware?] <;> rfl
  have C := Inv32Internal.capture _ _ _ _ _ [ret] _ (call.trans store)
  have P := Inv32Temps.copy (n+55) t c quoted finish tmp ret 0 v
    (by cases eqn : r.locals <;> simp [eqn,quoted,temp,post,bytes,Runtime.allocMemory,Runtime.lookupLocal?,Runtime.declareLocal,Runtime.pushScope,LocalEnv.declare,LocalEnv.lookup?,Frame.lookup?,different])
    (by cases eqn : r.locals <;> simp [eqn,quoted,temp,post,bytes,Runtime.allocMemory,Runtime.lookupLocal?,Runtime.declareLocal,Runtime.pushScope,LocalEnv.declare,LocalEnv.lookup?,Frame.lookup?])
    (by dsimp [quoted,finish];cases eqn : r.locals <;> simp [eqn,temp,post,bytes,Runtime.allocMemory,Runtime.assignLocal?,Runtime.lookupLocal?,Runtime.declareLocal,Runtime.pushScope,
      LocalEnv.declare,LocalEnv.assign?,LocalEnv.lookup?,Frame.lookup?,Frame.assign?,Value.coerceLike?,different])
  exact Inv32Hoist.block _ _ _ _ finish _ ((Inv32FloorStart.seqStep _ _ _ _ _ _ _ Z).trans
    ((Inv32FloorStart.seqStep _ _ _ _ _ _ _ C).trans ((Inv32FloorStart.seqStep _ _ _ _ _ _ [] P).trans
    (by rw [Stmt.evalList]))))

theorem cleanup248 (c : Context) (r : Runtime) (name : String) (v : Nat)
    (fit : v<2^248) (read : r.lookupLocal? name=some (.word v)) :
    Source.Expr.eval c r (.castOp .uintCleanup 248 (.var name))=pure (.word v,r) := by
  have bound : v<R := lt_trans fit (by decide)
  have casted : uintCleanup? c.checked 248 (.word v)=.ok (.word v) := by
    simp [uintCleanup?,uintCast?,Value.forceAbiLazy,Value.asStorageWord?,show Shared.norm v=v from Nat.mod_eq_of_lt bound,
      show v<452312848583266388373324160190187140051835877600158453279131187530910662656 from fit,
      show v%452312848583266388373324160190187140051835877600158453279131187530910662656=v from Nat.mod_eq_of_lt fit,Bind.bind,Except.bind]
  change Source.Expr.evalFuel 4 c r (.castOp .uintCleanup 248 (.var name))=_
  rw [Source.Expr.evalFuel,Inv32Guards.readWord 2 c r name v read]
  change ((do let w ← liftM (uintCleanup? c.checked 248 (.word v));pure (w,r)) : SolI (Value × Runtime))=_
  rw [casted];rfl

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
  have PC := hoistRun .address poolRet poolKey n t c r p (by decide) (by rw [Source.Ty.defaultValue])
    (poolCall t linked.word linked.bound pf pfound pps prs pbody n c _ [poolRet] size)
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

theorem runWithBind {α β : Type} (rows : ScriptedResponder) (step : SolI α) (k : α → SolI β) :
    (step >>= k).runWith rows = (step.runWith rows >>= fun v => (k v).runWith rows) := by
  induction step with
  | done result => cases result <;> rfl
  | request query cont ih =>
    cases query with
    | resource resource => exact ih _
    | external world req =>
      cases req with
      | call request =>
        simp only [Bind.bind,Interaction.bind,SolI.runWith]
        cases hit : rows.answerCall? world request with
        | some answer => exact ih _
        | none =>
          cases pre : precompileAnswerCall? world request with
          | some answer => exact ih _
          | none => rfl
      | create request =>
        simp only [Bind.bind,Interaction.bind,SolI.runWith]
        cases hit : rows.answerCreate? world request with
        | some answer => exact ih _
        | none => rfl

theorem seqRun (n : Nat) (t : FunctionTable) (c : Context) (r next : Runtime) (rows : ScriptedResponder)
    (a : Source.Stmt) (rest : List Source.Stmt) (out : Result)
    (first : (Stmt.eval n t c r a).runWith rows=.ok (.normal next))
    (last : (Stmt.evalList n t c next rest).runWith rows=.ok out) :
    (Stmt.evalList n t c r (a::rest)).runWith rows=.ok out := by
  rw [Stmt.evalList,runWithBind,first];exact last

theorem blockRun (n : Nat) (t : FunctionTable) (c : Context) (r : Runtime) (rows : ScriptedResponder)
    (ss : List Source.Stmt) (out : Result)
    (run : (Stmt.evalList n t c r.pushScope ss).runWith rows=.ok out) :
    (Stmt.eval (n+1) t c r (.block ss)).runWith rows=.ok (out.mapRuntime Runtime.popScope) := by
  rw [Stmt.eval]
  change (Stmt.evalList n t c r.pushScope ss >>= _).runWith rows=_
  rw [runWithBind,run];rfl

private theorem assoc {α β γ : Type} (x : SolI α) (f : α → SolI β) (g : β → SolI γ) :
    ((x >>= f) >>= g)=(x >>= fun a => f a >>= g) := Interaction.bind_assoc x f g

theorem seqAppend (fuel : Nat) (t : FunctionTable) (c : Context) (r next : Runtime)
    (a b : List Source.Stmt) (run : Stmt.evalList fuel t c r a=pure (.normal next)) :
    Stmt.evalList fuel t c r (a++b)=Stmt.evalList fuel t c next b := by
  have general (r : Runtime) (a : List Source.Stmt) :
      Stmt.evalList fuel t c r (a++b)=(do
        match ← Stmt.evalList fuel t c r a with
        | .normal r' => Stmt.evalList fuel t c r' b
        | result => pure result) := by
    induction a generalizing r with
    | nil => simp only [List.nil_append,Stmt.evalList,CurrentClone.bindPure]
    | cons x xs ih =>
      simp only [List.cons_append,Stmt.evalList]
      rw [assoc]
      congr 1
      funext result
      cases result <;> simp only [CurrentClone.bindPure]
      exact ih _
  rw [general,run];rfl

def start (r : Runtime) := (entry r).pushScope.pushScope.pushScope
def oracleBase (c : Context) (r : Runtime) := prefixState c (start r)
def afterOracle (c : Context) (r : Runtime) (root value : Nat) (wire : List Source.Byte) (out : CallResponse) :=
  (CurrentAggregate.wordReply c (oracleBase c r) root wire out).declareLocal tmp (.word value)

/-- Complete current aggregate body execution. Target/calldata evaluation and
external response/decode facts stay explicit; getter effects are derived. -/
theorem bodyRun (t : FunctionTable) (linked : Links t) (n : Nat) (c : Context) (r : Runtime)
    (size : (bytes c r).length=141) (root value : Nat) (rows : ScriptedResponder)
    (out : CallResponse) (wire : List Source.Byte)
    (E : CurrentAggregate.oracleData.evalWithRuntimeByContext c
      ((oracleBase c r).declareLocal tmp (.word 0))=
      .ok (.bytes wire,(oracleBase c r).declareLocal tmp (.word 0)))
    (clean : wire.map normByte=wire)
    (read : (Source.Expr.var poolView).evalWithRuntimeByContext c
      ((oracleBase c r).declareLocal tmp (.word 0))=
      .ok (.word root,(oracleBase c r).declareLocal tmp (.word 0)))
    (fit : value<R) (rootFit : root<R) (away : wordEq root c.self=false)
    (ok : out.success=true)
    (ans : rows.answerCall? (snapshotWorld c r.state) (buildCallRequest c .staticcall root wire 0 none)=some out)
    (decoded : abiDecodeValuesExcept? [.uint256] ((byteArrayToBytes out.returnData).map normByte)=.ok [.word value]) :
    (Stmt.eval (n+60) t c (entry r) body).runWith rows=
      .ok (.returned (entry (CurrentAggregate.wordReply c (post c (post c r)) root wire out)) [.word value]) := by
  let base := oracleBase c r
  let after := afterOracle c r root value wire out
  have pre := prefixRun t linked n c (start r) size
  have D := Inv32FloorStart.zero (n+56) t c base tmp
  have O := CurrentAggregate.declared_oracle (n+55) t c base root value rows out
    (.var poolView) CurrentAggregate.oracleData wire E clean read fit rootFit away ok ans decoded
  have readValue := ReleaseQuote.readClean (localReads c after tmp value
    (Inv48.MainExecution.lookup_declare_self _ _ _)) fit
  have R := Inv32CompareValues.retOne (n+56) t c after (.castOp .uintCleanup 256 (.var tmp)) value
    (readValue _ (Nat.le_succ _))
  have tail : (Stmt.evalList (n+57) t c base [
      .varDecl .uint256 tmp none,CurrentAggregate.readWord (.var poolView) CurrentAggregate.oracleData,
      .returnValues [.castOp .uintCleanup 256 (.var tmp)]]).runWith rows=.ok (.returned after [.word value]) := by
    apply seqRun _ _ _ _ _ _ _ _ _ (by rw [D];rfl)
    apply seqRun _ _ _ _ _ _ _ _ _ O
    change (Stmt.evalList (n+57) t c after [.returnValues [.castOp .uintCleanup 256 (.var tmp)]]).runWith rows=_
    rw [Stmt.evalList,R];rfl
  have inside := seqAppend (n+57) t c (start r) base getterPrefix [.varDecl .uint256 tmp none,CurrentAggregate.readWord (.var poolView) CurrentAggregate.oracleData,
    .returnValues [.castOp .uintCleanup 256 (.var tmp)]] pre
  have inner := blockRun (n+57) t c (entry r).pushScope.pushScope rows _ _ (inside ▸ tail)
  let ss := getterPrefix ++ [.varDecl .uint256 tmp none,
    CurrentAggregate.readWord (.var poolView) CurrentAggregate.oracleData,
    .returnValues [.castOp .uintCleanup 256 (.var tmp)]]
  have middle : (Stmt.eval (n+59) t c (entry r).pushScope (.block [.block ss])).runWith rows=
      .ok (.returned after.popScope.popScope [.word value]) := by
    apply blockRun (n+58) t c (entry r).pushScope rows [.block ss] (.returned after.popScope [.word value])
    rw [Stmt.evalList,runWithBind,inner];rfl
  have S : Stmt.eval (n+59) t c (entry r).pushScope .skip=pure (.normal (entry r).pushScope) := by rw [Stmt.eval]
  have outer : (Stmt.eval (n+60) t c (entry r) (.block [.skip,.block [.block ss]])).runWith rows=
      .ok (.returned after.popScope.popScope.popScope [.word value]) := by
    apply blockRun (n+59) t c (entry r) rows [.skip,.block [.block ss]] (.returned after.popScope.popScope [.word value])
    apply seqRun _ _ _ _ _ _ _ _ _ (by rw [S];rfl)
    rw [Stmt.evalList,runWithBind,middle];rfl
  exact outer

/-- The internal-call layer consumes the body result proved above and restores
caller locals before the scalar return assignment. -/
theorem callerRun (t : FunctionTable) (fn : InternalFunction) (n : Nat) (c : Context)
    (r : Runtime) (targets : List String) (rows : ScriptedResponder) (root value : Nat)
    (wire : List Source.Byte) (out : CallResponse)
    (found : t.lookup? key=some fn) (ps : fn.params=[])
    (rs : fn.returns=[⟨"_ret0",.uint256,false⟩]) (source : fn.body=body)
    (run : (Stmt.eval (n+60) t {c with checked:=true} (entry {r with locals:=[]}) body).runWith rows=
      .ok (.returned (entry (CurrentAggregate.wordReply c (post c (post c {r with locals:=[]})) root wire out)) [.word value])) :
    (Stmt.eval (n+61) t c r (.internalCall targets key [])).runWith rows=
      (internalCallAssign (CurrentAggregate.wordReply c (post c (post c r)) root wire out) targets [.word value]).runWith rows := by
  have args : Source.Expr.evalRefArgList c r []=pure ([],r) := rfl
  have enter : internalCallEnter? fn [] r=some (entry {r with locals:=[]},r.locals) := by
    unfold internalCallEnter? InternalFunction.initialFrame? InternalFunction.returnDefaultBindings
    rw [ps,rs]
    simp [BindingDecl.bindArgsRef?,BindingDecl.defaultBinding,Source.Ty.defaultValue,entry,Runtime.withFrame]
  rw [←source] at run
  rw [Stmt.eval]
  simp only [args]
  change (match t.lookup? key with
    | none => pure (Result.reverted r .typeMismatch)
    | some f => match internalCallEnter? f [] r with
      | none => pure (Result.reverted r .typeMismatch)
      | some (inner,saved) => Stmt.eval (n+60) t {c with checked:=true} inner f.body >>= internalCallFinish f targets saved).runWith rows=_
  simp only [found,enter]
  rw [runWithBind,run]
  simp [internalCallFinish,rs,coerceReturnBindingsRef,coerceReturnBindingsRef.coerce,
    Runtime.derefMemoryValueDeep,Runtime.derefMemoryValueWithFuel,Source.Ty.coerceValue?,Bind.bind,Except.bind]
  rfl

/-- A successful scalar caller write after the whole aggregate retains the
original quote cell and establishes the REP guard interpretation. -/
theorem callerGuard (c : Context) (caller after : Runtime) (rows : ScriptedResponder)
    (target : String) (old value root id a rep b d : Nat) (wire : List Source.Byte) (out : CallResponse)
    (destination : caller.lookupLocal? target=some (.word old))
    (different : "quote"≠target) (binding : caller.lookupLocal? "quote"=some (.memoryRef id))
    (cell : caller.loadMemory? id=some (Inv48.MainExecution.quoteTuple a rep b d))
    (earlier : id<caller.nextMemory) (repFit : rep<R)
    (run : (internalCallAssign (CurrentAggregate.wordReply c (post c (post c caller)) root wire out)
      [target] [.word value]).runWith rows=.ok (.normal after)) :
    after.lookupLocal? target=some (.word value) ∧
      Inv48.MainExecution.AuthenticatesBound c after Inv48.MainExecution.pinnedRepCond rep (2^128-1) := by
  let base := CurrentAggregate.wordReply c (post c (post c caller)) root wire out
  have prior : base.lookupLocal? target=some (.word old) := destination
  have savedCell : base.loadMemory? id=some (Inv48.MainExecution.quoteTuple a rep b d) := by
    change (post c (post c caller)).loadMemory? id=_
    rw [CurrentCloneFrames.two_allocations c caller id earlier,cell]
  change (match base.assignNamedValuesRef? [target] [.word value] with
    | some updated => (pure (.normal updated) : SolI Result)
    | none => pure (.reverted base .typeMismatch)).runWith rows=.ok (.normal after) at run
  cases assigned : base.assignNamedValuesRef? [target] [.word value] with
  | none =>
    rw [assigned] at run
    cases run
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
    refine ⟨Inv48.MainExecution.assign_word_lookup _ _ _ _ _ prior write,
      Inv48.MainExecution.rep_guard_from_cell c after id a rep b d ((locals "quote" different).trans binding) ?_ repFit⟩
    unfold Runtime.loadMemory? at savedCell ⊢
    rwa [memory]
/-- The actual successful funding quote guard consumes the preserved REP cell. -/
theorem callerWidth (c : Context) (caller after : Runtime) (rows : ScriptedResponder)
    (target : String) (old value root id a rep b d : Nat) (wire : List Source.Byte) (out : CallResponse)
    (destination : caller.lookupLocal? target=some (.word old))
    (different : "quote"≠target) (binding : caller.lookupLocal? "quote"=some (.memoryRef id))
    (cell : caller.loadMemory? id=some (Inv48.MainExecution.quoteTuple a rep b d))
    (earlier : id<caller.nextMemory) (repFit : rep<R)
    (run : (internalCallAssign (CurrentAggregate.wordReply c (post c (post c caller)) root wire out)
      [target] [.word value]).runWith rows=.ok (.normal after))
    (fuel : Nat) (t : FunctionTable) (trace : Interaction.Transcript) (final : Runtime)
    (guard : Interaction.Executes (Stmt.eval (fuel+1) t c after
      (.requireStmt Inv48.MainExecution.pinnedRepCond (some "REP report exceeds uint128")))
      trace (.ok (.normal final))) : rep≤2^128-1 := by
  have reads := (callerGuard c caller after rows target old value root id a rep b d wire out
    destination different binding cell earlier repFit run).2
  exact Inv48.MainExecution.bound_read fuel t c after Inv48.MainExecution.pinnedRepCond
    (some "REP report exceeds uint128") trace final rep (2^128-1) reads guard
end Inv48.CurrentAggregateBody

#print axioms Inv48.CurrentAggregateBody.hoistRun

#print axioms Inv48.CurrentAggregateBody.cleanup248

#print axioms Inv48.CurrentAggregateBody.prefixRun

#print axioms Inv48.CurrentAggregateBody.runWithBind

#print axioms Inv48.CurrentAggregateBody.seqRun

#print axioms Inv48.CurrentAggregateBody.blockRun

#print axioms Inv48.CurrentAggregateBody.seqAppend

#print axioms Inv48.CurrentAggregateBody.bodyRun

#print axioms Inv48.CurrentAggregateBody.callerRun

#print axioms Inv48.CurrentAggregateBody.callerGuard

#print axioms Inv48.CurrentAggregateBody.callerWidth

import Inv48RepMinimum
open SolidCore.Solidity SolidCore.Solidity.Source EvmCompiler.Simulation Inv32Division
namespace Inv48.CurrentCollateralMinimum
open Inv08 CurrentGetters
open CurrentAggregateBody (seqRun blockRun seqAppend runWithBind)
set_option maxRecDepth 65536
set_option maxHeartbeats 6000000

def entered (r : Runtime) := entry {r with locals:=[]}
def restored (callee caller : Runtime) := {callee with locals:=caller.locals}
def captured (r : Runtime) (ret : String) := (r.declareLocal tmp (.word 0)).pushScope.declareLocal ret (.word 0)
def hoist (ret key : String) := CurrentAggregateBody.hoist .uint256 ret key

/-- A no-argument scalar helper is observed by executing its own body at the
actual entered runtime. Return coercion and saved caller locals are derived. -/
theorem scalarCall (t : FunctionTable) (fn : InternalFunction) (key : String)
    (n : Nat) (c : Context) (r callee : Runtime) (targets : List String)
    (rows : ScriptedResponder) (value : Nat)
    (found : t.lookup? key=some fn) (ps : fn.params=[])
    (rs : fn.returns=[⟨"_ret0",.uint256,false⟩])
    (run : (Stmt.eval n t {c with checked:=true} (entered r) fn.body).runWith rows=
      .ok (.returned callee [.word value])) :
    (Stmt.eval (n+1) t c r (.internalCall targets key [])).runWith rows=
      (internalCallAssign (restored callee r) targets [.word value]).runWith rows := by
  have enter : internalCallEnter? fn [] r=some (entered r,r.locals) := by
    unfold internalCallEnter? InternalFunction.initialFrame? InternalFunction.returnDefaultBindings
    rw [ps,rs]
    simp [BindingDecl.bindArgsRef?,BindingDecl.defaultBinding,Source.Ty.defaultValue,entered,entry,Runtime.withFrame]
  rw [Stmt.eval]
  change (match t.lookup? key with
    | none => pure (Result.reverted r .typeMismatch)
    | some f => match internalCallEnter? f [] r with
      | none => pure (Result.reverted r .typeMismatch)
      | some (inner,saved) => Stmt.eval n t {c with checked:=true} inner f.body >>= internalCallFinish f targets saved).runWith rows=_
  simp only [found,enter]
  rw [runWithBind,run]
  simp [internalCallFinish,rs,coerceReturnBindingsRef,coerceReturnBindingsRef.coerce,
    Runtime.derefMemoryValueDeep,Runtime.derefMemoryValueWithFuel,Source.Ty.coerceValue?,Bind.bind,Except.bind]
  rfl

/-- The wrapper derives its observed scalar local while keeping every other
caller local, even when the helper allocates or changes the external world. -/
theorem hoistRun (t : FunctionTable) (fn : InternalFunction) (key ret : String)
    (n : Nat) (c : Context) (r callee : Runtime) (rows : ScriptedResponder) (value : Nat)
    (different : ret≠tmp)
    (found : t.lookup? key=some fn) (ps : fn.params=[])
    (rs : fn.returns=[⟨"_ret0",.uint256,false⟩])
    (run : (Stmt.eval n t {c with checked:=true} (entered (captured r ret)) fn.body).runWith rows=
      .ok (.returned callee [.word value])) :
    (Stmt.eval (n+3) t c (r.declareLocal tmp (.word 0)) (hoist ret key)).runWith rows=
      .ok (.normal ((restored callee r).declareLocal tmp (.word value))) := by
  let src := captured r ret
  let base := restored callee r
  let got := (base.declareLocal tmp (.word 0)).pushScope.declareLocal ret (.word value)
  let done := (base.declareLocal tmp (.word value)).pushScope.declareLocal ret (.word value)
  have D : Stmt.eval (n+2) t c (r.declareLocal tmp (.word 0)).pushScope
      (.varDecl .uint256 ret none)=pure (.normal src) := by rw [Stmt.eval];dsimp only;rw [Source.Ty.defaultValue];rfl
  have call := scalarCall t fn key n c src callee [ret] rows value found ps rs run
  have assign : internalCallAssign (restored callee src) [ret] [.word value]=pure (.normal got) := by
    cases eqn : r.locals <;> simp [restored,src,captured,base,got,Runtime.declareLocal,Runtime.pushScope,
      Runtime.assignLocal?,Runtime.lookupLocal?,LocalEnv.declare,LocalEnv.lookup?,LocalEnv.assign?,
      Frame.lookup?,Frame.assign?,eqn,Value.coerceLike?,internalCallAssign,
      Runtime.assignNamedValuesRef?,Runtime.assignLocalRefAware?]
  rw [assign] at call
  have C : (Stmt.eval (n+2) t c src (.captureReturn [ret] (.internalCall [ret] key []))).runWith rows=
      .ok (.normal got) := by
    rw [Stmt.eval]
    change (Stmt.eval (n+1) t c src (.internalCall [ret] key []) >>= _).runWith rows=_
    rw [runWithBind,call];rfl
  have P := Inv32Temps.copy (n+1) t c got done tmp ret 0 value
    (by cases eqn : r.locals <;> simp [got,base,restored,Runtime.declareLocal,Runtime.pushScope,
      Runtime.lookupLocal?,LocalEnv.declare,LocalEnv.lookup?,Frame.lookup?,eqn,different])
    (Inv48.MainExecution.lookup_declare_self _ _ _)
    (by cases eqn : r.locals <;> simp [got,done,base,restored,Runtime.declareLocal,Runtime.pushScope,
      Runtime.assignLocal?,Runtime.lookupLocal?,LocalEnv.declare,LocalEnv.lookup?,LocalEnv.assign?,
      Frame.lookup?,Frame.assign?,eqn,Value.coerceLike?,different])
  apply blockRun (n+2) t c (r.declareLocal tmp (.word 0)) rows _ (.normal done)
  apply seqRun _ _ _ _ _ _ _ _ _ (by rw [D];rfl)
  apply seqRun _ _ _ _ _ _ _ _ _ C
  rw [Stmt.evalList,P];simp only [CurrentClone.bindPure,Stmt.evalList];rfl

#print axioms scalarCall
#print axioms hoistRun
/-- Checked or unchecked addition agrees when the actual checked sum fits. -/
theorem addValue (ch : Bool) (a b : Nat) (ha : a<R) (hb : b<R) (small : a+b<R) :
    BinaryOp.apply ch .add (.word a) (.word b)=.ok (.word (a+b)) := by
  have same : checkedAdd ch a b=checkedAdd false a b := by
    unfold checkedAdd
    rw [show Shared.norm a=a from Nat.mod_eq_of_lt ha,
      show Shared.norm b=b from Nat.mod_eq_of_lt hb,
      ite_eq_right (by simp only [Bool.and_eq_true,decide_eq_true_eq]; exact fun h => Nat.not_le_of_gt small h.2)]
    rfl
  have result := Inv32CompareValues.addWord a b ha hb
  rw [Nat.mod_eq_of_lt small] at result
  simpa only [BinaryOp.apply,Value.forceAbiLazy,BinaryOp.preservesFixedBytesWidth,
    BinaryOp.applyWord,Bind.bind,Except.bind,same] using result

abbrev collateralRet := "_ret_minimumReportCollateral_0"
abbrev aggregateRet := "_ret_aggregateExposureAttoEth_0"
abbrev collateralView := "#view42463"
abbrev exposureView := "#view42467"
abbrev ceilingView := "#view42469"
abbrev operand := "#operand42470"
def collateralKey := "__internal_minimumReportCollateral()#[]"
def key := "__internal_minimumToken1ReportAttoEth()#[]"
def start (r : Runtime) := (entry r).pushScope.pushScope.pushScope
def afterCollateral (r callee : Runtime) (collateral : Nat) :=
  ((restored callee (start r)).declareLocal tmp (.word collateral)).declareLocal collateralView (.word collateral)
def afterAggregate (r collateralCallee aggregateCallee : Runtime) (collateral exposure : Nat) :=
  ((restored aggregateCallee (afterCollateral r collateralCallee collateral)).declareLocal tmp
    (.word exposure)).declareLocal exposureView (.word exposure)
def afterCeiling (r collateralCallee aggregateCallee : Runtime) (collateral exposure : Nat) :=
  ((afterAggregate r collateralCallee aggregateCallee collateral exposure).declareLocal tmp
    (.word (Inv03.ceilQuot exposure 100))).declareLocal ceilingView (.word (Inv03.ceilQuot exposure 100))
def sumFormula := Inv32CompareValues.add collateralView ceilingView
def statements : List Source.Stmt := [
  .varDecl .uint256 tmp none,hoist collateralRet collateralKey,
  .varDecl .uint256 collateralView (some (.castOp .uintCleanup 256 (.var tmp))),
  .varDecl .uint256 tmp none,hoist aggregateRet CurrentAggregateBody.key,
  .varDecl .uint256 exposureView (some (.castOp .uintCleanup 256 (.var tmp))),
  .varDecl .uint256 tmp none,CurrentRepMinimum.ceilHoist exposureView,
  .varDecl .uint256 ceilingView (some (.castOp .uintCleanup 256 (.castOp .uintCast 256 (.var tmp)))),
  .varDecl .uint256 operand (some sumFormula.core),
  .returnValues [.castOp .uintCleanup 256 (.var operand)]]
def body : Source.Stmt := .block [.skip,.block [.block statements]]

/-- The complete collateral-minimum body combines the two separately observed
helper bodies. They run at their own actual entered runtimes, so no equality
between their external worlds is assumed. The only arithmetic success premise
is the checked-add primitive; the ceiling result is derived from its body. -/
theorem bodyRun (t : FunctionTable)
    (ceilLinked : Inv32Library.LinkAt t CurrentCeilDiv.ceilKey [.word "a",.word "b"] [.word "_ret0"] CurrentCeilDiv.ceilShape.value)
    (uintLinked : Inv32Library.LinkAt t Inv32Bodies.ToUint.key [.flag "b"] [.word "u"] Inv32Bodies.ToUint.body)
    (collateralFn aggregateFn : InternalFunction) (n : Nat) (c : Context) (r : Runtime)
    (collateralCallee aggregateCallee : Runtime) (rows : ScriptedResponder) (collateral exposure sum : Nat)
    (collateralFit : collateral<R) (exposureFit : exposure<R)
    (cf : t.lookup? collateralKey=some collateralFn) (cp : collateralFn.params=[])
    (cr : collateralFn.returns=[⟨"_ret0",.uint256,false⟩])
    (af : t.lookup? CurrentAggregateBody.key=some aggregateFn) (ap : aggregateFn.params=[])
    (ar : aggregateFn.returns=[⟨"_ret0",.uint256,false⟩])
    (collateralObserved : (Stmt.eval (n+60) t {c with checked:=true}
      (entered (captured (start r) collateralRet)) collateralFn.body).runWith rows=
      .ok (.returned collateralCallee [.word collateral]))
    (aggregateObserved : (Stmt.eval (n+60) t {c with checked:=true}
      (entered (captured (afterCollateral r collateralCallee collateral) aggregateRet)) aggregateFn.body).runWith rows=
      .ok (.returned aggregateCallee [.word exposure]))
    (addition : checkedAdd true collateral (Inv03.ceilQuot exposure 100)=.ok sum) :
    ∃ final, (Stmt.eval (n+66) t c (entry r) body).runWith rows=
      .ok (.returned final [.word (collateral+Inv03.ceilQuot exposure 100)]) := by
  let first := afterCollateral r collateralCallee collateral
  let second := afterAggregate r collateralCallee aggregateCallee collateral exposure
  let third := afterCeiling r collateralCallee aggregateCallee collateral exposure
  let total := collateral+Inv03.ceilQuot exposure 100
  let done := third.declareLocal operand (.word total)
  have ceilFit := CurrentRepMinimum.ceilingFits exposure exposureFit
  have fit : total<R := by
    have bound := Inv48.MainExecution.add_normal _ _ _ addition
    change collateral%R+(Inv03.ceilQuot exposure 100)%R<R at bound
    simpa only [Nat.mod_eq_of_lt collateralFit,Nat.mod_eq_of_lt ceilFit] using bound
  have D0 := Inv32FloorStart.zero (n+62) t c (start r) tmp
  have H0 := hoistRun t collateralFn collateralKey collateralRet (n+60) c (start r) collateralCallee
    rows collateral (by decide) cf cp cr collateralObserved
  have D1 := Inv32Hoist.declEval (n+62) t c ((restored collateralCallee (start r)).declareLocal tmp (.word collateral))
    collateralView .uint256 (.castOp .uintCleanup 256 (.var tmp)) collateral
    (ReleaseQuote.readClean (localReads _ _ _ _ (Inv48.MainExecution.lookup_declare_self _ _ _))
      collateralFit _ (Nat.le_succ _)) rfl
  have D2 := Inv32FloorStart.zero (n+62) t c first tmp
  have H1 := hoistRun t aggregateFn CurrentAggregateBody.key aggregateRet (n+60) c first aggregateCallee
    rows exposure (by decide) af ap ar aggregateObserved
  have D3 := Inv32Hoist.declEval (n+62) t c ((restored aggregateCallee first).declareLocal tmp (.word exposure))
    exposureView .uint256 (.castOp .uintCleanup 256 (.var tmp)) exposure
    (ReleaseQuote.readClean (localReads _ _ _ _ (Inv48.MainExecution.lookup_declare_self _ _ _))
      exposureFit _ (Nat.le_succ _)) rfl
  have D4 := Inv32FloorStart.zero (n+62) t c second tmp
  have H2 := CurrentRepMinimum.ceilHoistRun t ceilLinked uintLinked (n+46) c second exposureView exposure exposureFit
    (Inv48.MainExecution.lookup_declare_self _ _ _) (by decide)
  have rv := CurrentClone.castBits (localReads c (second.declareLocal tmp (.word (Inv03.ceilQuot exposure 100)))
    tmp (Inv03.ceilQuot exposure 100) (Inv48.MainExecution.lookup_declare_self _ _ _)) 256 (by decide) (by decide) ceilFit
  have D5 := Inv32Hoist.declEval (n+62) t c (second.declareLocal tmp (.word (Inv03.ceilQuot exposure 100)))
    ceilingView .uint256 (.castOp .uintCleanup 256 (.castOp .uintCast 256 (.var tmp))) (Inv03.ceilQuot exposure 100)
    (ReleaseQuote.readClean rv ceilFit _ (by decide)) rfl
  have restoreRead (callee caller : Runtime) (name : String) :
      (restored callee caller).lookupLocal? name=caller.lookupLocal? name := rfl
  have C : third.lookupLocal? collateralView=some (.word collateral) := by
    simp [collateralView,exposureView,ceilingView,tmp,third,afterCeiling,afterAggregate,restoreRead,afterCollateral,
      Inv48.MainExecution.lookup_declare_other,Inv48.MainExecution.lookup_declare_self]
  have E : third.lookupLocal? ceilingView=some (.word (Inv03.ceilQuot exposure 100)) :=
    Inv48.MainExecution.lookup_declare_self _ _ _
  have formula : sumFormula.run c.checked (Inv32Actions.locals third)=some total := by
    have X := Inv32ProductValues.cleanup (Inv32Scalar.localWord collateralView) c.checked
      (Inv32Actions.locals third) collateral collateralFit (by simp [Inv32Scalar.localWord,Inv32Actions.locals,C])
    have Y := Inv32ProductValues.cleanup (Inv32Scalar.localWord ceilingView) c.checked
      (Inv32Actions.locals third) (Inv03.ceilQuot exposure 100) ceilFit (by simp [Inv32Scalar.localWord,Inv32Actions.locals,E])
    apply Inv32ProductValues.cleanup _ _ _ _ fit
    apply Inv32ProductValues.cleanup _ _ _ _ fit
    simp [Inv32WideWords.addF,Inv32Scalar.binary,Inv32QuoteExpr.w,X,Y,
      addValue _ _ _ collateralFit ceilFit fit,Inv32Scalar.projectWord,total]
  have D6 := Inv32Hoist.declEval (n+62) t c third operand .uint256 sumFormula.core total
    (Inv32Actions.evalFormula sumFormula c third total (by decide) formula) rfl
  have R := Inv32CompareValues.retOne (n+62) t c done (.castOp .uintCleanup 256 (.var operand)) total
    (ReleaseQuote.readClean (localReads _ _ _ _ (Inv48.MainExecution.lookup_declare_self _ _ _))
      fit _ (Nat.le_succ _))
  have innerRun : (Stmt.evalList (n+63) t c (start r) statements).runWith rows=
      .ok (.returned done [.word total]) := by
    apply seqRun _ _ _ _ _ _ _ _ _ (by rw [D0];rfl)
    apply seqRun _ _ _ _ _ _ _ _ _ H0
    apply seqRun _ _ _ _ _ _ _ _ _ (by rw [D1];rfl)
    apply seqRun _ _ _ _ _ _ _ _ _ (by change (Stmt.eval (n+63) t c first _).runWith rows=_;rw [D2];rfl)
    apply seqRun _ _ _ _ _ _ _ _ _ H1
    apply seqRun _ _ _ _ _ _ _ _ _ (by rw [D3];rfl)
    apply seqRun _ _ _ _ _ _ _ _ _ (by change (Stmt.eval (n+63) t c second _).runWith rows=_;rw [D4];rfl)
    apply seqRun _ _ _ _ _ _ _ _ _ (by rw [H2];rfl)
    apply seqRun _ _ _ _ _ _ _ _ _ (by rw [D5];rfl)
    apply seqRun _ _ _ _ _ _ _ _ _ (by change (Stmt.eval (n+63) t c third _).runWith rows=_;rw [D6];rfl)
    change (Stmt.evalList (n+63) t c done [.returnValues [.castOp .uintCleanup 256 (.var operand)]]).runWith rows=_
    rw [Stmt.evalList,R];rfl
  have inner := blockRun (n+63) t c (entry r).pushScope.pushScope rows _ _ innerRun
  have middle : (Stmt.eval (n+65) t c (entry r).pushScope (.block [.block statements])).runWith rows=
      .ok (.returned done.popScope.popScope [.word total]) := by
    apply blockRun (n+64) t c (entry r).pushScope rows _ (.returned done.popScope [.word total])
    rw [Stmt.evalList,runWithBind,inner];rfl
  refine ⟨done.popScope.popScope.popScope,?_⟩
  apply blockRun (n+65) t c (entry r) rows _ (.returned done.popScope.popScope [.word total])
  apply seqRun _ _ _ _ _ _ _ _ _ (by rw [Stmt.eval];rfl)
  rw [Stmt.evalList,runWithBind,middle];rfl

#print axioms bodyRun

open Inv32Shapes Inv03.Bodies CurrentCloneSites in
def bodyPattern := block [Stmt_skip,block [block [
  decl CurrentGetters.tmp Option_none,hoistPattern Ty_uint256 collateralRet collateralKey,
  decl collateralView (Option_some (wvar CurrentGetters.tmp)),
  decl CurrentGetters.tmp Option_none,hoistPattern Ty_uint256 aggregateRet CurrentAggregateBody.key,
  decl exposureView (Option_some (wvar CurrentGetters.tmp)),
  decl CurrentGetters.tmp Option_none,CurrentRepMinimum.ceilPattern exposureView,
  decl ceilingView (Option_some (clean (Expr_castOp CastKind_uintCast (lit 256) (varP CurrentGetters.tmp)))),
  decl operand (Option_some (clean (clean (Expr_binary BinaryOp_add (wvar collateralView) (wvar ceilingView))))),
  ret (wvar operand)]]]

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
  | .error _ => "FAIL collateral minimum translation"
  | .ok model => match model.core.table.lookup? key with
    | none => "FAIL collateral minimum registration"
    | some fn => if bodyCheck fn then "CURRENT_COLLATERAL_MINIMUM_BODY_PASS"
        else "FAIL collateral minimum body"

#print axioms addValue
#print axioms body_sound

/-- The authenticated current collateral minimum returns the sum computed from
its observed minimumReportCollateral and aggregateExposure helper bodies. -/
theorem actualReturn (t : FunctionTable) (fn : InternalFunction) (checked : bodyCheck fn=true)
    (ceilLinked : Inv32Library.LinkAt t CurrentCeilDiv.ceilKey [.word "a",.word "b"] [.word "_ret0"] CurrentCeilDiv.ceilShape.value)
    (uintLinked : Inv32Library.LinkAt t Inv32Bodies.ToUint.key [.flag "b"] [.word "u"] Inv32Bodies.ToUint.body)
    (collateralFn aggregateFn : InternalFunction) (n : Nat) (c : Context) (r : Runtime)
    (collateralCallee aggregateCallee : Runtime) (rows : ScriptedResponder) (collateral exposure sum : Nat)
    (collateralFit : collateral<R) (exposureFit : exposure<R)
    (cf : t.lookup? collateralKey=some collateralFn) (cp : collateralFn.params=[])
    (cr : collateralFn.returns=[⟨"_ret0",.uint256,false⟩])
    (af : t.lookup? CurrentAggregateBody.key=some aggregateFn) (ap : aggregateFn.params=[])
    (ar : aggregateFn.returns=[⟨"_ret0",.uint256,false⟩])
    (collateralObserved : (Stmt.eval (n+60) t {c with checked:=true}
      (entered (captured (start r) collateralRet)) collateralFn.body).runWith rows=
      .ok (.returned collateralCallee [.word collateral]))
    (aggregateObserved : (Stmt.eval (n+60) t {c with checked:=true}
      (entered (captured (afterCollateral r collateralCallee collateral) aggregateRet)) aggregateFn.body).runWith rows=
      .ok (.returned aggregateCallee [.word exposure]))
    (addition : checkedAdd true collateral (Inv03.ceilQuot exposure 100)=.ok sum)
    (final : Runtime) (raw : List Value)
    (successful : (Stmt.eval (n+66) t c (entry r) fn.body).runWith rows=.ok (.returned final raw)) :
    raw=[.word (collateral+Inv03.ceilQuot exposure 100)] := by
  obtain ⟨_,_,source⟩ := body_sound fn checked
  obtain ⟨result,actual⟩ := bodyRun t ceilLinked uintLinked collateralFn aggregateFn n c r
    collateralCallee aggregateCallee rows collateral exposure sum collateralFit exposureFit
    cf cp cr af ap ar collateralObserved aggregateObserved addition
  rw [source,actual] at successful
  exact (Result.returned.inj (Except.ok.inj successful)).2.symm

#print axioms actualReturn

/-- Carry the derived REP scalar through the actual internal-call entry,
return coercion and caller-local restoration. -/
theorem repCallerRun (t : FunctionTable) (linked : CurrentAggregateBody.Links t) (fn : InternalFunction)
    (found : t.lookup? CurrentRepMinimum.key=some fn) (checked : CurrentRepMinimum.bodyCheck fn=true)
    (ceilLinked : Inv32Library.LinkAt t CurrentCeilDiv.ceilKey [.word "a",.word "b"] [.word "_ret0"] CurrentCeilDiv.ceilShape.value)
    (uintLinked : Inv32Library.LinkAt t Inv32Bodies.ToUint.key [.flag "b"] [.word "u"] Inv32Bodies.ToUint.body)
    (n : Nat) (c : Context) (r : Runtime)
    (targets : List String)
    (size : (CurrentClone.bytes {c with checked:=true} {r with locals:=[]}).length=141) (value : Nat) (rows : ScriptedResponder)
    (out : CallResponse) (fit : value<R)
    (away : wordEq (CurrentAggregateBody.poolValue {c with checked:=true} (CurrentRepMinimum.start {r with locals:=[]})) c.self=false)
    (ok : out.success=true)
    (ans : rows.answerCall? (snapshotWorld {c with checked:=true} r.state)
      (buildCallRequest {c with checked:=true} .staticcall (CurrentAggregateBody.poolValue {c with checked:=true} (CurrentRepMinimum.start {r with locals:=[]}))
        (CurrentRepMinimum.wire (CurrentAggregateBody.universeValue {c with checked:=true} (CurrentRepMinimum.start {r with locals:=[]}))) 0 none)=some out)
    (decoded : abiDecodeValuesExcept? [.uint256] ((byteArrayToBytes out.returnData).map normByte)=.ok [.word value]) :
    let cc := {c with checked:=true}
    let rr := {r with locals:=[]}
    (Stmt.eval (n+61) t c r (.internalCall targets CurrentRepMinimum.key [])).runWith rows=
      (internalCallAssign (restored
        (CurrentRepMinimum.finished cc rr value out).popScope.popScope.popScope r)
        targets [.word (Inv03.ceilQuot value 100)]).runWith rows := by
  obtain ⟨ps,rs,source⟩ := CurrentRepMinimum.body_sound fn checked
  apply scalarCall t fn CurrentRepMinimum.key (n+60) c r _ targets rows _ found ps rs
  rw [source]
  exact CurrentRepMinimum.bodyRun t linked ceilLinked uintLinked n {c with checked:=true}
    {r with locals:=[]} size value rows out fit away ok ans decoded

#print axioms repCallerRun

/-- ABI encoding of the raw scalar returned by this authenticated actual body.
This certifies the encoder result; public dispatcher extraction is separate. -/
theorem actualReturnAbi (t : FunctionTable) (fn : InternalFunction) (checked : bodyCheck fn=true)
    (ceilLinked : Inv32Library.LinkAt t CurrentCeilDiv.ceilKey [.word "a",.word "b"] [.word "_ret0"] CurrentCeilDiv.ceilShape.value)
    (uintLinked : Inv32Library.LinkAt t Inv32Bodies.ToUint.key [.flag "b"] [.word "u"] Inv32Bodies.ToUint.body)
    (collateralFn aggregateFn : InternalFunction) (n : Nat) (c : Context) (r : Runtime)
    (collateralCallee aggregateCallee : Runtime) (rows : ScriptedResponder) (collateral exposure sum : Nat)
    (collateralFit : collateral<R) (exposureFit : exposure<R)
    (cf : t.lookup? collateralKey=some collateralFn) (cp : collateralFn.params=[])
    (cr : collateralFn.returns=[⟨"_ret0",.uint256,false⟩])
    (af : t.lookup? CurrentAggregateBody.key=some aggregateFn) (ap : aggregateFn.params=[])
    (ar : aggregateFn.returns=[⟨"_ret0",.uint256,false⟩])
    (collateralObserved : (Stmt.eval (n+60) t {c with checked:=true}
      (entered (captured (start r) collateralRet)) collateralFn.body).runWith rows=
      .ok (.returned collateralCallee [.word collateral]))
    (aggregateObserved : (Stmt.eval (n+60) t {c with checked:=true}
      (entered (captured (afterCollateral r collateralCallee collateral) aggregateRet)) aggregateFn.body).runWith rows=
      .ok (.returned aggregateCallee [.word exposure]))
    (addition : checkedAdd true collateral (Inv03.ceilQuot exposure 100)=.ok sum)
    (final : Runtime) (raw : List Value)
    (successful : (Stmt.eval (n+66) t c (entry r) fn.body).runWith rows=.ok (.returned final raw)) :
    abiEncodeValues? [.uint256] raw=some (wordToBytesBE wordBytes (collateral+Inv03.ceilQuot exposure 100)) := by
  rw [actualReturn t fn checked ceilLinked uintLinked collateralFn aggregateFn n c r collateralCallee aggregateCallee rows collateral exposure sum collateralFit exposureFit cf cp cr af ap ar collateralObserved aggregateObserved addition final raw successful]
  simp only [abiEncodeValues?,Ty.listAbiHeadWords?,Ty.abiHeadWords?,Ty.isDynamicAbi,
    abiEncodeValuesAux?,abiEncodeStaticValue?,abiStaticBytes?,Ty.staticAbiHeadWords?,
    Bool.false_eq_true,ite_false,Bind.bind,Option.bind,List.append_nil]

#print axioms actualReturnAbi

end Inv48.CurrentCollateralMinimum

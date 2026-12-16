import Inv48ReportMinimum
import Inv48ScalarTransport
open SolidCore.Solidity.Source EvmCompiler.Simulation
namespace Inv48.CollateralObserved
open Inv48.MainExecution Inv32Division
set_option maxRecDepth 262144
set_option maxHeartbeats 6000000

/-- A decoded response at one exact helper checkpoint. No other helper's
snapshot, target or response can discharge this observation. -/
structure WordObservation (c : Context) (r : Runtime) (rows : ScriptedResponder)
    (target : Nat) (data : List Byte) where
  value : Nat
  response : CallResponse
  fit : value<Inv32Division.R
  away : wordEq target c.self=false
  ok : response.success=true
  answer : rows.answerCall? (snapshotWorld c r.state)
    (buildCallRequest c .staticcall target data 0 none)=some response
  decoded : abiDecodeValuesExcept? [.uint256]
    ((byteArrayToBytes response.returnData).map normByte)=.ok [.word value]

def reportCaller (r : Runtime) := Inv48.CurrentCollateralMinimum.captured
  (Inv48.CurrentCollateralMinimum.start r) Inv48.CurrentCollateralMinimum.collateralRet

def reportBase (r : Runtime) := {reportCaller r with locals:=[]}
def reportTarget (c : Context) (r : Runtime) := Inv48.CurrentAggregateBody.poolValue c
  (Inv48.CurrentReportMinimum.start (reportBase r))
def reportFinal (c : Context) (r : Runtime) (out : CallResponse) :=
  Inv48.CurrentGetters.entry (Inv48.CurrentAggregate.wordReply c
    (Inv48.CurrentClone.post c (reportBase r)) (reportTarget c r) Inv48.CurrentReportMinimum.wire out)
def aggregateCaller (r report : Runtime) (collateral : Nat) := Inv48.CurrentCollateralMinimum.captured
  (Inv48.CurrentCollateralMinimum.afterCollateral r report collateral) Inv48.CurrentCollateralMinimum.aggregateRet

def aggregateBase (r report : Runtime) (collateral : Nat) := {aggregateCaller r report collateral with locals:=[]}
def aggregateTarget (c : Context) (r report : Runtime) (collateral : Nat) :=
  Inv48.CurrentAggregateBody.poolValue c (Inv48.CurrentAggregateBody.start (aggregateBase r report collateral))
def aggregateData (c : Context) (r report : Runtime) (collateral : Nat) :=
  Inv48.CurrentOracleInputs.wire (Inv48.CurrentAggregateBody.universeValue c
    (Inv48.CurrentAggregateBody.start (aggregateBase r report collateral)))
def aggregateFinal (c : Context) (r report : Runtime) (collateral : Nat) (out : CallResponse) :=
  Inv48.CurrentGetters.entry (Inv48.CurrentAggregate.wordReply c
    (Inv48.CurrentClone.post c (Inv48.CurrentClone.post c (aggregateBase r report collateral)))
    (aggregateTarget c r report collateral) (aggregateData c r report collateral) out)

open Inv08 Inv48.CurrentGetters Inv48.CurrentCollateralMinimum in
open Inv48.CurrentAggregateBody (seqRun blockRun seqAppend runWithBind) in
theorem bodyRunFramed (t : FunctionTable)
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
    (frame : Inv48.QuoteFrontier.Preserves r aggregateCallee) :
    ∃ final, (Stmt.eval (n+66) t c (entry r) body).runWith rows=
      .ok (.returned final [.word (collateral+Inv03.ceilQuot exposure 100)]) ∧
      Inv48.QuoteFrontier.Preserves r final ∧ final.state=aggregateCallee.state := by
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
  refine ⟨done.popScope.popScope.popScope,?_,⟨frame.frontier,frame.byteFrontier,frame.cells⟩,rfl⟩
  apply blockRun (n+65) t c (entry r) rows _ (.returned done.popScope.popScope [.word total])
  apply seqRun _ _ _ _ _ _ _ _ _ (by rw [Stmt.eval];rfl)
  rw [Stmt.evalList,runWithBind,middle];rfl

/-- Clone allocation preserves every older cell even when the response adopts
another world. No identity between the response worlds is required. -/
theorem report_frame (c : Context) (r : Runtime) (out : CallResponse) :
    Inv48.QuoteFrontier.Preserves r (reportFinal c r out) := by
  refine ⟨?_,?_,fun id earlier => ?_⟩
  · change r.nextMemory≤r.nextMemory+1
    omega
  · change r.nextMemoryByte≤(Inv48.CurrentClone.post c (reportBase r)).nextMemoryByte
    simp only [Inv48.CurrentClone.post,Runtime.allocMemory]
    dsimp only [reportBase,reportCaller,aggregateBase,aggregateCaller,Inv48.CurrentCollateralMinimum.captured,
      Inv48.CurrentCollateralMinimum.start,Inv48.CurrentCollateralMinimum.afterCollateral,Inv48.CurrentCollateralMinimum.restored,
      Inv48.CurrentGetters.entry,Runtime.pushScope,Runtime.declareLocal,Runtime.withFrame]
    omega
  · exact Inv48.CurrentClone.post_cell c (reportBase r) id earlier

theorem aggregate_frame (c : Context) (r report : Runtime) (collateral : Nat) (out : CallResponse) :
    Inv48.QuoteFrontier.Preserves report (aggregateFinal c r report collateral out) := by
  refine ⟨?_,?_,fun id earlier => ?_⟩
  · change report.nextMemory≤report.nextMemory+1+1
    omega
  · change report.nextMemoryByte≤
      (Inv48.CurrentClone.post c (Inv48.CurrentClone.post c (aggregateBase r report collateral))).nextMemoryByte
    simp only [Inv48.CurrentClone.post,Runtime.allocMemory]
    dsimp only [reportBase,reportCaller,aggregateBase,aggregateCaller,Inv48.CurrentCollateralMinimum.captured,
      Inv48.CurrentCollateralMinimum.start,Inv48.CurrentCollateralMinimum.afterCollateral,Inv48.CurrentCollateralMinimum.restored,
      Inv48.CurrentGetters.entry,Runtime.pushScope,Runtime.declareLocal,Runtime.withFrame]
    omega
  · exact Inv48.CurrentCloneFrames.two_allocations c (aggregateBase r report collateral) id earlier

/-- Both helper observations are executed at the callers constructed by the
collateral body itself. The aggregate snapshot includes the report response's
adopted world. Neither helper-body result is an assumption. -/
theorem bodyRunState (t : FunctionTable) (linked : Inv48.CurrentAggregateBody.Links t)
    (ceilLinked : Inv32Library.LinkAt t Inv48.CurrentCeilDiv.ceilKey
      [.word "a",.word "b"] [.word "_ret0"] Inv48.CurrentCeilDiv.ceilShape.value)
    (uintLinked : Inv32Library.LinkAt t Inv32Bodies.ToUint.key
      [.flag "b"] [.word "u"] Inv32Bodies.ToUint.body)
    (reportFn aggregateFn : InternalFunction) (n : Nat) (c : Context) (r : Runtime)
    (rows : ScriptedResponder)
    (reportFound : t.lookup? Inv48.CurrentReportMinimum.key=some reportFn)
    (reportChecked : Inv48.CurrentReportMinimum.bodyCheck reportFn=true)
    (aggregateFound : t.lookup? Inv48.CurrentAggregateBody.key=some aggregateFn)
    (aggregateParams : aggregateFn.params=[])
    (aggregateReturns : aggregateFn.returns=[⟨"_ret0",.uint256,false⟩])
    (aggregateSource : aggregateFn.body=Inv48.CurrentAggregateBody.body)
    (reportSize : (Inv48.CurrentClone.bytes {c with checked:=true} (reportBase r)).length=141)
    (report : WordObservation {c with checked:=true} (reportBase r) rows
      (reportTarget {c with checked:=true} r) Inv48.CurrentReportMinimum.wire)
    (aggregateSize : (Inv48.CurrentClone.bytes {c with checked:=true}
      (aggregateBase r (reportFinal {c with checked:=true} r report.response) report.value)).length=141)
    (aggregate : WordObservation {c with checked:=true}
      (aggregateBase r (reportFinal {c with checked:=true} r report.response) report.value) rows
      (aggregateTarget {c with checked:=true} r (reportFinal {c with checked:=true} r report.response) report.value)
      (aggregateData {c with checked:=true} r (reportFinal {c with checked:=true} r report.response) report.value))
    (sum : Nat) (addition : checkedAdd true report.value (Inv03.ceilQuot aggregate.value 100)=.ok sum) :
    ∃ final, (Stmt.eval (n+66) t c (Inv48.CurrentGetters.entry r) Inv48.CurrentCollateralMinimum.body).runWith rows=
      .ok (.returned final [.word (report.value+Inv03.ceilQuot aggregate.value 100)]) ∧
      Inv48.QuoteFrontier.Preserves r final ∧
      final.state=(aggregateFinal {c with checked:=true} r
        (reportFinal {c with checked:=true} r report.response) report.value aggregate.response).state := by
  obtain ⟨rp,rr,rb⟩ := Inv48.CurrentReportMinimum.body_sound reportFn reportChecked
  have reportRun := Inv48.CurrentReportMinimum.bodyRun t linked n {c with checked:=true}
    (reportBase r) reportSize report.value rows report.response report.fit report.away report.ok report.answer report.decoded
  have aggregateRun := Inv48.CurrentOracleInputs.bodyRun t linked n {c with checked:=true}
    (aggregateBase r (reportFinal {c with checked:=true} r report.response) report.value)
    aggregateSize aggregate.value rows aggregate.response aggregate.fit aggregate.away aggregate.ok aggregate.answer aggregate.decoded
  apply bodyRunFramed t ceilLinked uintLinked reportFn aggregateFn n c r
    (reportFinal {c with checked:=true} r report.response)
    (aggregateFinal {c with checked:=true} r (reportFinal {c with checked:=true} r report.response) report.value aggregate.response)
    rows report.value aggregate.value sum report.fit aggregate.fit reportFound rp rr aggregateFound aggregateParams aggregateReturns
  · rw [rb]
    exact reportRun
  · rw [aggregateSource]
    exact aggregateRun
  · exact addition
  · exact Inv48.QuoteFrontier.trans _ _ _ (report_frame _ _ _) (aggregate_frame _ _ _ _ _)

theorem bodyRun (t : FunctionTable) (linked : Inv48.CurrentAggregateBody.Links t)
    (ceilLinked : Inv32Library.LinkAt t Inv48.CurrentCeilDiv.ceilKey
      [.word "a",.word "b"] [.word "_ret0"] Inv48.CurrentCeilDiv.ceilShape.value)
    (uintLinked : Inv32Library.LinkAt t Inv32Bodies.ToUint.key
      [.flag "b"] [.word "u"] Inv32Bodies.ToUint.body)
    (reportFn aggregateFn : InternalFunction) (n : Nat) (c : Context) (r : Runtime)
    (rows : ScriptedResponder)
    (reportFound : t.lookup? Inv48.CurrentReportMinimum.key=some reportFn)
    (reportChecked : Inv48.CurrentReportMinimum.bodyCheck reportFn=true)
    (aggregateFound : t.lookup? Inv48.CurrentAggregateBody.key=some aggregateFn)
    (aggregateParams : aggregateFn.params=[])
    (aggregateReturns : aggregateFn.returns=[⟨"_ret0",.uint256,false⟩])
    (aggregateSource : aggregateFn.body=Inv48.CurrentAggregateBody.body)
    (reportSize : (Inv48.CurrentClone.bytes {c with checked:=true} (reportBase r)).length=141)
    (report : WordObservation {c with checked:=true} (reportBase r) rows
      (reportTarget {c with checked:=true} r) Inv48.CurrentReportMinimum.wire)
    (aggregateSize : (Inv48.CurrentClone.bytes {c with checked:=true}
      (aggregateBase r (reportFinal {c with checked:=true} r report.response) report.value)).length=141)
    (aggregate : WordObservation {c with checked:=true}
      (aggregateBase r (reportFinal {c with checked:=true} r report.response) report.value) rows
      (aggregateTarget {c with checked:=true} r (reportFinal {c with checked:=true} r report.response) report.value)
      (aggregateData {c with checked:=true} r (reportFinal {c with checked:=true} r report.response) report.value))
    (sum : Nat) (addition : checkedAdd true report.value (Inv03.ceilQuot aggregate.value 100)=.ok sum) :
    ∃ final, (Stmt.eval (n+66) t c (Inv48.CurrentGetters.entry r) Inv48.CurrentCollateralMinimum.body).runWith rows=
      .ok (.returned final [.word (report.value+Inv03.ceilQuot aggregate.value 100)]) ∧
      Inv48.QuoteFrontier.Preserves r final := by
  obtain ⟨final,run,frame,_⟩ := bodyRunState t linked ceilLinked uintLinked reportFn aggregateFn n c r
    rows reportFound reportChecked aggregateFound aggregateParams aggregateReturns aggregateSource
    reportSize report aggregateSize aggregate sum addition
  exact ⟨final,run,frame⟩

/-- Apply the derived collateral execution to the actual no-argument entered
runtime. Compatibility refers to the observed outer transcript only; all
nested response matches above use their own computed checkpoints. -/
theorem observed_result (n : Nat) (table : FunctionTable) (context : Context)
    (caller entered : Runtime) (saved : LocalEnv) (fn : InternalFunction) (result : Result)
    (trace : Interaction.Transcript) (rows : ScriptedResponder) (value : Nat)
    (checked : Inv48.CurrentCollateralMinimum.bodyCheck fn=true)
    (entry : internalCallEnter? fn [] caller=some (entered,saved))
    (run : Interaction.Executes (Stmt.eval (n+66) table {context with checked:=true} entered fn.body)
      trace (.ok result))
    (compatible : ScriptedCompatible rows trace)
    (derived : ∃ final, (Stmt.eval (n+66) table {context with checked:=true}
      (Inv48.CurrentGetters.entry {caller with locals:=[]}) Inv48.CurrentCollateralMinimum.body).runWith rows=
      .ok (.returned final [.word value])) :
    ∃ final, result=.returned final [.word value] := by
  obtain ⟨params,returns,source⟩ := Inv48.CurrentCollateralMinimum.body_sound fn checked
  obtain ⟨actualEntry,_⟩ := Inv48.MinimumScalars.scalar_entry fn caller entered saved params returns entry
  have observed := scripted_observed_run rows _ _ _ run compatible
  rw [actualEntry,source] at observed
  obtain ⟨final,actual⟩ := derived
  change (Stmt.eval (n+66) table {context with checked:=true}
    (Inv48.CurrentGetters.entry {caller with locals:=[]}) Inv48.CurrentCollateralMinimum.body).runWith rows=.ok result at observed
  rw [actual] at observed
  exact ⟨final,(Except.ok.inj observed).symm⟩

/-- Environmental facts are indexed by the exact collateral-helper caller.
The second observation is indexed by the first response's actual adopted world. -/
structure Environment (t : FunctionTable) (c : Context) (r : Runtime) (rows : ScriptedResponder) where
  linked : Inv48.CurrentAggregateBody.Links t
  ceilLinked : Inv32Library.LinkAt t Inv48.CurrentCeilDiv.ceilKey
    [.word "a",.word "b"] [.word "_ret0"] Inv48.CurrentCeilDiv.ceilShape.value
  uintLinked : Inv32Library.LinkAt t Inv32Bodies.ToUint.key
    [.flag "b"] [.word "u"] Inv32Bodies.ToUint.body
  reportFn : InternalFunction
  aggregateFn : InternalFunction
  reportFound : t.lookup? Inv48.CurrentReportMinimum.key=some reportFn
  reportChecked : Inv48.CurrentReportMinimum.bodyCheck reportFn=true
  aggregateFound : t.lookup? Inv48.CurrentAggregateBody.key=some aggregateFn
  aggregateParams : aggregateFn.params=[]
  aggregateReturns : aggregateFn.returns=[⟨"_ret0",.uint256,false⟩]
  aggregateSource : aggregateFn.body=Inv48.CurrentAggregateBody.body
  reportSize : (Inv48.CurrentClone.bytes {c with checked:=true} (reportBase r)).length=141
  report : WordObservation {c with checked:=true} (reportBase r) rows
    (reportTarget {c with checked:=true} r) Inv48.CurrentReportMinimum.wire
  aggregateSize : (Inv48.CurrentClone.bytes {c with checked:=true}
    (aggregateBase r (reportFinal {c with checked:=true} r report.response) report.value)).length=141
  aggregate : WordObservation {c with checked:=true}
    (aggregateBase r (reportFinal {c with checked:=true} r report.response) report.value) rows
    (aggregateTarget {c with checked:=true} r (reportFinal {c with checked:=true} r report.response) report.value)
    (aggregateData {c with checked:=true} r (reportFinal {c with checked:=true} r report.response) report.value)
  sum : Nat
  addition : checkedAdd true report.value (Inv03.ceilQuot aggregate.value 100)=.ok sum

/-- The actual observed scalar result and its allocated-prefix frame follow
from the two environmental responses, not from helper-result assumptions. -/
theorem checkpoint_result (n : Nat) (table : FunctionTable) (context : Context)
    (caller entered : Runtime) (saved : LocalEnv) (fn : InternalFunction) (result : Result)
    (trace : Interaction.Transcript) (rows : ScriptedResponder)
    (checked : Inv48.CurrentCollateralMinimum.bodyCheck fn=true)
    (entry : internalCallEnter? fn [] caller=some (entered,saved))
    (run : Interaction.Executes (Stmt.eval (n+66) table {context with checked:=true} entered fn.body)
      trace (.ok result))
    (compatible : ScriptedCompatible rows trace)
    (env : Environment table {context with checked:=true} {caller with locals:=[]} rows) :
    ∃ final, result=.returned final [.word (env.report.value+Inv03.ceilQuot env.aggregate.value 100)] ∧
      Inv48.QuoteFrontier.Preserves caller final := by
  obtain ⟨final,derived,frame⟩ := bodyRun table env.linked env.ceilLinked env.uintLinked env.reportFn env.aggregateFn n
    {context with checked:=true} {caller with locals:=[]} rows env.reportFound env.reportChecked
    env.aggregateFound env.aggregateParams env.aggregateReturns env.aggregateSource env.reportSize env.report
    env.aggregateSize env.aggregate env.sum env.addition
  obtain ⟨params,returns,source⟩ := Inv48.CurrentCollateralMinimum.body_sound fn checked
  obtain ⟨actualEntry,_⟩ := Inv48.MinimumScalars.scalar_entry fn caller entered saved params returns entry
  have observed := scripted_observed_run rows _ _ _ run compatible
  rw [actualEntry,source] at observed
  change (Stmt.eval (n+66) table {context with checked:=true}
    (Inv48.CurrentGetters.entry {caller with locals:=[]}) Inv48.CurrentCollateralMinimum.body).runWith rows=.ok result at observed
  rw [derived] at observed
  exact ⟨final,(Except.ok.inj observed).symm,⟨frame.frontier,frame.byteFrontier,frame.cells⟩⟩

end Inv48.CollateralObserved
#print axioms Inv48.CollateralObserved.bodyRun
#print axioms Inv48.CollateralObserved.observed_result

#print axioms Inv48.CollateralObserved.bodyRunFramed
#print axioms Inv48.CollateralObserved.report_frame
#print axioms Inv48.CollateralObserved.aggregate_frame

#print axioms Inv48.CollateralObserved.checkpoint_result

#print axioms Inv48.CollateralObserved.bodyRunState

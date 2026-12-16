import Inv48CollateralObserved
open SolidCore.Solidity.Source EvmCompiler.Simulation
namespace Inv48.MinimumDerived
open Inv48.MainExecution
set_option maxRecDepth 262144
set_option maxHeartbeats 6000000

def collateralCaller (r : Runtime) := (r.declareLocal "_sol_hoist_0" (.word 0)).pushScope.declareLocal
  Inv48.MinimumScalars.collateralRet (.word 0)
def repCaller (r : Runtime) := (r.declareLocal "_sol_hoist_1" (.word 0)).pushScope.declareLocal
  Inv48.MinimumScalars.repRet (.word 0)

structure Environment (t : FunctionTable) (c : Context) (r middle : Runtime)
    (collateralRows : ScriptedResponder) (collateralTrace repTrace : Interaction.Transcript) where
  collateralFn : InternalFunction
  collateralFound : t.lookup? Inv48.CurrentCollateralMinimum.key=some collateralFn
  collateralChecked : Inv48.CurrentCollateralMinimum.bodyCheck collateralFn=true
  collateral : Inv48.CollateralObserved.Environment t {c with checked:=true}
    {collateralCaller r with locals:=[]} collateralRows
  collateralCompatible : ScriptedCompatible collateralRows collateralTrace
  repFn : InternalFunction
  repFound : t.lookup? Inv48.CurrentRepMinimum.key=some repFn
  repChecked : Inv48.CurrentRepMinimum.bodyCheck repFn=true
  rep : Inv48.MinimumScalars.RepEnvironment t c (repCaller middle) repTrace

def collateralValue {t c r middle rows first second} (env : Environment t c r middle rows first second) :=
  env.collateral.report.value+Inv03.ceilQuot env.collateral.aggregate.value 100

def repValue {t c r middle rows first second} (env : Environment t c r middle rows first second) :=
  Inv03.ceilQuot env.rep.value 100

/-- Both minima are derived from their actual helper executions and own
responses. Scalar copies preserve the first result and price across the second
helper, and all five clone allocations preserve the original allocated quote. -/
theorem pair_result (n : Nat) (t : FunctionTable) (c : Context) (r middle after : Runtime)
    (rows : ScriptedResponder) (first second : Interaction.Transcript) (price : Nat)
    (env : Environment t c r middle rows first second)
    (priceRead : r.lookupLocal? "proposedRepPerEthPrice"=some (.word price))
    (collateralRun : Interaction.Executes (Stmt.eval (n+69) t c (r.declareLocal "_sol_hoist_0" (.word 0))
      (Inv48.MinimumScalars.scalarHoist Inv48.MinimumScalars.collateralRet "_sol_hoist_0"
        Inv48.CurrentCollateralMinimum.key)) first (.ok (.normal middle)))
    (repRun : Interaction.Executes (Stmt.eval (n+69) t c (middle.declareLocal "_sol_hoist_1" (.word 0))
      (Inv48.MinimumScalars.scalarHoist Inv48.MinimumScalars.repRet "_sol_hoist_1"
        Inv48.CurrentRepMinimum.key)) second (.ok (.normal after))) :
    after.lookupLocal? "_sol_hoist_0"=some (.word (collateralValue env)) ∧
      after.lookupLocal? "_sol_hoist_1"=some (.word (repValue env)) ∧
      after.lookupLocal? "proposedRepPerEthPrice"=some (.word price) ∧
      Inv48.QuoteFrontier.Preserves r after := by
  obtain ⟨cp,cr,cb⟩ := Inv48.CurrentCollateralMinimum.body_sound env.collateralFn env.collateralChecked
  obtain ⟨rp,rr,rb⟩ := Inv48.CurrentRepMinimum.body_sound env.repFn env.repChecked
  let e := env.collateral
  obtain ⟨collateralCallee,collateralBody,collateralFrame⟩ := Inv48.CollateralObserved.bodyRun t
    e.linked e.ceilLinked e.uintLinked e.reportFn e.aggregateFn n {c with checked:=true}
    {collateralCaller r with locals:=[]} rows e.reportFound e.reportChecked
    e.aggregateFound e.aggregateParams e.aggregateReturns e.aggregateSource e.reportSize e.report
    e.aggregateSize e.aggregate e.sum e.addition
  have actualCollateral : (Stmt.eval (n+66) t {c with checked:=true}
      (Inv48.CurrentCollateralMinimum.entered (collateralCaller r)) env.collateralFn.body).runWith rows=
      .ok (.returned collateralCallee [.word (collateralValue env)]) := by
    rw [cb]
    exact collateralBody
  have firstFrame : Inv48.QuoteFrontier.Preserves r collateralCallee :=
    ⟨collateralFrame.frontier,collateralFrame.byteFrontier,collateralFrame.cells⟩
  obtain ⟨firstValue,firstLocals,firstMemory⟩ := Inv48.ScalarTransport.hoist_observed t env.collateralFn _ _ _
    (n+66) c r collateralCallee middle rows (collateralValue env) first (by decide)
    env.collateralFound cp cr actualCollateral firstFrame env.collateralCompatible collateralRun
  let repCallee := (Inv48.CurrentRepMinimum.finished {c with checked:=true} {repCaller middle with locals:=[]}
    env.rep.value env.rep.response).popScope.popScope.popScope
  have actualRep : (Stmt.eval (n+66) t {c with checked:=true}
      (Inv48.CurrentCollateralMinimum.entered (repCaller middle)) env.repFn.body).runWith env.rep.rows=
      .ok (.returned repCallee [.word (repValue env)]) := by
    rw [rb]
    exact Inv48.CurrentRepMinimum.bodyRun t env.rep.linked env.rep.ceilLinked env.rep.uintLinked (n+6)
      {c with checked:=true} {repCaller middle with locals:=[]} env.rep.size env.rep.value env.rep.rows env.rep.response
      env.rep.fit env.rep.away env.rep.ok env.rep.answer env.rep.decoded
  have secondFrame : Inv48.QuoteFrontier.Preserves middle repCallee := by
    refine ⟨?_,?_,fun id earlier => ?_⟩
    · change middle.nextMemory≤middle.nextMemory+1+1
      omega
    · change middle.nextMemoryByte≤(Inv48.CurrentClone.post {c with checked:=true}
        (Inv48.CurrentClone.post {c with checked:=true} {repCaller middle with locals:=[]})).nextMemoryByte
      simp only [Inv48.CurrentClone.post,Runtime.allocMemory]
      dsimp only [repCaller,Runtime.pushScope,Runtime.declareLocal]
      omega
    · exact Inv48.CurrentCloneFrames.two_allocations {c with checked:=true} {repCaller middle with locals:=[]} id earlier
  obtain ⟨secondValue,secondLocals,secondMemory⟩ := Inv48.ScalarTransport.hoist_observed t env.repFn _ _ _
    (n+66) c middle repCallee after env.rep.rows (repValue env) second (by decide)
    env.repFound rp rr actualRep secondFrame env.rep.compatible repRun
  exact ⟨(secondLocals _ (by decide)).trans firstValue,secondValue,
    (secondLocals _ (by decide)).trans ((firstLocals _ (by decide)).trans priceRead),
    Inv48.QuoteFrontier.trans _ _ _ firstMemory secondMemory⟩

theorem collateral_fits {t c r middle rows first second} (env : Environment t c r middle rows first second) :
    collateralValue env<Inv32Division.R := by
  have bound := add_normal _ _ _ env.collateral.addition
  have ceiling := Inv48.CurrentRepMinimum.ceilingFits _ env.collateral.aggregate.fit
  change env.collateral.report.value%Inv32Division.R+
    (Inv03.ceilQuot env.collateral.aggregate.value 100)%Inv32Division.R<Inv32Division.R at bound
  simpa only [collateralValue,Nat.mod_eq_of_lt env.collateral.report.fit,Nat.mod_eq_of_lt ceiling] using bound

/-- Helper-derived scalars and the preserved guarded price feed the actual
arithmetic suffix and its terminal return. The original allocated quote prefix
survives both helpers, rounding, maximum and terminal scope. -/
theorem pair_arithmetic_return (n : Nat) (t : FunctionTable) (c : Context)
    (r middle arithmetic before final : Runtime) (rows : ScriptedResponder)
    (first second suffixTrace terminalTrace : Interaction.Transcript) (price : Nat) (raw : List Value)
    (env : Environment t c r middle rows first second)
    (links : MathLinked t) (rejectionLinks : Inv32Rejection.Links t)
    (maxLinked : Inv32Library.LinkAt t minimumMaxKey [.word "a",.word "b"] [.word "_ret0"] Inv48.MinimumMax.body)
    (priceFit : price<Inv32Division.R) (positive : 0<price)
    (priceRead : r.lookupLocal? "proposedRepPerEthPrice"=some (.word price))
    (collateralRun : Interaction.Executes (Stmt.eval (n+69) t c (r.declareLocal "_sol_hoist_0" (.word 0))
      (Inv48.MinimumScalars.scalarHoist Inv48.MinimumScalars.collateralRet "_sol_hoist_0"
        Inv48.CurrentCollateralMinimum.key)) first (.ok (.normal middle)))
    (repRun : Interaction.Executes (Stmt.eval (n+69) t c (middle.declareLocal "_sol_hoist_1" (.word 0))
      (Inv48.MinimumScalars.scalarHoist Inv48.MinimumScalars.repRet "_sol_hoist_1"
        Inv48.CurrentRepMinimum.key)) second (.ok (.normal arithmetic)))
    (suffixRun : Ordered (n+69) t c arithmetic (observedMinimumPrefix.drop 6) suffixTrace before)
    (terminal : Interaction.Executes (Stmt.eval (n+69) t c before observedMinimumReturn)
      terminalTrace (.ok (.returned final raw))) :
    raw=[.word (max (collateralValue env) (Inv03.ceilQuot (repValue env*10^18) price))] ∧
      Inv48.QuoteFrontier.Preserves r final := by
  obtain ⟨collateralRead,repRead,guardedPrice,helperFrame⟩ := pair_result n t c r middle arithmetic rows first second price
    env priceRead collateralRun repRun
  have repFit := Inv48.CurrentRepMinimum.ceilingFits _ env.rep.fit
  obtain ⟨value,bound,memory,frontier,byteFrontier⟩ := Inv48.MinimumScalars.arithmetic_value (n+65) t c arithmetic
    suffixTrace before (collateralValue env) (repValue env) price links rejectionLinks maxLinked
    (collateral_fits env) repFit priceFit positive collateralRead repRead guardedPrice suffixRun
  have expression := Inv48.MinimumMax.cast_local c before "_sol_hoist_3" _ bound value
  have ret := Inv32CompareValues.retOne (n+68) t c before
    (.castOp .uintCleanup 256 (.castOp .uintCast 256 (.var "_sol_hoist_3"))) _ expression
  unfold observedMinimumReturn at terminal
  rw [ret] at terminal
  cases terminal
  exact ⟨rfl,Inv48.QuoteFrontier.trans _ _ _ helperFrame
    (Inv48.QuoteFrontier.of_memory _ _ memory (by omega) (by omega))⟩

/-- Helper wrappers, arithmetic and terminal return are recovered from one
whole minimum execution, with the original enclosing return scopes retained. -/
theorem whole_checkpoints (n t c runtime trace final raw)
    (run : Interaction.Executes (Stmt.eval (n+71) t c runtime observedMinimumBody)
      trace (.ok (.returned final raw))) :
    ∃ entered r middle arithmetic before inner outerTrace priorTrace first second suffixTrace terminalTrace,
      final=inner.popScope.popScope ∧
      Ordered (n+70) t c runtime.pushScope observedMinimumOuterPrefix outerTrace entered ∧
      Ordered (n+69) t c entered.pushScope (observedMinimumPrefix.take 2) priorTrace r ∧
      Interaction.Executes (Stmt.eval (n+69) t c (r.declareLocal "_sol_hoist_0" (.word 0))
        (Inv48.MinimumScalars.scalarHoist Inv48.MinimumScalars.collateralRet "_sol_hoist_0"
          Inv48.CurrentCollateralMinimum.key)) first (.ok (.normal middle)) ∧
      Interaction.Executes (Stmt.eval (n+69) t c (middle.declareLocal "_sol_hoist_1" (.word 0))
        (Inv48.MinimumScalars.scalarHoist Inv48.MinimumScalars.repRet "_sol_hoist_1"
          Inv48.CurrentRepMinimum.key)) second (.ok (.normal arithmetic)) ∧
      Ordered (n+69) t c arithmetic (observedMinimumPrefix.drop 6) suffixTrace before ∧
      Interaction.Executes (Stmt.eval (n+69) t c before observedMinimumReturn)
        terminalTrace (.ok (.returned inner raw)) := by
  obtain ⟨entered,inner,before,outerTrace,checkpoint,terminalTrace,exit,_,outer,prior,terminal⟩ :=
    observed_minimum_return_prefix (n+68) _ _ _ _ _ _ run
  rw [← List.take_append_drop 2 observedMinimumPrefix] at prior
  obtain ⟨r,priorTrace,restTrace,_,prelude,rest⟩ := ordered_split _ _ _ _ _ _ _ _ prior
  change Ordered (n+69) t c r
    (.varDecl .uint256 "_sol_hoist_0" none ::
      Inv48.MinimumScalars.scalarHoist Inv48.MinimumScalars.collateralRet "_sol_hoist_0" Inv48.CurrentCollateralMinimum.key ::
      .varDecl .uint256 "_sol_hoist_1" none ::
      Inv48.MinimumScalars.scalarHoist Inv48.MinimumScalars.repRet "_sol_hoist_1" Inv48.CurrentRepMinimum.key ::
      observedMinimumPrefix.drop 6) restTrace before at rest
  obtain ⟨declared,_,_,_,decl0,rest⟩ := ordered_head _ _ _ _ _ _ _ _ rest
  rw [Stmt.eval] at decl0
  dsimp only at decl0
  rw [Ty.defaultValue] at decl0
  cases decl0
  obtain ⟨middle,first,_,_,collateral,rest⟩ := ordered_head _ _ _ _ _ _ _ _ rest
  obtain ⟨declared,_,_,_,decl1,rest⟩ := ordered_head _ _ _ _ _ _ _ _ rest
  rw [Stmt.eval] at decl1
  dsimp only at decl1
  rw [Ty.defaultValue] at decl1
  cases decl1
  obtain ⟨arithmetic,second,suffixTrace,_,rep,suffixRun⟩ := ordered_head _ _ _ _ _ _ _ _ rest
  exact ⟨entered,r,middle,arithmetic,before,inner,outerTrace,priorTrace,first,second,suffixTrace,terminalTrace,
    exit,outer,prelude,collateral,rep,suffixRun,terminal⟩

end Inv48.MinimumDerived
#print axioms Inv48.MinimumDerived.pair_result

#print axioms Inv48.MinimumDerived.collateral_fits
#print axioms Inv48.MinimumDerived.pair_arithmetic_return

#print axioms Inv48.MinimumDerived.whole_checkpoints

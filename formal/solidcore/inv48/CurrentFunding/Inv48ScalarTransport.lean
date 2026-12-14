import Inv48MinimumScalars
import Inv48QuoteFrontier
open SolidCore.Solidity SolidCore.Solidity.Source EvmCompiler.Simulation
namespace Inv48.ScalarTransport
open Inv48.MainExecution
set_option maxRecDepth 262144
set_option maxHeartbeats 6000000

/-- The arithmetic suffix and terminal return are selected from the same
completed minimum body. The arithmetic entry is the actual checkpoint after
both scalar helpers; no independent terminal execution is supplied. -/
theorem minimum_arithmetic_return (n table context runtime trace final raw collateral minimumRep price)
    (links : MathLinked table) (rejectionLinks : Inv32Rejection.Links table)
    (maxLinked : Inv32Library.LinkAt table minimumMaxKey [.word "a",.word "b"]
      [.word "_ret0"] Inv48.MinimumMax.body)
    (collateralFit : collateral<Inv32Division.R)
    (repFit : minimumRep<Inv32Division.R) (priceFit : price<Inv32Division.R)
    (positive : 0<price)
    (bindings : ∀ entered before first checkpoint,
      Ordered (n+5) table context runtime.pushScope observedMinimumOuterPrefix first entered →
      Ordered (n+4) table context entered.pushScope (observedMinimumPrefix.take 6) checkpoint before →
      before.lookupLocal? "_sol_hoist_0"=some (.word collateral) ∧
      before.lookupLocal? "_sol_hoist_1"=some (.word minimumRep) ∧
      before.lookupLocal? "proposedRepPerEthPrice"=some (.word price))
    (run : Interaction.Executes (Stmt.eval (n+6) table context runtime observedMinimumBody)
      trace (.ok (.returned final raw))) :
    raw=[.word (max collateral (Inv03.ceilQuot (minimumRep*10^18) price))] := by
  obtain ⟨entered,inner,before,first,checkpoint,last,_,_,outer,prior,terminal⟩ :=
    observed_minimum_return_prefix (n+3) _ _ _ _ _ _ run
  rw [← List.take_append_drop 6 observedMinimumPrefix] at prior
  obtain ⟨arithmetic,left,right,_,helpers,suffix⟩ := ordered_split _ _ _ _ _ _ _ _ prior
  obtain ⟨collateralRead,repRead,priceRead⟩ := bindings entered arithmetic first left outer helpers
  exact (Inv48.MinimumScalars.arithmetic_raw_return n table context arithmetic right before inner raw last
    collateral minimumRep price links rejectionLinks maxLinked collateralFit repFit priceFit positive
    collateralRead repRead priceRead suffix terminal).1

theorem hoistRun (t : FunctionTable) (fn : InternalFunction) (key ret target : String)
    (n : Nat) (c : Context) (r callee : Runtime) (rows : ScriptedResponder) (value : Nat)
    (different : ret≠target)
    (found : t.lookup? key=some fn) (ps : fn.params=[])
    (rs : fn.returns=[⟨"_ret0",.uint256,false⟩])
    (run : (Stmt.eval n t {c with checked:=true} (Inv48.CurrentCollateralMinimum.entered (((r.declareLocal target (.word 0)).pushScope.declareLocal ret (.word 0)))) fn.body).runWith rows=
      .ok (.returned callee [.word value])) :
    (Stmt.eval (n+3) t c (r.declareLocal target (.word 0)) (Inv48.MinimumScalars.scalarHoist ret target key)).runWith rows=
      .ok (.normal ((Inv48.CurrentCollateralMinimum.restored callee r).declareLocal target (.word value))) := by
  let src := ((r.declareLocal target (.word 0)).pushScope.declareLocal ret (.word 0))
  let base := Inv48.CurrentCollateralMinimum.restored callee r
  let got := (base.declareLocal target (.word 0)).pushScope.declareLocal ret (.word value)
  let done := (base.declareLocal target (.word value)).pushScope.declareLocal ret (.word value)
  have D : Stmt.eval (n+2) t c (r.declareLocal target (.word 0)).pushScope
      (.varDecl .uint256 ret none)=pure (.normal src) := by rw [Stmt.eval];dsimp only;rw [Source.Ty.defaultValue]
  have call := Inv48.CurrentCollateralMinimum.scalarCall t fn key n c src callee [ret] rows value found ps rs run
  have assign : internalCallAssign (Inv48.CurrentCollateralMinimum.restored callee src) [ret] [.word value]=pure (.normal got) := by
    cases eqn : r.locals <;> simp [Inv48.CurrentCollateralMinimum.restored,src,base,got,Runtime.declareLocal,Runtime.pushScope,
      Runtime.assignLocal?,Runtime.lookupLocal?,LocalEnv.declare,LocalEnv.lookup?,LocalEnv.assign?,
      Frame.lookup?,Frame.assign?,eqn,Value.coerceLike?,internalCallAssign,
      Runtime.assignNamedValuesRef?,Runtime.assignLocalRefAware?]
  rw [assign] at call
  have C : (Stmt.eval (n+2) t c src (.captureReturn [ret] (.internalCall [ret] key []))).runWith rows=
      .ok (.normal got) := by
    rw [Stmt.eval]
    change (Stmt.eval (n+1) t c src (.internalCall [ret] key []) >>= _).runWith rows=_
    rw [Inv48.CurrentAggregateBody.runWithBind,call];rfl
  have P := Inv32Temps.copy (n+1) t c got done target ret 0 value
    (by cases eqn : r.locals <;> simp [got,base,Inv48.CurrentCollateralMinimum.restored,Runtime.declareLocal,Runtime.pushScope,
      Runtime.lookupLocal?,LocalEnv.declare,LocalEnv.lookup?,Frame.lookup?,eqn,different])
    (Inv48.MainExecution.lookup_declare_self _ _ _)
    (by cases eqn : r.locals <;> simp [got,done,base,Inv48.CurrentCollateralMinimum.restored,Runtime.declareLocal,Runtime.pushScope,
      Runtime.assignLocal?,Runtime.lookupLocal?,LocalEnv.declare,LocalEnv.lookup?,LocalEnv.assign?,
      Frame.lookup?,Frame.assign?,eqn,Value.coerceLike?,different])
  apply Inv48.CurrentAggregateBody.blockRun (n+2) t c (r.declareLocal target (.word 0)) rows _ (.normal done)
  apply Inv48.CurrentAggregateBody.seqRun _ _ _ _ _ _ _ _ _ (by rw [D];rfl)
  apply Inv48.CurrentAggregateBody.seqRun _ _ _ _ _ _ _ _ _ C
  rw [Stmt.evalList,P];simp only [CurrentClone.bindPure,Stmt.evalList];rfl

/-- Actual hoist execution transports the derived result through return
coercion, saved locals, copy and scope exit. Older allocated cells survive. -/
theorem hoist_observed (t : FunctionTable) (fn : InternalFunction) (key ret target : String)
    (n : Nat) (c : Context) (r callee after : Runtime) (rows : ScriptedResponder) (value : Nat)
    (trace : Interaction.Transcript) (different : ret≠target)
    (found : t.lookup? key=some fn) (ps : fn.params=[])
    (rs : fn.returns=[⟨"_ret0",.uint256,false⟩])
    (bodyRun : (Stmt.eval n t {c with checked:=true}
      (Inv48.CurrentCollateralMinimum.entered ((r.declareLocal target (.word 0)).pushScope.declareLocal ret (.word 0)))
      fn.body).runWith rows=.ok (.returned callee [.word value]))
    (frame : Inv48.QuoteFrontier.Preserves r callee)
    (compatible : ScriptedCompatible rows trace)
    (run : Interaction.Executes (Stmt.eval (n+3) t c (r.declareLocal target (.word 0))
      (Inv48.MinimumScalars.scalarHoist ret target key)) trace (.ok (.normal after))) :
    after.lookupLocal? target=some (.word value) ∧
      (∀ other, other≠target → after.lookupLocal? other=r.lookupLocal? other) ∧
      Inv48.QuoteFrontier.Preserves r after := by
  have actual := hoistRun t fn key ret target n c r callee rows value different found ps rs bodyRun
  have observed := scripted_observed_run rows _ _ _ run compatible
  rw [actual] at observed
  have same := Result.normal.inj (Except.ok.inj observed)
  subst after
  exact ⟨lookup_declare_self _ _ _,fun other different => lookup_declare_other _ _ _ _ different,
    ⟨frame.frontier,frame.byteFrontier,frame.cells⟩⟩

/-- The two scalar wrappers preserve the first result and guarded price at the
actual arithmetic entry. Their callee frames may allocate independently. -/
theorem helper_pair (t : FunctionTable) (collateralFn repFn : InternalFunction)
    (n : Nat) (c : Context) (r collateralCallee repCallee afterCollateral after : Runtime)
    (collateralRows repRows : ScriptedResponder) (collateral minimumRep price : Nat)
    (collateralTrace repTrace : Interaction.Transcript)
    (cf : t.lookup? Inv48.CurrentCollateralMinimum.key=some collateralFn)
    (cp : collateralFn.params=[]) (cr : collateralFn.returns=[⟨"_ret0",.uint256,false⟩])
    (rf : t.lookup? Inv48.CurrentRepMinimum.key=some repFn)
    (rp : repFn.params=[]) (rr : repFn.returns=[⟨"_ret0",.uint256,false⟩])
    (collateralBody : (Stmt.eval n t {c with checked:=true}
      (Inv48.CurrentCollateralMinimum.entered ((r.declareLocal "_sol_hoist_0" (.word 0)).pushScope.declareLocal
        Inv48.MinimumScalars.collateralRet (.word 0))) collateralFn.body).runWith collateralRows=
      .ok (.returned collateralCallee [.word collateral]))
    (repBody : (Stmt.eval n t {c with checked:=true}
      (Inv48.CurrentCollateralMinimum.entered ((afterCollateral.declareLocal "_sol_hoist_1" (.word 0)).pushScope.declareLocal
        Inv48.MinimumScalars.repRet (.word 0))) repFn.body).runWith repRows=
      .ok (.returned repCallee [.word minimumRep]))
    (collateralFrame : Inv48.QuoteFrontier.Preserves r collateralCallee)
    (repFrame : Inv48.QuoteFrontier.Preserves afterCollateral repCallee)
    (collateralCompatible : ScriptedCompatible collateralRows collateralTrace)
    (repCompatible : ScriptedCompatible repRows repTrace)
    (priceRead : r.lookupLocal? "proposedRepPerEthPrice"=some (.word price))
    (collateralRun : Interaction.Executes (Stmt.eval (n+3) t c (r.declareLocal "_sol_hoist_0" (.word 0))
      (Inv48.MinimumScalars.scalarHoist Inv48.MinimumScalars.collateralRet "_sol_hoist_0"
        Inv48.CurrentCollateralMinimum.key)) collateralTrace (.ok (.normal afterCollateral)))
    (repRun : Interaction.Executes (Stmt.eval (n+3) t c (afterCollateral.declareLocal "_sol_hoist_1" (.word 0))
      (Inv48.MinimumScalars.scalarHoist Inv48.MinimumScalars.repRet "_sol_hoist_1"
        Inv48.CurrentRepMinimum.key)) repTrace (.ok (.normal after))) :
    after.lookupLocal? "_sol_hoist_0"=some (.word collateral) ∧
      after.lookupLocal? "_sol_hoist_1"=some (.word minimumRep) ∧
      after.lookupLocal? "proposedRepPerEthPrice"=some (.word price) ∧
      Inv48.QuoteFrontier.Preserves r after := by
  obtain ⟨first,firstLocals,firstFrame⟩ := hoist_observed t collateralFn _ _ _ n c r collateralCallee afterCollateral
    collateralRows collateral collateralTrace (by decide) cf cp cr collateralBody collateralFrame collateralCompatible collateralRun
  obtain ⟨second,secondLocals,secondFrame⟩ := hoist_observed t repFn _ _ _ n c afterCollateral repCallee after
    repRows minimumRep repTrace (by decide) rf rp rr repBody repFrame repCompatible repRun
  exact ⟨(secondLocals _ (by decide)).trans first,second,
    (secondLocals _ (by decide)).trans ((firstLocals _ (by decide)).trans priceRead),
    Inv48.QuoteFrontier.trans _ _ _ firstFrame secondFrame⟩

end Inv48.ScalarTransport
#print axioms Inv48.ScalarTransport.minimum_arithmetic_return

#print axioms Inv48.ScalarTransport.hoistRun

#print axioms Inv48.ScalarTransport.hoist_observed
#print axioms Inv48.ScalarTransport.helper_pair

import Inv48RequestExecution
import Inv48CollateralMinimum
open SolidCore.Solidity.Source EvmCompiler.Simulation
namespace Inv48.MinimumScalars
open Inv48.MainExecution
set_option maxRecDepth 262144
set_option maxHeartbeats 6000000

def collateralRet := "_ret_minimumToken1ReportAttoEth_0"
def repRet := "_ret_minimumToken2ReportAttoRep_0"
def scalarHoist (ret target key : String) : Stmt := .block [
  .varDecl .uint256 ret none,
  .captureReturn [ret] (.internalCall [ret] key []),
  .assign (.var target) (.var ret)]

/-- The selected call's body and epilogue are parts of the original hoist
transcript. Empty arguments evaluate at the actual caller without a world read. -/
def ScalarCheckpoint (fuel : Nat) (table : FunctionTable) (context : Context)
    (ret : String) (key : String) (trace : Interaction.Transcript) : Prop :=
  ∃ (fn : InternalFunction) (caller entered after : Runtime) (saved : LocalEnv)
    (result : Result) (first bodyTrace later : Interaction.Transcript),
    table.lookup? key=some fn ∧
    internalCallEnter? fn [] caller=some (entered,saved) ∧
    trace=first ++ (bodyTrace ++ later) ∧
    Interaction.Executes (Stmt.eval fuel table {context with checked:=true} entered fn.body)
      bodyTrace (.ok result) ∧
    Interaction.Executes (internalCallFinish fn [ret] saved result) [] (.ok (.normal after))

theorem hoist_checkpoint (n table context runtime ret target key trace final)
    (run : Interaction.Executes (Stmt.eval (n+3) table context runtime (scalarHoist ret target key))
      trace (.ok (.normal final))) :
    ScalarCheckpoint n table context ret key trace := by
  obtain ⟨inner,_,ordered⟩ := block_ordered _ _ _ _ _ _ _ run
  obtain ⟨caller,after,first,checkpoint,later,split,selected⟩ :=
    ordered_at (n+2) _ _ _ _ _ _ 1
      (.captureReturn [ret] (.internalCall [ret] key [])) ordered (by rfl)
  have call := captured_call_normal n _ _ _ _ _ _ _ _ selected
  obtain ⟨fn,args,evaluated,entered,saved,result,argumentTrace,bodyTrace,finishTrace,
    found,entry,partition,reads,actual,finish⟩ :=
    internal_call_outcomes n _ _ _ _ _ _ _ _ call
  change Interaction.Executes (pure (.ok ([],caller)) : SolI (Except RevertData (List Value × Runtime)))
    argumentTrace (.ok (.ok (args,evaluated))) at reads
  cases reads
  obtain ⟨_,_,_,empty,_⟩ := finish_normal_writeback _ _ _ _ _ _ rfl finish
  subst finishTrace
  refine ⟨fn,caller,entered,after,saved,result,first,bodyTrace,later,found,entry,?_,actual,finish⟩
  rw [split,partition]
  simp only [List.nil_append,List.append_nil]

/-- Both token-minimum checkpoints come from the same ordered minimum prefix,
with their own actual entered runtimes, not separately chosen executions. -/
theorem minimum_scalar_checkpoints (n table context runtime trace after)
    (run : Ordered (n+3) table context runtime observedMinimumPrefix trace after) :
    ∃ (a collateralTrace b c repTrace d : Interaction.Transcript),
      trace=a ++ (collateralTrace ++ b) ∧ trace=c ++ (repTrace ++ d) ∧
      ScalarCheckpoint n table context collateralRet Inv48.CurrentCollateralMinimum.key collateralTrace ∧
      ScalarCheckpoint n table context repRet Inv48.CurrentRepMinimum.key repTrace := by
  obtain ⟨_,_,a,collateralTrace,b,split,collateral⟩ :=
    ordered_at (n+3) _ _ _ _ _ _ 3
      (scalarHoist collateralRet "_sol_hoist_0" Inv48.CurrentCollateralMinimum.key) run (by rfl)
  obtain ⟨_,_,c,repTrace,d,repSplit,rep⟩ :=
    ordered_at (n+3) _ _ _ _ _ _ 5
      (scalarHoist repRet "_sol_hoist_1" Inv48.CurrentRepMinimum.key) run (by rfl)
  exact ⟨a,collateralTrace,b,c,repTrace,d,split,repSplit,
    hoist_checkpoint _ _ _ _ _ _ _ _ _ collateral,
    hoist_checkpoint _ _ _ _ _ _ _ _ _ rep⟩

/-- No-argument uint256 helper entry clears locals and initializes only its
actual return slot. State, memory and allocation frontiers remain the caller's. -/
theorem scalar_entry (fn : InternalFunction) (caller entered : Runtime) (saved : LocalEnv)
    (params : fn.params=[]) (returns : fn.returns=[⟨"_ret0",.uint256,false⟩])
    (entry : internalCallEnter? fn [] caller=some (entered,saved)) :
    entered=Inv48.CurrentCollateralMinimum.entered caller ∧ saved=caller.locals := by
  have canonical : internalCallEnter? fn [] caller=
      some (Inv48.CurrentCollateralMinimum.entered caller,caller.locals) := by
    unfold internalCallEnter? InternalFunction.initialFrame? InternalFunction.returnDefaultBindings
    rw [params,returns]
    simp [BindingDecl.bindArgsRef?,BindingDecl.defaultBinding,Ty.defaultValue,
      Inv48.CurrentCollateralMinimum.entered,Inv48.CurrentGetters.entry,Runtime.withFrame]
  rw [canonical] at entry
  cases entry
  exact ⟨rfl,rfl⟩

/-- Every environmental premise refers to this exact caller and transcript.
The response and immutable clone bytes are never imported from another run. -/
structure RepEnvironment (table : FunctionTable) (c : Context)
    (r : Runtime) (trace : Interaction.Transcript) where
  linked : Inv48.CurrentAggregateBody.Links table
  ceilLinked : Inv32Library.LinkAt table Inv48.CurrentCeilDiv.ceilKey
    [.word "a",.word "b"] [.word "_ret0"] Inv48.CurrentCeilDiv.ceilShape.value
  uintLinked : Inv32Library.LinkAt table Inv32Bodies.ToUint.key
    [.flag "b"] [.word "u"] Inv32Bodies.ToUint.body
  rows : ScriptedResponder
  compatible : ScriptedCompatible rows trace
  value : Nat
  response : CallResponse
  size : (Inv48.CurrentClone.bytes {c with checked:=true} {r with locals:=[]}).length=141
  fit : value<Inv32Division.R
  away : wordEq (Inv48.CurrentAggregateBody.poolValue {c with checked:=true}
    (Inv48.CurrentRepMinimum.start {r with locals:=[]})) c.self=false
  ok : response.success=true
  answer : rows.answerCall? (snapshotWorld {c with checked:=true} r.state)
    (buildCallRequest {c with checked:=true} .staticcall
      (Inv48.CurrentAggregateBody.poolValue {c with checked:=true}
        (Inv48.CurrentRepMinimum.start {r with locals:=[]}))
      (Inv48.CurrentRepMinimum.wire (Inv48.CurrentAggregateBody.universeValue {c with checked:=true}
        (Inv48.CurrentRepMinimum.start {r with locals:=[]}))) 0 none)=some response
  decoded : abiDecodeValuesExcept? [.uint256]
    ((byteArrayToBytes response.returnData).map normByte)=.ok [.word value]

/-- Apply the numeric REP body theorem to the runtime entered by this observed
call. Neither a scalar helper result nor a numeric ceiling value is assumed. -/
theorem rep_observed_result (n table context caller entered saved fn result trace)
    (checked : Inv48.CurrentRepMinimum.bodyCheck fn=true)
    (entry : internalCallEnter? fn [] caller=some (entered,saved))
    (run : Interaction.Executes (Stmt.eval (n+60) table {context with checked:=true} entered fn.body)
      trace (.ok result))
    (env : RepEnvironment table context caller trace) :
    result=.returned
      (Inv48.CurrentRepMinimum.finished {context with checked:=true} {caller with locals:=[]}
        env.value env.response).popScope.popScope.popScope
      [.word (Inv03.ceilQuot env.value 100)] := by
  obtain ⟨params,returns,source⟩ := Inv48.CurrentRepMinimum.body_sound fn checked
  obtain ⟨actualEntry,_⟩ := scalar_entry fn caller entered saved params returns entry
  have observed := scripted_observed_run env.rows _ _ _ run env.compatible
  rw [actualEntry,source] at observed
  have actual := Inv48.CurrentRepMinimum.bodyRun table env.linked env.ceilLinked env.uintLinked n
    {context with checked:=true} {caller with locals:=[]} env.size env.value env.rows env.response
    env.fit env.away env.ok env.answer env.decoded
  dsimp only [Inv48.CurrentCollateralMinimum.entered] at observed
  rw [actual] at observed
  exact (Except.ok.inj observed).symm

/-- Aggregate exposure is derived from its own observed call and response world.
This can be instantiated at the collateral helper's captured aggregate caller. -/
theorem aggregate_observed_result (n table context caller entered saved result trace)
    (env : AggregateEnvironment table context caller trace)
    (entry : internalCallEnter? env.fn [] caller=some (entered,saved))
    (run : Interaction.Executes (Stmt.eval (n+60) table {context with checked:=true} entered env.fn.body)
      trace (.ok result)) :
    result=.returned
      (Inv48.CurrentGetters.entry (Inv48.CurrentAggregate.wordReply {context with checked:=true}
        (Inv48.CurrentClone.post {context with checked:=true}
          (Inv48.CurrentClone.post {context with checked:=true} {caller with locals:=[]}))
        (Inv48.CurrentAggregateBody.poolValue {context with checked:=true}
          (Inv48.CurrentAggregateBody.start {caller with locals:=[]}))
        (Inv48.CurrentOracleInputs.wire (Inv48.CurrentAggregateBody.universeValue {context with checked:=true}
          (Inv48.CurrentAggregateBody.start {caller with locals:=[]}))) env.response))
      [.word env.value] := by
  obtain ⟨actualEntry,_⟩ := scalar_entry env.fn caller entered saved env.params env.returns entry
  have observed := scripted_observed_run env.rows _ _ _ run env.compatible
  rw [actualEntry,env.source] at observed
  have actual := Inv48.CurrentOracleInputs.bodyRun table env.linked n
    {context with checked:=true} {caller with locals:=[]} env.size env.value env.rows env.response
    env.fit env.away env.ok env.answer env.decoded
  dsimp only [Inv48.CurrentCollateralMinimum.entered] at observed
  rw [actual] at observed
  exact (Except.ok.inj observed).symm

/-- The actual rounded hoist preserves the collateral scalar saved by the preceding helper. -/
theorem rounded_collateral_frame (n table context runtime trace after minimumRep price)
    (links : MathLinked table) (rejectionLinks : Inv32Rejection.Links table)
    (repFit : minimumRep<Inv32Division.R) (priceFit : price<Inv32Division.R)
    (positive : 0<price)
    (repRead : runtime.lookupLocal? "_sol_hoist_1"=some (.word minimumRep))
    (priceRead : runtime.lookupLocal? "proposedRepPerEthPrice"=some (.word price))
    (hoistRead : runtime.lookupLocal? "_sol_hoist_2"=some (.word 0))
    (run : Interaction.Executes (Stmt.eval (n+4) table context runtime (.block minimumRoundedStatements))
      trace (.ok (.normal after))) :
    after.lookupLocal? "_sol_hoist_0"=runtime.lookupLocal? "_sol_hoist_0" := by
  obtain ⟨inner,exit,ordered⟩ := block_ordered _ _ _ _ _ _ _ run
  obtain ⟨r0,_,_,_,decl0,tail0⟩ := ordered_head _ _ _ _ _ _ _ _ ordered
  obtain ⟨r1,_,_,_,decl1,tail1⟩ := ordered_head _ _ _ _ _ _ _ _ tail0
  obtain ⟨r2,_,_,_,decl2,tail2⟩ := ordered_head _ _ _ _ _ _ _ _ tail1
  obtain ⟨r3,_,_,_,decl3,tail3⟩ := ordered_head _ _ _ _ _ _ _ _ tail2
  obtain ⟨r4,_,_,_,decl4,tail4⟩ := ordered_head _ _ _ _ _ _ _ _ tail3
  obtain ⟨r5,_,_,_,captured,tail5⟩ := ordered_head _ _ _ _ _ _ _ _ tail4
  obtain ⟨r6,_,_,_,copy,done⟩ := ordered_head _ _ _ _ _ _ _ _ tail5
  have d0 := Inv32Hoist.declEval (n+2) table context runtime.pushScope "_ic_arg_0" .uint256
    (.castOp .uintCleanup 256 (.var "_sol_hoist_1")) minimumRep
    (minimum_clean_local _ _ _ _ repFit ((lookup_push_scope _ _).trans repRead)) (by rfl)
  rw [d0] at decl0
  have E0 : r0=runtime.pushScope.declareLocal "_ic_arg_0" (.word minimumRep) := by cases decl0; rfl
  have d1 := Inv32Hoist.declEval (n+2) table context r0 "_ic_arg_1" .uint256
    (.ternary (.word 1) (.word 1000000000000000000) (.word 1000000000000000000)) (10^18) (by rfl) (by rfl)
  rw [d1] at decl1
  have E1 : r1=r0.declareLocal "_ic_arg_1" (.word (10^18)) := by cases decl1; rfl
  have priceBinding : r1.lookupLocal? "proposedRepPerEthPrice"=some (.word price) := by
    rw [E1,E0]
    simp only [lookup_declare_other,lookup_push_scope,ne_eq,String.reduceEq,not_false_eq_true]
    exact priceRead
  have d2 := Inv32Hoist.declEval (n+2) table context r1 "_ic_arg_2" .uint256
    (.castOp .uintCleanup 256 (.var "proposedRepPerEthPrice")) price
    (minimum_clean_local _ _ _ _ priceFit priceBinding) (by rfl)
  rw [d2] at decl2
  have E2 : r2=r1.declareLocal "_ic_arg_2" (.word price) := by cases decl2; rfl
  rw [mode_declaration] at decl3
  have E3 : r3=r2.declareLocal "_ic_arg_3" (.word 1) := by cases decl3; rfl
  rw [Stmt.eval] at decl4
  have E4 : r4=r3.declareLocal "_ret___library_Math_mulDiv_overload_1_0" (.word 0) := by cases decl4; simp only [Ty.defaultValue]
  have actual := captured_call_normal _ _ _ _ _ _ _ _ _ captured
  obtain ⟨fit,empty,assigned⟩ := successful_rounded_call _ _ _ _ "_ic_arg_0" "_ic_arg_1"
    "_ic_arg_2" "_ic_arg_3" pinnedTargets minimumRep (10^18) price true _ _ links rejectionLinks
    repFit (by decide) priceFit positive
    (by simp [E4,E3,E2,E1,E0,lookup_declare_other,lookup_declare_self])
    (by simp [E4,E3,E2,E1,E0,lookup_declare_other,lookup_declare_self])
    (by simp [E4,E3,E2,E1,E0,lookup_declare_other,lookup_declare_self])
    (by simp [E4,E3,E2,E1,E0,lookup_declare_other,lookup_declare_self,boolWord]) (by decide) actual
  rw [RoundedMulDiv.roundedCeil _ _ _ positive] at fit assigned
  have destination : r4.lookupLocal? "_ret___library_Math_mulDiv_overload_1_0"=some (.word 0) :=
    by rw [E4]; exact lookup_declare_self _ _ _
  obtain ⟨memory,other⟩ := single_word_return_frame _ _ _ _ _ destination assigned
  simp only [pinnedTargets,Runtime.assignNamedValuesRef?,Runtime.assignLocalRefAware?] at assigned
  change (match r4.assignLocal? "_ret___library_Math_mulDiv_overload_1_0"
      (.word (Inv03.ceilQuot (minimumRep*10^18) price)) with
    | some updated => some updated | none => none)=some r5 at assigned
  cases write : r4.assignLocal? "_ret___library_Math_mulDiv_overload_1_0"
      (.word (Inv03.ceilQuot (minimumRep*10^18) price)) with
  | none => rw [write] at assigned; cases assigned
  | some changed =>
    rw [write] at assigned
    simp only [Option.some.injEq] at assigned
    subst r5
    have returned := assign_word_lookup _ _ _ _ _ destination write
    have hoist : changed.lookupLocal? "_sol_hoist_2"=some (.word 0) := by
      rw [other _ (by decide),E4,E3,E2,E1,E0]
      simp only [lookup_declare_other,lookup_push_scope,ne_eq,String.reduceEq,not_false_eq_true]
      exact hoistRead
    obtain ⟨_,copied,_⟩ := copy_word_readback _ _ _ _ _ _ _ _ _ _ hoist returned copy
    have missing : topLookup changed "_sol_hoist_2"=none := by
      rw [assign_word_top_other _ _ _ _ _ _ (by decide) destination write]
      rw [E4,E3,E2,E1,E0]
      repeat rw [top_declare_other _ _ _ _ (by decide)]
      rfl
    have topBefore : topLookup changed "_sol_hoist_0"=none := by
      rw [assign_word_top_other _ _ _ _ _ _ (by decide) destination write,E4,E3,E2,E1,E0]
      repeat rw [top_declare_other _ _ _ _ (by decide)]
      rfl
    have topAfter : topLookup r6 "_sol_hoist_0"=none := by
      rw [assign_word_top_other _ _ _ _ _ _ (by decide) hoist copied]
      exact topBefore
    cases done
    rw [exit,lookup_pop_missing _ _ topAfter,
      assign_word_other _ _ _ _ _ _ (by decide) hoist copied,
      other _ (by decide),E4,E3,E2,E1,E0]
    simp only [lookup_declare_other,lookup_push_scope,ne_eq,String.reduceEq,not_false_eq_true]

/-- The actual Math.max hoist accepts bounded observed Nat scalars; its
output is derived rather than supplied as a numeric result premise. -/
theorem max_nat_hoist (n table context runtime trace after collateral rounded)
    (maxLinked : Inv32Library.LinkAt table minimumMaxKey [.word "a",.word "b"]
      [.word "_ret0"] Inv48.MinimumMax.body)
    (links : Inv32Rejection.Links table)
    (collateralFit : collateral<Inv32Division.R) (roundedFit : rounded<Inv32Division.R)
    (collateralRead : runtime.lookupLocal? "_sol_hoist_0"=some (.word collateral))
    (roundedRead : runtime.lookupLocal? "_sol_hoist_2"=some (.word rounded))
    (hoistRead : runtime.lookupLocal? "_sol_hoist_3"=some (.word 0))
    (run : Interaction.Executes (Stmt.eval (n+4) table context runtime (.block minimumMaxStatements))
      trace (.ok (.normal after))) :
    after.lookupLocal? "_sol_hoist_3"=some (.word (max collateral rounded)) ∧
      after.memory=runtime.memory ∧ after.nextMemory=runtime.nextMemory ∧
      after.nextMemoryByte=runtime.nextMemoryByte := by
  let a : BitVec 256 := BitVec.ofNat 256 collateral
  let b : BitVec 256 := BitVec.ofNat 256 rounded
  have A : a.toNat=collateral := Nat.mod_eq_of_lt collateralFit
  have B : b.toNat=rounded := Nat.mod_eq_of_lt roundedFit
  simpa only [A,B] using Inv48.MinimumMax.minimum_max_hoist n table context runtime trace after
    maxLinked links a b (by simpa only [A] using collateralRead)
      (by simpa only [B] using roundedRead) hoistRead run

theorem arithmetic_value_core (n table context runtime trace after
    collateral minimumRep price)
    (links : MathLinked table) (rejectionLinks : Inv32Rejection.Links table)
    (maxLinked : Inv32Library.LinkAt table minimumMaxKey [.word "a",.word "b"]
      [.word "_ret0"] Inv48.MinimumMax.body)
    (collateralFit : collateral<Inv32Division.R)
    (repFit : minimumRep<Inv32Division.R) (priceFit : price<Inv32Division.R)
    (positive : 0<price)
    (collateralRead : runtime.lookupLocal? "_sol_hoist_0"=some (.word collateral))
    (repRead : runtime.lookupLocal? "_sol_hoist_1"=some (.word minimumRep))
    (priceRead : runtime.lookupLocal? "proposedRepPerEthPrice"=some (.word price))
    (run : Ordered (n+4) table context runtime [.varDecl .uint256 "_sol_hoist_2" none,.block minimumRoundedStatements,
      .varDecl .uint256 "_sol_hoist_3" none,.block minimumMaxStatements] trace after) :
    after.lookupLocal? "_sol_hoist_3"=some (.word (max collateral (Inv03.ceilQuot (minimumRep*10^18) price))) ∧
      max collateral (Inv03.ceilQuot (minimumRep*10^18) price)<Inv32Division.R ∧
      after.memory=runtime.memory ∧ after.nextMemory=runtime.nextMemory ∧
      after.nextMemoryByte=runtime.nextMemoryByte := by
  obtain ⟨r0,_,_,_,decl0,tail0⟩ := ordered_head _ _ _ _ _ _ _ _ run
  obtain ⟨r1,_,_,_,rounded,tail1⟩ := ordered_head _ _ _ _ _ _ _ _ tail0
  obtain ⟨r2,_,_,_,decl1,tail2⟩ := ordered_head _ _ _ _ _ _ _ _ tail1
  obtain ⟨r3,_,_,_,maximum,done⟩ := ordered_head _ _ _ _ _ _ _ _ tail2
  rw [Inv32FloorStart.zero (n+3) table context runtime "_sol_hoist_2"] at decl0
  have E0 : r0=runtime.declareLocal "_sol_hoist_2" (.word 0) := by cases decl0; rfl
  have R : r0.lookupLocal? "_sol_hoist_1"=some (.word minimumRep) := by
    rw [E0,lookup_declare_other _ _ _ _ (by decide)];exact repRead
  have P : r0.lookupLocal? "proposedRepPerEthPrice"=some (.word price) := by
    rw [E0,lookup_declare_other _ _ _ _ (by decide)];exact priceRead
  have Z : r0.lookupLocal? "_sol_hoist_2"=some (.word 0) := by rw [E0];exact lookup_declare_self _ _ _
  obtain ⟨fit,output,memory,frontier,byteFrontier⟩ := minimum_rounded_hoist n table context r0 _ r1
    minimumRep price links rejectionLinks repFit priceFit positive R P Z rounded
  have collateralSaved := rounded_collateral_frame n table context r0 _ r1 minimumRep price
    links rejectionLinks repFit priceFit positive R P Z rounded
  rw [Inv32FloorStart.zero (n+3) table context r1 "_sol_hoist_3"] at decl1
  have E1 : r2=r1.declareLocal "_sol_hoist_3" (.word 0) := by cases decl1; rfl
  have C : r2.lookupLocal? "_sol_hoist_0"=some (.word collateral) := by
    rw [E1,lookup_declare_other _ _ _ _ (by decide),collateralSaved,E0,
      lookup_declare_other _ _ _ _ (by decide)];exact collateralRead
  have O : r2.lookupLocal? "_sol_hoist_2"=some (.word (Inv03.ceilQuot (minimumRep*10^18) price)) := by
    rw [E1,lookup_declare_other _ _ _ _ (by decide)];exact output
  have Z1 : r2.lookupLocal? "_sol_hoist_3"=some (.word 0) := by rw [E1];exact lookup_declare_self _ _ _
  obtain ⟨value,maxMemory,maxFrontier,maxByteFrontier⟩ := max_nat_hoist n table context r2 _ r3
    collateral (Inv03.ceilQuot (minimumRep*10^18) price) maxLinked rejectionLinks collateralFit fit C O Z1 maximum
  have bound : max collateral (Inv03.ceilQuot (minimumRep*10^18) price)<Inv32Division.R := max_lt collateralFit fit
  cases done
  simp only [E1,Runtime.declareLocal] at maxMemory maxFrontier maxByteFrontier
  exact ⟨value,bound,by simpa [E0,Runtime.declareLocal] using maxMemory.trans memory,
    by simpa [E0,Runtime.declareLocal] using maxFrontier.trans frontier,
    by simpa [E0,Runtime.declareLocal] using maxByteFrontier.trans byteFrontier⟩

theorem arithmetic_value (n table context runtime trace after
    collateral minimumRep price)
    (links : MathLinked table) (rejectionLinks : Inv32Rejection.Links table)
    (maxLinked : Inv32Library.LinkAt table minimumMaxKey [.word "a",.word "b"]
      [.word "_ret0"] Inv48.MinimumMax.body)
    (collateralFit : collateral<Inv32Division.R)
    (repFit : minimumRep<Inv32Division.R) (priceFit : price<Inv32Division.R)
    (positive : 0<price)
    (collateralRead : runtime.lookupLocal? "_sol_hoist_0"=some (.word collateral))
    (repRead : runtime.lookupLocal? "_sol_hoist_1"=some (.word minimumRep))
    (priceRead : runtime.lookupLocal? "proposedRepPerEthPrice"=some (.word price))
    (run : Ordered (n+4) table context runtime (observedMinimumPrefix.drop 6) trace after) :
    after.lookupLocal? "_sol_hoist_3"=some (.word (max collateral (Inv03.ceilQuot (minimumRep*10^18) price))) ∧
      max collateral (Inv03.ceilQuot (minimumRep*10^18) price)<Inv32Division.R ∧
      after.memory=runtime.memory ∧ after.nextMemory=runtime.nextMemory ∧
      after.nextMemoryByte=runtime.nextMemoryByte := by
  exact arithmetic_value_core n table context runtime trace after collateral minimumRep price
    links rejectionLinks maxLinked collateralFit repFit priceFit positive collateralRead repRead priceRead run

theorem arithmetic_raw_return (n table context runtime trace after final raw terminalTrace
    collateral minimumRep price)
    (links : MathLinked table) (rejectionLinks : Inv32Rejection.Links table)
    (maxLinked : Inv32Library.LinkAt table minimumMaxKey [.word "a",.word "b"]
      [.word "_ret0"] Inv48.MinimumMax.body)
    (collateralFit : collateral<Inv32Division.R)
    (repFit : minimumRep<Inv32Division.R) (priceFit : price<Inv32Division.R)
    (positive : 0<price)
    (collateralRead : runtime.lookupLocal? "_sol_hoist_0"=some (.word collateral))
    (repRead : runtime.lookupLocal? "_sol_hoist_1"=some (.word minimumRep))
    (priceRead : runtime.lookupLocal? "proposedRepPerEthPrice"=some (.word price))
    (run : Ordered (n+4) table context runtime (observedMinimumPrefix.drop 6) trace after)
    (terminal : Interaction.Executes (Stmt.eval (n+4) table context after observedMinimumReturn)
      terminalTrace (.ok (.returned final raw))) :
    raw=[.word (max collateral (Inv03.ceilQuot (minimumRep*10^18) price))] ∧
      after.memory=runtime.memory ∧ after.nextMemory=runtime.nextMemory ∧
      after.nextMemoryByte=runtime.nextMemoryByte := by
  obtain ⟨value,bound,memory,frontier,byteFrontier⟩ := arithmetic_value n table context runtime trace after
    collateral minimumRep price links rejectionLinks maxLinked collateralFit repFit priceFit positive
    collateralRead repRead priceRead run
  have expression := Inv48.MinimumMax.cast_local context after "_sol_hoist_3" _ bound value
  have ret := Inv32CompareValues.retOne (n+3) table context after
    (.castOp .uintCleanup 256 (.castOp .uintCast 256 (.var "_sol_hoist_3"))) _ expression
  unfold observedMinimumReturn at terminal
  rw [ret] at terminal
  cases terminal
  exact ⟨rfl,memory,frontier,byteFrontier⟩

/-- ABI encoding follows from the actual terminal raw return of the ordered arithmetic suffix. -/
theorem arithmetic_abi_return (n table context runtime trace after final raw terminalTrace
    collateral minimumRep price)
    (links : MathLinked table) (rejectionLinks : Inv32Rejection.Links table)
    (maxLinked : Inv32Library.LinkAt table minimumMaxKey [.word "a",.word "b"]
      [.word "_ret0"] Inv48.MinimumMax.body)
    (collateralFit : collateral<Inv32Division.R)
    (repFit : minimumRep<Inv32Division.R) (priceFit : price<Inv32Division.R)
    (positive : 0<price)
    (collateralRead : runtime.lookupLocal? "_sol_hoist_0"=some (.word collateral))
    (repRead : runtime.lookupLocal? "_sol_hoist_1"=some (.word minimumRep))
    (priceRead : runtime.lookupLocal? "proposedRepPerEthPrice"=some (.word price))
    (run : Ordered (n+4) table context runtime (observedMinimumPrefix.drop 6) trace after)
    (terminal : Interaction.Executes (Stmt.eval (n+4) table context after observedMinimumReturn)
      terminalTrace (.ok (.returned final raw))) :
    abiEncodeValues? [.uint256] raw=some (wordToBytesBE wordBytes
      (max collateral (Inv03.ceilQuot (minimumRep*10^18) price))) := by
  obtain ⟨value,_,_,_⟩ := arithmetic_raw_return n table context runtime trace after final raw terminalTrace
    collateral minimumRep price links rejectionLinks maxLinked collateralFit repFit priceFit positive
    collateralRead repRead priceRead run terminal
  rw [value]
  simp only [abiEncodeValues?,Ty.listAbiHeadWords?,Ty.abiHeadWords?,Ty.isDynamicAbi,
    abiEncodeValuesAux?,abiEncodeStaticValue?,abiStaticBytes?,Ty.staticAbiHeadWords?,
    Bool.false_eq_true,ite_false,Bind.bind,Option.bind,List.append_nil]

/-- The REP value derived from its response passes through the actual return
coercion and saved caller locals. The destination is the observed call slot. -/
theorem rep_observed_writeback (n table context caller entered saved fn result bodyTrace
    target after old)
    (checked : Inv48.CurrentRepMinimum.bodyCheck fn=true)
    (entry : internalCallEnter? fn [] caller=some (entered,saved))
    (destination : caller.lookupLocal? target=some (.word old))
    (run : Interaction.Executes (Stmt.eval (n+60) table {context with checked:=true} entered fn.body)
      bodyTrace (.ok result))
    (finish : Interaction.Executes (internalCallFinish fn [target] saved result) [] (.ok (.normal after)))
    (env : RepEnvironment table context caller bodyTrace) :
    after.lookupLocal? target=some (.word (Inv03.ceilQuot env.value 100)) ∧
      ∀ other, other≠target → after.lookupLocal? other=caller.lookupLocal? other := by
  obtain ⟨params,returns,_⟩ := Inv48.CurrentRepMinimum.body_sound fn checked
  obtain ⟨_,savedEq⟩ := scalar_entry fn caller entered saved params returns entry
  have actual := rep_observed_result n table context caller entered saved fn result bodyTrace checked entry run env
  rw [actual,savedEq] at finish
  obtain ⟨_,_,output,locals⟩ := Inv48.CurrentAggregate.returned_frame fn caller _ after target old
    (Inv03.ceilQuot env.value 100) [] returns destination finish
  exact ⟨output,locals⟩

end Inv48.MinimumScalars
#print axioms Inv48.MinimumScalars.hoist_checkpoint
#print axioms Inv48.MinimumScalars.minimum_scalar_checkpoints
#print axioms Inv48.MinimumScalars.scalar_entry

#print axioms Inv48.MinimumScalars.rep_observed_result

#print axioms Inv48.MinimumScalars.aggregate_observed_result

#print axioms Inv48.MinimumScalars.rounded_collateral_frame

#print axioms Inv48.MinimumScalars.arithmetic_raw_return

#print axioms Inv48.MinimumScalars.arithmetic_abi_return

#print axioms Inv48.MinimumScalars.rep_observed_writeback

#print axioms Inv48.MinimumScalars.arithmetic_value

#print axioms Inv48.MinimumScalars.arithmetic_value_core

#print axioms Inv48.MinimumScalars.max_nat_hoist

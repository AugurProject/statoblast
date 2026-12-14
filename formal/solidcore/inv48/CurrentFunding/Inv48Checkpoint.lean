import Inv48PublicRejection
open SolidCore.Solidity.Source EvmCompiler.Simulation Inv32Division
namespace Inv48.Checkpoint
open Inv48.PublicRejection Inv48.MainExecution Inv48.CollateralObserved
set_option maxHeartbeats 350000
set_option maxRecDepth 262144

def response (m : Contract) (r : Runtime) (data : List Byte) (value : Nat) : CallResponse :=
  {success:=true,returnData:=bytesToByteArray (wordToBytesBE 32 value),
    postWorld:=snapshotWorld m.context r.state,
    returnedGas:=(buildCallRequest m.context .staticcall 2 data 0 none).requestedGas}

def observe (m : Contract) (r : Runtime) (rep : Nat) (target : Nat) (data : List Byte) (v : Nat)
    (pool : target=2) (row :
      (data=Inv48.CurrentReportMinimum.wire ∧ v=7) ∨
      (data=Inv48.CurrentOracleInputs.wire 0 ∧ v=11) ∨
      (data=Inv48.CurrentRepMinimum.wire 0 ∧ v=rep ∧ (rep=101 ∨ rep=R-1))) :
    WordObservation m.context r (publicCloneRows rep) target data :=
  { value:=v
    response:=response m r data v
    fit:=by
      rcases row with ⟨_,rfl⟩|⟨_,rfl⟩|⟨_,rfl,h⟩
      · decide
      · decide
      · rcases h with rfl|rfl <;> decide
    away:=by subst target; change wordEq 2 0=false; decide
    ok:=rfl
    answer:=by
      subst target
      rcases row with ⟨rfl,rfl⟩|⟨rfl,rfl⟩|⟨rfl,rfl,_⟩
      all_goals
        simp +decide [ScriptedResponder.answerCall?, ScriptedResponder.callRows,
          publicCloneRows,response,buildCallRequest,
          SolidCore.Solidity.Shared.Call.Result.matchesRequest,
          SolidCore.Solidity.Shared.Call.Request.matchesRequest,
          SolidCore.Solidity.Shared.Call.wordEq, SolidCore.Solidity.Shared.Call.bytesEq,
          SolidCore.Solidity.Shared.Call.optionWordEq, Contract.context,
          ExternalInteraction.selfBalanceDebit, debitWorldSelf,
          SolidCore.Solidity.Shared.Account.bytesEq,
          SolidCore.Solidity.Shared.Account.normalizeBytes,
          Inv48.CurrentReportMinimum.wire, Inv48.CurrentOracleInputs.wire,
          Inv48.CurrentRepMinimum.wire, bytesToByteArray, byteArrayToBytes]
    decoded:=by
      rcases row with ⟨_,rfl⟩|⟨_,rfl⟩|⟨_,rfl,rfl|rfl⟩
      all_goals
        dsimp only [response]
        simp [bytesToByteArray,byteArrayToBytes,
          wordToBytesBE,normByte,SolidCore.Solidity.Shared.Account.byte]
        simp only [abiDecodeValuesExcept?,Ty.listAbiHeadWords?,Ty.abiHeadWords?,Ty.isDynamicAbi,
          Ty.staticAbiHeadWords?,abiDecodeOpt,abiDecodeValuesAux?,abiDecodeValueAt?,
          abiDecodeValueAtWithFuel?,Ty.abiDecodeFuel,Bind.bind,Except.bind]
        rfl}

theorem echo (m : Contract) (s : State)
    (code : s.envAccountCode m.context 0=publicCloneCode) :
    (adoptWorld (snapshotWorld m.context s) m.context s).envAccountCode m.context 0=publicCloneCode := by
  have self : m.context.self=0 := rfl
  cases world : s.envWorld? with
  | none =>
    simp only [State.envAccountCode,world] at code
    change [] = publicCloneCode at code
    contradiction
  | some w =>
    cases dirty : s.worldMutatedSinceAdoption
    · simpa only [State.envAccountCode,State.envAccount?,adoptWorld,snapshotWorld,
        world,dirty,Bool.false_eq_true,↓reduceIte] using code
    · simp [State.envAccountCode,State.envAccount?,adoptWorld,snapshotWorld,self,world,dirty,
        snapshotSelfAccount,RBTree.RBMap.find?_insert] at code ⊢
      cases found : w.accounts.find? (wordToAddress 0) <;> rw [found] at code
      · contradiction
      · exact code

abbrev start (m : Contract) (p : Nat) :=
  minimumPublicHelperEntry m.context (publicCloneState m.context) p

abbrev base (m : Contract) (p : Nat) :=
  {Inv48.MinimumDerived.collateralCaller (start m p) with locals:=[]}

structure Links (t : FunctionTable) where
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

theorem afterCode (m : Contract) (r : Runtime) (out : CallResponse)
    (echoed : out.postWorld=snapshotWorld m.context (reportBase r).state)
    (code : r.state.envAccountCode m.context 0=publicCloneCode) :
    (aggregateBase r (reportFinal m.context r out) 7).state.envAccountCode m.context 0=publicCloneCode := by
  change (adoptWorld out.postWorld m.context (reportBase r).state).envAccountCode m.context 0=publicCloneCode
  rw [echoed]
  exact echo m (reportBase r).state code

def collateral (m : Contract) (p rep : Nat) (links : Links m.table) :
    Environment m.table m.context (base m p) (publicCloneRows rep) := by
  let r := base m p
  let report := observe m (reportBase r) rep (reportTarget m.context r)
    Inv48.CurrentReportMinimum.wire 7 (publicClone_initial_helper_target m p) (.inl ⟨rfl,rfl⟩)
  let after := reportFinal m.context r report.response
  have code : (aggregateBase r after 7).state.envAccountCode m.context 0=publicCloneCode :=
    afterCode m r report.response rfl (publicCloneState_code m)
  have target : aggregateTarget m.context r after 7=2 := by
    change Inv48.CurrentClone.prefixWord ((aggregateBase r after 7).state.envAccountCode m.context 0) 45 32 % 2^160=2
    rw [code]
    decide
  have data : aggregateData m.context r after 7=Inv48.CurrentOracleInputs.wire 0 := by
    unfold aggregateData
    apply congrArg Inv48.CurrentOracleInputs.wire
    change Inv48.CurrentClone.prefixWord ((aggregateBase r after 7).state.envAccountCode m.context 0) 77 32 % 2^248=0
    rw [code]
    decide
  exact {
    linked:=links.linked,ceilLinked:=links.ceilLinked,uintLinked:=links.uintLinked,
    reportFn:=links.reportFn,aggregateFn:=links.aggregateFn,reportFound:=links.reportFound,
    reportChecked:=links.reportChecked,aggregateFound:=links.aggregateFound,
    aggregateParams:=links.aggregateParams,aggregateReturns:=links.aggregateReturns,
    aggregateSource:=links.aggregateSource,reportSize:=publicClone_initial_helper_size m p,
    report:=report,aggregateSize:=by
      change ((aggregateBase r after 7).state.envAccountCode m.context 0).length=141
      rw [code]
      decide
    aggregate:=observe m (aggregateBase r after 7) rep _ _ 11 target (.inr (.inl ⟨data,rfl⟩))
    sum:=8
    addition:=by change checkedAdd true 7 (Inv03.ceilQuot 11 100)=.ok 8; rfl}


def repSeed (m : Contract) (middle : Runtime) (links : Links m.table) (rep : Nat)
    (value : rep=101 ∨ rep=R-1)
    (code : middle.state.envAccountCode m.context 0=publicCloneCode) :
    Inv48.MinimumScalars.RepEnvironment m.table m.context (Inv48.MinimumDerived.repCaller middle) [] := by
  let r := Inv48.MinimumDerived.repCaller middle
  let entered := Inv48.CurrentRepMinimum.start {r with locals:=[]}
  have target : Inv48.CurrentAggregateBody.poolValue m.context entered=2 := by
    change Inv48.CurrentClone.prefixWord (middle.state.envAccountCode m.context 0) 45 32 % 2^160=2
    rw [code]
    decide
  have uid : Inv48.CurrentAggregateBody.universeValue m.context entered=0 := by
    change Inv48.CurrentClone.prefixWord (middle.state.envAccountCode m.context 0) 77 32 % 2^248=0
    rw [code]
    decide
  let obs := observe m r rep (Inv48.CurrentAggregateBody.poolValue m.context entered)
    (Inv48.CurrentRepMinimum.wire (Inv48.CurrentAggregateBody.universeValue m.context entered)) rep
    target (.inr (.inr ⟨congrArg _ uid,rfl,value⟩))
  exact {
    linked:=links.linked,ceilLinked:=links.ceilLinked,uintLinked:=links.uintLinked,
    rows:=publicCloneRows rep,compatible:=by simp [ScriptedCompatible]
    value:=rep,response:=obs.response,size:=by
      change (middle.state.envAccountCode m.context 0).length=141
      rw [code]
      decide
    fit:=obs.fit,away:=obs.away,ok:=obs.ok,answer:=obs.answer,decoded:=obs.decoded}

theorem finalCode (m : Contract) (r previous : Runtime) (v : Nat) (next : CallResponse)
    (again : next.postWorld=snapshotWorld m.context (aggregateBase r previous v).state)
    (code : (aggregateBase r previous v).state.envAccountCode m.context 0=publicCloneCode) :
    (aggregateFinal m.context r previous v next).state.envAccountCode
      m.context 0=publicCloneCode := by
  change (adoptWorld next.postWorld m.context (aggregateBase r previous v).state).envAccountCode
    m.context 0=publicCloneCode
  rw [again]
  exact echo m _ code

theorem middleCode (m : Contract) (p rep : Nat) (links : Links m.table) (n : Nat)
    (fn : InternalFunction) (found : m.table.lookup? Inv48.CurrentCollateralMinimum.key=some fn)
    (checked : Inv48.CurrentCollateralMinimum.bodyCheck fn=true)
    (middle : Runtime) (first : Interaction.Transcript)
    (execution : Interaction.Executes (Stmt.eval (n+69) m.table m.context
      ((start m p).declareLocal "_sol_hoist_0" (.word 0))
      (Inv48.MinimumScalars.scalarHoist Inv48.MinimumScalars.collateralRet "_sol_hoist_0"
        Inv48.CurrentCollateralMinimum.key)) first (.ok (.normal middle)))
    (compatible : ScriptedCompatible (publicCloneRows rep) first) :
    middle.state.envAccountCode m.context 0=publicCloneCode := by
  let env := collateral m p rep links
  obtain ⟨ps,rs,body⟩ := Inv48.CurrentCollateralMinimum.body_sound fn checked
  obtain ⟨callee,run,_,state⟩ := Inv48.CollateralObserved.bodyRunState m.table
    env.linked env.ceilLinked env.uintLinked env.reportFn env.aggregateFn n m.context
    (base m p) (publicCloneRows rep) env.reportFound env.reportChecked
    env.aggregateFound env.aggregateParams env.aggregateReturns env.aggregateSource env.reportSize env.report
    env.aggregateSize env.aggregate env.sum env.addition
  have actual : (Stmt.eval (n+66) m.table m.context
      (Inv48.CurrentCollateralMinimum.entered (Inv48.MinimumDerived.collateralCaller (start m p)))
      fn.body).runWith (publicCloneRows rep)=
      .ok (.returned callee [.word (env.report.value+Inv03.ceilQuot env.aggregate.value 100)]) := by
    rw [body]
    exact run
  have wrapper := Inv48.ScalarTransport.hoistRun m.table fn _ _ _ (n+66) m.context
    (start m p) callee (publicCloneRows rep)
    (env.report.value+Inv03.ceilQuot env.aggregate.value 100) (by decide) found ps rs actual
  have observed := scripted_observed_run _ _ _ _ execution compatible
  rw [wrapper] at observed
  cases Except.ok.inj observed
  change callee.state.envAccountCode m.context 0=publicCloneCode
  rw [state]
  apply finalCode m (base m p) (reportFinal m.context (base m p) env.report.response)
    env.report.value env.aggregate.response
  · dsimp only [env,collateral,observe,response]
  · exact afterCode m (base m p) env.report.response rfl (publicCloneState_code m)

/-- For either retained sample, produce both scalar executions at their
actual callers. In particular the second response echoes the world produced
by the first execution. No public call success or overflow is assumed. -/
theorem pair (m : Contract) (p rep : Nat) (links : Links m.table) (n : Nat)
    (value : rep=101 ∨ rep=R-1)
    (collateralFn repFn : InternalFunction)
    (collateralFound : m.table.lookup? Inv48.CurrentCollateralMinimum.key=some collateralFn)
    (collateralChecked : Inv48.CurrentCollateralMinimum.bodyCheck collateralFn=true)
    (repFound : m.table.lookup? Inv48.CurrentRepMinimum.key=some repFn)
    (repChecked : Inv48.CurrentRepMinimum.bodyCheck repFn=true) :
    ∃ middle after first second,
      ∃ env : Inv48.MinimumDerived.Environment m.table m.context (start m p) middle
        (publicCloneRows rep) first second,
      Interaction.Executes (Stmt.eval (n+69) m.table m.context
        ((start m p).declareLocal "_sol_hoist_0" (.word 0))
        (Inv48.MinimumScalars.scalarHoist Inv48.MinimumScalars.collateralRet "_sol_hoist_0"
          Inv48.CurrentCollateralMinimum.key)) first (.ok (.normal middle)) ∧
      Interaction.Executes (Stmt.eval (n+69) m.table m.context (middle.declareLocal "_sol_hoist_1" (.word 0))
        (Inv48.MinimumScalars.scalarHoist Inv48.MinimumScalars.repRet "_sol_hoist_1"
          Inv48.CurrentRepMinimum.key)) second (.ok (.normal after)) ∧
      ScriptedCompatible (publicCloneRows rep) (first++second) ∧
      Inv48.MinimumDerived.collateralValue env=8 ∧
      Inv48.MinimumDerived.repValue env=Inv03.ceilQuot rep 100 := by
  let env := collateral m p rep links
  obtain ⟨middle,first,run,ok⟩ := collateral_scalar_transcript n m.table m.context (start m p)
    (publicCloneRows rep) collateralFn collateralFound collateralChecked env
  let seed := repSeed m middle links rep value
    (middleCode m p rep links n collateralFn collateralFound collateralChecked middle first run ok)
  obtain ⟨after,second,next,good⟩ := rep_scalar_transcript n m.table m.context middle repFn
    repFound repChecked seed
  refine ⟨middle,after,first,second,
    {collateralFn,collateralFound,collateralChecked,collateral:=env,collateralCompatible:=ok,
      repFn,repFound,repChecked,rep:={seed with compatible:=good}},run,next,?_,by change 7+Inv03.ceilQuot 11 100=8; rfl,rfl⟩
  intro event member
  rcases List.mem_append.mp member with left|right
  · exact ok event left
  · exact good event right

/-- Kernel reachability of a public rollback in the historical supplied
world. The particular panic code remains a separate executable observation. -/
theorem rollback (m : Contract) (fn : FunctionDef) (links : Links m.table)
    (selected : m.findFunctionBySelector? 0xfa2b13dc=some fn)
    (entryValid : minimumEntryCheck fn=true)
    (library : InternalFunction)
    (product : Inv32Internal.ProductLinked m.table) (floor : Inv32FloorCall.FloorLinked m.table)
    (found : m.table.lookup? Inv48.CurrentLiquidation.key=some library)
    (checked : Inv48.CurrentLiquidation.bodyCheck library=true)
    (immutable : (publicEntry m.context (publicCloneState m.context)
      [("proposedRepPerEthPrice",.word 1),("_ret0",.word 0)]).loadImmutableField m.context
        "targetPriceErrorForDispute"=.ok (.word 0))
    (collateralFn repFn : InternalFunction)
    (collateralFound : m.table.lookup? Inv48.CurrentCollateralMinimum.key=some collateralFn)
    (collateralChecked : Inv48.CurrentCollateralMinimum.bodyCheck collateralFn=true)
    (repFound : m.table.lookup? Inv48.CurrentRepMinimum.key=some repFn)
    (repChecked : Inv48.CurrentRepMinimum.bodyCheck repFn=true)
    (math : MathLinked m.table) (reject : Inv32Rejection.Links m.table)
    (accepts : fn.acceptsValue m.context.value=true) :
    ∃ (trace : Interaction.Transcript) (call : SolI CallResult) (err : RevertData),
      ScriptedCompatible (publicCloneRows (R-1)) trace ∧
      m.call 200 (.selector 0xfa2b13dc) (publicCloneState m.context) [.word 1]=some call ∧
      Interaction.Executes call trace (.ok (CallResult.reverted (publicCloneState m.context)
        err.untagFixedBytes)) := by
  obtain ⟨middle,after,first,second,env,run,next,ok,_,rep⟩ :=
    pair m 1 (R-1) links 129 (.inr rfl) collateralFn repFn collateralFound collateralChecked repFound repChecked
  obtain ⟨call,err,entry,reverted⟩ := minimum_selector_overflow_reverts m fn selected entryValid
    129 (publicCloneState m.context) 1 0 library product floor found checked (by decide)
    (by decide) (by decide) (by decide) immutable middle after (publicCloneRows (R-1))
    first second env math reject accepts run next (by rw [rep]; decide)
  exact ⟨first++second,call,err,ok,entry,reverted⟩

end Inv48.Checkpoint
#print axioms Inv48.Checkpoint.observe
#print axioms Inv48.Checkpoint.echo
#print axioms Inv48.Checkpoint.collateral
#print axioms Inv48.Checkpoint.repSeed
#print axioms Inv48.Checkpoint.middleCode

#print axioms Inv48.Checkpoint.afterCode
#print axioms Inv48.Checkpoint.pair
#print axioms Inv48.Checkpoint.rollback

#print axioms Inv48.Checkpoint.finalCode

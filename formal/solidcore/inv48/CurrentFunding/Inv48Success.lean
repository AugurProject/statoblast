import Inv48Checkpoint
open SolidCore.Solidity.Source EvmCompiler.Simulation Inv32Division Inv32Shapes
namespace Inv48.Success
open Inv48.PublicRejection Inv48.MainExecution Inv48.Checkpoint
set_option maxHeartbeats 2000000
set_option maxRecDepth 131072

theorem rounded (t : FunctionTable) (c : Context) (r : Runtime) (links : MathLinked t)
    (rep : r.lookupLocal? "_sol_hoist_1"=some (.word 2))
    (price : r.lookupLocal? "proposedRepPerEthPrice"=some (.word (10^18))) :
    Stmt.eval 198 t c (r.declareLocal "_sol_hoist_2" (.word 0)) (.block minimumRoundedStatements)=
      pure (.normal (r.declareLocal "_sol_hoist_2" (.word 2))) := by
  let src := r.declareLocal "_sol_hoist_2" (.word 0)
  let updated := r.declareLocal "_sol_hoist_2" (.word 2)
  let ret := "_ret___library_Math_mulDiv_overload_1_0"
  let args (s : Runtime) := (((s.pushScope.declareLocal "_ic_arg_0" (.word 2)).declareLocal
    "_ic_arg_1" (.word (10^18))).declareLocal "_ic_arg_2" (.word (10^18))).declareLocal "_ic_arg_3" (.word 1)
  let r0 := src.pushScope.declareLocal "_ic_arg_0" (.word 2)
  let r1 := r0.declareLocal "_ic_arg_1" (.word (10^18))
  let r2 := r1.declareLocal "_ic_arg_2" (.word (10^18))
  let r4 := (args src).declareLocal ret (.word 0)
  let returned := (args src).declareLocal ret (.word 2)
  let copied := (args updated).declareLocal ret (.word 2)
  have read : src.pushScope.lookupLocal? "_sol_hoist_1"=some (.word 2) := by
    simpa [src,lookup_push_scope,lookup_declare_other] using rep
  have d0 := Inv32Hoist.declEval 196 t c src.pushScope "_ic_arg_0" .uint256
    (.castOp .uintCleanup 256 (.var "_sol_hoist_1")) 2
    (minimum_clean_local _ _ _ _ (by decide) read) rfl
  have d1 := Inv32Hoist.declEval 196 t c r0 "_ic_arg_1" .uint256
    (.ternary (.word 1) (.word 1000000000000000000) (.word 1000000000000000000))
    (10^18) (by rfl) rfl
  have P : r1.lookupLocal? "proposedRepPerEthPrice"=some (.word (10^18)) := by
    simpa [r1,r0,src,lookup_declare_other,lookup_push_scope] using price
  have d2 := Inv32Hoist.declEval 196 t c r1 "_ic_arg_2" .uint256
    (.castOp .uintCleanup 256 (.var "proposedRepPerEthPrice")) (10^18)
    (minimum_clean_local _ _ _ _ (by decide) P) rfl
  have d3 := mode_declaration 196 t c r2
  have d4 := Inv32FloorStart.zero 196 t c (args src) ret
  obtain ⟨prod,floor,rounds,uint,ceil⟩ := links
  have call : Stmt.eval 196 t c r4 (.internalCall [ret] Inv32Bodies.Ceil.key
      [.var "_ic_arg_0",.var "_ic_arg_1",.var "_ic_arg_2",.var "_ic_arg_3"])=pure (.normal returned) := by
    rw [RoundedMulDiv.roundedCall prod floor rounds uint ceil 178 c r4 "_ic_arg_0" "_ic_arg_1"
      "_ic_arg_2" "_ic_arg_3" [ret] 2 (10^18) (10^18) true (by decide) (by decide) (by decide)
      (by decide) (by decide) (by rfl) (by rfl) (by rfl) (by rfl)]
    rw [show RoundedMulDiv.rounded 2 (10^18) (10^18) true=2 by decide]
    simp [internalCallAssign,Runtime.assignNamedValuesRef?,Runtime.assignLocalRefAware?,
      Runtime.assignLocal?,Runtime.lookupLocal?,Runtime.declareLocal,LocalEnv.declare,
      LocalEnv.lookup?,LocalEnv.assign?,Frame.lookup?,Frame.assign?,Value.coerceLike?,r4,returned,args,src,Runtime.pushScope,ret]
  have captured := Inv32Internal.capture 196 t c r4 returned [ret] _ call
  have dst : returned.lookupLocal? "_sol_hoist_2"=some (.word 0) := by
    simp [returned,args,src,ret,lookup_declare_other,lookup_push_scope,lookup_declare_self]
  have assigned : returned.assignLocal? "_sol_hoist_2" (.word 2)=some copied := by
    cases h : r.locals <;>
      simp [returned,copied,args,src,updated,ret,Runtime.assignLocal?,Runtime.lookupLocal?,
        Runtime.declareLocal,Runtime.pushScope,LocalEnv.declare,LocalEnv.lookup?,LocalEnv.assign?,
        Frame.lookup?,Frame.assign?,Value.coerceLike?,h]
  have copy := Inv32Temps.copy 196 t c returned copied "_sol_hoist_2" ret 0 2 dst
    (lookup_declare_self _ _ _) assigned
  unfold Inv32Bodies.Ceil.key at captured
  have sequence : Stmt.evalList 197 t c src.pushScope minimumRoundedStatements=pure (.normal copied) := by
    change Stmt.evalList _ _ _ _ [_,_,_,_,_,_,_] = _
    rw [Inv32FloorStart.seqStep _ _ _ _ _ _ _ d0,Inv32FloorStart.seqStep _ _ _ _ _ _ _ d1,
      Inv32FloorStart.seqStep _ _ _ _ _ _ _ d2,Inv32FloorStart.seqStep _ _ _ _ _ _ _ d3,
      Inv32FloorStart.seqStep _ _ _ _ _ _ _ d4,Inv32FloorStart.seqStep _ _ _ _ _ _ _ captured,
      Inv32FloorStart.seqStep _ _ _ _ _ _ _ copy,Stmt.evalList]
  change Stmt.eval (197+1) t c src _=_
  rw [Stmt.eval]
  dsimp only
  rw [sequence]
  rfl

theorem maximum (t : FunctionTable) (c : Context) (r : Runtime)
    (linked : Inv32Library.LinkAt t minimumMaxKey [.word "a",.word "b"] [.word "_ret0"] Inv48.MinimumMax.body)
    (links : Inv32Rejection.Links t)
    (collateral : r.lookupLocal? "_sol_hoist_0"=some (.word 8))
    (bound : r.lookupLocal? "_sol_hoist_2"=some (.word 2)) :
    Stmt.eval 198 t c (r.declareLocal "_sol_hoist_3" (.word 0)) (.block minimumMaxStatements)=
      pure (.normal (r.declareLocal "_sol_hoist_3" (.word 8))) := by
  let src := r.declareLocal "_sol_hoist_3" (.word 0)
  let updated := r.declareLocal "_sol_hoist_3" (.word 8)
  let ret := "_ret___library_Math_max_0"
  let args (s : Runtime) := (s.pushScope.declareLocal "_ic_arg_0" (.word 8)).declareLocal "_ic_arg_1" (.word 2)
  let r0 := src.pushScope.declareLocal "_ic_arg_0" (.word 8)
  let r2 := (args src).declareLocal ret (.word 0)
  let returned := (args src).declareLocal ret (.word 8)
  let copied := (args updated).declareLocal ret (.word 8)
  have read : src.pushScope.lookupLocal? "_sol_hoist_0"=some (.word 8) := by
    simpa [src,lookup_push_scope,lookup_declare_other] using collateral
  have d0 := Inv32Hoist.declEval 196 t c src.pushScope "_ic_arg_0" .uint256
    (.castOp .uintCleanup 256 (.var "_sol_hoist_0")) 8
    (minimum_clean_local _ _ _ _ (by decide) read) rfl
  have B : r0.lookupLocal? "_sol_hoist_2"=some (.word 2) := by
    simpa [r0,src,lookup_declare_other,lookup_push_scope] using bound
  have d1 := Inv32Hoist.declEval 196 t c r0 "_ic_arg_1" .uint256
    (.castOp .uintCleanup 256 (.castOp .uintCast 256 (.var "_sol_hoist_2"))) 2
    (Inv48.MinimumMax.cast_local _ _ _ _ (by decide) B) rfl
  have d2 := Inv32FloorStart.zero 196 t c (args src) ret
  have call : Stmt.eval 196 t c r2 (.internalCall [ret] minimumMaxKey
      [.var "_ic_arg_0",.var "_ic_arg_1"])=pure (.normal returned) := by
    rw [Inv48.MinimumMax.call t linked links 177 c r2 8 2 "_ic_arg_0" "_ic_arg_1" [ret] (by rfl) (by rfl)]
    rw [show max (8 : BitVec 256).toNat (2 : BitVec 256).toNat=8 by decide]
    simp [internalCallAssign,Runtime.assignNamedValuesRef?,Runtime.assignLocalRefAware?,
      Runtime.assignLocal?,Runtime.lookupLocal?,Runtime.declareLocal,LocalEnv.declare,
      LocalEnv.lookup?,LocalEnv.assign?,Frame.lookup?,Frame.assign?,Value.coerceLike?,r2,returned,args,src,Runtime.pushScope,ret]
  have captured := Inv32Internal.capture 196 t c r2 returned [ret] _ call
  have dst : returned.lookupLocal? "_sol_hoist_3"=some (.word 0) := by
    simp [returned,args,src,ret,lookup_declare_other,lookup_push_scope,lookup_declare_self]
  have assigned : returned.assignLocal? "_sol_hoist_3" (.word 8)=some copied := by
    cases h : r.locals <;>
      simp [returned,copied,args,src,updated,ret,Runtime.assignLocal?,Runtime.lookupLocal?,
        Runtime.declareLocal,Runtime.pushScope,LocalEnv.declare,LocalEnv.lookup?,LocalEnv.assign?,
        Frame.lookup?,Frame.assign?,Value.coerceLike?,h]
  have copy := Inv32Temps.copy 196 t c returned copied "_sol_hoist_3" ret 0 8 dst
    (lookup_declare_self _ _ _) assigned
  unfold minimumMaxKey at captured
  have sequence : Stmt.evalList 197 t c src.pushScope minimumMaxStatements=pure (.normal copied) := by
    change Stmt.evalList _ _ _ _ [_,_,_,_,_] = _
    rw [Inv32FloorStart.seqStep _ _ _ _ _ _ _ d0,Inv32FloorStart.seqStep _ _ _ _ _ _ _ d1,
      Inv32FloorStart.seqStep _ _ _ _ _ _ _ d2,Inv32FloorStart.seqStep _ _ _ _ _ _ _ captured,
      Inv32FloorStart.seqStep _ _ _ _ _ _ _ copy,Stmt.evalList]
  change Stmt.eval (197+1) t c src _=_
  rw [Stmt.eval]
  dsimp only
  rw [sequence]
  rfl

theorem suffix (t : FunctionTable) (c : Context) (r : Runtime)
    (math : MathLinked t)
    (linked : Inv32Library.LinkAt t minimumMaxKey [.word "a",.word "b"] [.word "_ret0"] Inv48.MinimumMax.body)
    (links : Inv32Rejection.Links t)
    (collateral : r.lookupLocal? "_sol_hoist_0"=some (.word 8))
    (rep : r.lookupLocal? "_sol_hoist_1"=some (.word 2))
    (price : r.lookupLocal? "proposedRepPerEthPrice"=some (.word (10^18))) :
    ∃ final, Stmt.evalList 198 t c r (observedMinimumStatements.drop 6)=
      pure (.returned final [.word 8]) := by
  let mid := r.declareLocal "_sol_hoist_2" (.word 2)
  let final := mid.declareLocal "_sol_hoist_3" (.word 8)
  have d2 := Inv32FloorStart.zero 197 t c r "_sol_hoist_2"
  have roundedRun := rounded t c r math rep price
  have d3 := Inv32FloorStart.zero 197 t c mid "_sol_hoist_3"
  have big := maximum t c mid linked links
    ((lookup_declare_other _ _ _ _ (by decide)).trans collateral) (lookup_declare_self _ _ _)
  let expr := Expr.castOp .uintCleanup 256 (.castOp .uintCast 256 (.var "_sol_hoist_3"))
  have single : Expr.evalReturnValue c final expr=pure (.word 8,final) :=
    Inv48.MinimumMax.cast_local c final "_sol_hoist_3" 8 (by decide) (lookup_declare_self _ _ _)
  have values : Expr.evalReturnList c final [expr]=pure ([.word 8],final) := by
    change Expr.evalReturnListFuel (_+1+1) c final [expr]=_
    simp only [Expr.evalReturnListFuel,single]
    rfl
  have ret : Stmt.eval (197+1) t c final (.returnValues [expr])=pure (.returned final [.word 8]) := by
    rw [Stmt.eval]
    dsimp only
    rw [values]
    rfl
  refine ⟨final,?_⟩
  change Stmt.evalList 198 t c r [.varDecl .uint256 "_sol_hoist_2" none,.block minimumRoundedStatements,
    .varDecl .uint256 "_sol_hoist_3" none,.block minimumMaxStatements,.returnValues [expr]] = _
  rw [Inv32FloorStart.seqStep _ _ _ _ _ _ _ d2,Inv32FloorStart.seqStep _ _ _ _ _ _ _ roundedRun,
    Inv32FloorStart.seqStep _ _ _ _ _ _ _ d3,Inv32FloorStart.seqStep _ _ _ _ _ _ _ big,
    Stmt.evalList,ret]
  rfl

theorem appendRun (n t c r pre rest first before later final)
    (prior : Ordered n t c r pre first before)
    (run : Interaction.Executes (Stmt.evalList n t c before rest) later
      (.ok (.returned final [.word 8]))) :
    Interaction.Executes (Stmt.evalList n t c r (pre++rest)) (first++later)
      (.ok (.returned final [.word 8])) := by
  induction prior with
  | nil => exact run
  | cons step tail ih =>
    rw [List.cons_append,Stmt.evalList,List.append_assoc]
    exact Interaction.Executes.bind_ok step (ih run)

theorem pop (n t c r statements trace final)
    (run : Interaction.Executes (Stmt.evalList n t c r.pushScope statements) trace
      (.ok (.returned final [.word 8]))) :
    Interaction.Executes (Stmt.eval (n+1) t c r (.block statements)) trace
      (.ok (.returned final.popScope [.word 8])) := by
  rw [Stmt.eval]
  simpa only [List.append_nil, Bind.bind, Pure.pure] using Interaction.Executes.bind_ok
    (next := fun result => pure (result.mapRuntime Runtime.popScope)) run
    (Interaction.Executes.done (.ok (Result.returned final.popScope [.word 8])))

theorem publicEight (m : Contract) (fn : FunctionDef) (links : Links m.table)
    (selected : m.findFunctionBySelector? 0xfa2b13dc=some fn)
    (entryValid : minimumEntryCheck fn=true)
    (library : InternalFunction)
    (product : Inv32Internal.ProductLinked m.table) (floor : Inv32FloorCall.FloorLinked m.table)
    (found : m.table.lookup? Inv48.CurrentLiquidation.key=some library)
    (checked : Inv48.CurrentLiquidation.bodyCheck library=true)
    (immutable : (publicEntry m.context (publicCloneState m.context)
      [("proposedRepPerEthPrice",.word (10^18)),("_ret0",.word 0)]).loadImmutableField m.context
        "targetPriceErrorForDispute"=.ok (.word 0))
    (collateralFn repFn : InternalFunction)
    (collateralFound : m.table.lookup? Inv48.CurrentCollateralMinimum.key=some collateralFn)
    (collateralChecked : Inv48.CurrentCollateralMinimum.bodyCheck collateralFn=true)
    (repFound : m.table.lookup? Inv48.CurrentRepMinimum.key=some repFn)
    (repChecked : Inv48.CurrentRepMinimum.bodyCheck repFn=true)
    (math : MathLinked m.table) (reject : Inv32Rejection.Links m.table)
    (maximumLinked : Inv32Library.LinkAt m.table minimumMaxKey [.word "a",.word "b"] [.word "_ret0"] Inv48.MinimumMax.body)
    (accepts : fn.acceptsValue m.context.value=true) :
    ∃ (trace : Interaction.Transcript) (call : SolI CallResult) (final : State),
      ScriptedCompatible (publicCloneRows 101) trace ∧
      m.call 200 (.selector 0xfa2b13dc) (publicCloneState m.context) [.word (10^18)]=some call ∧
      Interaction.Executes call trace (.ok (CallResult.returned final [.word 8])) := by
  let root := publicEntry m.context (publicCloneState m.context)
    [("proposedRepPerEthPrice",.word (10^18)),("_ret0",.word 0)]
  obtain ⟨outer,guards⟩ := minimum_prefix_constructed 129 m.table m.context root (10^18) 0 library
    product floor found checked (by decide) (by decide) (by decide) (by decide) rfl immutable
  obtain ⟨middle,after,first,second,env,run,next,ok,collateral,rep⟩ :=
    pair m (10^18) 101 links 129 (.inl rfl) collateralFn repFn collateralFound collateralChecked repFound repChecked
  obtain ⟨x,y,p,_⟩ := Inv48.MinimumDerived.pair_result 129 m.table m.context (start m (10^18))
    middle after (publicCloneRows 101) first second (10^18) env rfl run next
  rw [collateral] at x
  rw [rep] at y
  obtain ⟨final,result⟩ := suffix m.table m.context after math maximumLinked reject x y p
  have helpers : Ordered 198 m.table m.context (start m (10^18))
      ((observedMinimumStatements.drop 2).take 4) (first++second) after := by
    change Ordered _ _ _ _ [_,_,_,_] _ _
    apply Ordered.cons (first:=[]) (later:=first++second)
      (by rw [Inv32FloorStart.zero 197]; exact .done _)
    apply Ordered.cons (first:=first) (later:=second) run
    apply Ordered.cons (first:=[]) (later:=second)
      (by rw [Inv32FloorStart.zero 197]; exact .done _)
    simpa only [List.append_nil,Inv48.MinimumScalars.scalarHoist,Inv48.MinimumScalars.repRet,
      Inv48.CurrentRepMinimum.key] using Ordered.cons next (Ordered.nil after)
  have tail : Interaction.Executes (Stmt.evalList 198 m.table m.context after
      (observedMinimumStatements.drop 6)) [] (.ok (.returned final [.word 8])) := by
    rw [result]
    exact .done _
  have inner : Interaction.Executes (Stmt.evalList 198 m.table m.context root.pushScope.pushScope
      observedMinimumStatements) (first++second) (.ok (.returned final [.word 8])) := by
    have combined := appendRun _ _ _ _ _ _ _ _ _ _ guards
      (appendRun _ _ _ _ _ _ _ _ _ _ helpers tail)
    simp only [List.nil_append,List.append_nil] at combined
    exact combined
  have last := pop 198 m.table m.context root.pushScope _ _ _ inner
  have one : Interaction.Executes (Stmt.evalList 199 m.table m.context root.pushScope
      [.block observedMinimumStatements]) (first++second) (.ok (.returned final.popScope [.word 8])) := by
    rw [Stmt.evalList,← List.append_nil (first++second)]
    apply Interaction.Executes.bind_ok last
    exact .done _
  have body := pop 199 m.table m.context root _ _ _
    (appendRun _ _ _ _ _ _ _ _ _ _ outer one)
  have sites : observedMinimumSites fn.body=true := by
    unfold minimumEntryCheck at entryValid
    split at entryValid
    · exact (Bool.and_eq_true _ _ |>.mp entryValid).2
    · contradiction
  have executed : Interaction.Executes (Stmt.eval 200 m.table m.context root fn.body) (first++second)
      (.ok (.returned final.popScope.popScope [.word 8])) := by
    rw [observed_minimum_source fn.body sites]
    exact body
  obtain ⟨call,entry,returned⟩ := minimum_entry_success_return fn entryValid 200 m.table m.context
    (publicCloneState m.context) (10^18) 8 _ _ (by decide) accepts executed
  exact ⟨first++second,call,_,ok,by simpa only [Contract.call,Contract.resolveCallFunction?,selected]
    using entry,returned⟩

/-- The executable observer retains exactly a compatible successful execution.
This direction allows constructing the result without assuming a trace. -/
theorem recorded {α : Type} (rows : ScriptedResponder) (tree : SolI α)
    (value : α) (trace : Interaction.Transcript)
    (run : Interaction.Executes tree trace (.ok value)) (ok : ScriptedCompatible rows trace) :
    scriptedTrace rows tree=some (value,trace) := by
  induction tree generalizing trace with
  | done result => cases run; rfl
  | request query resume ih =>
    cases run with
    | request answer execution =>
      rename_i tail
      have hit : scriptedAnswer? rows query=some answer :=
        ok {query,answer} (by simp)
      have rest : ScriptedCompatible rows tail := fun event member => ok event (by simp [member])
      rw [scriptedTrace,hit]
      simp only [ih answer tail execution rest]

theorem zeroImmutable (m : Contract) (price : Nat) (field : ImmutableField)
    (lookup : m.context.immutableField? "targetPriceErrorForDispute"=some field)
    (typed : field.ty=.uint256) :
    (publicEntry m.context (publicCloneState m.context)
      [("proposedRepPerEthPrice",.word price),("_ret0",.word 0)]).loadImmutableField m.context
        "targetPriceErrorForDispute"=.ok (.word 0) := by
  have read : (publicCloneState m.context).immutable? "targetPriceErrorForDispute"=some (.word 0) := by
    simp [publicCloneState,adoptWorld,State.immutable?,ImmutableMap.lookup?]
  unfold Runtime.loadImmutableField
  rw [lookup]
  simp only [publicEntry,State.immutable?] at read ⊢
  rw [read,typed]
  rfl

/-- Both historical samples on the same linked contract. This supplied
world has zero uncertainty and cannot be reached by the production constructor.
The rollback payload is left existential. -/
theorem publicTraces (m : Contract) (fn : FunctionDef) (links : Links m.table)
    (selected : m.findFunctionBySelector? 0xfa2b13dc=some fn)
    (entryValid : minimumEntryCheck fn=true)
    (library : InternalFunction)
    (product : Inv32Internal.ProductLinked m.table) (floor : Inv32FloorCall.FloorLinked m.table)
    (found : m.table.lookup? Inv48.CurrentLiquidation.key=some library)
    (checked : Inv48.CurrentLiquidation.bodyCheck library=true)
    (field : ImmutableField) (lookup : m.context.immutableField? "targetPriceErrorForDispute"=some field)
    (typed : field.ty=.uint256)
    (collateralFn repFn : InternalFunction)
    (collateralFound : m.table.lookup? Inv48.CurrentCollateralMinimum.key=some collateralFn)
    (collateralChecked : Inv48.CurrentCollateralMinimum.bodyCheck collateralFn=true)
    (repFound : m.table.lookup? Inv48.CurrentRepMinimum.key=some repFn)
    (repChecked : Inv48.CurrentRepMinimum.bodyCheck repFn=true)
    (math : MathLinked m.table) (reject : Inv32Rejection.Links m.table)
    (maximumLinked : Inv32Library.LinkAt m.table minimumMaxKey [.word "a",.word "b"] [.word "_ret0"] Inv48.MinimumMax.body)
    (accepts : fn.acceptsValue m.context.value=true) :
    (∃ final trace, publicMinimumTrace m 101 (10^18)=some (.returned final [.word 8],trace)) ∧
    (∃ err trace, publicMinimumTrace m (R-1) 1=some (.reverted (publicCloneState m.context) err,trace)) := by
  obtain ⟨first,call,final,compatible,entry,run⟩ :=
    publicEight m fn links selected entryValid library product floor found checked
      (zeroImmutable m _ field lookup typed) collateralFn repFn collateralFound collateralChecked
      repFound repChecked math reject maximumLinked accepts
  obtain ⟨second,other,err,ok,otherEntry,reverted⟩ :=
    rollback m fn links selected entryValid library product floor found checked
      (zeroImmutable m _ field lookup typed) collateralFn repFn collateralFound collateralChecked
      repFound repChecked math reject accepts
  constructor
  · refine ⟨final,first,?_⟩
    unfold publicMinimumTrace
    rw [entry]
    exact recorded _ _ _ _ run compatible
  · refine ⟨err.untagFixedBytes,second,?_⟩
    unfold publicMinimumTrace
    rw [otherEntry]
    exact recorded _ _ _ _ reverted ok
end Inv48.Success
#print axioms Inv48.Success.rounded
#print axioms Inv48.Success.maximum
#print axioms Inv48.Success.suffix
#print axioms Inv48.Success.appendRun
#print axioms Inv48.Success.pop
#print axioms Inv48.Success.publicEight
#print axioms Inv48.Success.recorded
#print axioms Inv48.Success.zeroImmutable
#print axioms Inv48.Success.publicTraces

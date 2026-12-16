import Inv48OracleInputs
import Inv48CeilDivMemory
open SolidCore.Solidity.Source EvmCompiler.Simulation
namespace Inv48.MainExecution
set_option maxRecDepth 65536
set_option maxHeartbeats 4000000

/-- The REP write and every later quote statement belong to the same observed
execution as the rounded pipeline. The suffix runtime is its actual write result. -/
theorem quote_observed_suffix (n table context runtime body trace final)
    (sites : hoistedRepSites body = true)
    (links : MathLinked table) (rejectionLinks : Inv32Rejection.Links table)
    (run : Interaction.Executes (Stmt.eval (n+22) table context runtime body)
      trace (.ok (.normal final))) :
    ∃ (x y : Nat) (first second : Stmt) (suffix : List Stmt)
      (before after inner resolved : Runtime) (target : ResolvedLValue)
      (leading writeTrace later outside : Interaction.Transcript),
      trace=leading ++ (writeTrace ++ (later ++ outside)) ∧
      atPath body [4] = some (.block ([first,second] ++
        .varDecl .uint256 "_sol_hoist_0" none :: .block (pinnedPipeline pinnedMathKey) ::
        repWriteback :: suffix)) ∧
      x < Inv32Division.R ∧ y < Inv32Division.R ∧
      Inv03.ceilQuot (x*y) (10^18) < Inv32Division.R ∧
      before.lookupLocal? "_sol_hoist_0" = some (.word (Inv03.ceilQuot (x*y) (10^18))) ∧
      Interaction.Executes (Stmt.eval (n+20) table context before repWriteback)
        writeTrace (.ok (.normal after)) ∧
      Interaction.Executes ((LValue.index (.var "quote") (.word 1)).resolveWithRuntime context before).caught
        writeTrace (.ok (.ok (target,resolved))) ∧
      target.write context resolved (.word (Inv03.ceilQuot (x*y) (10^18)))=.ok after ∧
      Ordered (n+20) table context after suffix later inner := by
  obtain ⟨first,second,suffix,shape⟩ := hoisted_region_site _ sites
  obtain ⟨stepFuel,entered,exited,outerFirst,checkpoint,outerLater,fuelEq,outerSplit,step⟩ :=
    path_normal _ _ _ _ _ _ _ _ _ shape run
  have equal : stepFuel=n+21 := by simp only [List.length_cons,List.length_nil] at fuelEq;omega
  subst stepFuel
  obtain ⟨_,declared,before,declFirst,pipelineTrace,remaining,inner,_,_,read,regionSplit,pipeline,tail⟩ :=
    declared_pipeline_entry (n+17) table context entered [first,second]
      (repWriteback :: suffix) checkpoint exited step
  obtain ⟨x,y,hx,hy,fit,hoist⟩ := pipeline_hoist_word _ _ _ _ _ _ read links rejectionLinks pipeline
  obtain ⟨after,writeTrace,later,tailSplit,write,rest⟩ := ordered_head _ _ _ _ _ _ _ _ tail
  obtain ⟨target,resolved,resolution,update⟩ := rep_writeback_execution _ _ _ _ _ _ _ fit hoist write
  refine ⟨x,y,first,second,suffix,before,after,inner,resolved,target,
    outerFirst ++ (declFirst ++ pipelineTrace),writeTrace,later,outerLater,?_,
    shape,hx,hy,fit,hoist,write,resolution,update,rest⟩
  rw [outerSplit,regionSplit,tailSplit]
  simp only [List.append_assoc]

/-- The REP width checkpoint is selected from that actual suffix, eleven
statements after the write; it is not recovered from a separate quote fixture. -/
theorem suffix_rep_site (body : Stmt) (first second : Stmt) (suffix : List Stmt)
    (shape : atPath body [4] = some (.block ([first,second] ++
      .varDecl .uint256 "_sol_hoist_0" none :: .block (pinnedPipeline pinnedMathKey) ::
      repWriteback :: suffix)))
    (sites : currentSites body=true) :
    suffix[11]?=some (.requireStmt pinnedRepCond (some "REP report exceeds uint128")) := by
  have guard := (pinned_guard_sites body sites).2
  change atPath body ([4] ++ [16])=_ at guard
  rw [atPath_append,shape] at guard
  simpa [atPath] using guard

/-- Carry the observed suffix into its width read while retaining the whole
ordered suffix as evidence for the intervening aggregate/ceilDiv/frame proofs. -/
theorem suffix_rep_checkpoint (fuel table context runtime suffix trace final)
    (ordered : Ordered fuel table context runtime suffix trace final)
    (site : suffix[11]?=some (.requireStmt pinnedRepCond (some "REP report exceeds uint128"))) :
    ∃ before after first checkpoint later,
      trace=first ++ (checkpoint ++ later) ∧
      Ordered fuel table context runtime (suffix.take 11) first before ∧
      Interaction.Executes (Stmt.eval fuel table context before
        (.requireStmt pinnedRepCond (some "REP report exceeds uint128")))
        checkpoint (.ok (.normal after)) ∧
      Ordered fuel table context after (suffix.drop 12) later final := by
  have tail : suffix.drop 11=
      .requireStmt pinnedRepCond (some "REP report exceeds uint128") :: suffix.drop 12 := by
    rw [List.drop_eq_getElem?_toList_append,site]
    rfl
  have shape : suffix.take 11 ++
      .requireStmt pinnedRepCond (some "REP report exceeds uint128") :: suffix.drop 12=suffix := by
    rw [←tail,List.take_append_drop]
  rw [←shape] at ordered
  exact ordered_checkpoint _ _ _ _ _ _ _ _ _ ordered
/-- Adjacent observations share the middle runtime and the original transcript.
This prevents frame composition from joining independently recovered calls. -/
theorem ordered_adjacent (fuel table context runtime statements trace final index left right)
    (ordered : Ordered fuel table context runtime statements trace final)
    (leftSite : statements[index]?=some left)
    (rightSite : statements[index+1]?=some right) :
    ∃ before middle after priorTrace leftTrace rightTrace later,
      trace=priorTrace ++ (leftTrace ++ (rightTrace ++ later)) ∧
      Ordered fuel table context runtime (statements.take index) priorTrace before ∧
      Interaction.Executes (Stmt.eval fuel table context before left)
        leftTrace (.ok (.normal middle)) ∧
      Interaction.Executes (Stmt.eval fuel table context middle right)
        rightTrace (.ok (.normal after)) ∧
      Ordered fuel table context after (statements.drop (index+2)) later final := by
  induction index generalizing runtime statements trace with
  | zero =>
    cases ordered with
    | nil => simp at leftSite
    | cons step tail =>
      simp only [List.getElem?_cons_zero,Option.some.injEq] at leftSite
      subst left
      cases tail with
      | nil => simp at rightSite
      | cons second rest =>
        simp only [List.getElem?_cons_succ,List.getElem?_cons_zero,Option.some.injEq] at rightSite
        subst right
        exact ⟨_,_,_,[],_,_,_,rfl,.nil _,step,second,rest⟩
  | succ index ih =>
    cases ordered with
    | nil => simp at leftSite
    | cons step tail =>
      obtain ⟨before,middle,after,priorTrace,lt,rt,later,split,pre,one,two,rest⟩ :=
        ih _ _ _ tail (by simpa using leftSite) (by simpa [Nat.add_assoc] using rightSite)
      refine ⟨before,middle,after,_,lt,rt,later,?_,.cons step pre,one,two,?_⟩
      · rw [split,List.append_assoc]
      · simpa [Nat.add_assoc] using rest

/-- The collateral guard's output is precisely the REP guard's input. Both
are selected from the observed suffix, retaining the ten-statement prelude. -/
theorem suffix_rep_predecessor (fuel table context runtime suffix trace final collateral)
    (ordered : Ordered fuel table context runtime suffix trace final)
    (collateralSite : suffix[10]?=some collateral)
    (repSite : suffix[11]?=some (.requireStmt pinnedRepCond (some "REP report exceeds uint128"))) :
    ∃ before middle after priorTrace collateralTrace repTrace later,
      trace=priorTrace ++ (collateralTrace ++ (repTrace ++ later)) ∧
      Ordered fuel table context runtime (suffix.take 10) priorTrace before ∧
      Interaction.Executes (Stmt.eval fuel table context before collateral)
        collateralTrace (.ok (.normal middle)) ∧
      Interaction.Executes (Stmt.eval fuel table context middle
        (.requireStmt pinnedRepCond (some "REP report exceeds uint128")))
        repTrace (.ok (.normal after)) ∧
      Ordered fuel table context after (suffix.drop 12) later final := by
  exact ordered_adjacent _ _ _ _ _ _ _ 10 _ _ ordered collateralSite repSite
/-- The rounded write, intervening statements and REP guard are observations
of one quote. In particular the preservation obligation starts at the actual
write result and ends at the actual guard input, with no fixture identification. -/
theorem quote_observed_rep_check (n table context runtime body trace final)
    (sites : hoistedRepSites body=true) (guards : currentSites body=true)
    (links : MathLinked table) (rejectionLinks : Inv32Rejection.Links table)
    (run : Interaction.Executes (Stmt.eval (n+22) table context runtime body)
      trace (.ok (.normal final))) :
    ∃ (x y : Nat) (suffix : List Stmt) (before written checked guardAfter inner resolved : Runtime)
      (target : ResolvedLValue) (leading writeTrace prelude guardTrace later outside : Interaction.Transcript),
      trace=leading ++ (writeTrace ++ (prelude ++ (guardTrace ++ (later ++ outside)))) ∧
      x<Inv32Division.R ∧ y<Inv32Division.R ∧
      Inv03.ceilQuot (x*y) (10^18)<Inv32Division.R ∧
      Interaction.Executes (Stmt.eval (n+20) table context before repWriteback)
        writeTrace (.ok (.normal written)) ∧
      Interaction.Executes ((LValue.index (.var "quote") (.word 1)).resolveWithRuntime context before).caught
        writeTrace (.ok (.ok (target,resolved))) ∧
      target.write context resolved (.word (Inv03.ceilQuot (x*y) (10^18)))=.ok written ∧
      Ordered (n+20) table context written (suffix.take 11) prelude checked ∧
      Interaction.Executes (Stmt.eval (n+20) table context checked
        (.requireStmt pinnedRepCond (some "REP report exceeds uint128")))
        guardTrace (.ok (.normal guardAfter)) ∧
      Ordered (n+20) table context guardAfter (suffix.drop 12) later inner ∧
      ∃ first second : Stmt, atPath body [4] = some (.block ([first,second] ++
        .varDecl .uint256 "_sol_hoist_0" none :: .block (pinnedPipeline pinnedMathKey) ::
        repWriteback :: suffix)) := by
  obtain ⟨x,y,first,second,suffix,before,written,inner,resolved,target,
    leading,writeTrace,tail,outside,split,shape,hx,hy,fit,_,write,resolution,update,ordered⟩ :=
    quote_observed_suffix _ _ _ _ _ _ _ sites links rejectionLinks run
  obtain ⟨checked,guardAfter,prelude,guardTrace,later,tailSplit,pre,guard,rest⟩ :=
    suffix_rep_checkpoint _ _ _ _ _ _ _ ordered (suffix_rep_site _ _ _ _ shape guards)
  refine ⟨x,y,suffix,before,written,checked,guardAfter,inner,resolved,target,
    leading,writeTrace,prelude,guardTrace,later,outside,?_,hx,hy,fit,write,resolution,update,pre,guard,rest,first,second,shape⟩
  rw [split,tailSplit]
  simp only [List.append_assoc]
/-- A quote reference, its REP field and its allocated-cell frontier; the other fields may change at floor
and halt writes. The reference and allocation frontier must survive every caller frame. -/
def RepCell (runtime : Runtime) (id rep : Nat) : Prop :=
  runtime.lookupLocal? "quote"=some (.memoryRef id) ∧
    (∃ a c d, runtime.loadMemory? id=some (quoteTuple a rep c d)) ∧
      id<runtime.nextMemory

/-- Frame certificates are indexed by the actual ordered execution proof.
Each implication concerns that step's shared input/output runtimes, so scalar
locals, oracle responses and allocation facts can be proved at that checkpoint
without requiring preservation for malformed, unreachable caller frames. -/
inductive RepFrames (fuel : Nat) (table : FunctionTable) (context : Context)
    (id rep : Nat) : {runtime : Runtime} → {statements : List Stmt} →
    {trace : Interaction.Transcript} → {final : Runtime} →
    Ordered fuel table context runtime statements trace final → Prop
  | nil (runtime) : RepFrames fuel table context id rep (.nil runtime)
  | cons {runtime mid final stmt rest first later}
      (step : Interaction.Executes (Stmt.eval fuel table context runtime stmt)
        first (.ok (.normal mid)))
      (tail : Ordered fuel table context mid rest later final)
      (frame : RepCell runtime id rep → RepCell mid id rep)
      (frames : RepFrames fuel table context id rep tail) :
      RepFrames fuel table context id rep (.cons step tail)

/-- The actual resolved write preserves the quote reference as well as writing
its REP cell. No final-state binding is assumed. -/
theorem quote_rep_write_frame (context runtime id a b c d word after)
    (binding : runtime.lookupLocal? "quote"=some (.memoryRef id))
    (cell : runtime.loadMemory? id=some (quoteTuple a b c d))
    (earlier : id<runtime.nextMemory)
    (write : (ResolvedLValue.valueIndex (.memoryCell id) 1).write context runtime
      (.word word)=.ok after) : RepCell after id word := by
  have saved := quote_rep_cell_write _ _ _ _ _ _ _ _ _ cell write
  have read : (ResolvedLValue.memoryCell id).read context runtime =
      .ok (quoteTuple a b c d) := by
    simp [ResolvedLValue.read,ResolvedLValue.readRaw,cell,Runtime.derefMemoryValue,
      quoteTuple,Bind.bind,Except.bind]
  simp only [ResolvedLValue.write,read] at write
  change (do
    let updated ← (quoteTuple a b c d).setIndex? 1 (.word word)
    (ResolvedLValue.memoryCell id).writeContainer context runtime updated)=.ok after at write
  change (match runtime.storeMemory? id (quoteTuple a word c d) with
    | some updated => Except.ok updated
    | none => Except.error RevertData.typeMismatch)=Except.ok after at write
  simp only [Runtime.storeMemory?,cell] at write
  cases write
  exact ⟨binding,⟨a,c,d,saved⟩,earlier⟩

/-- Compose statement frames along the observed ordered execution. Every
intermediate runtime is the output of the preceding actual statement. -/
theorem ordered_rep_frame (fuel table context runtime statements trace final id rep)
    (ordered : Ordered fuel table context runtime statements trace final)
    (frames : RepFrames fuel table context id rep ordered)
    (initial : RepCell runtime id rep) : RepCell final id rep := by
  induction frames with
  | nil => exact initial
  | cons step tail frame rest ih => exact ih (frame initial)

/-- Floor and halt writes may replace the collateral or halt field while
preserving both the actual quote reference and the REP field. -/
theorem quote_other_write_frame (context runtime id a rep c d index word after)
    (binding : runtime.lookupLocal? "quote"=some (.memoryRef id))
    (cell : runtime.loadMemory? id=some (quoteTuple a rep c d))
    (earlier : id<runtime.nextMemory)
    (other : index=0 ∨ index=2 ∨ index=3)
    (write : (ResolvedLValue.valueIndex (.memoryCell id) index).write context runtime
      (.word word)=.ok after) : RepCell after id rep := by
  have saved := quote_other_field_write _ _ _ _ _ _ _ _ _ _ cell other write
  have read : (ResolvedLValue.memoryCell id).read context runtime =
      .ok (quoteTuple a rep c d) := by
    simp [ResolvedLValue.read,ResolvedLValue.readRaw,cell,Runtime.derefMemoryValue,
      quoteTuple,Bind.bind,Except.bind]
  rcases other with rfl | rfl | rfl
  · simp only [ResolvedLValue.write,read] at write
    change (do
      let updated ← (quoteTuple a rep c d).setIndex? 0 (.word word)
      (ResolvedLValue.memoryCell id).writeContainer context runtime updated)=.ok after at write
    change (match runtime.storeMemory? id (quoteTuple word rep c d) with
      | some updated => Except.ok updated
      | none => Except.error RevertData.typeMismatch)=Except.ok after at write
    simp only [Runtime.storeMemory?,cell] at write
    cases write
    exact ⟨binding,saved,earlier⟩
  · simp only [ResolvedLValue.write,read] at write
    change (do
      let updated ← (quoteTuple a rep c d).setIndex? 2 (.word word)
      (ResolvedLValue.memoryCell id).writeContainer context runtime updated)=.ok after at write
    change (match runtime.storeMemory? id (quoteTuple a rep word d) with
      | some updated => Except.ok updated
      | none => Except.error RevertData.typeMismatch)=Except.ok after at write
    simp only [Runtime.storeMemory?,cell] at write
    cases write
    exact ⟨binding,saved,earlier⟩
  · simp only [ResolvedLValue.write,read] at write
    change (do
      let updated ← (quoteTuple a rep c d).setIndex? 3 (.word word)
      (ResolvedLValue.memoryCell id).writeContainer context runtime updated)=.ok after at write
    change (match runtime.storeMemory? id (quoteTuple a rep c word) with
      | some updated => Except.ok updated
      | none => Except.error RevertData.typeMismatch)=Except.ok after at write
    simp only [Runtime.storeMemory?,cell] at write
    cases write
    exact ⟨binding,saved,earlier⟩

/-- A generated scalar declaration changes only its own local binding. This
covers the three uninitialized suffix hoists without a frame hypothesis. -/
theorem rep_declaration_frame (n table context runtime name trace after id rep)
    (different : name ≠ "quote")
    (run : Interaction.Executes (Stmt.eval (n+1) table context runtime
      (.varDecl .uint256 name none)) trace (.ok (.normal after)))
    (initial : RepCell runtime id rep) : RepCell after id rep := by
  have step : Stmt.eval (n+1) table context runtime (.varDecl .uint256 name none) =
      pure (.normal (runtime.declareLocal name (.word 0))) := by
    simp [Stmt.eval,Ty.defaultValue]
  rw [step] at run
  cases run
  obtain ⟨binding,cell,frontier⟩ := initial
  exact ⟨(lookup_declare_other _ _ _ _ (Ne.symm different)).trans binding,cell,frontier⟩

/-- The cleaned scalar copy after aggregate cannot mutate the quote or
allocate memory; its successful execution supplies the scalar word. -/
theorem rep_copy_declaration_frame (n table context runtime name source trace after id rep)
    (different : name ≠ "quote")
    (run : Interaction.Executes (Stmt.eval (n+1) table context runtime
      (.varDecl .uint256 name (some (.castOp .uintCleanup 256 (.var source)))))
      trace (.ok (.normal after)))
    (initial : RepCell runtime id rep) : RepCell after id rep := by
  obtain ⟨word,_,equal⟩ := cleanup_variable_declaration _ _ _ _ _ _ _ _ run
  subst after
  obtain ⟨binding,cell,frontier⟩ := initial
  exact ⟨(lookup_declare_other _ _ _ _ (Ne.symm different)).trans binding,cell,frontier⟩

/-- Resolve the actual non-REP field target from the current quote binding. -/
theorem quote_other_resolver (context runtime id index)
    (binding : runtime.lookupLocal? "quote"=some (.memoryRef id))
    (other : index=0 ∨ index=2 ∨ index=3) :
    ((LValue.index (.var "quote") (.word index)).resolveWithRuntime context runtime).caught =
      pure (.ok (.valueIndex (.memoryCell id) index,runtime)) := by
  rcases other with rfl | rfl | rfl
  all_goals
    simp [LValue.resolveWithRuntime,LValue.toExpr,Expr.resolveLValue,
      Expr.orderFuel,Expr.resolveLValueFuel,Runtime.lookupStorageBase?,binding,
      Expr.evalFuel,ResolvedLValue.readRaw,Value.expectWord,
      SolI.caught,Bind.bind,Pure.pure,Interaction.pure,
      MonadExcept.tryCatch,tryCatchThe,MonadExceptOf.tryCatch]
    rfl

/-- The actual field assignment preserves REP. The scalar RHS observation is
explicit, while target resolution and memory write are extracted from execution. -/
theorem rep_other_assignment_frame (n table context runtime kind bits expr word index trace after id rep)
    (other : index=0 ∨ index=2 ∨ index=3)
    (rhs : Expr.eval context runtime (.castOp kind bits expr)=pure (.word word,runtime))
    (run : Interaction.Executes (Stmt.eval (n+1) table context runtime
      (.assign (.index (.var "quote") (.word index)) (.castOp kind bits expr)))
      trace (.ok (.normal after)))
    (initial : RepCell runtime id rep) : RepCell after id rep := by
  obtain ⟨binding,⟨a,c,d,cell⟩,frontier⟩ := initial
  have resolution := quote_other_resolver context runtime id index binding other
  have preserving := cast_rhs_preserving _ _ _ _ _ _ rhs
  simp only [Stmt.eval] at run
  split at run
  all_goals
    simp only [rhs,preserving] at run
    obtain ⟨result,_,_,_,expression,tail⟩ := normal_bind _ _ _ _ run
    cases expression
    dsimp only at tail
    rw [resolution] at tail
    obtain ⟨result,_,_,_,resolved,tail⟩ := normal_bind _ _ _ _ tail
    cases resolved
    dsimp only at tail
    cases write : (ResolvedLValue.valueIndex (.memoryCell id) index).write context runtime (.word word) with
    | error err => rw [write] at tail; cases tail
    | ok updated =>
      rw [write] at tail
      cases tail
      exact quote_other_write_frame _ _ _ _ _ _ _ _ _ _ binding cell frontier other write

/-- A word-typed return slot rules out a reference-aware memory write and
also preserves the allocation frontier, needed by the later aggregate call. -/
theorem rep_scalar_return_frame (runtime target old word after id rep)
    (destination : runtime.lookupLocal? target=some (.word old))
    (different : "quote"≠target)
    (assigned : runtime.assignNamedValuesRef? [target] [.word word]=some after)
    (initial : RepCell runtime id rep) : RepCell after id rep := by
  obtain ⟨memory,locals⟩ := single_word_return_frame _ _ _ _ _ destination assigned
  have write : runtime.assignLocal? target (.word word)=some after := by
    simp only [Runtime.assignNamedValuesRef?,Runtime.assignLocalRefAware?] at assigned
    change (match runtime.assignLocal? target (.word word) with
      | some updated => some updated | none => none)=some after at assigned
    cases found : runtime.assignLocal? target (.word word) <;> simp_all
  have counters := assign_word_allocation _ _ _ _ _ destination write
  obtain ⟨binding,⟨a,c,d,cell⟩,frontier⟩ := initial
  refine ⟨(locals "quote" different).trans binding,⟨a,c,d,?_⟩,?_⟩
  · unfold Runtime.loadMemory? at cell ⊢
    rwa [memory]
  · rwa [counters.1]

/-- The actual floor call preserves REP, including the frontier. Its operands,
arithmetic fit, table links and sufficient checkpoint fuel remain explicit. -/
theorem rep_floor_call_frame (fuel table context runtime target old a b den trace after id rep)
    (product : Inv32Internal.ProductLinked table)
    (floor : Inv32FloorCall.FloorLinked table)
    (ha : a<Inv32Division.R) (hb : b<Inv32Division.R)
    (hd : den<Inv32Division.R) (positive : 0<den)
    (fits : a*b/den<Inv32Division.R) (enough : 12≤fuel)
    (X : runtime.lookupLocal? "_ic_arg_0"=some (.word a))
    (Y : runtime.lookupLocal? "_ic_arg_1"=some (.word b))
    (D : runtime.lookupLocal? "_ic_arg_2"=some (.word den))
    (destination : runtime.lookupLocal? target=some (.word old))
    (different : "quote"≠target)
    (run : Interaction.Executes (Stmt.eval (fuel+1) table context runtime
      (.internalCall [target] Inv32Bodies.Floor.key
        [.var "_ic_arg_0",.var "_ic_arg_1",.var "_ic_arg_2"])) trace (.ok (.normal after)))
    (initial : RepCell runtime id rep) : RepCell after id rep := by
  rw [Inv32FloorCall.successAt table product floor fuel context runtime
    "_ic_arg_0" "_ic_arg_1" "_ic_arg_2" [target] a b den
    ha hb hd positive fits X Y D enough] at run
  obtain ⟨_,assigned⟩ := assign_normal_writeback _ _ _ _ _ rfl run
  exact rep_scalar_return_frame _ _ _ _ _ _ _ destination different assigned initial

/-- The actual ceilDiv call likewise returns to a scalar slot without changing
REP or the allocation frontier. No fresh post-call quote observation is assumed. -/
theorem rep_ceil_call_frame (n table context runtime target old x trace after id rep)
    (ceilLinked : Inv32Library.LinkAt table Inv48.CurrentCeilDiv.ceilKey
      [.word "a",.word "b"] [.word "_ret0"] Inv48.CurrentCeilDiv.ceilShape.value)
    (uintLinked : Inv32Library.LinkAt table Inv32Bodies.ToUint.key
      [.flag "b"] [.word "u"] Inv32Bodies.ToUint.body)
    (small : x<Inv32Division.R)
    (X : runtime.lookupLocal? "_ic_arg_0"=some (.word x))
    (D : runtime.lookupLocal? "_ic_arg_1"=some (.word 100))
    (destination : runtime.lookupLocal? target=some (.word old))
    (different : "quote"≠target)
    (run : Interaction.Executes (Stmt.eval (n+14) table context runtime
      (.internalCall [target] Inv48.CurrentCeilDiv.ceilKey [.var "_ic_arg_0",.var "_ic_arg_1"]))
      trace (.ok (.normal after)))
    (initial : RepCell runtime id rep) : RepCell after id rep := by
  rw [Inv48.CurrentCeilDiv.call table ceilLinked uintLinked n context runtime x small
    "_ic_arg_0" "_ic_arg_1" target X D] at run
  obtain ⟨_,assigned⟩ := assign_normal_writeback _ _ _ _ _ rfl run
  exact rep_scalar_return_frame _ _ _ _ _ _ _ destination different assigned initial

/-- A scalar write preserves the quote cell, including allocation counters. -/
theorem rep_word_assignment_frame (runtime target old word after id rep)
    (destination : runtime.lookupLocal? target=some (.word old))
    (different : "quote"≠target)
    (assigned : runtime.assignLocal? target (.word word)=some after)
    (initial : RepCell runtime id rep) : RepCell after id rep := by
  apply rep_scalar_return_frame runtime target old word after id rep destination different
  · simp only [Runtime.assignNamedValuesRef?,Runtime.assignLocalRefAware?,assigned]
  · exact initial

/-- Popping an inner frame without a quote binding restores its enclosing read. -/
theorem lookup_pop_missing (runtime : Runtime) (name)
    (missing : topLookup runtime name=none) :
    runtime.popScope.lookupLocal? name=runtime.lookupLocal? name := by
  cases shape : runtime.locals with
  | nil => simp [Runtime.popScope,Runtime.lookupLocal?,shape]
  | cons frame rest =>
    have absent : Frame.lookup? frame name=none := by simpa [topLookup,shape] using missing
    simp [Runtime.popScope,Runtime.lookupLocal?,shape,LocalEnv.lookup?,absent]

/-- Scope exit cannot discard the quote reference when this inner frame has
no quote binding. Memory and the frontier do not depend on local scope. -/
theorem rep_pop_scope_frame (runtime id rep)
    (missing : topLookup runtime "quote"=none)
    (initial : RepCell runtime id rep) : RepCell runtime.popScope id rep := by
  obtain ⟨binding,cell,frontier⟩ := initial
  exact ⟨(lookup_pop_missing _ _ missing).trans binding,cell,frontier⟩

/-- Common generated-hoist epilogue. Both scalar writes and scope restoration
are proved from the actual return assignment and actual copy execution. -/
theorem rep_scalar_hoist_exit (n table context runtime target old word returned trace after id rep)
    (different : "quote"≠target) (hoistDifferent : "_sol_hoist_0"≠target)
    (destination : runtime.lookupLocal? target=some (.word old))
    (hoist : runtime.lookupLocal? "_sol_hoist_0"=some (.word 0))
    (missing : topLookup runtime "quote"=none)
    (assigned : runtime.assignLocal? target (.word word)=some returned)
    (copy : Interaction.Executes (Stmt.eval (n+1) table context returned
      (.assign (.var "_sol_hoist_0") (.var target))) trace (.ok (.normal after)))
    (initial : RepCell runtime id rep) : RepCell after.popScope id rep := by
  have returnedCell := rep_word_assignment_frame _ _ _ _ _ _ _ destination different assigned initial
  have returnedWord := assign_word_lookup _ _ _ _ _ destination assigned
  have returnedHoist : returned.lookupLocal? "_sol_hoist_0"=some (.word 0) :=
    (assign_word_other _ _ _ _ _ _ hoistDifferent destination assigned).trans hoist
  obtain ⟨_,copied,_⟩ := copy_word_readback _ _ _ _ _ _ _ _ _ _ returnedHoist returnedWord copy
  have copiedCell := rep_word_assignment_frame _ _ _ _ _ _ _ returnedHoist (by decide) copied returnedCell
  apply rep_pop_scope_frame _ _ _ _ copiedCell
  rw [assign_word_top_other _ _ _ _ _ _ (by decide) returnedHoist copied,
    assign_word_top_other _ _ _ _ _ _ different destination assigned]
  exact missing

/-- The current ceilDiv hoist, including its declarations and captured call. -/
def repCeilHoist : Stmt := .block [
  .varDecl .uint256 "_ic_arg_0" (some (.castOp .uintCleanup 256 (.var "#view43031"))),
  .varDecl .uint256 "_ic_arg_1" (some (.ternary (.word 1) (.word 100) (.word 100))),
  .varDecl .uint256 "_ret___library_Math_ceilDiv_0" none,
  .captureReturn ["_ret___library_Math_ceilDiv_0"]
    (.internalCall ["_ret___library_Math_ceilDiv_0"] Inv48.CurrentCeilDiv.ceilKey
      [.var "_ic_arg_0",.var "_ic_arg_1"]),
  .assign (.var "_sol_hoist_0") (.var "_ret___library_Math_ceilDiv_0")]

/-- The actual ceilDiv block supplies its scalar argument and return-slot type;
its surrounding capture, copy and scope exit preserve REP. -/
theorem rep_ceil_hoist_frame (n table context runtime trace after id rep)
    (ceilLinked : Inv32Library.LinkAt table Inv48.CurrentCeilDiv.ceilKey
      [.word "a",.word "b"] [.word "_ret0"] Inv48.CurrentCeilDiv.ceilShape.value)
    (uintLinked : Inv32Library.LinkAt table Inv32Bodies.ToUint.key
      [.flag "b"] [.word "u"] Inv32Bodies.ToUint.body)
    (hoist : runtime.lookupLocal? "_sol_hoist_0"=some (.word 0))
    (run : Interaction.Executes (Stmt.eval (n+20) table context runtime repCeilHoist)
      trace (.ok (.normal after)))
    (initial : RepCell runtime id rep) : RepCell after id rep := by
  obtain ⟨inner,exit,ordered⟩ := block_ordered _ _ _ _ _ _ _ run
  obtain ⟨r0,_,_,_,decl0,tail0⟩ := ordered_head _ _ _ _ _ _ _ _ ordered
  obtain ⟨r1,_,_,_,decl1,tail1⟩ := ordered_head _ _ _ _ _ _ _ _ tail0
  obtain ⟨r2,_,_,_,decl2,tail2⟩ := ordered_head _ _ _ _ _ _ _ _ tail1
  obtain ⟨r3,_,_,_,captured,tail3⟩ := ordered_head _ _ _ _ _ _ _ _ tail2
  obtain ⟨r4,_,_,_,copy,done⟩ := ordered_head _ _ _ _ _ _ _ _ tail3
  obtain ⟨x,small,declared⟩ := cleanup_variable_declaration _ _ _ _ _ _ _ _ decl0
  have denominator : Stmt.eval (n+19) table context r0
      (.varDecl .uint256 "_ic_arg_1" (some (.ternary (.word 1) (.word 100) (.word 100)))) =
      pure (.normal (r0.declareLocal "_ic_arg_1" (.word 100))) := by
    apply Inv32Hoist.declEval <;> rfl
  rw [denominator] at decl1
  cases decl1
  rw [Stmt.eval] at decl2
  cases decl2
  have actual := captured_call_normal _ _ _ _ _ _ _ _ _ captured
  have call := Inv48.MainFuel.replay (by omega : n+18≤n+27) table context _ _ _ _ actual
  rw [Inv48.CurrentCeilDiv.call table ceilLinked uintLinked (n+13) context _ x small
    "_ic_arg_0" "_ic_arg_1" "_ret___library_Math_ceilDiv_0"
    (by rw [declared]; simp [lookup_declare_other,lookup_declare_self])
    (by simp [lookup_declare_other,lookup_declare_self])] at call
  obtain ⟨_,assigned⟩ := assign_normal_writeback _ _ _ _ _ rfl call
  simp only [Runtime.assignNamedValuesRef?,Runtime.assignLocalRefAware?] at assigned
  simp only [Ty.defaultValue] at assigned
  change (match (r0.declareLocal "_ic_arg_1" (.word 100) |>.declareLocal "_ret___library_Math_ceilDiv_0" (.word 0)).assignLocal? "_ret___library_Math_ceilDiv_0" (.word (Inv03.ceilQuot x 100)) with
    | some updated => some updated | none => none)=some r3 at assigned
  cases write : (r0.declareLocal "_ic_arg_1" (.word 100) |>.declareLocal
      "_ret___library_Math_ceilDiv_0" (.word 0)).assignLocal? "_ret___library_Math_ceilDiv_0"
      (.word (Inv03.ceilQuot x 100)) with
  | none => rw [write] at assigned; cases assigned
  | some changed =>
    rw [write] at assigned
    simp only [Option.some.injEq] at assigned
    subst r3
    have cell : RepCell (r0.declareLocal "_ic_arg_1" (.word 100) |>.declareLocal
        "_ret___library_Math_ceilDiv_0" (.word 0)) id rep := by
      rw [declared]
      obtain ⟨binding,cell,frontier⟩ := initial
      exact ⟨by simpa [lookup_declare_other,lookup_push_scope] using binding,cell,frontier⟩
    have framed := rep_scalar_hoist_exit (n+18) table context _ "_ret___library_Math_ceilDiv_0" 0
      (Inv03.ceilQuot x 100) changed _ r4 id rep (by decide) (by decide)
      (lookup_declare_self _ _ _) (by rw [declared]; simpa [lookup_declare_other,lookup_push_scope] using hoist)
      (by rw [declared]; repeat rw [top_declare_other _ _ _ _ (by decide)]; rfl) write copy cell
    cases done
    rwa [exit]

/-- The pre-write rounded pipeline also preserves the localized quote cell.
Its operand declarations, scalar return, copy and scope exit use the same
hoist semantics as the later floor and ceilDiv blocks. -/
theorem rep_rounded_hoist_frame (n table context runtime trace after id rep)
    (links : MathLinked table) (rejectionLinks : Inv32Rejection.Links table)
    (hoist : runtime.lookupLocal? "_sol_hoist_0"=some (.word 0))
    (run : Interaction.Executes (Stmt.eval (n+20) table context runtime
      (.block (pinnedPipeline pinnedMathKey))) trace (.ok (.normal after)))
    (initial : RepCell runtime id rep) : RepCell after id rep := by
  obtain ⟨inner,exit,ordered⟩ := block_ordered _ _ _ _ _ _ _ run
  obtain ⟨r0,_,_,_,decl0,tail0⟩ := ordered_head _ _ _ _ _ _ _ _ ordered
  obtain ⟨r1,_,_,_,decl1,tail1⟩ := ordered_head _ _ _ _ _ _ _ _ tail0
  obtain ⟨r2,_,_,_,decl2,tail2⟩ := ordered_head _ _ _ _ _ _ _ _ tail1
  obtain ⟨r3,_,_,_,decl3,tail3⟩ := ordered_head _ _ _ _ _ _ _ _ tail2
  obtain ⟨r4,_,_,_,decl4,tail4⟩ := ordered_head _ _ _ _ _ _ _ _ tail3
  obtain ⟨r5,_,_,_,captured,tail5⟩ := ordered_head _ _ _ _ _ _ _ _ tail4
  obtain ⟨r6,_,_,_,copy,done⟩ := ordered_head _ _ _ _ _ _ _ _ tail5
  obtain ⟨x,hx,A⟩ := cleanup_index_declaration _ _ _ _ _ _ _ _ _ decl0
  obtain ⟨y,hy,B⟩ := cleanup_variable_declaration _ _ _ _ _ _ _ _ decl1
  rw [precision_declaration] at decl2
  cases decl2
  rw [mode_declaration] at decl3
  cases decl3
  rw [Stmt.eval] at decl4
  cases decl4
  have actual := captured_call_normal _ _ _ _ _ _ _ _ _ captured
  obtain ⟨fit,empty,assigned⟩ := successful_ceiling_call _ _ _ _ x y _ _ links rejectionLinks hx hy
    (by rw [B,A]; simp [lookup_declare_other,lookup_declare_self])
    (by rw [B]; simp [lookup_declare_other,lookup_declare_self])
    (by simp [lookup_declare_other,lookup_declare_self])
    (by simp [lookup_declare_other,lookup_declare_self]) actual
  simp only [pinnedTargets,Runtime.assignNamedValuesRef?,Runtime.assignLocalRefAware?,Ty.defaultValue] at assigned
  change (match (r1.declareLocal "_ic_arg_2" (.word (10^18)) |>.declareLocal "_ic_arg_3" (.word 1)
      |>.declareLocal "_ret___library_Math_mulDiv_overload_1_0" (.word 0)).assignLocal?
      "_ret___library_Math_mulDiv_overload_1_0" (.word (Inv03.ceilQuot (x*y) (10^18))) with
    | some updated => some updated | none => none)=some r5 at assigned
  cases write : (r1.declareLocal "_ic_arg_2" (.word (10^18)) |>.declareLocal "_ic_arg_3" (.word 1)
      |>.declareLocal "_ret___library_Math_mulDiv_overload_1_0" (.word 0)).assignLocal?
      "_ret___library_Math_mulDiv_overload_1_0" (.word (Inv03.ceilQuot (x*y) (10^18))) with
  | none => rw [write] at assigned; cases assigned
  | some changed =>
    rw [write] at assigned
    simp only [Option.some.injEq] at assigned
    subst r5
    have cell : RepCell (r1.declareLocal "_ic_arg_2" (.word (10^18)) |>.declareLocal "_ic_arg_3" (.word 1)
        |>.declareLocal "_ret___library_Math_mulDiv_overload_1_0" (.word 0)) id rep := by
      rw [B,A]
      obtain ⟨binding,cell,frontier⟩ := initial
      exact ⟨by simpa [lookup_declare_other,lookup_push_scope] using binding,cell,frontier⟩
    have framed := rep_scalar_hoist_exit (n+18) table context _ "_ret___library_Math_mulDiv_overload_1_0" 0
      (Inv03.ceilQuot (x*y) (10^18)) changed _ r6 id rep (by decide) (by decide)
      (lookup_declare_self _ _ _) (by rw [B,A]; simpa [lookup_declare_other,lookup_push_scope] using hoist)
      (by rw [B,A]; repeat rw [top_declare_other _ _ _ _ (by decide)]; rfl) write copy cell
    cases done
    rwa [exit]

/-- The current minimum helper's generated caller block. This is execution
extraction only; the helper's oracle-backed numeric refinement remains open. -/
def minimumQuoteHoist : Stmt := .block [
  .varDecl .uint256 "_ic_arg_0" (some (.castOp .uintCleanup 256 (.var "proposedRepPerEthPrice"))),
  .varDecl .uint256 "_ret_minimumToken1ReportAttoEthForPrice_0" none,
  .captureReturn ["_ret_minimumToken1ReportAttoEthForPrice_0"]
    (.internalCall ["_ret_minimumToken1ReportAttoEthForPrice_0"]
      "__internal_minimumToken1ReportAttoEthForPrice(uint256)#[SolidCore.Solidity.Ty.uint 256]" [.var "_ic_arg_0"]),
  .assign (.var "_sol_hoist_0") (.var "_ret_minimumToken1ReportAttoEthForPrice_0")]

/-- Recover the actual minimum helper operand, scalar slot and captured call,
retaining its following copy and the original transcript partition. -/
theorem minimum_hoist_call (n table context runtime trace after)
    (run : Interaction.Executes (Stmt.eval (n+19) table context runtime minimumQuoteHoist)
      trace (.ok (.normal after))) :
    ∃ (price : Nat) (caller returned inner : Runtime) (first checkpoint later : Interaction.Transcript),
      price<Inv32Division.R ∧ after=inner.popScope ∧ trace=first ++ (checkpoint ++ later) ∧
      caller.lookupLocal? "_ic_arg_0"=some (.word price) ∧
      caller.lookupLocal? "_ret_minimumToken1ReportAttoEthForPrice_0"=some (.word 0) ∧
      Interaction.Executes (Stmt.eval (n+17) table context caller
        (.internalCall ["_ret_minimumToken1ReportAttoEthForPrice_0"]
          "__internal_minimumToken1ReportAttoEthForPrice(uint256)#[SolidCore.Solidity.Ty.uint 256]" [.var "_ic_arg_0"]))
        checkpoint (.ok (.normal returned)) ∧
      Ordered (n+18) table context returned
        [.assign (.var "_sol_hoist_0") (.var "_ret_minimumToken1ReportAttoEthForPrice_0")] later inner := by
  obtain ⟨inner,exit,ordered⟩ := block_ordered _ _ _ _ _ _ _ run
  obtain ⟨r0,first,_,split0,decl0,tail0⟩ := ordered_head _ _ _ _ _ _ _ _ ordered
  obtain ⟨r1,_,_,split1,decl1,tail1⟩ := ordered_head _ _ _ _ _ _ _ _ tail0
  rw [Stmt.eval] at decl1
  cases decl1
  obtain ⟨returned,checkpoint,later,split2,captured,rest⟩ := ordered_head _ _ _ _ _ _ _ _ tail1
  obtain ⟨price,fit,declared⟩ := cleanup_variable_declaration _ _ _ _ _ _ _ _ decl0
  simp only [Ty.defaultValue] at captured
  refine ⟨price,_,returned,inner,first,checkpoint,later,fit,exit,?_,?_,lookup_declare_self _ _ _,
    captured_call_normal _ _ _ _ _ _ _ _ _ captured,rest⟩
  · rw [split0,split1,split2]
    rfl
  · rw [declared]
    simp [lookup_declare_other,lookup_declare_self]

/-- Authenticate the minimum hoist at the actual lowered quote path. -/
def minimumQuoteSites (body : Stmt) : Bool :=
  match atPath body [4,0,1] with
  | some (.block [
      .varDecl .uint256 "_ic_arg_0" (some (.castOp .uintCleanup 256 (.var "proposedRepPerEthPrice"))),
      .varDecl .uint256 "_ret_minimumToken1ReportAttoEthForPrice_0" none,
      .captureReturn ["_ret_minimumToken1ReportAttoEthForPrice_0"]
        (.internalCall ["_ret_minimumToken1ReportAttoEthForPrice_0"]
          "__internal_minimumToken1ReportAttoEthForPrice(uint256)#[SolidCore.Solidity.Ty.uint 256]" [.var "_ic_arg_0"]),
      .assign (.var "_sol_hoist_0") (.var "_ret_minimumToken1ReportAttoEthForPrice_0")]) => true
  | _ => false

theorem minimum_quote_site (body : Stmt) (sites : minimumQuoteSites body=true) :
    atPath body [4,0,1]=some minimumQuoteHoist := by
  unfold minimumQuoteSites at sites
  split at sites
  · assumption
  · contradiction

/-- The actual whole quote supplies its minimum helper call and scalar input.
No oracle value or helper arithmetic semantics is inferred from this extraction. -/
theorem quote_observed_minimum_call (n table context runtime body trace final)
    (sites : minimumQuoteSites body=true)
    (run : Interaction.Executes (Stmt.eval (n+22) table context runtime body)
      trace (.ok (.normal final))) :
    ∃ (price : Nat) (caller returned : Runtime) (first checkpoint later : Interaction.Transcript),
      price<Inv32Division.R ∧ trace=first ++ (checkpoint ++ later) ∧
      caller.lookupLocal? "_ic_arg_0"=some (.word price) ∧
      caller.lookupLocal? "_ret_minimumToken1ReportAttoEthForPrice_0"=some (.word 0) ∧
      Interaction.Executes (Stmt.eval (n+17) table context caller
        (.internalCall ["_ret_minimumToken1ReportAttoEthForPrice_0"]
          "__internal_minimumToken1ReportAttoEthForPrice(uint256)#[SolidCore.Solidity.Ty.uint 256]" [.var "_ic_arg_0"]))
        checkpoint (.ok (.normal returned)) := by
  obtain ⟨fuel,before,after,leading,selected,outside,fuelEq,outerSplit,step⟩ :=
    path_normal _ _ _ _ _ _ _ _ _ (minimum_quote_site body sites) run
  have equal : fuel=n+19 := by simp only [List.length_cons,List.length_nil] at fuelEq; omega
  subst fuel
  obtain ⟨price,caller,returned,inner,first,checkpoint,later,fit,_,split,X,destination,call,_⟩ :=
    minimum_hoist_call _ _ _ _ _ _ step
  refine ⟨price,caller,returned,leading ++ first,checkpoint,later ++ outside,fit,?_,X,destination,call⟩
  rw [outerSplit,split]
  simp only [List.append_assoc]

/-- The actual minimum hoist prefix retains the canonical quote reference,
cell and frontier. Its price comes from the incoming local, rather than a
separately chosen bounded operand. The helper body is still an observed call. -/
theorem minimum_hoist_canonical_call (n table context runtime trace after price id a rep b d)
    (priceFit : price<Inv32Division.R)
    (priceRead : runtime.lookupLocal? "proposedRepPerEthPrice"=some (.word price))
    (binding : runtime.lookupLocal? "quote"=some (.memoryRef id))
    (cell : runtime.loadMemory? id=some (quoteTuple a rep b d))
    (earlier : id<runtime.nextMemory)
    (run : Interaction.Executes (Stmt.eval (n+19) table context runtime minimumQuoteHoist)
      trace (.ok (.normal after))) :
    ∃ (caller returned : Runtime) (checkpoint later : Interaction.Transcript),
      trace=checkpoint ++ later ∧
      caller.lookupLocal? "_ic_arg_0"=some (.word price) ∧
      caller.lookupLocal? "_ret_minimumToken1ReportAttoEthForPrice_0"=some (.word 0) ∧
      caller.lookupLocal? "quote"=some (.memoryRef id) ∧
      caller.loadMemory? id=some (quoteTuple a rep b d) ∧ id<caller.nextMemory ∧
      Interaction.Executes (Stmt.eval (n+17) table context caller
        (.internalCall ["_ret_minimumToken1ReportAttoEthForPrice_0"]
          "__internal_minimumToken1ReportAttoEthForPrice(uint256)#[SolidCore.Solidity.Ty.uint 256]" [.var "_ic_arg_0"]))
        checkpoint (.ok (.normal returned)) := by
  obtain ⟨inner,exit,ordered⟩ := block_ordered _ _ _ _ _ _ _ run
  obtain ⟨r0,first,_,split0,decl0,tail0⟩ := ordered_head _ _ _ _ _ _ _ _ ordered
  have read : runtime.pushScope.lookupLocal? "proposedRepPerEthPrice"=some (.word price) := priceRead
  have clean := Inv32Guards.clean 1 context runtime.pushScope _ price priceFit
    (Inv32Guards.readWord 0 context runtime.pushScope _ price read)
  have declared := Inv32Hoist.declEval (n+17) table context runtime.pushScope
    "_ic_arg_0" .uint256 (.castOp .uintCleanup 256 (.var "proposedRepPerEthPrice")) price clean rfl
  rw [declared] at decl0
  cases decl0
  obtain ⟨r1,_,_,split1,decl1,tail1⟩ := ordered_head _ _ _ _ _ _ _ _ tail0
  rw [Stmt.eval] at decl1
  cases decl1
  obtain ⟨returned,checkpoint,later,split2,captured,rest⟩ := ordered_head _ _ _ _ _ _ _ _ tail1
  refine ⟨(runtime.pushScope.declareLocal "_ic_arg_0" (.word price)).declareLocal
    "_ret_minimumToken1ReportAttoEthForPrice_0" (.word 0),returned,checkpoint,later,
    ?_,?_,lookup_declare_self _ _ _,?_,cell,earlier,?_⟩
  · simpa only [List.nil_append] using split0.trans (split1.trans split2)
  · rw [lookup_declare_other _ _ _ _ (by decide)]
    exact lookup_declare_self _ _ _
  · repeat rw [lookup_declare_other _ _ _ _ (by decide)]
    exact binding
  · simp only [Ty.defaultValue] at captured
    exact captured_call_normal _ _ _ _ _ _ _ _ _ captured

/-- Internal entry changes only locals. In particular an earlier quote cell,
its allocation frontier and the adopted oracle world enter the callee intact. -/
theorem internal_entry_memory (fn : InternalFunction) (values : List Value)
    (caller entered : Runtime) (saved : LocalEnv)
    (entry : internalCallEnter? fn values caller=some (entered,saved)) :
    entered.memory=caller.memory ∧ entered.nextMemory=caller.nextMemory ∧
      entered.nextMemoryByte=caller.nextMemoryByte ∧ entered.state=caller.state ∧
      saved=caller.locals := by
  unfold internalCallEnter? at entry
  split at entry
  · contradiction
  · cases entry
    exact ⟨rfl,rfl,rfl,rfl,rfl⟩

def minimumScalarSignature (fn : InternalFunction) : Bool :=
  match fn.params,fn.returns with
  | [⟨"proposedRepPerEthPrice",.uint256,false⟩],[⟨"_ret0",.uint256,false⟩] => true
  | _,_ => false

theorem minimum_scalar_signature (fn : InternalFunction)
    (valid : minimumScalarSignature fn=true) :
    fn.params=[⟨"proposedRepPerEthPrice",.uint256,false⟩] ∧
      fn.returns=[⟨"_ret0",.uint256,false⟩] := by
  unfold minimumScalarSignature at valid
  split at valid
  · constructor <;> assumption
  · contradiction

/-- The canonical scalar signature determines the entered price and default
return slot. This signature is an explicit table-link obligation, independent
of numeric oracle assumptions at later checkpoints. -/
theorem minimum_entry_price (fn : InternalFunction) (caller entered : Runtime)
    (price : Nat) (saved : LocalEnv)
    (params : fn.params=[⟨"proposedRepPerEthPrice",.uint256,false⟩])
    (returns : fn.returns=[⟨"_ret0",.uint256,false⟩])
    (entry : internalCallEnter? fn [.word price] caller=some (entered,saved)) :
    entered=({caller with locals := []} : Runtime).withFrame
      [("proposedRepPerEthPrice",.word price),("_ret0",.word 0)] ∧
      entered.lookupLocal? "proposedRepPerEthPrice"=some (.word price) ∧
      entered.lookupLocal? "_ret0"=some (.word 0) := by
  have canonical : internalCallEnter? fn [.word price] caller=some
      (({caller with locals := []} : Runtime).withFrame
        [("proposedRepPerEthPrice",.word price),("_ret0",.word 0)],caller.locals) := by
    simp [internalCallEnter?,InternalFunction.initialFrame?,params,returns,
      InternalFunction.returnDefaultBindings,BindingDecl.bindArgsRef?,BindingDecl.defaultBinding,
      BindingDecl.bindArgRef?,BindingDecl.bindArg?,Ty.coerceValue?,Ty.defaultValue,Runtime.withFrame]
  rw [canonical] at entry
  cases entry
  exact ⟨rfl,rfl,rfl⟩

/-- Enter the minimum callee from the observed quote, eliminating argument
and epilogue interactions. The body keeps the actual entered runtime and its
own transcript; no independently replayed minimum or oracle world is used. -/
theorem quote_observed_minimum_body (n table context runtime body trace final)
    (sites : minimumQuoteSites body=true)
    (run : Interaction.Executes (Stmt.eval (n+22) table context runtime body)
      trace (.ok (.normal final))) :
    ∃ (price : Nat) (caller after entered callee : Runtime) (fn : InternalFunction)
      (result : Result) (values : List Value) (first checkpoint later : Interaction.Transcript),
      price<Inv32Division.R ∧ trace=first ++ (checkpoint ++ later) ∧
      caller.lookupLocal? "_ic_arg_0"=some (.word price) ∧
      caller.lookupLocal? "_ret_minimumToken1ReportAttoEthForPrice_0"=some (.word 0) ∧
      table.lookup? "__internal_minimumToken1ReportAttoEthForPrice(uint256)#[SolidCore.Solidity.Ty.uint 256]"=some fn ∧
      internalCallEnter? fn [.word price] caller=some (entered,caller.locals) ∧
      Interaction.Executes (Stmt.eval (n+16) table {context with checked := true} entered fn.body)
        checkpoint (.ok result) ∧
      CalleeReturn fn result callee values ∧
      ({callee with locals := caller.locals} : Runtime).assignNamedValuesRef?
        ["_ret_minimumToken1ReportAttoEthForPrice_0"] values=some after := by
  obtain ⟨price,caller,after,first,checkpoint,later,fit,split,input,destination,call⟩ :=
    quote_observed_minimum_call _ _ _ _ _ _ _ sites run
  obtain ⟨fn,args,evaluated,entered,saved,result,argumentTrace,bodyTrace,finishTrace,
    found,entry,callSplit,arguments,bodyRun,finish⟩ :=
    internal_call_outcomes (n+16) _ _ _ _ _ _ _ _ call
  rw [Inv32FlagCalls.arg _ _ _ _ input] at arguments
  cases arguments
  have savedEq : saved=caller.locals := by
    unfold internalCallEnter? at entry
    split at entry
    · contradiction
    · cases entry; rfl
  subst saved
  obtain ⟨callee,values,returned,empty,assigned⟩ :=
    finish_normal_writeback _ _ _ _ _ _ (by decide) finish
  subst finishTrace
  refine ⟨price,caller,after,entered,callee,fn,result,values,first,bodyTrace,later,
    fit,?_,input,destination,found,entry,bodyRun,returned,assigned⟩
  rw [split,callSplit]
  simp only [List.nil_append,List.append_nil]

/-- A returned list exposes the first actual returning statement, with every
preceding statement completed normally. The unexecuted suffix is retained as
source data, never promoted to an execution certificate. -/
theorem ordered_before_return (fuel table context runtime statements trace final values)
    (run : Interaction.Executes (Stmt.evalList fuel table context runtime statements)
      trace (.ok (.returned final values))) :
    ∃ prelude stmt suffix before first checkpoint,
      statements=prelude ++ stmt :: suffix ∧ trace=first ++ checkpoint ∧
      Ordered fuel table context runtime prelude first before ∧
      Interaction.Executes (Stmt.eval fuel table context before stmt)
        checkpoint (.ok (.returned final values)) := by
  induction statements generalizing runtime trace with
  | nil => rw [Stmt.evalList] at run; cases run
  | cons stmt rest ih =>
    rw [Stmt.evalList] at run
    obtain ⟨result,first,later,split,step,tail⟩ := normal_bind _ _ _ _ run
    cases result with
    | normal mid =>
      obtain ⟨prelude,selected,suffix,before,a,b,shape,partition,prior,actual⟩ := ih _ _ tail
      refine ⟨stmt :: prelude,selected,suffix,before,first ++ a,b,?_,?_,.cons step prior,actual⟩
      · rw [shape]; rfl
      · rw [split,partition,List.append_assoc]
    | returned mid raw =>
      cases tail
      simp only [List.append_nil] at split
      subst trace
      exact ⟨[],stmt,rest,runtime,[],first,rfl,rfl,.nil _,step⟩
    | _ => cases tail

/-- Scope exit on an explicit return preserves its values and pops exactly
one scope. The body transcript is the original block transcript. -/
theorem block_returned (fuel table context runtime statements trace final values)
    (run : Interaction.Executes (Stmt.eval (fuel+1) table context runtime
      (.block statements)) trace (.ok (.returned final values))) :
    ∃ inner, final=inner.popScope ∧
      Interaction.Executes (Stmt.evalList fuel table context runtime.pushScope statements)
        trace (.ok (.returned inner values)) := by
  rw [Stmt.eval] at run
  obtain ⟨result,first,later,split,step,tail⟩ := normal_bind _ _ _ _ run
  cases result <;> cases tail
  simp only [List.append_nil] at split
  subst trace
  exact ⟨_,rfl,step⟩

/-- A successful observed minimum body has either collected named returns or
an actual explicit return. In the latter case its first returning statement,
ordered prelude, raw values, scope exit and ABI coercion all belong to the same
callee execution recovered from the quote. -/
theorem minimum_body_return_boundary (fuel table context entered fn result callee values trace)
    (statements : List Stmt) (shape : fn.body=.block statements)
    (run : Interaction.Executes (Stmt.eval (fuel+1) table context entered fn.body)
      trace (.ok result))
    (returned : CalleeReturn fn result callee values) :
    (result=.normal callee ∧ collectReturnBindingsRef fn.returns callee=.ok values) ∨
    ∃ raw inner prelude stmt suffix before first checkpoint,
      result=.returned callee raw ∧ callee=inner.popScope ∧
      statements=prelude ++ stmt :: suffix ∧ trace=first ++ checkpoint ∧
      Ordered fuel table context entered.pushScope prelude first before ∧
      Interaction.Executes (Stmt.eval fuel table context before stmt)
        checkpoint (.ok (.returned inner raw)) ∧
      (if raw.isEmpty then collectReturnBindingsRef fn.returns callee
        else coerceReturnBindingsRef fn.returns callee raw)=.ok values := by
  cases result with
  | normal runtime =>
    obtain ⟨equal,collected⟩ := returned
    subst callee
    exact .inl ⟨rfl,collected⟩
  | returned runtime raw =>
    obtain ⟨equal,coerced⟩ := returned
    subst callee
    rw [shape] at run
    obtain ⟨inner,exit,body⟩ := block_returned _ _ _ _ _ _ _ _ run
    obtain ⟨prelude,stmt,suffix,before,first,checkpoint,source,split,prior,actual⟩ :=
      ordered_before_return _ _ _ _ _ _ _ _ body
    exact .inr ⟨raw,inner,prelude,stmt,suffix,before,first,checkpoint,
      rfl,exit,source,split,prior,actual,coerced⟩
  | _ => contradiction

/-- Compose return inversion directly with the whole observed quote. The
current table/body link stays explicit. Entry, raw return, scope exit and caller
writeback belong to that quote's actual transcript. -/
theorem quote_observed_minimum_return (n table context runtime body trace final)
    (sites : minimumQuoteSites body=true) (minimumFn : InternalFunction)
    (statements : List Stmt)
    (found : table.lookup? "__internal_minimumToken1ReportAttoEthForPrice(uint256)#[SolidCore.Solidity.Ty.uint 256]"=some minimumFn)
    (shape : minimumFn.body=.block statements)
    (signature : minimumScalarSignature minimumFn=true)
    (run : Interaction.Executes (Stmt.eval (n+22) table context runtime body)
      trace (.ok (.normal final))) :
    ∃ (price : Nat) (caller after entered callee : Runtime) (result : Result)
      (values : List Value) (first checkpoint later : Interaction.Transcript),
      price<Inv32Division.R ∧ trace=first ++ (checkpoint ++ later) ∧
      entered=({caller with locals := []} : Runtime).withFrame
        [("proposedRepPerEthPrice",.word price),("_ret0",.word 0)] ∧
      entered.memory=caller.memory ∧ entered.nextMemory=caller.nextMemory ∧
      entered.nextMemoryByte=caller.nextMemoryByte ∧ entered.state=caller.state ∧
      Interaction.Executes (Stmt.eval (n+16) table {context with checked := true} entered minimumFn.body)
        checkpoint (.ok result) ∧
      ({callee with locals := caller.locals} : Runtime).assignNamedValuesRef?
        ["_ret_minimumToken1ReportAttoEthForPrice_0"] values=some after ∧
      ((result=.normal callee ∧ collectReturnBindingsRef minimumFn.returns callee=.ok values) ∨
        ∃ raw inner prelude stmt suffix before a b,
          result=.returned callee raw ∧ callee=inner.popScope ∧
          statements=prelude ++ stmt :: suffix ∧ checkpoint=a ++ b ∧
          Ordered (n+15) table {context with checked := true} entered.pushScope prelude a before ∧
          Interaction.Executes (Stmt.eval (n+15) table {context with checked := true} before stmt)
            b (.ok (.returned inner raw)) ∧
          (if raw.isEmpty then collectReturnBindingsRef minimumFn.returns callee
            else coerceReturnBindingsRef minimumFn.returns callee raw)=.ok values) := by
  obtain ⟨price,caller,after,entered,callee,fn,result,values,first,checkpoint,later,
    fit,split,_,_,observed,entry,actual,returned,assigned⟩ :=
    quote_observed_minimum_body _ _ _ _ _ _ _ sites run
  have same : fn=minimumFn := Option.some.inj (observed.symm.trans found)
  subst fn
  obtain ⟨params,returns⟩ := minimum_scalar_signature _ signature
  have canonical := (minimum_entry_price _ _ _ _ _ params returns entry).1
  have memory := internal_entry_memory _ _ _ _ _ entry
  exact ⟨price,caller,after,entered,callee,result,values,first,checkpoint,later,
    fit,split,canonical,memory.1,memory.2.1,memory.2.2.1,memory.2.2.2.1,actual,assigned,
    minimum_body_return_boundary (n+15) _ _ _ _ _ _ _ _ statements shape actual returned⟩

/-- Immutable reads may query the world but cannot mutate the caller runtime. -/
theorem cleanup_immutable_runtime (context runtime name trace value after)
    (run : Interaction.Executes (Expr.eval context runtime
      (.castOp .uintCleanup 256 (.immutable name))).caught trace (.ok (.ok (value,after)))) :
    after=runtime := by
  have raw := caught_success _ _ _ run
  change Interaction.Executes (Expr.evalFuel 2 context runtime
    (.castOp .uintCleanup 256 (.immutable name))) trace (.ok (value,after)) at raw
  rw [Expr.evalFuel] at raw
  obtain ⟨⟨input,evaluated⟩,_,_,_,operand,tail⟩ := normal_bind _ _ _ _ raw
  rw [Expr.evalFuel] at operand
  obtain ⟨_,_,_,_,_,finish⟩ := normal_bind _ _ _ _ operand
  cases finish
  dsimp only at tail
  cases cleaned : uintCleanup? context.checked 256 input with
  | error err => rw [cleaned] at tail; cases tail
  | ok result => rw [cleaned] at tail; cases tail; rfl

/-- Recover the scalar immutable operand and its declaration from execution. -/
theorem cleanup_immutable_declaration (n table context runtime name source trace after)
    (run : Interaction.Executes (Stmt.eval (n+1) table context runtime
      (.varDecl .uint256 name (some (.castOp .uintCleanup 256 (.immutable source)))))
      trace (.ok (.normal after))) :
    ∃ word, word<Inv32Division.R ∧ after=runtime.declareLocal name (.word word) := by
  rw [Stmt.eval] at run
  obtain ⟨result,_,_,_,expression,tail⟩ := normal_bind _ _ _ _ run
  cases result with
  | error err => cases tail
  | ok pair =>
    obtain ⟨value,evaluated⟩ := pair
    have stable := cleanup_immutable_runtime _ _ _ _ _ _ expression
    obtain ⟨word,equal,bound⟩ := cleanup_execution_word _ _ _ _ _ _ expression
    subst evaluated
    subst value
    simp only [Ty.coerceValue?] at tail
    cases tail
    exact ⟨word,bound,rfl⟩

/-- Success excludes floor overflow on the same transcript, with no premise on
original fuel: replay it at the overflow theorem's sufficient fuel. -/
theorem successful_floor_assignment (fuel table context runtime target a b den trace after)
    (links : Inv32Rejection.Links table)
    (ha : a<Inv32Division.R) (hb : b<Inv32Division.R)
    (hd : den<Inv32Division.R) (positive : 0<den)
    (X : runtime.lookupLocal? "_ic_arg_0"=some (.word a))
    (Y : runtime.lookupLocal? "_ic_arg_1"=some (.word b))
    (D : runtime.lookupLocal? "_ic_arg_2"=some (.word den))
    (run : Interaction.Executes (Stmt.eval fuel table context runtime
      (.internalCall [target] Inv32Bodies.Floor.key
        [.var "_ic_arg_0",.var "_ic_arg_1",.var "_ic_arg_2"])) trace (.ok (.normal after))) :
    a*b/den<Inv32Division.R ∧
      runtime.assignNamedValuesRef? [target] [.word (a*b/den)]=some after := by
  have actual := Inv48.MainFuel.replay (by omega : fuel≤fuel+23) table context _ _ _ _ run
  have fits : a*b/den<Inv32Division.R := by
    by_contra large
    obtain ⟨next,err,overflow⟩ := Inv32FloorOverflow.callAt table links fuel context runtime
      "_ic_arg_0" "_ic_arg_1" "_ic_arg_2" [target] a b den ha hb hd positive (by omega) X Y D
    rw [overflow] at actual
    cases actual
  rw [Inv32FloorCall.successAt table links.product links.floor (fuel+22) context runtime
    "_ic_arg_0" "_ic_arg_1" "_ic_arg_2" [target] a b den ha hb hd positive fits X Y D (by omega)] at actual
  exact ⟨fits,(assign_normal_writeback _ _ _ _ _ rfl actual).2⟩

/-- The actual floor hoist's six statements. -/
def repFloorHoist : Stmt := .block [
  .varDecl .uint256 "_ic_arg_0"
    (some (.castOp .uintCleanup 256 (.index (.var "quote") (.word 0)))),
  .varDecl .uint256 "_ic_arg_1"
    (some (.castOp .uintCleanup 256 (.immutable "escalationHaltMultiplierBps"))),
  .varDecl .uint256 "_ic_arg_2" (some (.ternary (.word 1) (.word 10000) (.word 10000))),
  .varDecl .uint256 "_ret___library_Math_mulDiv_0" none,
  .captureReturn ["_ret___library_Math_mulDiv_0"]
    (.internalCall ["_ret___library_Math_mulDiv_0"] Inv32Bodies.Floor.key
      [.var "_ic_arg_0",.var "_ic_arg_1",.var "_ic_arg_2"]),
  .assign (.var "_sol_hoist_0") (.var "_ret___library_Math_mulDiv_0")]

/-- Floor operands, arithmetic fit, scalar slot and enclosing scope restoration
all come from this successful block. Only table authentication stays explicit. -/
theorem rep_floor_hoist_frame (n table context runtime trace after id rep)
    (links : Inv32Rejection.Links table)
    (hoist : runtime.lookupLocal? "_sol_hoist_0"=some (.word 0))
    (run : Interaction.Executes (Stmt.eval (n+20) table context runtime repFloorHoist)
      trace (.ok (.normal after)))
    (initial : RepCell runtime id rep) : RepCell after id rep := by
  obtain ⟨inner,exit,ordered⟩ := block_ordered _ _ _ _ _ _ _ run
  obtain ⟨r0,_,_,_,decl0,tail0⟩ := ordered_head _ _ _ _ _ _ _ _ ordered
  obtain ⟨r1,_,_,_,decl1,tail1⟩ := ordered_head _ _ _ _ _ _ _ _ tail0
  obtain ⟨r2,_,_,_,decl2,tail2⟩ := ordered_head _ _ _ _ _ _ _ _ tail1
  obtain ⟨r3,_,_,_,decl3,tail3⟩ := ordered_head _ _ _ _ _ _ _ _ tail2
  obtain ⟨r4,_,_,_,captured,tail4⟩ := ordered_head _ _ _ _ _ _ _ _ tail3
  obtain ⟨r5,_,_,_,copy,done⟩ := ordered_head _ _ _ _ _ _ _ _ tail4
  obtain ⟨a,ha,A⟩ := cleanup_index_declaration _ _ _ _ _ _ _ _ _ decl0
  obtain ⟨b,hb,B⟩ := cleanup_immutable_declaration _ _ _ _ _ _ _ _ decl1
  have denominator : Stmt.eval (n+19) table context r1
      (.varDecl .uint256 "_ic_arg_2" (some (.ternary (.word 1) (.word 10000) (.word 10000)))) =
      pure (.normal (r1.declareLocal "_ic_arg_2" (.word 10000))) := by
    apply Inv32Hoist.declEval <;> rfl
  rw [denominator] at decl2
  cases decl2
  rw [Stmt.eval] at decl3
  cases decl3
  have actual := captured_call_normal _ _ _ _ _ _ _ _ _ captured
  obtain ⟨fit,assigned⟩ := successful_floor_assignment _ _ _ _ _ a b 10000 _ _ links ha hb (by decide) (by decide)
    (by rw [B,A]; simp [lookup_declare_other,lookup_declare_self])
    (by rw [B]; simp [lookup_declare_other,lookup_declare_self])
    (by simp [lookup_declare_other,lookup_declare_self]) actual
  simp only [Runtime.assignNamedValuesRef?,Runtime.assignLocalRefAware?] at assigned
  simp only [Ty.defaultValue] at assigned
  change (match (r1.declareLocal "_ic_arg_2" (.word 10000) |>.declareLocal "_ret___library_Math_mulDiv_0" (.word 0)).assignLocal? "_ret___library_Math_mulDiv_0" (.word (a*b/10000)) with
    | some updated => some updated | none => none)=some r4 at assigned
  cases write : (r1.declareLocal "_ic_arg_2" (.word 10000) |>.declareLocal
      "_ret___library_Math_mulDiv_0" (.word 0)).assignLocal? "_ret___library_Math_mulDiv_0"
      (.word (a*b/10000)) with
  | none => rw [write] at assigned; cases assigned
  | some changed =>
    rw [write] at assigned
    simp only [Option.some.injEq] at assigned
    subst r4
    have cell : RepCell (r1.declareLocal "_ic_arg_2" (.word 10000) |>.declareLocal
        "_ret___library_Math_mulDiv_0" (.word 0)) id rep := by
      rw [B,A]
      obtain ⟨binding,cell,frontier⟩ := initial
      exact ⟨by simpa [lookup_declare_other,lookup_push_scope] using binding,cell,frontier⟩
    have framed := rep_scalar_hoist_exit (n+18) table context _ "_ret___library_Math_mulDiv_0" 0
      (a*b/10000) changed _ r5 id rep (by decide) (by decide)
      (lookup_declare_self _ _ _) (by rw [B,A]; simpa [lookup_declare_other,lookup_push_scope] using hoist)
      (by rw [B,A]; repeat rw [top_declare_other _ _ _ _ (by decide)]; rfl) write copy cell
    cases done
    rwa [exit]

/-- The fail-closed answer chosen by the interpreter's scripted responder. -/
def scriptedAnswer? (rows : ScriptedResponder) : (q : Query) → Option (Answer q)
  | .resource resource => some (Query.defaultAnswer (.resource resource))
  | .external world (.call request) =>
    match rows.answerCall? world request with
    | some response => some response
    | none => precompileAnswerCall? world request
  | .external world (.create request) => rows.answerCreate? world request

/-- Compatibility authenticates each actual query and answer, including its
checkpoint world, rather than equating responses from different checkpoints. -/
def ScriptedCompatible (rows : ScriptedResponder) (trace : Interaction.Transcript) : Prop :=
  ∀ event ∈ trace, scriptedAnswer? rows event.query=some event.answer

/-- A compatible responder folds the exact observed transcript to its observed
successful result. No existence of compatible oracle rows is asserted. -/
theorem scripted_observed_run {α : Type} (rows : ScriptedResponder) (tree : SolI α) (trace) (outcome : Except SolidityFailure α)
    (run : Interaction.Executes tree trace outcome)
    (compatible : ScriptedCompatible rows trace) :
    tree.runWith rows=outcome.mapError ResponderFailure.solidity := by
  induction run with
  | done result => cases result <;> rfl
  | @request query resume answer trace outcome tail ih =>
    have head := compatible {query := query,answer := answer} (by simp)
    have rest : ScriptedCompatible rows trace := fun event member => compatible event (by simp [member])
    have result := ih rest
    cases query with
    | resource resource =>
      simp only [scriptedAnswer?,Option.some.injEq] at head
      rw [SolI.runWith,head]
      exact result
    | external world req =>
      cases req with
      | call request =>
        simp only [scriptedAnswer?] at head
        simp only [SolI.runWith]
        cases hit : rows.answerCall? world request with
        | some response =>
          simp only [hit] at head
          have same : response=answer := Option.some.inj head
          subst response
          exact result
        | none =>
          simp only [hit] at head
          rw [head]
          exact result
      | create request =>
        simp only [scriptedAnswer?] at head
        simp only [SolI.runWith,head]
        exact result

section AggregateHoists
open Inv48 Inv48.CurrentClone Inv48.CurrentAggregateBody

/-- External obligations are indexed by the actual aggregate caller and its
actual transcript. Adopted worlds and oracle replies remain checkpoint-local. -/
structure AggregateEnvironment (table : FunctionTable) (c : Context)
    (r : Runtime) (trace : Interaction.Transcript) where
  linked : Links table
  fn : InternalFunction
  found : table.lookup? key=some fn
  params : fn.params=[]
  returns : fn.returns=[⟨"_ret0",.uint256,false⟩]
  source : fn.body=body
  rows : ScriptedResponder
  compatible : ScriptedCompatible rows trace
  value : Nat
  response : CallResponse
  size : (CurrentClone.bytes {c with checked:=true} {r with locals:=[]}).length=141
  fit : value<Inv32Division.R
  away : wordEq (poolValue {c with checked:=true} (start {r with locals:=[]})) c.self=false
  ok : response.success=true
  answer : rows.answerCall? (snapshotWorld {c with checked:=true} r.state)
    (buildCallRequest {c with checked:=true} .staticcall
      (poolValue {c with checked:=true} (start {r with locals:=[]}))
      (CurrentOracleInputs.wire (universeValue {c with checked:=true} (start {r with locals:=[]}))) 0 none)=some response
  decoded : abiDecodeValuesExcept? [.uint256]
    ((byteArrayToBytes response.returnData).map normByte)=.ok [.word value]

/-- The concrete runtime restored before aggregate return-slot assignment. -/
def aggregateReturnBase (context : Context) (runtime : Runtime)
    (env : AggregateEnvironment table context runtime trace) : Runtime :=
  CurrentAggregate.wordReply context (post context (post context runtime))
    (poolValue {context with checked:=true} (start {runtime with locals:=[]}))
    (CurrentOracleInputs.wire (universeValue {context with checked:=true} (start {runtime with locals:=[]})))
    env.response

/-- Two clone allocations and an adopted reply preserve earlier quote memory.
This says nothing about equality of the old and adopted external worlds. -/
theorem aggregate_base_frame (table context runtime trace)
    (env : AggregateEnvironment table context runtime trace) (id rep)
    (initial : RepCell runtime id rep) : RepCell (aggregateReturnBase context runtime env) id rep := by
  obtain ⟨binding,⟨a,b,d,cell⟩,frontier⟩ := initial
  refine ⟨binding,⟨a,b,d,?_⟩,?_⟩
  · change (post context (post context runtime)).loadMemory? id=some (quoteTuple a rep b d)
    rw [CurrentCloneFrames.two_allocations context runtime id frontier,cell]
  · change id<runtime.nextMemory+1+1
    omega

/-- Connect an actual open-tree execution to the authenticated aggregate fold,
replaying the same transcript at sufficient fuel before extracting its write. -/
theorem aggregate_observed_assignment (fuel table context runtime target trace after)
    (env : AggregateEnvironment table context runtime trace)
    (run : Interaction.Executes (Stmt.eval fuel table context runtime
      (.internalCall [target] key [])) trace (.ok (.normal after))) :
    (aggregateReturnBase context runtime env).assignNamedValuesRef? [target] [.word env.value]=some after := by
  have actual := Inv48.MainFuel.replay (by omega : fuel≤fuel+61) table context _ _ _ _ run
  have folded := scripted_observed_run env.rows _ _ _ actual env.compatible
  rw [CurrentOracleInputs.callerRun table env.linked env.fn fuel context runtime [target]
    env.rows env.value env.response env.found env.params env.returns env.source env.size env.fit
    env.away env.ok env.answer env.decoded] at folded
  change (match (aggregateReturnBase context runtime env).assignNamedValuesRef? [target] [.word env.value] with
    | some updated => (pure (.normal updated) : SolI Result)
    | none => pure (.reverted _ .typeMismatch)).runWith env.rows=.ok (.normal after) at folded
  cases assigned : (aggregateReturnBase context runtime env).assignNamedValuesRef? [target] [.word env.value] with
  | none => rw [assigned] at folded; cases folded
  | some changed =>
    rw [assigned] at folded
    change (Except.ok (Result.normal changed) : Except ResponderFailure Result)=Except.ok (Result.normal after) at folded
    cases Result.normal.inj (Except.ok.inj folded)
    rfl

def repAggregateHoist : Stmt := .block [
  .varDecl .uint256 "_ret_aggregateExposureAttoEth_0" none,
  .captureReturn ["_ret_aggregateExposureAttoEth_0"]
    (.internalCall ["_ret_aggregateExposureAttoEth_0"] key []),
  .assign (.var "_sol_hoist_0") (.var "_ret_aggregateExposureAttoEth_0")]

/-- One observed block supplies both the actual aggregate caller and its copy;
external obligations can therefore refer to that caller rather than a fixture. -/
structure AggregateHoistCut (n : Nat) (table : FunctionTable) (context : Context)
    (runtime : Runtime) (trace : Interaction.Transcript) (after : Runtime) where
  returned : Runtime
  copied : Runtime
  callTrace : Interaction.Transcript
  copyTrace : Interaction.Transcript
  split : trace=callTrace ++ copyTrace
  call : Interaction.Executes (Stmt.eval (n+18) table context
    (runtime.pushScope.declareLocal "_ret_aggregateExposureAttoEth_0" (.word 0))
    (.internalCall ["_ret_aggregateExposureAttoEth_0"] key [])) callTrace (.ok (.normal returned))
  copy : Interaction.Executes (Stmt.eval (n+19) table context returned
    (.assign (.var "_sol_hoist_0") (.var "_ret_aggregateExposureAttoEth_0")))
    copyTrace (.ok (.normal copied))
  exit : after=copied.popScope

/-- Extract the exact captured call and copy from the successful aggregate block. -/
theorem aggregate_hoist_cut (n table context runtime trace after)
    (run : Interaction.Executes (Stmt.eval (n+20) table context runtime repAggregateHoist)
      trace (.ok (.normal after))) : Nonempty (AggregateHoistCut n table context runtime trace after) := by
  obtain ⟨inner,exit,ordered⟩ := block_ordered _ _ _ _ _ _ _ run
  obtain ⟨declared,_,_,split0,decl,tail0⟩ := ordered_head _ _ _ _ _ _ _ _ ordered
  rw [Stmt.eval] at decl
  cases decl
  obtain ⟨returned,callTrace,_,split1,captured,tail1⟩ := ordered_head _ _ _ _ _ _ _ _ tail0
  obtain ⟨copied,copyTrace,_,split2,copy,done⟩ := ordered_head _ _ _ _ _ _ _ _ tail1
  cases done
  simp only [Ty.defaultValue] at captured
  exact ⟨⟨returned,inner,callTrace,copyTrace,by simpa using split0.trans (split1.trans (congrArg (callTrace ++ ·) split2)),
    captured_call_normal _ _ _ _ _ _ _ _ _ captured,copy,exit⟩⟩

/-- A concrete aggregate block frame with all responder and decode obligations
at its actual caller. The shared epilogue proves copy and scope restoration. -/
theorem rep_aggregate_hoist_frame (n table context runtime trace after id rep)
    (cut : AggregateHoistCut n table context runtime trace after)
    (env : AggregateEnvironment table context
      (runtime.pushScope.declareLocal "_ret_aggregateExposureAttoEth_0" (.word 0)) cut.callTrace)
    (hoist : runtime.lookupLocal? "_sol_hoist_0"=some (.word 0))
    (initial : RepCell runtime id rep) : RepCell after id rep := by
  have assigned := aggregate_observed_assignment _ _ _ _ _ _ _ env cut.call
  let caller := runtime.pushScope.declareLocal "_ret_aggregateExposureAttoEth_0" (.word 0)
  let base := aggregateReturnBase context caller env
  have destination : base.lookupLocal? "_ret_aggregateExposureAttoEth_0"=some (.word 0) :=
    by change caller.lookupLocal? "_ret_aggregateExposureAttoEth_0"=_; exact lookup_declare_self _ _ _
  have callerCell : RepCell caller id rep := by
    obtain ⟨binding,cell,frontier⟩ := initial
    exact ⟨by simpa [caller,lookup_declare_other,lookup_push_scope] using binding,cell,frontier⟩
  have baseCell := aggregate_base_frame _ _ _ _ env id rep callerCell
  simp only [Runtime.assignNamedValuesRef?,Runtime.assignLocalRefAware?] at assigned
  change (match base.assignLocal? "_ret_aggregateExposureAttoEth_0" (.word env.value) with
    | some updated => some updated | none => none)=some cut.returned at assigned
  cases write : base.assignLocal? "_ret_aggregateExposureAttoEth_0" (.word env.value) with
  | none => rw [write] at assigned; cases assigned
  | some changed =>
    have same : changed=cut.returned := by simpa [write] using assigned
    subst changed
    have framed := rep_scalar_hoist_exit (n+18) table context base "_ret_aggregateExposureAttoEth_0" 0
      env.value cut.returned cut.copyTrace cut.copied id rep (by decide) (by decide) destination
      (by change caller.lookupLocal? "_sol_hoist_0"=_; simpa [caller,lookup_declare_other,lookup_push_scope] using hoist)
      (by change topLookup caller "quote"=none; dsimp only [caller]; rw [top_declare_other _ _ _ _ (by decide)]; rfl)
      write cut.copy baseCell
    rwa [cut.exit]
end AggregateHoists

/-- A width comparison reads its quote field without changing the runtime,
even when successful cleanup is established only by this execution. -/
theorem quote_width_runtime (context runtime index trace value after)
    (run : Interaction.Executes (Expr.eval context runtime
      (.binary .le (.castOp .uintCleanup 256 (.index (.var "quote") (.word index)))
        (.castOp .uintCleanup 256 (.word (2^128-1))))).caught
      trace (.ok (.ok (value,after)))) : after=runtime := by
  have raw := caught_success _ _ _ run
  have bound := Inv32Guards.cleanupWord context.checked (2^128-1) (by decide)
  have right : Expr.evalFuel 6 context runtime (.castOp .uintCleanup 256 (.word (2^128-1))) =
      pure (.word (2^128-1),runtime) := by
    rw [Expr.evalFuel,Expr.evalFuel]
    change (do
      let result ← SolI.ofExcept (uintCleanup? context.checked 256 (.word (2^128-1)))
      pure (result,runtime)) = _
    rw [bound]
    rfl
  change Interaction.Executes (Expr.evalFuel 7 context runtime
    (.binary .le (.castOp .uintCleanup 256 (.index (.var "quote") (.word index)))
      (.castOp .uintCleanup 256 (.word (2^128-1))))) trace (.ok (value,after)) at raw
  rw [Expr.evalFuel,right] at raw <;> try (intro impossible; cases impossible)
  change Interaction.Executes (do
    let (left,evaluated) ← Expr.evalFuel 6 context runtime
      (.castOp .uintCleanup 256 (.index (.var "quote") (.word index)))
    let result ← SolI.ofExcept (BinaryOp.apply context.checked .le left (.word (2^128-1)))
    pure (result,evaluated)) trace (.ok (value,after)) at raw
  obtain ⟨⟨left,evaluated⟩,_,_,_,operand,tail⟩ := normal_bind _ _ _ _ raw
  rw [Expr.evalFuel] at operand
  obtain ⟨⟨input,readRuntime⟩,_,_,_,read,cleanup⟩ := normal_bind _ _ _ _ operand
  have stable := index_variable_runtime _ _ _ _ _ _ _ _ read
  subst readRuntime
  dsimp only at cleanup
  cases cleaned : uintCleanup? context.checked 256 input with
  | error err => rw [cleaned] at cleanup; cases cleanup
  | ok word =>
    rw [cleaned] at cleanup
    have equal : evaluated=runtime := by cases cleanup; rfl
    subst evaluated
    dsimp only at tail
    cases compared : BinaryOp.apply context.checked .le left (.word (2^128-1)) with
    | error err => rw [compared] at tail; cases tail
    | ok result => rw [compared] at tail; cases tail; rfl

/-- The actual collateral width guard preserves REP with no extra expression
or numeric-fit premise; its successful read itself establishes runtime stability. -/
theorem rep_collateral_guard_frame (n table context runtime trace after id rep)
    (run : Interaction.Executes (Stmt.eval (n+1) table context runtime
      (.requireStmt
        (.binary .le (.castOp .uintCleanup 256 (.index (.var "quote") (.word 0)))
          (.castOp .uintCleanup 256 (.word (2^128-1))))
        (some "WETH report exceeds uint128"))) trace (.ok (.normal after)))
    (initial : RepCell runtime id rep) : RepCell after id rep := by
  obtain ⟨value,evaluated,word,read,_,_,equal⟩ := require_read _ _ _ _ _ _ _ _ run
  have stable := quote_width_runtime _ _ _ _ _ _ read
  rwa [equal,stable]

/-- A cleaned scalar field assignment needs no independent scalar-read
premise. Its successful RHS execution supplies the word and runtime identity. -/
theorem rep_clean_other_assignment_frame (n table context runtime source index trace after id rep)
    (other : index=0 ∨ index=2 ∨ index=3)
    (run : Interaction.Executes (Stmt.eval (n+1) table context runtime
      (.assign (.index (.var "quote") (.word index))
        (.castOp .uintCleanup 256 (.var source)))) trace (.ok (.normal after)))
    (initial : RepCell runtime id rep) : RepCell after id rep := by
  obtain ⟨binding,⟨a,c,d,cell⟩,frontier⟩ := initial
  have resolution := quote_other_resolver context runtime id index binding other
  simp only [Stmt.eval] at run
  split at run
  all_goals
    rename_i preserve
    have ordinary : Expr.evalMemoryRefPreserving context runtime
        (.castOp .uintCleanup 256 (.var source)) =
        Expr.eval context runtime (.castOp .uintCleanup 256 (.var source)) := by
      unfold Expr.evalMemoryRefPreserving Expr.memoryRefOrValue
      simp only [Expr.orderFuel,Expr.memoryRefOrValueFuel]
      simp only [Bind.bind,Interaction.bind_assoc]
      change Interaction.bind (Expr.evalFuel 3 context runtime
        (.castOp .uintCleanup 256 (.var source))) pure = _
      simp only [Pure.pure,Interaction.bind_pure]
      rfl
    try rw [ordinary] at run
    obtain ⟨result,_,_,_,expression,tail⟩ := normal_bind _ _ _ _ run
    cases result with
    | error err => cases tail
    | ok pair =>
      obtain ⟨value,evaluated⟩ := pair
      have stable := cleanup_variable_runtime _ _ _ _ _ _ expression
      obtain ⟨word,equal,_⟩ := cleanup_execution_word _ _ _ _ _ _ expression
      subst evaluated
      subst value
      dsimp only at tail
      rw [resolution] at tail
      obtain ⟨result,_,_,_,resolved,tail⟩ := normal_bind _ _ _ _ tail
      cases resolved
      dsimp only at tail
      cases write : (ResolvedLValue.valueIndex (.memoryCell id) index).write context runtime (.word word) with
      | error err => rw [write] at tail; cases tail
      | ok updated =>
        rw [write] at tail
        cases tail
        exact quote_other_write_frame _ _ _ _ _ _ _ _ _ _ binding cell frontier other write

/-- Cleanup of a local is runtime-stable at the larger operand fuel used by
a surrounding comparison, as well as at its standalone expression fuel. -/
theorem cleanup_local_fuel_runtime (n context runtime name trace value after)
    (run : Interaction.Executes (Expr.evalFuel (n+2) context runtime
      (.castOp .uintCleanup 256 (.var name))) trace (.ok (value,after))) : after=runtime := by
  rw [Expr.evalFuel] at run
  obtain ⟨⟨input,evaluated⟩,_,_,_,read,tail⟩ := normal_bind _ _ _ _ run
  have stable := variable_execution_runtime _ _ _ _ _ _ _ read
  subst evaluated
  dsimp only at tail
  cases cleaned : uintCleanup? context.checked 256 input with
  | error err => rw [cleaned] at tail; cases tail
  | ok result => rw [cleaned] at tail; cases tail; rfl

/-- The analogous field read retains the actual memory/reference branch and
works at the fuel used inside the halt comparison. -/
theorem cleanup_field_fuel_runtime (n context runtime name index trace value after)
    (run : Interaction.Executes (Expr.evalFuel (n+3) context runtime
      (.castOp .uintCleanup 256 (.index (.var name) (.word index))))
      trace (.ok (value,after))) : after=runtime := by
  rw [Expr.evalFuel] at run
  obtain ⟨⟨input,evaluated⟩,_,_,_,read,tail⟩ := normal_bind _ _ _ _ run
  have stable := index_variable_runtime _ _ _ _ _ _ _ _ read
  subst evaluated
  dsimp only at tail
  cases cleaned : uintCleanup? context.checked 256 input with
  | error err => rw [cleaned] at tail; cases tail
  | ok result => rw [cleaned] at tail; cases tail; rfl

/-- The halt comparison evaluates right-to-left, reading quote[2] before the
exposure local. Both reads are from this execution and neither changes runtime. -/
theorem quote_halt_runtime (context runtime trace value after)
    (run : Interaction.Executes (Expr.eval context runtime
      (.binary .gt (.castOp .uintCleanup 256 (.var "exposureEscalationHaltAttoEth"))
        (.castOp .uintCleanup 256 (.index (.var "quote") (.word 2))))).caught
      trace (.ok (.ok (value,after)))) : after=runtime := by
  have raw := caught_success _ _ _ run
  change Interaction.Executes (Expr.evalFuel 7 context runtime
    (.binary .gt (.castOp .uintCleanup 256 (.var "exposureEscalationHaltAttoEth"))
      (.castOp .uintCleanup 256 (.index (.var "quote") (.word 2)))))
      trace (.ok (value,after)) at raw
  rw [Expr.evalFuel] at raw <;> try (intro impossible; cases impossible)
  obtain ⟨⟨right,middle⟩,_,_,_,field,rest⟩ := normal_bind _ _ _ _ raw
  have fieldStable := cleanup_field_fuel_runtime _ _ _ _ _ _ _ _ field
  subst middle
  obtain ⟨⟨left,last⟩,_,_,_,localRead,tail⟩ := normal_bind _ _ _ _ rest
  have localStable := cleanup_local_fuel_runtime _ _ _ _ _ _ _ localRead
  subst last
  change Interaction.Executes (do
    let result ← SolI.ofExcept (BinaryOp.apply context.checked .gt left right)
    pure (result,runtime)) _ (.ok (value,after)) at tail
  cases compared : BinaryOp.apply context.checked .gt left right with
  | error err => rw [compared] at tail; cases tail
  | ok result => rw [compared] at tail; cases tail; rfl

/-- The complete lowered conditional halt write preserves REP without extra
condition/RHS observations or fit assumptions. All its reads come from run. -/
theorem rep_actual_halt_frame (n table context runtime trace after id rep)
    (run : Interaction.Executes (Stmt.eval (n+2) table context runtime
      (.ifElse
        (.binary .gt (.castOp .uintCleanup 256 (.var "exposureEscalationHaltAttoEth"))
          (.castOp .uintCleanup 256 (.index (.var "quote") (.word 2))))
        (.assign (.index (.var "quote") (.word 2))
          (.castOp .uintCleanup 256 (.var "exposureEscalationHaltAttoEth"))) .skip))
      trace (.ok (.normal after)))
    (initial : RepCell runtime id rep) : RepCell after id rep := by
  rw [Stmt.eval] at run
  obtain ⟨result,_,_,_,condition,tail⟩ := normal_bind _ _ _ _ run
  cases result with
  | error err => cases tail
  | ok pair =>
    obtain ⟨value,evaluated⟩ := pair
    have stable := quote_halt_runtime _ _ _ _ _ condition
    subst evaluated
    dsimp only at tail
    cases word : value.expectWord with
    | error err => rw [word] at tail; cases tail
    | ok test =>
      rw [word] at tail
      dsimp only at tail
      split at tail
      · exact rep_clean_other_assignment_frame _ _ _ _ _ _ _ _ _ _
          (Or.inr (Or.inl rfl)) tail initial
      · have step : Stmt.eval (n+1) table context runtime .skip=pure (.normal runtime) := by
          simp only [Stmt.eval]
        rw [step] at tail
        cases tail
        exact initial

/-- The extra generated uintCast is runtime-stable on its actual successful
read; a separate pre-declaration scalar observation is unnecessary. -/
theorem hoist_cleanup_runtime (context runtime trace value after)
    (run : Interaction.Executes (Expr.eval context runtime
      (.castOp .uintCleanup 256 (.castOp .uintCast 256 (.var "_sol_hoist_0")))).caught
      trace (.ok (.ok (value,after)))) : after=runtime := by
  have raw := caught_success _ _ _ run
  change Interaction.Executes (Expr.evalFuel 3 context runtime
    (.castOp .uintCleanup 256 (.castOp .uintCast 256 (.var "_sol_hoist_0"))))
    trace (.ok (value,after)) at raw
  rw [Expr.evalFuel] at raw
  obtain ⟨⟨input,evaluated⟩,_,_,_,castRun,tail⟩ := normal_bind _ _ _ _ raw
  rw [Expr.evalFuel] at castRun
  obtain ⟨⟨beforeCast,readRuntime⟩,_,_,_,read,castTail⟩ := normal_bind _ _ _ _ castRun
  have stable := variable_execution_runtime _ _ _ _ _ _ _ read
  subst readRuntime
  dsimp only at castTail
  cases converted : uintCast? 256 beforeCast with
  | error err => rw [converted] at castTail; cases castTail
  | ok castValue =>
    rw [converted] at castTail
    have equal : evaluated=runtime := by cases castTail; rfl
    subst evaluated
    dsimp only at tail
    cases cleaned : uintCleanup? context.checked 256 input with
    | error err => rw [cleaned] at tail; cases tail
    | ok result => rw [cleaned] at tail; cases tail; rfl

/-- The actual floor field write includes its generated uintCast. -/
theorem rep_floor_write_frame (n table context runtime index trace after id rep)
    (other : index=0 ∨ index=2 ∨ index=3)
    (run : Interaction.Executes (Stmt.eval (n+1) table context runtime
      (.assign (.index (.var "quote") (.word index))
        (.castOp .uintCleanup 256 (.castOp .uintCast 256 (.var "_sol_hoist_0"))))) trace (.ok (.normal after)))
    (initial : RepCell runtime id rep) : RepCell after id rep := by
  obtain ⟨binding,⟨a,c,d,cell⟩,frontier⟩ := initial
  have resolution := quote_other_resolver context runtime id index binding other
  simp only [Stmt.eval] at run
  split at run
  all_goals
    rename_i preserve
    have ordinary : Expr.evalMemoryRefPreserving context runtime
        (.castOp .uintCleanup 256 (.castOp .uintCast 256 (.var "_sol_hoist_0"))) =
        Expr.eval context runtime (.castOp .uintCleanup 256 (.castOp .uintCast 256 (.var "_sol_hoist_0"))) := by
      unfold Expr.evalMemoryRefPreserving Expr.memoryRefOrValue
      simp only [Expr.orderFuel,Expr.memoryRefOrValueFuel]
      simp only [Bind.bind,Interaction.bind_assoc]
      change Interaction.bind (Expr.evalFuel 4 context runtime
        (.castOp .uintCleanup 256 (.castOp .uintCast 256 (.var "_sol_hoist_0")))) pure = _
      simp only [Pure.pure,Interaction.bind_pure]
      rfl
    try rw [ordinary] at run
    obtain ⟨result,_,_,_,expression,tail⟩ := normal_bind _ _ _ _ run
    cases result with
    | error err => cases tail
    | ok pair =>
      obtain ⟨value,evaluated⟩ := pair
      have stable := hoist_cleanup_runtime _ _ _ _ _ expression
      obtain ⟨word,equal,_⟩ := cleanup_execution_word _ _ _ _ _ _ expression
      subst evaluated
      subst value
      dsimp only at tail
      rw [resolution] at tail
      obtain ⟨result,_,_,_,resolved,tail⟩ := normal_bind _ _ _ _ tail
      cases resolved
      dsimp only at tail
      cases write : (ResolvedLValue.valueIndex (.memoryCell id) index).write context runtime (.word word) with
      | error err => rw [write] at tail; cases tail
      | ok updated =>
        rw [write] at tail
        cases tail
        exact quote_other_write_frame _ _ _ _ _ _ _ _ _ _ binding cell frontier other write

/-- The exact exposure declaration, including uintCast, preserves REP with no
extra scalar read, purity or fit premise. -/
theorem rep_hoist_declaration_frame (n table context runtime trace after id rep)
    (run : Interaction.Executes (Stmt.eval (n+1) table context runtime
      (.varDecl .uint256 "exposureEscalationHaltAttoEth"
        (some (.castOp .uintCleanup 256 (.castOp .uintCast 256 (.var "_sol_hoist_0"))))))
      trace (.ok (.normal after)))
    (initial : RepCell runtime id rep) : RepCell after id rep := by
  rw [Stmt.eval] at run
  obtain ⟨result,_,_,_,expression,tail⟩ := normal_bind _ _ _ _ run
  cases result with
  | error err => cases tail
  | ok pair =>
    obtain ⟨value,evaluated⟩ := pair
    have stable := hoist_cleanup_runtime _ _ _ _ _ expression
    obtain ⟨word,equal,_⟩ := cleanup_execution_word _ _ _ _ _ _ expression
    subst evaluated
    subst value
    simp only [Ty.coerceValue?] at tail
    cases tail
    obtain ⟨binding,cell,frontier⟩ := initial
    exact ⟨(lookup_declare_other _ _ _ _ (by decide)).trans binding,cell,frontier⟩

/-- The final three statements before the REP check, including the generated
cast in the exposure declaration and the collateral guard's exact reason. -/
def repCheckTail : List Stmt := [
  .varDecl .uint256 "exposureEscalationHaltAttoEth"
    (some (.castOp .uintCleanup 256 (.castOp .uintCast 256 (.var "_sol_hoist_0")))),
  .ifElse
    (.binary .gt (.castOp .uintCleanup 256 (.var "exposureEscalationHaltAttoEth"))
      (.castOp .uintCleanup 256 (.index (.var "quote") (.word 2))))
    (.assign (.index (.var "quote") (.word 2))
      (.castOp .uintCleanup 256 (.var "exposureEscalationHaltAttoEth"))) .skip,
  .requireStmt
    (.binary .le (.castOp .uintCleanup 256 (.index (.var "quote") (.word 0)))
      (.castOp .uintCleanup 256 (.word (2^128-1)))) (some "WETH report exceeds uint128")]

/-- Construct three actual Ordered-indexed certificates. The declaration,
branch and guard executions supply their own reads, with no scalar, branch-frame
or guard-readback premise. This execution selects every middle runtime. -/
theorem rep_check_tail_frames (n table context runtime trace after id rep)
    (ordered : Ordered (n+20) table context runtime repCheckTail trace after) :
    RepFrames (n+20) table context id rep ordered := by
  cases ordered with
  | cons declaration rest =>
    cases rest with
    | cons halt rest =>
      cases rest with
      | cons guard rest =>
        cases rest with
        | nil =>
          exact .cons declaration _
            (fun initial => rep_hoist_declaration_frame (n+19) _ _ _ _ _ _ _ declaration initial)
            (.cons halt _
              (fun initial => rep_actual_halt_frame (n+18) _ _ _ _ _ _ _ halt initial)
              (.cons guard _
                (fun initial => rep_collateral_guard_frame (n+19) _ _ _ _ _ _ _ guard initial)
                (.nil _)))

/-- The first eight actual statements after REP writeback. -/
def repCheckPrefix : List Stmt := [
  .varDecl .uint256 "_sol_hoist_0" none,
  repFloorHoist,
  .assign (.index (.var "quote") (.word 2))
    (.castOp .uintCleanup 256 (.castOp .uintCast 256 (.var "_sol_hoist_0"))),
  .varDecl .uint256 "_sol_hoist_0" none,
  repAggregateHoist,
  .varDecl .uint256 "#view43031" (some (.castOp .uintCleanup 256 (.var "_sol_hoist_0"))),
  .varDecl .uint256 "_sol_hoist_0" none,
  repCeilHoist]

/-- Authenticate the generated declarations, calls and copies at their actual
suffix positions, with no imported model-body identity assumption. -/
def repPrefixSites (body : Stmt) : Bool :=
  match atPath body [4] with
  | some (.block statements) => match statements.drop 5 with
    | .varDecl .uint256 "_sol_hoist_0" none ::
      .block [
  .varDecl .uint256 "_ic_arg_0"
    (some (.castOp .uintCleanup 256 (.index (.var "quote") (.word 0)))),
  .varDecl .uint256 "_ic_arg_1"
    (some (.castOp .uintCleanup 256 (.immutable "escalationHaltMultiplierBps"))),
  .varDecl .uint256 "_ic_arg_2" (some (.ternary (.word 1) (.word 10000) (.word 10000))),
  .varDecl .uint256 "_ret___library_Math_mulDiv_0" none,
  .captureReturn ["_ret___library_Math_mulDiv_0"]
    (.internalCall ["_ret___library_Math_mulDiv_0"] "__internal___library_Math_mulDiv(uint256,uint256,uint256)#[SolidCore.Solidity.Ty.uint 256, SolidCore.Solidity.Ty.uint 256, SolidCore.Solidity.Ty.uint 256]"
      [.var "_ic_arg_0",.var "_ic_arg_1",.var "_ic_arg_2"]),
  .assign (.var "_sol_hoist_0") (.var "_ret___library_Math_mulDiv_0")] ::
      .assign (.index (.var "quote") (.word 2))
        (.castOp .uintCleanup 256 (.castOp .uintCast 256 (.var "_sol_hoist_0"))) ::
      .varDecl .uint256 "_sol_hoist_0" none ::
      .block [
  .varDecl .uint256 "_ret_aggregateExposureAttoEth_0" none,
  .captureReturn ["_ret_aggregateExposureAttoEth_0"]
    (.internalCall ["_ret_aggregateExposureAttoEth_0"] "__internal_aggregateExposureAttoEth()#[]" []),
  .assign (.var "_sol_hoist_0") (.var "_ret_aggregateExposureAttoEth_0")] ::
      .varDecl .uint256 "#view43031" (some (.castOp .uintCleanup 256 (.var "_sol_hoist_0"))) ::
      .varDecl .uint256 "_sol_hoist_0" none ::
      .block [
  .varDecl .uint256 "_ic_arg_0" (some (.castOp .uintCleanup 256 (.var "#view43031"))),
  .varDecl .uint256 "_ic_arg_1" (some (.ternary (.word 1) (.word 100) (.word 100))),
  .varDecl .uint256 "_ret___library_Math_ceilDiv_0" none,
  .captureReturn ["_ret___library_Math_ceilDiv_0"]
    (.internalCall ["_ret___library_Math_ceilDiv_0"] "__internal___library_Math_ceilDiv(uint256,uint256)#[SolidCore.Solidity.Ty.uint 256, SolidCore.Solidity.Ty.uint 256]"
      [.var "_ic_arg_0",.var "_ic_arg_1"]),
  .assign (.var "_sol_hoist_0") (.var "_ret___library_Math_ceilDiv_0")] :: _ => true
    | _ => false
  | _ => false

/-- Recover exactly the first-eight list from the same observation source. -/
theorem rep_prefix_source (body first second suffix)
    (shape : atPath body [4]=some (.block ([first,second] ++
      .varDecl .uint256 "_sol_hoist_0" none :: .block (pinnedPipeline pinnedMathKey) ::
      repWriteback :: suffix)))
    (sites : repPrefixSites body=true) : (suffix.take 11).take 8=repCheckPrefix := by
  unfold repPrefixSites at sites
  rw [shape] at sites
  simp only [List.cons_append,List.nil_append,List.drop_succ_cons,List.drop_zero] at sites
  split at sites
  · rfl
  · contradiction

/-- The actual uninitialized declaration establishes the scalar hoist type. -/
theorem rep_hoist_zero (n table context runtime trace after)
    (run : Interaction.Executes (Stmt.eval (n+1) table context runtime
      (.varDecl .uint256 "_sol_hoist_0" none)) trace (.ok (.normal after))) :
    after.lookupLocal? "_sol_hoist_0"=some (.word 0) := by
  rw [Stmt.eval] at run
  cases run
  simpa only [Ty.defaultValue] using lookup_declare_self runtime "_sol_hoist_0" Ty.uint256.defaultValue

/-- Construct all eleven observed frames. The only remaining call conditions
are explicit external aggregate obligations at its extracted actual caller. -/
theorem rep_check_all_frames (n table context runtime trace after id rep)
    (floorLinks : Inv32Rejection.Links table)
    (ceilLinked : Inv32Library.LinkAt table Inv48.CurrentCeilDiv.ceilKey
      [.word "a",.word "b"] [.word "_ret0"] Inv48.CurrentCeilDiv.ceilShape.value)
    (uintLinked : Inv32Library.LinkAt table Inv32Bodies.ToUint.key
      [.flag "b"] [.word "u"] Inv32Bodies.ToUint.body)
    (ordered : Ordered (n+20) table context runtime (repCheckPrefix ++ repCheckTail) trace after) :
    ∃ caller callTrace returned,
      Interaction.Executes (Stmt.eval (n+18) table context caller
        (.internalCall ["_ret_aggregateExposureAttoEth_0"] Inv48.CurrentAggregateBody.key []))
        callTrace (.ok (.normal returned)) ∧
      (AggregateEnvironment table context caller callTrace → RepFrames (n+20) table context id rep ordered) := by
  cases ordered with
  | cons d0 rest0 =>
    cases rest0 with
    | cons d1 rest1 =>
      cases rest1 with
      | cons d2 rest2 =>
        cases rest2 with
        | cons d3 rest3 =>
          cases rest3 with
          | cons d4 rest4 =>
            cases rest4 with
            | cons d5 rest5 =>
              cases rest5 with
              | cons d6 rest6 =>
                cases rest6 with
                | cons d7 rest7 =>
                  obtain ⟨cut⟩ := aggregate_hoist_cut _ _ _ _ _ _ d4
                  refine ⟨_,cut.callTrace,cut.returned,cut.call,?_⟩
                  intro env
                  exact .cons d0 _ (fun initial => rep_declaration_frame (n+19) _ _ _ _ _ _ _ _ (by decide) d0 initial) (.cons d1 _ (fun initial => rep_floor_hoist_frame _ _ _ _ _ _ _ _ floorLinks (rep_hoist_zero _ _ _ _ _ _ d0) d1 initial) (.cons d2 _ (fun initial => rep_floor_write_frame (n+19) _ _ _ _ _ _ _ _ (Or.inr (Or.inl rfl)) d2 initial) (.cons d3 _ (fun initial => rep_declaration_frame (n+19) _ _ _ _ _ _ _ _ (by decide) d3 initial) (.cons d4 _ (fun initial => rep_aggregate_hoist_frame _ _ _ _ _ _ _ _ cut env (rep_hoist_zero _ _ _ _ _ _ d3) initial) (.cons d5 _ (fun initial => rep_copy_declaration_frame (n+19) _ _ _ _ _ _ _ _ _ (by decide) d5 initial) (.cons d6 _ (fun initial => rep_declaration_frame (n+19) _ _ _ _ _ _ _ _ (by decide) d6 initial) (.cons d7 _ (fun initial => rep_ceil_hoist_frame _ _ _ _ _ _ _ _ ceilLinked uintLinked (rep_hoist_zero _ _ _ _ _ _ d6) d7 initial) (rep_check_tail_frames _ _ _ _ _ _ _ _ rest7))))))))

/-- Authenticate the concrete tail in the current lowered quote, rather than
identifying it with an independently executed fixture. -/
def repTailSites (body : Stmt) : Bool :=
  match atPath body [4] with
  | some (.block statements) => match statements.drop 13 with
    | .varDecl .uint256 "exposureEscalationHaltAttoEth"
        (some (.castOp .uintCleanup 256 (.castOp .uintCast 256 (.var "_sol_hoist_0")))) ::
      .ifElse
        (.binary .gt (.castOp .uintCleanup 256 (.var "exposureEscalationHaltAttoEth"))
          (.castOp .uintCleanup 256 (.index (.var "quote") (.word 2))))
        (.assign (.index (.var "quote") (.word 2))
          (.castOp .uintCleanup 256 (.var "exposureEscalationHaltAttoEth"))) .skip ::
      .requireStmt
        (.binary .le (.castOp .uintCleanup 256 (.index (.var "quote") (.word 0)))
          (.castOp .uintCleanup 256 (.word 340282366920938463463374607431768211455)))
        (some "WETH report exceeds uint128") :: _ => true
    | _ => false
  | _ => false

theorem rep_tail_source (body first second suffix)
    (shape : atPath body [4]=some (.block ([first,second] ++
      .varDecl .uint256 "_sol_hoist_0" none :: .block (pinnedPipeline pinnedMathKey) ::
      repWriteback :: suffix)))
    (sites : repTailSites body=true) : (suffix.take 11).drop 8=repCheckTail := by
  unfold repTailSites at sites
  rw [shape] at sites
  change (match suffix.drop 8 with
    | .varDecl .uint256 "exposureEscalationHaltAttoEth"
        (some (.castOp .uintCleanup 256 (.castOp .uintCast 256 (.var "_sol_hoist_0")))) ::
      .ifElse
        (.binary .gt (.castOp .uintCleanup 256 (.var "exposureEscalationHaltAttoEth"))
          (.castOp .uintCleanup 256 (.index (.var "quote") (.word 2))))
        (.assign (.index (.var "quote") (.word 2))
          (.castOp .uintCleanup 256 (.var "exposureEscalationHaltAttoEth"))) .skip ::
      .requireStmt
        (.binary .le (.castOp .uintCleanup 256 (.index (.var "quote") (.word 0)))
          (.castOp .uintCleanup 256 (.word 340282366920938463463374607431768211455)))
        (some "WETH report exceeds uint128") :: _ => true
    | _ => false)=true at sites
  split at sites
  · rename_i rest found
    rw [List.drop_take,found]
    rfl
  · contradiction

/-- A consumable write-to-check bridge: final binding, cell and comparison-read
hypotheses are discharged. Remaining suffix frame contracts are explicit and
must be proved for the floor/aggregate/ceilDiv/halt/collateral statements; no
assumption about oracle world identity is hidden in this composition. -/
theorem rep_write_to_check_bound (n table context before written checked guardAfter
    statements prelude guardTrace writeTrace target resolved id a b c d word)
    (binding : before.lookupLocal? "quote"=some (.memoryRef id))
    (cell : before.loadMemory? id=some (quoteTuple a b c d))
    (earlier : id<before.nextMemory)
    (fit : word<Inv32Division.R)
    (resolution : Interaction.Executes
      ((LValue.index (.var "quote") (.word 1)).resolveWithRuntime context before).caught
      writeTrace (.ok (.ok (target,resolved))))
    (write : target.write context resolved (.word word)=.ok written)
    (ordered : Ordered (n+20) table context written statements prelude checked)
    (frames : RepFrames (n+20) table context id word ordered)
    (guard : Interaction.Executes (Stmt.eval (n+20) table context checked
      (.requireStmt pinnedRepCond (some "REP report exceeds uint128")))
      guardTrace (.ok (.normal guardAfter))) : word≤2^128-1 := by
  rw [quote_rep_resolver _ _ _ binding] at resolution
  cases resolution
  have start := quote_rep_write_frame _ _ _ _ _ _ _ _ _ binding cell earlier write
  obtain ⟨checkedBinding,⟨e,g,h,checkedCell⟩,_⟩ :=
    ordered_rep_frame _ _ _ _ _ _ _ _ _ ordered frames start
  exact bound_read (n+19) table context checked pinnedRepCond
    (some "REP report exceeds uint128") guardTrace guardAfter word (2^128-1)
    (rep_guard_from_cell _ _ _ _ _ _ _ checkedBinding checkedCell fit) guard
/-- A named observation lets callers prove certificates at the selected actual
checkpoints, rather than at every possible runtime or independently chosen cut. -/
structure RepCheckObservation (n : Nat) (table : FunctionTable) (context : Context)
    (body : Stmt) (trace : Interaction.Transcript) where
  x : Nat
  y : Nat
  suffix : List Stmt
  source : ∃ first second : Stmt, atPath body [4] = some (.block ([first,second] ++
    .varDecl .uint256 "_sol_hoist_0" none :: .block (pinnedPipeline pinnedMathKey) ::
    repWriteback :: suffix))
  before : Runtime
  written : Runtime
  checked : Runtime
  guardAfter : Runtime
  resolved : Runtime
  target : ResolvedLValue
  leading : Interaction.Transcript
  writeTrace : Interaction.Transcript
  prelude : Interaction.Transcript
  guardTrace : Interaction.Transcript
  later : Interaction.Transcript
  split : trace=leading ++ (writeTrace ++ (prelude ++ (guardTrace ++ later)))
  hx : x<Inv32Division.R
  hy : y<Inv32Division.R
  fit : Inv03.ceilQuot (x*y) (10^18)<Inv32Division.R
  resolution : Interaction.Executes
    ((LValue.index (.var "quote") (.word 1)).resolveWithRuntime context before).caught
    writeTrace (.ok (.ok (target,resolved)))
  write : target.write context resolved (.word (Inv03.ceilQuot (x*y) (10^18)))=.ok written
  ordered : Ordered (n+20) table context written (suffix.take 11) prelude checked
  guard : Interaction.Executes (Stmt.eval (n+20) table context checked
    (.requireStmt pinnedRepCond (some "REP report exceeds uint128")))
    guardTrace (.ok (.normal guardAfter))

/-- Name the existing whole-quote observation once, so pre-write and frame
certificates refer to the same actual execution and transcript partition. -/
noncomputable def recoverRepCheck (n table context runtime body trace final)
    (sites : hoistedRepSites body=true) (guards : currentSites body=true)
    (links : MathLinked table) (rejectionLinks : Inv32Rejection.Links table)
    (run : Interaction.Executes (Stmt.eval (n+22) table context runtime body)
      trace (.ok (.normal final))) : RepCheckObservation n table context body trace :=
  Classical.choice (show Nonempty (RepCheckObservation n table context body trace) from by
    obtain ⟨x,y,suffix,before,written,checked,guardAfter,inner,resolved,target,
      leading,writeTrace,prelude,guardTrace,later,outside,split,hx,hy,fit,_,resolution,write,pre,guard,_,first,second,shape⟩ :=
      quote_observed_rep_check _ _ _ _ _ _ _ sites guards links rejectionLinks run
    exact ⟨⟨x,y,suffix,⟨first,second,shape⟩,before,written,checked,guardAfter,resolved,target,
      leading,writeTrace,prelude,guardTrace,later ++ outside,split,hx,hy,fit,
      resolution,write,pre,guard⟩⟩)

/-- Instantiate the tail certificate at this exact whole-quote observation.
The unresolved prefix is retained as its own actual Ordered execution; no
independently recovered runtime is substituted for the shared checkpoint. -/
theorem quote_observed_tail_frames (n table context body trace)
    (cut : RepCheckObservation n table context body trace)
    (sites : repTailSites body=true) (id rep : Nat) :
    ∃ before prelude tailTrace,
      cut.prelude=prelude ++ tailTrace ∧
      Ordered (n+20) table context cut.written ((cut.suffix.take 11).take 8) prelude before ∧
      ∃ tail : Ordered (n+20) table context before repCheckTail tailTrace cut.checked,
        RepFrames (n+20) table context id rep tail := by
  obtain ⟨first,second,shape⟩ := cut.source
  have source := rep_tail_source _ _ _ _ shape sites
  have joined : (cut.suffix.take 11).take 8 ++ repCheckTail=cut.suffix.take 11 := by
    rw [←source]
    exact List.take_append_drop _ _
  have whole := cut.ordered
  rw [←joined] at whole
  obtain ⟨before,prelude,tailTrace,split,prior,tail⟩ := ordered_split _ _ _ _ _ _ _ _ whole
  exact ⟨before,prelude,tailTrace,split,prior,tail,rep_check_tail_frames _ _ _ _ _ _ _ _ tail⟩

/-- Attach all eleven concrete frames to this exact recovered quote. The
aggregate environment still refers to its own actual checkpoint world. -/
theorem quote_observed_all_frames (n table context body trace)
    (cut : RepCheckObservation n table context body trace)
    (prefixSites : repPrefixSites body=true) (tailSites : repTailSites body=true)
    (floorLinks : Inv32Rejection.Links table)
    (ceilLinked : Inv32Library.LinkAt table Inv48.CurrentCeilDiv.ceilKey
      [.word "a",.word "b"] [.word "_ret0"] Inv48.CurrentCeilDiv.ceilShape.value)
    (uintLinked : Inv32Library.LinkAt table Inv32Bodies.ToUint.key
      [.flag "b"] [.word "u"] Inv32Bodies.ToUint.body) (id rep : Nat) :
    ∃ caller callTrace returned,
      Interaction.Executes (Stmt.eval (n+18) table context caller
        (.internalCall ["_ret_aggregateExposureAttoEth_0"] Inv48.CurrentAggregateBody.key []))
        callTrace (.ok (.normal returned)) ∧
      (AggregateEnvironment table context caller callTrace → RepFrames (n+20) table context id rep cut.ordered) := by
  obtain ⟨first,second,shape⟩ := cut.source
  have prefixSource := rep_prefix_source _ _ _ _ shape prefixSites
  have tail := rep_tail_source _ _ _ _ shape tailSites
  have joined : repCheckPrefix ++ repCheckTail=cut.suffix.take 11 := by
    rw [←prefixSource,←tail]
    exact List.take_append_drop _ _
  have ordered := cut.ordered
  rw [←joined] at ordered
  obtain ⟨caller,callTrace,returned,actual,frames⟩ :=
    rep_check_all_frames _ _ _ _ _ _ _ _ floorLinks ceilLinked uintLinked ordered
  refine ⟨caller,callTrace,returned,actual,?_⟩
  intro env
  simpa only [joined] using frames env

/-- The suffix frame obligation is discharged by actual generated blocks.
Pre-write localization and the checkpoint-local external environment remain
explicit; neither is replaced by a site test or a model-value assumption. -/
theorem quote_observed_concrete_bound (n table context body trace)
    (cut : RepCheckObservation n table context body trace)
    (prefixSites : repPrefixSites body=true) (tailSites : repTailSites body=true)
    (floorLinks : Inv32Rejection.Links table)
    (ceilLinked : Inv32Library.LinkAt table Inv48.CurrentCeilDiv.ceilKey
      [.word "a",.word "b"] [.word "_ret0"] Inv48.CurrentCeilDiv.ceilShape.value)
    (uintLinked : Inv32Library.LinkAt table Inv32Bodies.ToUint.key
      [.flag "b"] [.word "u"] Inv32Bodies.ToUint.body) (id a b c d : Nat)
    (binding : cut.before.lookupLocal? "quote"=some (.memoryRef id))
    (cell : cut.before.loadMemory? id=some (quoteTuple a b c d))
    (earlier : id<cut.before.nextMemory) :
    ∃ caller callTrace returned,
      Interaction.Executes (Stmt.eval (n+18) table context caller
        (.internalCall ["_ret_aggregateExposureAttoEth_0"] Inv48.CurrentAggregateBody.key []))
        callTrace (.ok (.normal returned)) ∧
      (AggregateEnvironment table context caller callTrace →
        Inv03.ceilQuot (cut.x*cut.y) (10^18)≤2^128-1) := by
  obtain ⟨caller,callTrace,returned,actual,frames⟩ :=
    quote_observed_all_frames _ _ _ _ _ cut prefixSites tailSites floorLinks ceilLinked uintLinked
      id (Inv03.ceilQuot (cut.x*cut.y) (10^18))
  refine ⟨caller,callTrace,returned,actual,?_⟩
  intro env
  exact rep_write_to_check_bound n table context cut.before cut.written cut.checked cut.guardAfter
    (cut.suffix.take 11) cut.prelude cut.guardTrace cut.writeTrace cut.target cut.resolved id a b c d
    (Inv03.ceilQuot (cut.x*cut.y) (10^18)) binding cell earlier cut.fit cut.resolution cut.write cut.ordered
    (frames env) cut.guard

/-- Consume the whole observed quote without a final REP readback hypothesis.
The remaining certificate starts before its actual write and supplies semantic
frames for its actual eleven-statement prelude. Site checks alone do not prove
those frames, and no oracle world identity is inferred here. -/
theorem quote_observed_rep_bound (n table context runtime body trace final)
    (sites : hoistedRepSites body=true) (guards : currentSites body=true)
    (links : MathLinked table) (rejectionLinks : Inv32Rejection.Links table)
    (run : Interaction.Executes (Stmt.eval (n+22) table context runtime body)
      trace (.ok (.normal final))) :
    let cut := recoverRepCheck n table context runtime body trace final sites guards links rejectionLinks run
    ∀ id a b c d : Nat,
      cut.before.lookupLocal? "quote"=some (.memoryRef id) →
      cut.before.loadMemory? id=some (quoteTuple a b c d) →
      id<cut.before.nextMemory →
      (RepFrames (n+20) table context id (Inv03.ceilQuot (cut.x*cut.y) (10^18)) cut.ordered) →
      Inv03.ceilQuot (cut.x*cut.y) (10^18)≤2^128-1 := by
  intro cut id a b c d binding cell earlier frames
  exact rep_write_to_check_bound n table context cut.before cut.written cut.checked cut.guardAfter
    (cut.suffix.take 11) cut.prelude cut.guardTrace cut.writeTrace cut.target cut.resolved id a b c d
    (Inv03.ceilQuot (cut.x*cut.y) (10^18)) binding cell earlier cut.fit cut.resolution cut.write cut.ordered frames cut.guard
end Inv48.MainExecution

#print axioms Inv48.MainExecution.quote_observed_suffix
#print axioms Inv48.MainExecution.suffix_rep_site
#print axioms Inv48.MainExecution.suffix_rep_checkpoint
#print axioms Inv48.MainExecution.ordered_adjacent
#print axioms Inv48.MainExecution.suffix_rep_predecessor
#print axioms Inv48.MainExecution.quote_observed_rep_check
#print axioms Inv48.MainExecution.quote_rep_write_frame
#print axioms Inv48.MainExecution.ordered_rep_frame
#print axioms Inv48.MainExecution.rep_write_to_check_bound
#print axioms Inv48.MainExecution.quote_other_write_frame
#print axioms Inv48.MainExecution.quote_observed_rep_bound
#print axioms Inv48.MainExecution.rep_declaration_frame
#print axioms Inv48.MainExecution.rep_copy_declaration_frame
#print axioms Inv48.MainExecution.quote_other_resolver
#print axioms Inv48.MainExecution.rep_other_assignment_frame
#print axioms Inv48.MainExecution.rep_scalar_return_frame
#print axioms Inv48.MainExecution.rep_floor_call_frame
#print axioms Inv48.MainExecution.rep_ceil_call_frame
#print axioms Inv48.MainExecution.quote_width_runtime
#print axioms Inv48.MainExecution.rep_collateral_guard_frame
#print axioms Inv48.MainExecution.rep_clean_other_assignment_frame
#print axioms Inv48.MainExecution.cleanup_local_fuel_runtime
#print axioms Inv48.MainExecution.cleanup_field_fuel_runtime
#print axioms Inv48.MainExecution.quote_halt_runtime
#print axioms Inv48.MainExecution.rep_actual_halt_frame
#print axioms Inv48.MainExecution.rep_hoist_declaration_frame
#print axioms Inv48.MainExecution.rep_check_tail_frames
#print axioms Inv48.MainExecution.hoist_cleanup_runtime
#print axioms Inv48.MainExecution.rep_tail_source
#print axioms Inv48.MainExecution.quote_observed_tail_frames

#eval match SolidCore.Solidity.TypeCheck.CheckedInput.contract
    SolidCore.Solidity.Target77_2.importedSourceUnit "SharedPoolPriceFeed" with
  | .error _ => "FAIL REP tail translation"
  | .ok model => match model.core.table.lookup? Inv48.MainExecution.quoteKey with
    | none => "FAIL REP tail quote lookup"
    | some fn => if Inv48.MainExecution.repTailSites fn.body then "CURRENT_REP_TAIL_PASS"
        else "FAIL REP tail source"

#print axioms Inv48.MainExecution.rep_word_assignment_frame
#print axioms Inv48.MainExecution.lookup_pop_missing
#print axioms Inv48.MainExecution.rep_pop_scope_frame
#print axioms Inv48.MainExecution.rep_scalar_hoist_exit
#print axioms Inv48.MainExecution.rep_ceil_hoist_frame

#print axioms Inv48.MainExecution.cleanup_immutable_runtime
#print axioms Inv48.MainExecution.cleanup_immutable_declaration
#print axioms Inv48.MainExecution.successful_floor_assignment
#print axioms Inv48.MainExecution.rep_floor_hoist_frame

#print axioms Inv48.MainExecution.scripted_observed_run
#print axioms Inv48.MainExecution.aggregate_base_frame
#print axioms Inv48.MainExecution.aggregate_observed_assignment
#print axioms Inv48.MainExecution.aggregate_hoist_cut
#print axioms Inv48.MainExecution.rep_aggregate_hoist_frame

#print axioms Inv48.MainExecution.rep_floor_write_frame
#print axioms Inv48.MainExecution.rep_prefix_source
#print axioms Inv48.MainExecution.rep_hoist_zero
#print axioms Inv48.MainExecution.rep_check_all_frames
#print axioms Inv48.MainExecution.quote_observed_all_frames
#print axioms Inv48.MainExecution.quote_observed_concrete_bound

#print axioms Inv48.MainExecution.rep_rounded_hoist_frame

#eval match SolidCore.Solidity.TypeCheck.CheckedInput.contract
    SolidCore.Solidity.Target77_2.importedSourceUnit "SharedPoolPriceFeed" with
  | .error _ => "FAIL REP prefix translation"
  | .ok model => match model.core.table.lookup? Inv48.MainExecution.quoteKey with
    | none => "FAIL REP prefix registration"
    | some fn => match model.core.table.lookup?
        "__internal_minimumToken1ReportAttoEthForPrice(uint256)#[SolidCore.Solidity.Ty.uint 256]" with
      | none => "FAIL minimum registration"
      | some minimum => if Inv48.MainExecution.repPrefixSites fn.body &&
          Inv48.MainExecution.minimumQuoteSites fn.body &&
          Inv48.MainExecution.minimumScalarSignature minimum then "CURRENT_REP_PREFIX_PASS"
        else "FAIL REP prefix sites"

#print axioms Inv48.MainExecution.minimum_hoist_call

#print axioms Inv48.MainExecution.minimum_quote_site
#print axioms Inv48.MainExecution.quote_observed_minimum_call

#print axioms Inv48.MainExecution.quote_observed_minimum_body

#print axioms Inv48.MainExecution.internal_entry_memory

#print axioms Inv48.MainExecution.minimum_entry_price

#print axioms Inv48.MainExecution.minimum_hoist_canonical_call

#print axioms Inv48.MainExecution.minimum_scalar_signature

#print axioms Inv48.MainExecution.ordered_before_return
#print axioms Inv48.MainExecution.block_returned
#print axioms Inv48.MainExecution.minimum_body_return_boundary

#print axioms Inv48.MainExecution.quote_observed_minimum_return

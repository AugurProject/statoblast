import Inv48ReadbackExecution
open SolidCore.Solidity.Source EvmCompiler.Simulation
namespace Inv48.MainExecution
set_option maxRecDepth 65536
set_option maxHeartbeats 2000000

/-- Updating a distinct local preserves the observed binding, including absence. -/
theorem frame_assign_other (frame : Frame) (name other value updated)
    (different : other ≠ name)
    (assigned : Frame.assign? frame name value = some updated) :
    Frame.lookup? updated other = Frame.lookup? frame other := by
  induction frame generalizing updated with
  | nil => simp [Frame.assign?] at assigned
  | cons pair rest ih =>
    obtain ⟨key,old⟩ := pair
    simp only [Frame.assign?] at assigned
    split at assigned
    · rename_i equal
      cases assigned
      simp [Frame.lookup?, equal, Ne.symm different]
    · cases found : Frame.assign? rest name value with
      | none => simp [found] at assigned
      | some changed =>
        simp only [found, Option.some.injEq] at assigned
        subst updated
        simp only [Frame.lookup?]
        split
        · rfl
        · exact ih _ found

theorem locals_assign_other (locals : LocalEnv) (name other value updated)
    (different : other ≠ name)
    (assigned : LocalEnv.assign? locals name value = some updated) :
    LocalEnv.lookup? updated other = LocalEnv.lookup? locals other := by
  induction locals generalizing updated with
  | nil => simp [LocalEnv.assign?] at assigned
  | cons frame rest ih =>
    simp only [LocalEnv.assign?] at assigned
    cases first : Frame.assign? frame name value with
    | some changed =>
      simp only [first, Option.some.injEq] at assigned
      subst updated
      simp only [LocalEnv.lookup?, frame_assign_other _ _ _ _ _ different first]
    | none =>
      simp only [first] at assigned
      cases later : LocalEnv.assign? rest name value with
      | none => simp [later] at assigned
      | some changed =>
        simp only [later, Option.some.injEq] at assigned
        subst updated
        simp only [LocalEnv.lookup?]
        split
        · rfl
        · exact ih _ later

theorem assign_word_other (runtime : Runtime) (name other old word after)
    (different : other ≠ name)
    (previous : runtime.lookupLocal? name = some (.word old))
    (assigned : runtime.assignLocal? name (.word word) = some after) :
    after.lookupLocal? other = runtime.lookupLocal? other := by
  simp only [Runtime.assignLocal?, previous, Value.coerceLike?] at assigned
  cases found : LocalEnv.assign? runtime.locals name (.word word) with
  | none => simp [found] at assigned
  | some changed =>
    simp only [found, Option.some.injEq] at assigned
    subst after
    exact locals_assign_other _ _ _ _ _ different found

theorem frame_assign_none (frame : Frame) (name value)
    (missing : Frame.lookup? frame name = none) : Frame.assign? frame name value = none := by
  induction frame with
  | nil => rfl
  | cons pair rest ih =>
    obtain ⟨key,old⟩ := pair
    simp only [Frame.lookup?] at missing
    split at missing
    · contradiction
    · rename_i different
      simp [Frame.assign?, different, ih missing]

def topLookup (runtime : Runtime) (name : String) : Option Value :=
  Frame.lookup? (runtime.locals.headD []) name

theorem top_declare_other (runtime : Runtime) (name other value)
    (different : other ≠ name) :
    topLookup (runtime.declareLocal name value) other = topLookup runtime other := by
  cases shape : runtime.locals <;>
    simp [topLookup, Runtime.declareLocal, LocalEnv.declare, shape, Frame.lookup?, Ne.symm different]

theorem assign_word_top_other (runtime : Runtime) (name other old word after)
    (different : other ≠ name)
    (previous : runtime.lookupLocal? name = some (.word old))
    (assigned : runtime.assignLocal? name (.word word) = some after) :
    topLookup after other = topLookup runtime other := by
  simp only [Runtime.assignLocal?, previous, Value.coerceLike?] at assigned
  cases shape : runtime.locals with
  | nil => simp [shape, LocalEnv.assign?] at assigned
  | cons frame rest =>
    simp only [shape, LocalEnv.assign?] at assigned
    cases first : Frame.assign? frame name (.word word) with
    | some changed =>
      simp only [first, Option.some.injEq] at assigned
      cases assigned
      simpa [topLookup,shape] using frame_assign_other _ _ _ _ _ different first
    | none =>
      simp only [first] at assigned
      cases later : LocalEnv.assign? rest name (.word word) with
      | none => simp [later] at assigned
      | some changed =>
        simp only [later, Option.some.injEq] at assigned
        cases assigned
        simp [topLookup,shape]

theorem lookup_push_scope (runtime : Runtime) (name) :
    runtime.pushScope.lookupLocal? name = runtime.lookupLocal? name := by
  rfl

/-- An empty inner frame cannot consume an assignment to an enclosing local. -/
theorem assign_pop_scope (runtime : Runtime) (frame rest name value updated)
    (shape : runtime.locals = frame :: rest)
    (missing : Frame.assign? frame name value = none)
    (assigned : LocalEnv.assign? runtime.locals name value = some updated) :
    LocalEnv.lookup? (updated.drop 1) name = some value := by
  simp only [shape, LocalEnv.assign?, missing] at assigned
  cases found : LocalEnv.assign? rest name value with
  | none => simp [found] at assigned
  | some changed =>
    simp only [found, Option.some.injEq] at assigned
    subst updated
    exact locals_assign_lookup _ _ _ _ found

theorem assign_word_pop_lookup (runtime : Runtime) (name old word after)
    (previous : runtime.lookupLocal? name = some (.word old))
    (missing : topLookup runtime name = none)
    (assigned : runtime.assignLocal? name (.word word) = some after) :
    after.popScope.lookupLocal? name = some (.word word) := by
  simp only [Runtime.assignLocal?, previous, Value.coerceLike?] at assigned
  cases found : LocalEnv.assign? runtime.locals name (.word word) with
  | none => simp [found] at assigned
  | some changed =>
    simp only [found, Option.some.injEq] at assigned
    subst after
    cases shape : runtime.locals with
    | nil => simp [shape, LocalEnv.assign?] at found
    | cons frame rest =>
      exact assign_pop_scope _ _ _ _ _ _ shape
        (frame_assign_none _ _ _ (by simpa [topLookup,shape] using missing)) found

/-- The actual enclosing declaration, rather than a type premise, establishes
that the following pipeline begins with a uint256 hoist initialized to zero. -/
theorem declared_pipeline_entry (n table context runtime prelude suffix trace final)
    (run : Interaction.Executes (Stmt.eval (n+4) table context runtime
      (.block (prelude ++ .varDecl .uint256 "_sol_hoist_0" none ::
        .block (pinnedPipeline pinnedMathKey) :: suffix))) trace (.ok (.normal final))) :
    ∃ (before declared after : Runtime) (first pipelineTrace later : Interaction.Transcript) (inner : Runtime),
      final = inner.popScope ∧
      declared = before.declareLocal "_sol_hoist_0" (.word 0) ∧
      declared.lookupLocal? "_sol_hoist_0" = some (.word 0) ∧
      trace = first ++ (pipelineTrace ++ later) ∧
      Interaction.Executes (Stmt.eval (n+3) table context declared
        (.block (pinnedPipeline pinnedMathKey))) pipelineTrace (.ok (.normal after)) ∧
      Ordered (n+3) table context after suffix later inner := by
  obtain ⟨inner,exit,ordered⟩ := block_ordered _ _ _ _ _ _ _ run
  obtain ⟨before,declared,first,declTrace,remaining,split,_,decl,tail⟩ :=
    ordered_checkpoint _ _ _ _ _ _ _ _ _ ordered
  rw [Stmt.eval] at decl
  cases decl
  obtain ⟨after,pipelineTrace,later,tailSplit,pipeline,rest⟩ := ordered_head _ _ _ _ _ _ _ _ tail
  refine ⟨before,_,after,first,pipelineTrace,later,inner,exit,rfl,lookup_declare_self _ _ _,?_,(by simpa only [Ty.defaultValue] using pipeline),rest⟩
  · simpa only [List.nil_append] using split.trans (congrArg (first ++ ·) tailSplit)

theorem variable_word_list_runtime (n context runtime name index trace values after)
    (run : Interaction.Executes (Expr.evalListFuel (n+1) context runtime
      [.var name,.word index]) trace (.ok (values,after))) : after = runtime := by
  rw [Expr.evalListFuel] at run
  obtain ⟨⟨value,evaluated⟩,_,_,_,head,tail⟩ := normal_bind _ _ _ _ run
  cases n with
  | zero => rw [Expr.evalFuel] at head; cases head
  | succ n =>
    have stable := variable_execution_runtime _ _ _ _ _ _ _ head
    subst evaluated
    dsimp only at tail
    rw [Expr.evalListFuel] at tail
    obtain ⟨⟨wordValue,wordRuntime⟩,_,_,_,word,tail⟩ := normal_bind _ _ _ _ tail
    cases n with
    | zero => rw [Expr.evalFuel] at word; cases word
    | succ n =>
      rw [Expr.evalFuel] at word
      cases word
      cases tail
      rfl

theorem index_unaliased_runtime (n context runtime name index trace value after)
    (unaliased : runtime.lookupStorageBase? name = none)
    (run : Interaction.Executes (Expr.evalFuel (n+2) context runtime
      (.index (.var name) (.word index))) trace (.ok (value,after))) : after = runtime := by
  simp only [Expr.evalFuel, Expr.hasStorageRoot, Expr.hasStorageRefRoot, unaliased,
    Option.isSome_none, Bool.false_eq_true, ↓reduceIte] at run
  obtain ⟨⟨values,evaluated⟩,_,_,_,reads,tail⟩ := normal_bind _ _ _ _ run
  have stable := variable_word_list_runtime _ _ _ _ _ _ _ _ reads
  subst evaluated
  dsimp only at tail
  split at tail
  · repeat' obtain ⟨_,_,_,_,_,tail⟩ := normal_bind _ _ _ _ tail
    cases tail
    rfl
  · cases tail

theorem index_variable_runtime (n context runtime name index trace value after)
    (run : Interaction.Executes (Expr.evalFuel (n+2) context runtime
      (.index (.var name) (.word index))) trace (.ok (value,after))) : after = runtime := by
  cases storage : runtime.lookupStorageBase? name with
  | none => exact index_unaliased_runtime _ _ _ _ _ _ _ _ storage run
  | some base =>
    simp only [Expr.evalFuel, Expr.hasStorageRoot, Expr.hasStorageRefRoot, storage,
      Option.isSome_some, Bool.false_eq_true, ↓reduceIte] at run
    cases n with
    | zero =>
      simp only [Expr.resolveLValueFuel] at run
      obtain ⟨_,_,_,_,resolved,_⟩ := normal_bind _ _ _ _ run
      obtain ⟨_,_,_,_,bad,_⟩ := normal_bind _ _ _ _ resolved
      cases bad
    | succ n =>
      simp only [Expr.resolveLValueFuel, storage] at run
      cases base <;> simp only [Expr.evalFuel] at run
      all_goals
        dsimp only [Bind.bind, Pure.pure, Interaction.bind, Interaction.pure] at run
        obtain ⟨_,_,_,_,_,tail⟩ := normal_bind _ _ _ _ run
        cases tail
        rfl

theorem cleanup_index_runtime (context runtime name index trace value after)
    (run : Interaction.Executes (Expr.eval context runtime
      (.castOp .uintCleanup 256 (.index (.var name) (.word index)))).caught
      trace (.ok (.ok (value,after)))) : after = runtime := by
  have raw := caught_success _ _ _ run
  simp only [Expr.eval, Expr.orderFuel] at raw
  rw [Expr.evalFuel] at raw
  obtain ⟨⟨input,evaluated⟩,_,_,_,operand,tail⟩ := normal_bind _ _ _ _ raw
  have stable := index_variable_runtime _ _ _ _ _ _ _ _ operand
  subst evaluated
  dsimp only at tail
  cases cleaned : uintCleanup? context.checked 256 input with
  | error err => rw [cleaned] at tail; cases tail
  | ok result => rw [cleaned] at tail; cases tail; rfl

theorem cleanup_index_declaration (n table context runtime name source index trace after)
    (run : Interaction.Executes (Stmt.eval (n+1) table context runtime
      (.varDecl .uint256 name (some (.castOp .uintCleanup 256 (.index (.var source) (.word index))))))
      trace (.ok (.normal after))) :
    ∃ word, word < Inv32Division.R ∧ after = runtime.declareLocal name (.word word) := by
  rw [Stmt.eval] at run
  obtain ⟨result,_,_,_,expression,tail⟩ := normal_bind _ _ _ _ run
  cases result with
  | error err => cases tail
  | ok pair =>
    obtain ⟨value,evaluated⟩ := pair
    have stable := cleanup_index_runtime _ _ _ _ _ _ _ expression
    obtain ⟨word,equal,bound⟩ := cleanup_execution_word _ _ _ _ _ _ expression
    subst evaluated
    subst value
    simp only [Ty.coerceValue?] at tail
    cases tail
    exact ⟨word,bound,rfl⟩

theorem pipeline_hoist_word (n table context runtime trace final)
    (destination : runtime.lookupLocal? "_sol_hoist_0" = some (.word 0))
    (links : MathLinked table) (rejectionLinks : Inv32Rejection.Links table)
    (run : Interaction.Executes (Stmt.eval (n+3) table context runtime
      (.block (pinnedPipeline pinnedMathKey))) trace (.ok (.normal final))) :
    ∃ x y, x < Inv32Division.R ∧ y < Inv32Division.R ∧
      Inv03.ceilQuot (x*y) (10^18) < Inv32Division.R ∧
      final.lookupLocal? "_sol_hoist_0" = some (.word (Inv03.ceilQuot (x*y) (10^18))) := by
  obtain ⟨inner,scopeExit,ordered⟩ := block_ordered _ _ _ _ _ _ _ run
  obtain ⟨r0,_,_,_,decl0,tail0⟩ := ordered_head _ _ _ _ _ _ _ _ ordered
  obtain ⟨r1,_,_,_,decl1,tail1⟩ := ordered_head _ _ _ _ _ _ _ _ tail0
  obtain ⟨r2,_,_,_,decl2,tail2⟩ := ordered_head _ _ _ _ _ _ _ _ tail1
  obtain ⟨r3,_,_,_,decl3,tail3⟩ := ordered_head _ _ _ _ _ _ _ _ tail2
  obtain ⟨r4,_,_,_,decl4,tail4⟩ := ordered_head _ _ _ _ _ _ _ _ tail3
  obtain ⟨r5,tc,_,_,captured,copies⟩ := ordered_head _ _ _ _ _ _ _ _ tail4
  have actual := captured_call_normal _ _ _ _ _ _ _ _ _ captured
  obtain ⟨x,hx,Xeq⟩ := cleanup_index_declaration _ _ _ _ _ _ _ _ _ decl0
  have X : r0.lookupLocal? "_ic_arg_0" = some (.word x) := by
    rw [Xeq]; exact lookup_declare_self _ _ _
  obtain ⟨y,hy,Y⟩ := cleanup_variable_declaration _ _ _ _ _ _ _ _ decl1
  rw [precision_declaration] at decl2
  cases decl2
  rw [mode_declaration] at decl3
  cases decl3
  rw [Stmt.eval] at decl4
  cases decl4
  subst r1
  have reads0 : ((r0.declareLocal "_ic_arg_1" (.word y)).declareLocal "_ic_arg_2" (.word (10^18))
      |>.declareLocal "_ic_arg_3" (.word 1) |>.declareLocal
      "_ret___library_Math_mulDiv_overload_1_0" Ty.uint256.defaultValue).lookupLocal? "_ic_arg_0" =
      some (.word x) := by simpa [lookup_declare_other] using X
  obtain ⟨fit,empty,assigned⟩ := successful_ceiling_call _ _ _ _ _ _ _ _ links rejectionLinks
    hx hy reads0 (by simp [lookup_declare_other,lookup_declare_self])
    (by simp [lookup_declare_other,lookup_declare_self])
    (by simp [lookup_declare_other,lookup_declare_self]) actual
  simp only [pinnedTargets, Runtime.assignNamedValuesRef?, Runtime.assignLocalRefAware?] at assigned
  split at assigned
  · rename_i changed updated
    simp only [Option.some.injEq] at assigned
    subst r5
    have returned := assign_word_lookup _ _ 0 _ _
      (by simpa only [Ty.defaultValue] using lookup_declare_self _ _ _) updated
    have destination0 : r0.lookupLocal? "_sol_hoist_0" = some (.word 0) := by
      rw [Xeq]
      simpa [lookup_declare_other, lookup_push_scope] using destination
    have destination1 : (r0.declareLocal "_ic_arg_1" (.word y) |>.declareLocal "_ic_arg_2" (.word (10^18))
        |>.declareLocal "_ic_arg_3" (.word 1) |>.declareLocal
        "_ret___library_Math_mulDiv_overload_1_0" Ty.uint256.defaultValue).lookupLocal? "_sol_hoist_0" =
        some (.word 0) := by
      simpa [lookup_declare_other] using destination0
    have destination2 : changed.lookupLocal? "_sol_hoist_0" = some (.word 0) := by
      rw [assign_word_other _ _ _ 0 _ _ (by decide)
        (by simpa only [Ty.defaultValue] using lookup_declare_self _ _ _) updated]
      exact destination1
    have top0 : topLookup r0 "_sol_hoist_0" = none := by
      rw [Xeq,top_declare_other _ _ _ _ (by decide)]
      rfl
    have top1 : topLookup (r0.declareLocal "_ic_arg_1" (.word y) |>.declareLocal "_ic_arg_2" (.word (10^18))
        |>.declareLocal "_ic_arg_3" (.word 1) |>.declareLocal
        "_ret___library_Math_mulDiv_overload_1_0" Ty.uint256.defaultValue) "_sol_hoist_0" = none := by
      simpa [top_declare_other] using top0
    have top2 : topLookup changed "_sol_hoist_0" = none := by
      rw [assign_word_top_other _ _ _ 0 _ _ (by decide)
        (by simpa only [Ty.defaultValue] using lookup_declare_self _ _ _) updated]
      exact top1
    obtain ⟨copied,copyTrace,_,_,copy,done⟩ := ordered_head _ _ _ _ _ _ _ _ copies
    obtain ⟨_,copyAssigned,_⟩ := copy_word_readback _ _ _ _ _ _ _ _ _ _ destination2 returned copy
    have read := assign_word_pop_lookup _ _ _ _ _ destination2 top2 copyAssigned
    cases done
    rw [scopeExit]
    exact ⟨x,y,hx,hy,fit,read⟩
  · contradiction

theorem hoist_rhs (context runtime word)
    (fit : word < Inv32Division.R)
    (read : runtime.lookupLocal? "_sol_hoist_0" = some (.word word)) :
    Expr.eval context runtime (.castOp .uintCleanup 256
      (.castOp .uintCast 256 (.var "_sol_hoist_0"))) = pure (.word word,runtime) := by
  change Expr.evalFuel 4 context runtime (.castOp .uintCleanup 256
    (.castOp .uintCast 256 (.var "_sol_hoist_0"))) = _
  apply Inv32Guards.clean 3 _ _ _ _ fit
  rw [Expr.evalFuel,variable_word_eval _ _ _ _ _ read]
  have cast : uintCast? 256 (.word word) = .ok (.word word) := by
    have bound : word < 115792089237316195423570985008687907853269984665640564039457584007913129639936 := fit
    simp [uintCast?,Value.forceAbiLazy,Value.asStorageWord?,Bind.bind,Except.bind,
      SolidCore.Solidity.Shared.norm,SolidCore.Solidity.Shared.wordModulus,EvmYul.UInt256.size,
      Nat.mod_eq_of_lt bound]
  dsimp only [Bind.bind,Pure.pure,Interaction.bind,Interaction.pure]
  rw [cast]
  rfl

theorem cast_rhs_preserving (context runtime kind bits expr word)
    (rhs : Expr.eval context runtime (.castOp kind bits expr) = pure (.word word,runtime)) :
    Expr.evalMemoryRefPreserving context runtime (.castOp kind bits expr) = pure (.word word,runtime) := by
  unfold Expr.evalMemoryRefPreserving Expr.memoryRefOrValue
  simp only [Expr.orderFuel,Expr.memoryRefOrValueFuel]
  change Expr.evalFuel (expr.orderFuel+1+1) context runtime (.castOp kind bits expr) = _ at rhs
  rw [rhs]
  rfl

def repWriteback : Stmt := .assign (.index (.var "quote") (.word 1))
  (.castOp .uintCleanup 256 (.castOp .uintCast 256 (.var "_sol_hoist_0")))

/-- Successful execution writes the ceiling word through the actual resolved
quote[1] target. The resolver is part of this execution, not a separate fixture. -/
theorem rep_writeback_execution (n table context runtime word trace after)
    (fit : word < Inv32Division.R)
    (read : runtime.lookupLocal? "_sol_hoist_0" = some (.word word))
    (run : Interaction.Executes (Stmt.eval (n+1) table context runtime repWriteback)
      trace (.ok (.normal after))) :
    ∃ target resolved,
      Interaction.Executes ((LValue.index (.var "quote") (.word 1)).resolveWithRuntime context runtime).caught
        trace (.ok (.ok (target,resolved))) ∧
      target.write context resolved (.word word) = .ok after := by
  have rhs := hoist_rhs context runtime word fit read
  have preserving := cast_rhs_preserving _ _ _ _ _ _ rhs
  simp only [repWriteback,Stmt.eval] at run
  split at run
  all_goals
    simp only [rhs,preserving] at run
    obtain ⟨result,_,_,rhsSplit,expression,tail⟩ := normal_bind _ _ _ _ run
    cases expression
    dsimp only at tail
    obtain ⟨result,first,later,split,resolution,tail⟩ := normal_bind _ _ _ _ tail
    cases result with
    | error err => cases tail
    | ok pair =>
      obtain ⟨target,resolved⟩ := pair
      dsimp only at tail
      cases written : target.write context resolved (.word word) with
      | error err => rw [written] at tail; cases tail
      | ok updated =>
        rw [written] at tail
        cases tail
        simp only [List.append_nil] at split
        simp only [List.nil_append] at rhsSplit
        rw [split] at rhsSplit
        subst trace
        exact ⟨target,resolved,resolution,written⟩

theorem pinned_writeback_site (body : Stmt) (sites : repPipelineSites body = true) :
    atPath body [4,4] = some repWriteback := by
  unfold repPipelineSites at sites
  simp only [Bool.and_eq_true] at sites
  obtain ⟨_,write⟩ := sites
  split at write
  · assumption
  · contradiction

/-- Authenticate the enclosing hoist declaration without changing the existing
pipeline-site contract. The first two statements belong to the same block. -/
def hoistedRepSites (body : Stmt) : Bool :=
  repPipelineSites body && match atPath body [4] with
    | some (.block (_ :: _ :: .varDecl .uint256 "_sol_hoist_0" none :: _ :: _)) => true
    | _ => false

theorem hoisted_region_site (body : Stmt) (sites : hoistedRepSites body = true) :
    ∃ first second suffix, atPath body [4] = some (.block
      ([first,second] ++ .varDecl .uint256 "_sol_hoist_0" none ::
        .block (pinnedPipeline pinnedMathKey) :: repWriteback :: suffix)) := by
  unfold hoistedRepSites at sites
  simp only [Bool.and_eq_true] at sites
  obtain ⟨pipeline,shape⟩ := sites
  split at shape
  · rename_i first second selected suffix found
    have selectedSite := pinned_pipeline_site body pipeline
    change atPath body ([4] ++ [3]) = _ at selectedSite
    rw [atPath_append,found] at selectedSite
    change some selected = some (.block (pinnedPipeline pinnedMathKey)) at selectedSite
    cases selectedSite
    have writeSite := pinned_writeback_site body pipeline
    change atPath body ([4] ++ [4]) = _ at writeSite
    rw [atPath_append,found] at writeSite
    cases suffix with
    | nil => simp [atPath] at writeSite
    | cons write rest =>
      change some write = some repWriteback at writeSite
      cases writeSite
      exact ⟨first,second,rest,found⟩
  · contradiction

/-- The destination read and its post-scope ceiling are recovered together from
one successful quote, using the declaration at [4,2]. -/
theorem quote_declared_hoist_word (n table context runtime body trace final)
    (sites : hoistedRepSites body = true)
    (links : MathLinked table) (rejectionLinks : Inv32Rejection.Links table)
    (run : Interaction.Executes (Stmt.eval (n+22) table context runtime body)
      trace (.ok (.normal final))) :
    ∃ (x y : Nat) (declared after : Runtime) (pipelineTrace : Interaction.Transcript),
      declared.lookupLocal? "_sol_hoist_0" = some (.word 0) ∧
      Interaction.Executes (Stmt.eval (n+20) table context declared
        (.block (pinnedPipeline pinnedMathKey))) pipelineTrace (.ok (.normal after)) ∧
      x < Inv32Division.R ∧ y < Inv32Division.R ∧
      Inv03.ceilQuot (x*y) (10^18) < Inv32Division.R ∧
      after.lookupLocal? "_sol_hoist_0" = some (.word (Inv03.ceilQuot (x*y) (10^18))) := by
  obtain ⟨first,second,suffix,shape⟩ := hoisted_region_site _ sites
  obtain ⟨stepFuel,before,after,_,checkpoint,_,fuelEq,_,step⟩ :=
    path_normal _ _ _ _ _ _ _ _ _ shape run
  have equal : stepFuel = n+21 := by simp only [List.length_cons,List.length_nil] at fuelEq; omega
  subst stepFuel
  obtain ⟨_,declared,exited,_,pipelineTrace,_,_,_,_,read,_,pipeline,_⟩ :=
    declared_pipeline_entry (n+17) table context before [first,second] (repWriteback :: suffix) checkpoint after step
  obtain ⟨x,y,hx,hy,fit,hoist⟩ := pipeline_hoist_word _ _ _ _ _ _ read links rejectionLinks pipeline
  exact ⟨x,y,declared,exited,pipelineTrace,read,pipeline,hx,hy,fit,hoist⟩

/-- The ceiling produced by the declared pipeline is the value of the next
actual quote[1] update on the same successful enclosing execution. -/
theorem quote_hoist_writeback_execution (n table context runtime body trace final)
    (sites : hoistedRepSites body = true)
    (links : MathLinked table) (rejectionLinks : Inv32Rejection.Links table)
    (run : Interaction.Executes (Stmt.eval (n+22) table context runtime body)
      trace (.ok (.normal final))) :
    ∃ (x y : Nat) (before after resolved : Runtime) (target : ResolvedLValue) (writeTrace : Interaction.Transcript),
      x < Inv32Division.R ∧ y < Inv32Division.R ∧
      Inv03.ceilQuot (x*y) (10^18) < Inv32Division.R ∧
      before.lookupLocal? "_sol_hoist_0" = some (.word (Inv03.ceilQuot (x*y) (10^18))) ∧
      Interaction.Executes (Stmt.eval (n+20) table context before repWriteback)
        writeTrace (.ok (.normal after)) ∧
      Interaction.Executes ((LValue.index (.var "quote") (.word 1)).resolveWithRuntime context before).caught
        writeTrace (.ok (.ok (target,resolved))) ∧
      target.write context resolved (.word (Inv03.ceilQuot (x*y) (10^18))) = .ok after := by
  obtain ⟨first,second,suffix,shape⟩ := hoisted_region_site _ sites
  obtain ⟨stepFuel,before,after,_,checkpoint,_,fuelEq,_,step⟩ :=
    path_normal _ _ _ _ _ _ _ _ _ shape run
  have equal : stepFuel = n+21 := by simp only [List.length_cons,List.length_nil] at fuelEq; omega
  subst stepFuel
  obtain ⟨_,declared,exited,_,pipelineTrace,_,_,_,_,read,_,pipeline,tail⟩ :=
    declared_pipeline_entry (n+17) table context before [first,second] (repWriteback :: suffix) checkpoint after step
  obtain ⟨x,y,hx,hy,fit,hoist⟩ := pipeline_hoist_word _ _ _ _ _ _ read links rejectionLinks pipeline
  obtain ⟨written,writeTrace,_,_,write,_⟩ := ordered_head _ _ _ _ _ _ _ _ tail
  obtain ⟨target,resolved,resolution,update⟩ := rep_writeback_execution _ _ _ _ _ _ _ fit hoist write
  exact ⟨x,y,exited,written,resolved,target,writeTrace,hx,hy,fit,hoist,write,resolution,update⟩

#eval match SolidCore.Solidity.TypeCheck.CheckedInput.contract
    SolidCore.Solidity.Target77_2.importedSourceUnit "SharedPoolPriceFeed" with
  | .error _ => "FAIL hoisted REP translation"
  | .ok model => match model.core.table.lookup? quoteKey with
    | none => "FAIL hoisted REP registration"
    | some fn => if hoistedRepSites fn.body then "HOISTED_REP_PIPELINE_PASS"
      else "FAIL hoisted REP sites"

#print axioms frame_assign_other
#print axioms locals_assign_other
#print axioms assign_word_other
#print axioms frame_assign_none
#print axioms top_declare_other
#print axioms assign_word_top_other
#print axioms lookup_push_scope
#print axioms assign_pop_scope
#print axioms assign_word_pop_lookup
#print axioms declared_pipeline_entry
#print axioms variable_word_list_runtime
#print axioms index_unaliased_runtime
#print axioms index_variable_runtime
#print axioms cleanup_index_runtime
#print axioms cleanup_index_declaration
#print axioms pipeline_hoist_word
#print axioms hoist_rhs
#print axioms cast_rhs_preserving
#print axioms rep_writeback_execution
#print axioms pinned_writeback_site
#print axioms hoisted_region_site
#print axioms quote_declared_hoist_word
#print axioms quote_hoist_writeback_execution
end Inv48.MainExecution

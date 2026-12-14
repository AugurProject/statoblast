import Inv48PipelineExecution
open SolidCore.Solidity.Source EvmCompiler.Simulation
namespace Inv48.MainExecution
set_option maxRecDepth 65536
set_option maxHeartbeats 2000000

theorem frame_assign_lookup (frame : Frame) (name value updated)
    (assigned : Frame.assign? frame name value = some updated) :
    Frame.lookup? updated name = some value := by
  induction frame generalizing updated with
  | nil => simp [Frame.assign?] at assigned
  | cons pair rest ih =>
    obtain ⟨key,old⟩ := pair
    simp only [Frame.assign?] at assigned
    split at assigned
    · rename_i equal
      cases assigned
      simp [Frame.lookup?, equal]
    · rename_i different
      cases found : Frame.assign? rest name value with
      | none => simp [found] at assigned
      | some changed =>
        simp only [found, Option.some.injEq] at assigned
        subst updated
        simp [Frame.lookup?, different, ih _ found]

theorem frame_assign_missing (frame : Frame) (name value)
    (missing : Frame.assign? frame name value = none) :
    Frame.lookup? frame name = none := by
  induction frame with
  | nil => rfl
  | cons pair rest ih =>
    obtain ⟨key,old⟩ := pair
    simp only [Frame.assign?] at missing
    split at missing
    · contradiction
    · rename_i different
      cases found : Frame.assign? rest name value with
      | none => simp [Frame.lookup?, different, ih found]
      | some changed => simp [found] at missing

theorem locals_assign_lookup (locals : LocalEnv) (name value updated)
    (assigned : LocalEnv.assign? locals name value = some updated) :
    LocalEnv.lookup? updated name = some value := by
  induction locals generalizing updated with
  | nil => simp [LocalEnv.assign?] at assigned
  | cons frame rest ih =>
    simp only [LocalEnv.assign?] at assigned
    cases first : Frame.assign? frame name value with
    | some changed =>
      simp only [first, Option.some.injEq] at assigned
      subst updated
      simp [LocalEnv.lookup?, frame_assign_lookup _ _ _ _ first]
    | none =>
      simp only [first] at assigned
      cases later : LocalEnv.assign? rest name value with
      | none => simp [later] at assigned
      | some changed =>
        simp only [later, Option.some.injEq] at assigned
        subst updated
        simp [LocalEnv.lookup?, frame_assign_missing _ _ _ first, ih _ later]

theorem assign_word_lookup (runtime : Runtime) (name old word after)
    (previous : runtime.lookupLocal? name = some (.word old))
    (assigned : runtime.assignLocal? name (.word word) = some after) :
    after.lookupLocal? name = some (.word word) := by
  simp only [Runtime.assignLocal?, previous, Value.coerceLike?] at assigned
  cases found : LocalEnv.assign? runtime.locals name (.word word) with
  | none => simp [found] at assigned
  | some changed =>
    simp only [found, Option.some.injEq] at assigned
    subst after
    exact locals_assign_lookup _ _ _ _ found

theorem variable_word_eval (n context runtime name word)
    (read : runtime.lookupLocal? name = some (.word word)) :
    Expr.evalFuel (n+1) context runtime (.var name) = pure (.word word,runtime) := by
  simp [Expr.evalFuel, Runtime.lookupStorageBase?, read, Runtime.derefMemoryValue]
  rfl

theorem copy_word_eval (n table context runtime target source old word)
    (targetRead : runtime.lookupLocal? target = some (.word old))
    (sourceRead : runtime.lookupLocal? source = some (.word word)) :
    Stmt.eval (n+1) table context runtime (.assign (.var target) (.var source)) =
      match runtime.assignLocal? target (.word word) with
      | some after => pure (.normal after)
      | none => pure (.reverted runtime .typeMismatch) := by
  simp [Stmt.eval, Runtime.lookupMemoryRef?, Runtime.lookupStorageBase?, targetRead,
    sourceRead, LValue.wantsMemoryRefRhs, variable_word_eval, Expr.eval,
    LValue.resolveWithRuntime, LValue.toExpr,
    Expr.resolveLValue, Expr.resolveLValueFuel, Expr.orderFuel, ResolvedLValue.write, SolI.caught]
  dsimp only [Functor.map, Bind.bind, Pure.pure, MonadExcept.tryCatch, tryCatchThe, MonadExceptOf.tryCatch,
    Interaction.map, Interaction.bind, Interaction.pure, Interaction.tryCatch]
  simp only [targetRead]
  dsimp only [Interaction.tryCatch, Interaction.bind]
  cases runtime.assignLocal? target (.word word) <;> rfl

theorem copy_word_readback (n table context runtime target source old word trace after)
    (targetRead : runtime.lookupLocal? target = some (.word old))
    (sourceRead : runtime.lookupLocal? source = some (.word word))
    (run : Interaction.Executes (Stmt.eval (n+1) table context runtime
      (.assign (.var target) (.var source))) trace (.ok (.normal after))) :
    trace = [] ∧ runtime.assignLocal? target (.word word) = some after ∧
      after.lookupLocal? target = some (.word word) := by
  rw [copy_word_eval _ _ _ _ _ _ _ _ targetRead sourceRead] at run
  cases assigned : runtime.assignLocal? target (.word word) with
  | none => rw [assigned] at run; cases run
  | some updated =>
    rw [assigned] at run
    cases run
    exact ⟨rfl,rfl,assign_word_lookup _ _ _ _ _ targetRead assigned⟩

/-- The returned temporary has its declared word type at the actual call.
The successful call's numeric writeback therefore gives an actual local word,
not merely an assignment relation or an unrelated result fixture. -/
theorem pipeline_returned_word (n table context runtime trace final)
    (links : MathLinked table) (rejectionLinks : Inv32Rejection.Links table)
    (run : Interaction.Executes (Stmt.eval (n+3) table context runtime
      (.block (pinnedPipeline pinnedMathKey))) trace (.ok (.normal final))) :
    ∃ x y caller after callTrace,
      x < Inv32Division.R ∧ y < Inv32Division.R ∧
      Interaction.Executes (Stmt.eval (n+1) table context caller
        (.internalCall pinnedTargets pinnedMathKey pinnedArguments)) callTrace (.ok (.normal after)) ∧
      Inv03.ceilQuot (x*y) (10^18) < Inv32Division.R ∧ callTrace = [] ∧
      after.lookupLocal? "_ret___library_Math_mulDiv_overload_1_0" =
        some (.word (Inv03.ceilQuot (x*y) (10^18))) ∧
      ∃ copied copyTrace, final = copied.popScope ∧
        Interaction.Executes (Stmt.eval (n+2) table context after
          (.assign (.var "_sol_hoist_0") (.var "_ret___library_Math_mulDiv_overload_1_0")))
          copyTrace (.ok (.normal copied)) := by
  obtain ⟨inner,scopeExit,ordered⟩ := block_ordered _ _ _ _ _ _ _ run
  obtain ⟨r0,_,_,_,decl0,tail0⟩ := ordered_head _ _ _ _ _ _ _ _ ordered
  obtain ⟨r1,_,_,_,decl1,tail1⟩ := ordered_head _ _ _ _ _ _ _ _ tail0
  obtain ⟨r2,_,_,_,decl2,tail2⟩ := ordered_head _ _ _ _ _ _ _ _ tail1
  obtain ⟨r3,_,_,_,decl3,tail3⟩ := ordered_head _ _ _ _ _ _ _ _ tail2
  obtain ⟨r4,_,_,_,decl4,tail4⟩ := ordered_head _ _ _ _ _ _ _ _ tail3
  obtain ⟨r5,tc,_,_,captured,copies⟩ := ordered_head _ _ _ _ _ _ _ _ tail4
  have actual := captured_call_normal _ _ _ _ _ _ _ _ _ captured
  obtain ⟨x,hx,X⟩ := cleanup_declaration_word _ _ _ _ _ _ _ _ decl0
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
    refine ⟨x,y,_,changed,tc,hx,hy,actual,fit,empty,
      assign_word_lookup _ _ 0 _ _ (by simpa only [Ty.defaultValue] using lookup_declare_self _ _ _) updated,?_⟩
    obtain ⟨copied,copyTrace,_,_,copy,done⟩ := ordered_head _ _ _ _ _ _ _ _ copies
    cases done
    exact ⟨_,copyTrace,scopeExit,copy⟩
  · contradiction

/-- The returned word and the following hoisted copy are observations of the
same successful quote, including the actual pipeline scope exit. -/
theorem quote_pipeline_returned_word (n table context runtime body trace final)
    (sites : repPipelineSites body = true)
    (links : MathLinked table) (rejectionLinks : Inv32Rejection.Links table)
    (run : Interaction.Executes (Stmt.eval (n+22) table context runtime body)
      trace (.ok (.normal final))) :
    ∃ x y caller after copied pipelineAfter copyTrace,
      x < Inv32Division.R ∧ y < Inv32Division.R ∧
      Interaction.Executes (Stmt.eval (n+18) table context caller
        (.internalCall pinnedTargets pinnedMathKey pinnedArguments)) [] (.ok (.normal after)) ∧
      Inv03.ceilQuot (x*y) (10^18) < Inv32Division.R ∧
      after.lookupLocal? "_ret___library_Math_mulDiv_overload_1_0" =
        some (.word (Inv03.ceilQuot (x*y) (10^18))) ∧
      pipelineAfter = copied.popScope ∧
      Interaction.Executes (Stmt.eval (n+19) table context after
        (.assign (.var "_sol_hoist_0") (.var "_ret___library_Math_mulDiv_overload_1_0")))
        copyTrace (.ok (.normal copied)) := by
  obtain ⟨stepFuel,before,after,_,checkpoint,_,fuelEq,_,step⟩ :=
    path_normal _ _ _ _ _ _ _ _ _ (pinned_pipeline_site body sites) run
  have equal : stepFuel = n+20 := by simp only [List.length_cons, List.length_nil] at fuelEq; omega
  subst stepFuel
  obtain ⟨x,y,caller,called,callTrace,hx,hy,call,fit,empty,read,copied,copyTrace,exit,copy⟩ :=
    pipeline_returned_word (n+17) table context before checkpoint after links rejectionLinks step
  subst callTrace
  exact ⟨x,y,caller,called,copied,after,copyTrace,hx,hy,call,fit,read,exit,copy⟩

#print axioms frame_assign_lookup
#print axioms frame_assign_missing
#print axioms locals_assign_lookup
#print axioms assign_word_lookup
#print axioms variable_word_eval
#print axioms copy_word_eval
#print axioms copy_word_readback
#print axioms pipeline_returned_word
#print axioms quote_pipeline_returned_word
end Inv48.MainExecution

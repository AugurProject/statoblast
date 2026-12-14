import Inv48SuccessfulRounded
open SolidCore.Solidity.Source EvmCompiler.Simulation
namespace Inv48.MainExecution
set_option maxRecDepth 65536
set_option maxHeartbeats 2000000

/-- Reading a local or a storage-rooted variable can query its value, but
neither successful branch changes the runtime. -/
theorem variable_execution_runtime (n context runtime name trace value after)
    (run : Interaction.Executes (Expr.evalFuel (n+1) context runtime (.var name))
      trace (.ok (value,after))) : after = runtime := by
  rw [Expr.evalFuel] at run
  split at run
  · obtain ⟨_,_,_,_,_,tail⟩ := normal_bind _ _ _ _ run
    cases tail
    rfl
  · split at run
    · obtain ⟨_,_,_,_,_,tail⟩ := normal_bind _ _ _ _ run
      cases tail
      rfl
    · cases run

theorem cleanup_variable_runtime (context runtime name trace value after)
    (run : Interaction.Executes (Expr.eval context runtime
      (.castOp .uintCleanup 256 (.var name))).caught trace (.ok (.ok (value,after)))) :
    after = runtime := by
  have raw := caught_success _ _ _ run
  change Interaction.Executes (Expr.evalFuel 2 context runtime
    (.castOp .uintCleanup 256 (.var name))) trace (.ok (value,after)) at raw
  rw [Expr.evalFuel] at raw
  obtain ⟨⟨input,evaluated⟩,_,_,_,operand,tail⟩ := normal_bind _ _ _ _ raw
  have stable := variable_execution_runtime _ _ _ _ _ _ _ operand
  subst evaluated
  dsimp only at tail
  cases cleaned : uintCleanup? context.checked 256 input with
  | error err => rw [cleaned] at tail; cases tail
  | ok result => rw [cleaned] at tail; cases tail; rfl

/-- The actual price declaration preserves the preceding collateral operand. -/
theorem cleanup_variable_declaration (n table context runtime name source trace after)
    (run : Interaction.Executes (Stmt.eval (n+1) table context runtime
      (.varDecl .uint256 name (some (.castOp .uintCleanup 256 (.var source)))))
      trace (.ok (.normal after))) :
    ∃ word, word < Inv32Division.R ∧ after = runtime.declareLocal name (.word word) := by
  rw [Stmt.eval] at run
  obtain ⟨result,_,_,_,expression,tail⟩ := normal_bind _ _ _ _ run
  cases result with
  | error err => cases tail
  | ok pair =>
    obtain ⟨value,evaluated⟩ := pair
    have stable := cleanup_variable_runtime _ _ _ _ _ _ expression
    obtain ⟨word,equal,bound⟩ := cleanup_execution_word _ _ _ _ _ _ expression
    subst evaluated
    subst value
    simp only [Ty.coerceValue?] at tail
    cases tail
    exact ⟨word,bound,rfl⟩

theorem lookup_declare_other (runtime : Runtime) (name other value)
    (different : other ≠ name) :
    (runtime.declareLocal name value).lookupLocal? other = runtime.lookupLocal? other := by
  cases frames : runtime.locals <;>
    simp [Runtime.declareLocal, Runtime.lookupLocal?, LocalEnv.declare, LocalEnv.lookup?, Frame.lookup?, frames,
      Ne.symm different]

def pinnedPipeline (key : String) : List Stmt :=
  [pinnedOperand0, pinnedOperand1,
   .varDecl .uint256 "_ic_arg_2" (some (.ternary (.word 1)
     (.word (10^18)) (.word (10^18)))),
   .varDecl .uint256 "_ic_arg_3" (some (.enumFromUInt 3 (.castOp .uintCleanup 256 (.word 1)))),
   .varDecl .uint256 "_ret___library_Math_mulDiv_overload_1_0" none,
   .captureReturn pinnedTargets (.internalCall pinnedTargets key pinnedArguments),
   .assign (.var "_sol_hoist_0") (.var "_ret___library_Math_mulDiv_overload_1_0")]

theorem pinned_pipeline_site (body : Stmt) (sites : repPipelineSites body = true) :
    atPath body [4,3] = some (.block (pinnedPipeline pinnedMathKey)) := by
  unfold repPipelineSites at sites
  simp only [Bool.and_eq_true] at sites
  obtain ⟨⟨current,operands⟩,_⟩ := sites
  split at operands
  · rename_i key shape
    have call := pinned_call_site body current
    change atPath body ([4,3] ++ [5]) = _ at call
    rw [atPath_append,shape] at call
    change some (Stmt.captureReturn pinnedTargets (.internalCall pinnedTargets key pinnedArguments)) =
      some (Stmt.captureReturn pinnedTargets (.internalCall pinnedTargets pinnedMathKey pinnedArguments)) at call
    simp only [Option.some.injEq, Stmt.captureReturn.injEq, Stmt.internalCall.injEq] at call
    have keyEq := call.2.2.1
    rwa [keyEq] at shape
  · contradiction

theorem ordered_head (fuel table context runtime stmt rest trace final)
    (ordered : Ordered fuel table context runtime (stmt::rest) trace final) :
    ∃ mid first later, trace = first ++ later ∧
      Interaction.Executes (Stmt.eval fuel table context runtime stmt) first (.ok (.normal mid)) ∧
      Ordered fuel table context mid rest later final := by
  cases ordered with
  | cons step tail => exact ⟨_,_,_,rfl,step,tail⟩

theorem precision_declaration (n table context runtime) :
    Stmt.eval (n+1) table context runtime
      (.varDecl .uint256 "_ic_arg_2" (some (.ternary (.word 1) (.word (10^18)) (.word (10^18))))) =
      pure (.normal (runtime.declareLocal "_ic_arg_2" (.word (10^18)))) := by
  apply Inv32Hoist.declEval
  · rfl
  · rfl

theorem mode_declaration (n table context runtime) :
    Stmt.eval (n+1) table context runtime
      (.varDecl .uint256 "_ic_arg_3" (some (.enumFromUInt 3 (.castOp .uintCleanup 256 (.word 1))))) =
      pure (.normal (runtime.declareLocal "_ic_arg_3" (.word 1))) := by
  apply Inv32Hoist.declEval
  · cases h : context.checked <;> simp only [Expr.eval, Expr.orderFuel, Expr.evalFuel, h] <;> rfl
  · rfl

/-- The two numeric words come from the executed declarations and survive the
remaining operand declarations to the executed call, rather than being supplied
as unrelated local-read premises. -/
theorem pipeline_call_operands (n table context runtime key trace final)
    (run : Interaction.Executes (Stmt.eval (n+3) table context runtime (.block (pinnedPipeline key)))
      trace (.ok (.normal final))) :
    ∃ x y declared0 declared1 caller after trace0 trace1 callTrace,
      x < Inv32Division.R ∧ y < Inv32Division.R ∧
      Interaction.Executes (Stmt.eval (n+2) table context runtime.pushScope pinnedOperand0)
        trace0 (.ok (.normal declared0)) ∧
      declared0.lookupLocal? "_ic_arg_0" = some (.word x) ∧
      Interaction.Executes (Stmt.eval (n+2) table context declared0 pinnedOperand1)
        trace1 (.ok (.normal declared1)) ∧
      declared1.lookupLocal? "_ic_arg_1" = some (.word y) ∧
      caller.lookupLocal? "_ic_arg_0" = some (.word x) ∧
      caller.lookupLocal? "_ic_arg_1" = some (.word y) ∧
      caller.lookupLocal? "_ic_arg_2" = some (.word (10^18)) ∧
      caller.lookupLocal? "_ic_arg_3" = some (.word 1) ∧
      Interaction.Executes (Stmt.eval (n+1) table context caller
        (.internalCall pinnedTargets key pinnedArguments)) callTrace (.ok (.normal after)) := by
  obtain ⟨inner,_,ordered⟩ := block_ordered _ _ _ _ _ _ _ run
  obtain ⟨r0,t0,_,_,decl0,tail0⟩ := ordered_head _ _ _ _ _ _ _ _ ordered
  obtain ⟨r1,t1,_,_,decl1,tail1⟩ := ordered_head _ _ _ _ _ _ _ _ tail0
  obtain ⟨r2,_,_,_,decl2,tail2⟩ := ordered_head _ _ _ _ _ _ _ _ tail1
  obtain ⟨r3,_,_,_,decl3,tail3⟩ := ordered_head _ _ _ _ _ _ _ _ tail2
  obtain ⟨r4,_,_,_,decl4,tail4⟩ := ordered_head _ _ _ _ _ _ _ _ tail3
  obtain ⟨r5,tc,_,_,captured,_⟩ := ordered_head _ _ _ _ _ _ _ _ tail4
  obtain ⟨x,hx,X⟩ := cleanup_declaration_word _ _ _ _ _ _ _ _ decl0
  obtain ⟨y,hy,Y⟩ := cleanup_variable_declaration _ _ _ _ _ _ _ _ decl1
  rw [precision_declaration] at decl2
  cases decl2
  rw [mode_declaration] at decl3
  cases decl3
  rw [Stmt.eval] at decl4
  cases decl4
  have call := captured_call_normal _ _ _ _ _ _ _ _ _ captured
  subst r1
  refine ⟨x,y,r0,_,_,r5,t0,t1,tc,hx,hy,decl0,X,decl1,lookup_declare_self _ _ _,?_,?_,?_,?_,call⟩
  · simpa [lookup_declare_other] using X
  · simp [lookup_declare_other, lookup_declare_self]
  · simp [lookup_declare_other, lookup_declare_self]
  · simp [lookup_declare_other, lookup_declare_self]

/-- A whole successful operand/call pipeline yields its actual numeric
ceiling and fit. No operand reads, output fit, or output value are premises. -/
theorem pipeline_ceiling_result (n table context runtime trace final)
    (links : MathLinked table) (rejectionLinks : Inv32Rejection.Links table)
    (run : Interaction.Executes (Stmt.eval (n+3) table context runtime
      (.block (pinnedPipeline pinnedMathKey))) trace (.ok (.normal final))) :
    ∃ x y caller after callTrace,
      x < Inv32Division.R ∧ y < Inv32Division.R ∧
      caller.lookupLocal? "_ic_arg_0" = some (.word x) ∧
      caller.lookupLocal? "_ic_arg_1" = some (.word y) ∧
      Interaction.Executes (Stmt.eval (n+1) table context caller
        (.internalCall pinnedTargets pinnedMathKey pinnedArguments)) callTrace (.ok (.normal after)) ∧
      Inv03.ceilQuot (x*y) (10^18) < Inv32Division.R ∧ callTrace = [] ∧
      caller.assignNamedValuesRef? pinnedTargets
        [.word (Inv03.ceilQuot (x*y) (10^18))] = some after := by
  obtain ⟨x,y,_,_,caller,after,_,_,callTrace,hx,hy,_,_,_,_,X,Y,D,U,call⟩ :=
    pipeline_call_operands _ _ _ _ _ _ _ run
  obtain ⟨fit,empty,assigned⟩ := successful_ceiling_call _ _ _ _ _ _ _ _
    links rejectionLinks hx hy X Y D U call
  exact ⟨x,y,caller,after,callTrace,hx,hy,X,Y,call,fit,empty,assigned⟩

/-- Whole quote execution supplies the actual declaration-to-call operands.
Only concrete source/site and helper-table authentication remain premises here;
canonical collateral/price identity and REP guard preservation are separate. -/
theorem quote_pipeline_ceiling_result (n table context runtime body trace final)
    (sites : repPipelineSites body = true)
    (links : MathLinked table) (rejectionLinks : Inv32Rejection.Links table)
    (run : Interaction.Executes (Stmt.eval (n+22) table context runtime body)
      trace (.ok (.normal final))) :
    ∃ x y caller after,
      x < Inv32Division.R ∧ y < Inv32Division.R ∧
      caller.lookupLocal? "_ic_arg_0" = some (.word x) ∧
      caller.lookupLocal? "_ic_arg_1" = some (.word y) ∧
      Interaction.Executes (Stmt.eval (n+18) table context caller
        (.internalCall pinnedTargets pinnedMathKey pinnedArguments)) [] (.ok (.normal after)) ∧
      Inv03.ceilQuot (x*y) (10^18) < Inv32Division.R ∧
      caller.assignNamedValuesRef? pinnedTargets
        [.word (Inv03.ceilQuot (x*y) (10^18))] = some after := by
  obtain ⟨stepFuel,before,after,_,checkpoint,_,fuelEq,_,step⟩ :=
    path_normal _ _ _ _ _ _ _ _ _ (pinned_pipeline_site body sites) run
  have equal : stepFuel = n+20 := by simp only [List.length_cons, List.length_nil] at fuelEq; omega
  subst stepFuel
  obtain ⟨x,y,caller,called,callTrace,hx,hy,X,Y,call,fit,empty,assigned⟩ :=
    pipeline_ceiling_result (n+17) table context before checkpoint after links rejectionLinks step
  subst callTrace
  exact ⟨x,y,caller,called,hx,hy,X,Y,call,fit,assigned⟩

#print axioms variable_execution_runtime
#print axioms cleanup_variable_runtime
#print axioms cleanup_variable_declaration
#print axioms lookup_declare_other
#print axioms pinned_pipeline_site
#print axioms ordered_head
#print axioms precision_declaration
#print axioms mode_declaration
#print axioms pipeline_call_operands
#print axioms pipeline_ceiling_result
#print axioms quote_pipeline_ceiling_result
end Inv48.MainExecution

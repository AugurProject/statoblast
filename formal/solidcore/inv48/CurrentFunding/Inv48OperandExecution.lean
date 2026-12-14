import Inv48CeilingExecution

/- Operand observations come from successful declarations in one actual quote
execution. They identify the declaration checkpoints, not the later call frame;
preservation through the intervening statements remains a separate obligation. -/
open SolidCore.Solidity.Source EvmCompiler.Simulation
namespace Inv48.MainExecution
set_option maxRecDepth 65536
set_option maxHeartbeats 2000000
theorem caught_success {α : Type} (tree : SolI α) (trace value)
    (run : Interaction.Executes tree.caught trace (.ok (.ok value))) :
    Interaction.Executes tree trace (.ok value) := by
  induction tree generalizing trace with
  | done result =>
    cases result with
    | error err => cases err <;> cases run
    | ok a => cases run; exact .done _
  | request query resume ih =>
    cases run with
    | request answer tail => exact .request answer (ih answer _ tail)

theorem uint_cast_word (bits value result)
    (run : uintCast? bits value = .ok result) :
    ∃ word, result = .word word ∧ word < 2^bits := by
  unfold uintCast? at run
  simp only [Bind.bind, Except.bind] at run
  split at run
  · contradiction
  · split at run
    · split at run
      · cases run
        exact ⟨_, rfl, Nat.mod_lt _ (Nat.two_pow_pos _)⟩
      · contradiction
    · contradiction

theorem uint_cleanup_word (checked bits value result)
    (run : uintCleanup? checked bits value = .ok result) :
    ∃ word, result = .word word ∧ word < 2^bits := by
  unfold uintCleanup? at run
  simp only [Bind.bind, Except.bind] at run
  repeat' first | (exact uint_cast_word _ _ _ run) | (split at run) | contradiction

theorem cleanup_execution_word (context runtime expr trace value after)
    (run : Interaction.Executes (Expr.eval context runtime
      (.castOp .uintCleanup 256 expr)).caught trace (.ok (.ok (value, after)))) :
    ∃ word, value = .word word ∧ word < Inv32Division.R := by
  have raw := caught_success _ _ _ run
  change Interaction.Executes (Expr.evalFuel (expr.orderFuel + 1 + 1) context runtime
    (.castOp .uintCleanup 256 expr)) trace (.ok (value, after)) at raw
  rw [Expr.evalFuel] at raw
  obtain ⟨⟨input, evaluated⟩, first, later, split, operand, tail⟩ := normal_bind _ _ _ _ raw
  dsimp only at tail
  cases cleaned : uintCleanup? context.checked 256 input with
  | error err => rw [cleaned] at tail; cases tail
  | ok result =>
    rw [cleaned] at tail
    cases tail
    exact uint_cleanup_word _ _ _ _ cleaned

theorem lookup_declare_self (runtime : Runtime) (name value) :
    (runtime.declareLocal name value).lookupLocal? name = some value := by
  cases frames : runtime.locals <;>
    simp [Runtime.declareLocal, Runtime.lookupLocal?, LocalEnv.declare, LocalEnv.lookup?, Frame.lookup?, frames]

theorem cleanup_declaration_word (n table context runtime name expr trace after)
    (run : Interaction.Executes (Stmt.eval (n+1) table context runtime
      (.varDecl .uint256 name (some (.castOp .uintCleanup 256 expr)))) trace (.ok (.normal after))) :
    ∃ word, word < Inv32Division.R ∧ after.lookupLocal? name = some (.word word) := by
  rw [Stmt.eval] at run
  obtain ⟨result, first, later, split, expression, tail⟩ := normal_bind _ _ _ _ run
  cases result with
  | error err => cases tail
  | ok pair =>
    obtain ⟨value, evaluated⟩ := pair
    obtain ⟨word, equal, bound⟩ := cleanup_execution_word _ _ _ _ _ _ expression
    subst value
    simp only [Ty.coerceValue?] at tail
    cases tail
    exact ⟨word, bound, lookup_declare_self _ _ _⟩

theorem atPath_append (body : Stmt) (left right : List Nat) :
    atPath body (left ++ right) = (atPath body left).bind (atPath · right) := by
  induction left generalizing body with
  | nil => rfl
  | cons index rest ih =>
    cases body <;> try rfl
    rename_i statements
    simp only [List.cons_append, atPath]
    cases selected : statements[index]? <;> simp only [Option.bind_none, Option.bind_some]
    exact ih _

def pinnedOperand0 : Stmt := .varDecl .uint256 "_ic_arg_0"
   (some (.castOp .uintCleanup 256 (.index (.var "quote") (.word 0))))
def pinnedOperand1 : Stmt := .varDecl .uint256 "_ic_arg_1"
   (some (.castOp .uintCleanup 256 (.var "proposedRepPerEthPrice")))

theorem pinned_operand_sites (body : Stmt) (valid : repPipelineSites body = true) :
    atPath body [4, 3, 0] = some pinnedOperand0 ∧
    atPath body [4, 3, 1] = some pinnedOperand1 := by
  unfold repPipelineSites at valid
  simp only [Bool.and_eq_true] at valid
  obtain ⟨⟨_, operands⟩, _⟩ := valid
  split at operands
  · rename_i key shape
    constructor
    · change atPath body ([4, 3] ++ [0]) = _
      rw [atPath_append, shape]
      rfl
    · change atPath body ([4, 3] ++ [1]) = _
      rw [atPath_append, shape]
      rfl
  · contradiction

theorem quote_cleanup_operand (path fuel table context runtime body trace final name expr)
    (site : atPath body path = some
      (.varDecl .uint256 name (some (.castOp .uintCleanup 256 expr))))
    (run : Interaction.Executes (Stmt.eval fuel table context runtime body)
      trace (.ok (.normal final))) :
    ∃ stepFuel before after first checkpoint later word,
      stepFuel + 1 + path.length = fuel ∧
      trace = first ++ (checkpoint ++ later) ∧
      Interaction.Executes (Stmt.eval (stepFuel+1) table context before
        (.varDecl .uint256 name (some (.castOp .uintCleanup 256 expr))))
        checkpoint (.ok (.normal after)) ∧
      word < Inv32Division.R ∧ after.lookupLocal? name = some (.word word) := by
  obtain ⟨stepFuel, before, after, first, checkpoint, later, fuelEq, split, step⟩ :=
    path_normal _ _ _ _ _ _ _ _ _ site run
  cases stepFuel with
  | zero => rw [Stmt.eval] at step; cases step
  | succ n =>
    obtain ⟨word, bound, read⟩ := cleanup_declaration_word _ _ _ _ _ _ _ _ step
    exact ⟨n, before, after, first, checkpoint, later, word, fuelEq, split, step, bound, read⟩

/-- Success at the actual checked-add return excludes overflow. This is a leaf
execution fact; extraction of this leaf from the enclosing rounded call is still
needed before discharging that call's fit premise. -/
theorem ceiling_return_fit (n table context runtime quotient increment trace after values)
    (quotientBound : quotient < Inv32Division.R)
    (incrementBound : increment < Inv32Division.R) (checked : context.checked = true)
    (Q : runtime.lookupLocal? Inv32CeilFlags.h2 = some (.word quotient))
    (I : runtime.lookupLocal? Inv32CeilFlags.h3 = some (.word increment))
    (run : Interaction.Executes (Stmt.eval (n+1) table context runtime Inv32CeilAdd.ret)
      trace (.ok (.returned after values))) : quotient + increment < Inv32Division.R := by
  by_contra denied
  have large : Inv32Division.R ≤ quotient + increment := Nat.le_of_not_gt denied
  rw [Inv32CeilAdd.bad n table context runtime quotient increment quotientBound incrementBound
    large checked Q I] at run
  cases run

/-- The returned numeric value is derived without assuming the output fits. -/
theorem ceiling_return_value (n table context runtime quotient increment trace after values)
    (quotientBound : quotient < Inv32Division.R)
    (incrementBound : increment < Inv32Division.R) (checked : context.checked = true)
    (Q : runtime.lookupLocal? Inv32CeilFlags.h2 = some (.word quotient))
    (I : runtime.lookupLocal? Inv32CeilFlags.h3 = some (.word increment))
    (run : Interaction.Executes (Stmt.eval (n+1) table context runtime Inv32CeilAdd.ret)
      trace (.ok (.returned after values))) :
    quotient + increment < Inv32Division.R ∧ trace = [] ∧ after = runtime ∧
      values = [.word (quotient + increment)] := by
  have fits := ceiling_return_fit _ _ _ _ _ _ _ _ _ quotientBound incrementBound checked Q I run
  have q : Inv32Actions.locals runtime Inv32CeilFlags.h2 = some quotient := by
    simp [Inv32Actions.locals, Q]
  have i : Inv32Actions.locals runtime Inv32CeilFlags.h3 = some increment := by
    simp [Inv32Actions.locals, I]
  rw [Inv32CeilAdd.good n table context runtime quotient increment quotientBound incrementBound
    fits checked q i] at run
  cases run
  exact ⟨fits, rfl, rfl, rfl⟩

structure OperandObservation (fuel : Nat) (table : FunctionTable) (context : Context)
    (trace : Interaction.Transcript) (path : List Nat) (name : String) (expr : Expr) where
  stepFuel : Nat
  before : Runtime
  after : Runtime
  first : Interaction.Transcript
  checkpoint : Interaction.Transcript
  later : Interaction.Transcript
  word : Nat
  fuelEq : stepFuel + 1 + path.length = fuel
  split : trace = first ++ (checkpoint ++ later)
  run : Interaction.Executes (Stmt.eval (stepFuel+1) table context before
    (.varDecl .uint256 name (some (.castOp .uintCleanup 256 expr))))
    checkpoint (.ok (.normal after))
  bound : word < Inv32Division.R
  read : after.lookupLocal? name = some (.word word)

theorem quote_operand_observations (fuel table context runtime body trace final)
    (sites : repPipelineSites body = true)
    (run : Interaction.Executes (Stmt.eval fuel table context runtime body)
      trace (.ok (.normal final))) :
    Nonempty (OperandObservation fuel table context trace [4, 3, 0] "_ic_arg_0"
      (.index (.var "quote") (.word 0))) ∧
    Nonempty (OperandObservation fuel table context trace [4, 3, 1] "_ic_arg_1"
      (.var "proposedRepPerEthPrice")) := by
  obtain ⟨site0, site1⟩ := pinned_operand_sites body sites
  constructor
  · obtain ⟨n, before, after, first, checkpoint, later, word, fuelEq, split, step, bound, read⟩ :=
      quote_cleanup_operand _ _ _ _ _ _ _ _ _ _ site0 run
    exact ⟨⟨n, before, after, first, checkpoint, later, word, fuelEq, split, step, bound, read⟩⟩
  · obtain ⟨n, before, after, first, checkpoint, later, word, fuelEq, split, step, bound, read⟩ :=
      quote_cleanup_operand _ _ _ _ _ _ _ _ _ _ site1 run
    exact ⟨⟨n, before, after, first, checkpoint, later, word, fuelEq, split, step, bound, read⟩⟩

#print axioms ceiling_return_fit
#print axioms ceiling_return_value
#print axioms caught_success
#print axioms uint_cast_word
#print axioms uint_cleanup_word
#print axioms cleanup_execution_word
#print axioms lookup_declare_self
#print axioms cleanup_declaration_word
#print axioms atPath_append
#print axioms pinned_operand_sites
#print axioms quote_cleanup_operand
#print axioms quote_operand_observations
end Inv48.MainExecution

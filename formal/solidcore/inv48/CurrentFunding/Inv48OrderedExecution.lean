import Inv48CheckedArithmetic
import SolidCore.Solidity.Checked
import Inv48Generated

open SolidCore.Solidity.Source EvmCompiler.Simulation
namespace Inv48.MainExecution

/-- Every checkpoint carries its own actual execution. Concatenation records
ordering, including external queries, rather than replaying independent fixtures. -/
inductive Ordered (fuel : Nat) (table : FunctionTable) (context : Context) :
    Runtime → List Stmt → Interaction.Transcript → Runtime → Prop
  | nil (runtime) : Ordered fuel table context runtime [] [] runtime
  | cons {runtime mid final stmt rest first later}
      (step : Interaction.Executes (Stmt.eval fuel table context runtime stmt)
        first (.ok (.normal mid)))
      (tail : Ordered fuel table context mid rest later final) :
      Ordered fuel table context runtime (stmt :: rest) (first ++ later) final

theorem normal_bind {α β : Type} (first : SolI α) (next : α → SolI β)
    (trace : Interaction.Transcript) (out : β)
    (run : Interaction.Executes (first >>= next) trace (.ok out)) :
    ∃ value xs ys, trace = xs ++ ys ∧ Interaction.Executes first xs (.ok value) ∧
      Interaction.Executes (next value) ys (.ok out) := by
  rcases Interaction.Executes.bind_cases run with bad | good
  · obtain ⟨err, eq, _⟩ := bad
    cases eq
  · exact good

/-- Unlike a prelude with a returned enclosing result, a normally completed list
cannot have skipped any suffix via return, revert, break or another escape. -/
theorem ordered_of_normal (fuel table context runtime statements trace final)
    (run : Interaction.Executes (Stmt.evalList fuel table context runtime statements)
      trace (.ok (.normal final))) :
    Ordered fuel table context runtime statements trace final := by
  induction statements generalizing runtime trace with
  | nil =>
    rw [Stmt.evalList] at run
    cases run
    exact .nil _
  | cons stmt rest ih =>
    rw [Stmt.evalList] at run
    obtain ⟨value, first, later, split, step, tail⟩ := normal_bind _ _ _ _ run
    cases value with
    | normal mid =>
      subst trace
      exact .cons step (ih _ _ tail)
    | _ => cases tail

theorem ordered_split (fuel table context runtime prelude suffix trace final)
    (ordered : Ordered fuel table context runtime (prelude ++ suffix) trace final) :
    ∃ mid first later, trace = first ++ later ∧
      Ordered fuel table context runtime prelude first mid ∧
      Ordered fuel table context mid suffix later final := by
  induction prelude generalizing runtime trace with
  | nil => exact ⟨runtime, [], trace, rfl, .nil _, ordered⟩
  | cons stmt rest ih =>
    cases ordered with
    | cons step tail =>
      obtain ⟨mid, first, later, split, left, right⟩ := ih _ _ tail
      rw [split]
      exact ⟨mid, _, later, (List.append_assoc _ _ _).symm, .cons step left, right⟩

/-- A checkpoint is extracted between ordered executions of its actual prelude
and suffix. None of the three runs is an independent fixture. -/
theorem ordered_checkpoint (fuel table context runtime prelude stmt suffix trace final)
    (ordered : Ordered fuel table context runtime (prelude ++ stmt :: suffix) trace final) :
    ∃ before after first checkpoint later,
      trace = first ++ (checkpoint ++ later) ∧
      Ordered fuel table context runtime prelude first before ∧
      Interaction.Executes (Stmt.eval fuel table context before stmt)
        checkpoint (.ok (.normal after)) ∧
      Ordered fuel table context after suffix later final := by
  obtain ⟨before, first, rest, split, left, right⟩ := ordered_split _ _ _ _ _ _ _ _ ordered
  cases right with
  | cons step tail => exact ⟨_, _, _, _, _, split, left, step, tail⟩

/-- Invert scope exit while preserving the original transcript. -/
theorem block_ordered (fuel table context runtime statements trace final)
    (run : Interaction.Executes (Stmt.eval (fuel + 1) table context runtime
      (.block statements)) trace (.ok (.normal final))) :
    ∃ inner, final = inner.popScope ∧
      Ordered fuel table context runtime.pushScope statements trace inner := by
  rw [Stmt.eval] at run
  obtain ⟨value, first, later, split, step, tail⟩ := normal_bind _ _ _ _ run
  cases value <;> cases tail
  simp only [List.append_nil] at split
  subst trace
  exact ⟨_, rfl, ordered_of_normal _ _ _ _ _ _ _ step⟩

/-- Successful require exposes the condition read on exactly its subtrace.
The returned word is authenticated by execution; its interpretation as a
particular minimum/width comparison remains an explicit read obligation. -/
theorem require_read (fuel table context runtime cond reason trace final)
    (run : Interaction.Executes (Stmt.eval (fuel + 1) table context runtime
      (.requireStmt cond reason)) trace (.ok (.normal final))) :
    ∃ value evaluated word,
      Interaction.Executes (Expr.eval context runtime cond).caught trace
        (.ok (.ok (value, evaluated))) ∧
      value.expectWord = .ok word ∧ wordTruthy word = true ∧ final = evaluated := by
  rw [Stmt.eval] at run
  obtain ⟨result, first, later, split, expression, tail⟩ := normal_bind _ _ _ _ run
  cases result with
  | error err => cases tail
  | ok pair =>
    obtain ⟨value, evaluated⟩ := pair
    dsimp only at tail
    split at tail
    · rename_i word read
      split at tail
      · rename_i truth
        cases tail
        simp only [List.append_nil] at split
        subst trace
        exact ⟨value, final, word, expression, read, truth, rfl⟩
      · split at tail <;> cases tail
    · cases tail

/-- Numeric interpretation is supplied only for a condition value actually
read by the interpreter. In particular this obligation cannot be discharged
by asserting that an unrelated getter or a separate fixture returned a value. -/
def AuthenticatesBound (context : Context) (runtime : Runtime) (cond : Expr)
    (lower upper : Nat) : Prop :=
  ∀ trace value evaluated,
    Interaction.Executes (Expr.eval context runtime cond).caught trace
      (.ok (.ok (value, evaluated))) →
    value = .word (boolWord (decide (lower ≤ upper)))

theorem bound_read (fuel table context runtime cond reason trace final lower upper)
    (authenticated : AuthenticatesBound context runtime cond lower upper)
    (run : Interaction.Executes (Stmt.eval (fuel + 1) table context runtime
      (.requireStmt cond reason)) trace (.ok (.normal final))) : lower ≤ upper := by
  obtain ⟨value, evaluated, word, expression, read, truth, _⟩ :=
    require_read _ _ _ _ _ _ _ _ run
  have valueEq := authenticated trace value evaluated expression
  rw [valueEq] at read
  cases read
  by_contra denied
  simp [denied, boolWord, wordTruthy, SolidCore.Solidity.Shared.norm] at truth

/-- The arithmetic consequence uses successful guard executions from their
observed subtraces. Canonical minimum getters, operand reads, and the ceiling
result are explicit remaining semantic obligations, rather than QuoteSuccess. -/
theorem funding_from_reads (fuel table context minimumRuntime widthRuntime
    minimumCond widthCond minimumReason widthReason minimumTrace widthTrace
    minimumFinal widthFinal floor minimumRep price supplied amount)
    (positive : 0 < price)
    (minimumReads : AuthenticatesBound context minimumRuntime minimumCond
      (Inv48.minimum floor minimumRep price) supplied)
    (widthReads : AuthenticatesBound context widthRuntime widthCond amount (2^128 - 1))
    (minimumRun : Interaction.Executes (Stmt.eval (fuel + 1) table context minimumRuntime
      (.requireStmt minimumCond minimumReason)) minimumTrace (.ok (.normal minimumFinal)))
    (widthRun : Interaction.Executes (Stmt.eval (fuel + 1) table context widthRuntime
      (.requireStmt widthCond widthReason)) widthTrace (.ok (.normal widthFinal)))
    (canonicalCeiling : amount = Inv03.ceilQuot (supplied * price) (10^18)) :
    floor ≤ supplied ∧ minimumRep ≤ amount ∧
      supplied * price ≤ (2^128 - 1) * 10^18 := by
  exact funding_from_checkpoints _ _ _ _ _ positive
    (bound_read _ _ _ _ _ _ _ _ _ _ minimumReads minimumRun)
    canonicalCeiling (bound_read _ _ _ _ _ _ _ _ _ _ widthReads widthRun)

/-- Recover argument reads, the entered callee, its result and the caller
writeback in order. This applies equally to the quote and canonical Math
callee; the latter's arithmetic specification is deliberately not assumed. -/
theorem internal_call_outcomes (fuel table context runtime targets key arguments trace final)
    (run : Interaction.Executes (Stmt.eval (fuel + 1) table context runtime
      (.internalCall targets key arguments)) trace (.ok (.normal final))) :
    ∃ fn values evaluated entered saved result argumentTrace bodyTrace finishTrace,
      table.lookup? key = some fn ∧
      internalCallEnter? fn values evaluated = some (entered, saved) ∧
      trace = argumentTrace ++ (bodyTrace ++ finishTrace) ∧
      Interaction.Executes (Expr.evalRefArgList context runtime arguments).caught
        argumentTrace (.ok (.ok (values, evaluated))) ∧
      Interaction.Executes (Stmt.eval fuel table {context with checked := true} entered fn.body)
        bodyTrace (.ok result) ∧
      Interaction.Executes (internalCallFinish fn targets saved result)
        finishTrace (.ok (.normal final)) := by
  rw [Stmt.eval] at run
  obtain ⟨args, first, later, split, expression, tail⟩ := normal_bind _ _ _ _ run
  cases args with
  | error err => cases tail
  | ok pair =>
    obtain ⟨values, evaluated⟩ := pair
    dsimp only at tail
    split at tail
    · cases tail
    · rename_i fn found
      split at tail
      · cases tail
      · rename_i entered saved enteredEq
        obtain ⟨result, bodyTrace, finishTrace, bodySplit, bodyRun, finishRun⟩ :=
          normal_bind _ _ _ _ tail
        exact ⟨fn, values, evaluated, entered, saved, result, first, bodyTrace, finishTrace,
          found, enteredEq, split.trans (congrArg (first ++ ·) bodySplit),
          expression, bodyRun, finishRun⟩

/-- The selected body belongs to the currently translated contract, not the
historical helper model. This relation keeps translation failure explicit. -/
def quoteKey := "__internal__quoteReportFunding(uint256,uint256,uint256)#[SolidCore.Solidity.Ty.uint 256, SolidCore.Solidity.Ty.uint 256, SolidCore.Solidity.Ty.uint 256]"

def CurrentQuoteBody (table : FunctionTable) (body : Stmt) : Prop :=
  ∃ model : SolidCore.Solidity.TypeCheck.CheckedContract,
    SolidCore.Solidity.TypeCheck.CheckedInput.contract
      SolidCore.Solidity.Target77_2.importedSourceUnit "SharedPoolPriceFeed" = .ok model ∧
    table = model.core.table ∧
    ∃ fn, model.core.table.lookup? quoteKey = some fn ∧ fn.body = body

theorem current_quote_ordered (fuel table context runtime statements trace final)
    (linked : CurrentQuoteBody table (.block statements))
    (run : Interaction.Executes (Stmt.eval (fuel + 1) table context runtime
      (.block statements)) trace (.ok (.normal final))) :
    CurrentQuoteBody table (.block statements) ∧ ∃ inner, final = inner.popScope ∧
      Ordered fuel table context runtime.pushScope statements trace inner := by
  exact ⟨linked, block_ordered _ _ _ _ _ _ _ run⟩

#print axioms internal_call_outcomes
#print axioms bound_read
#print axioms funding_from_reads
#print axioms ordered_split
#print axioms ordered_checkpoint
#print axioms ordered_of_normal
#print axioms block_ordered
#print axioms require_read
#print axioms current_quote_ordered
end Inv48.MainExecution

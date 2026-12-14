import Inv48OrderedExecution

open SolidCore.Solidity.Source EvmCompiler.Simulation
namespace Inv48.MainExecution

/-- Paths descend only through sequential blocks. A successful normal enclosing
execution therefore reaches every selected checkpoint. -/
def atPath : Stmt → List Nat → Option Stmt
  | stmt, [] => some stmt
  | .block statements, index :: rest => statements[index]?.bind (atPath · rest)
  | _, _ :: _ => none

theorem ordered_at (fuel table context runtime statements trace final) (index : Nat) (stmt)
    (ordered : Ordered fuel table context runtime statements trace final)
    (found : statements[index]? = some stmt) :
    ∃ before after first checkpoint later,
      trace = first ++ (checkpoint ++ later) ∧
      Interaction.Executes (Stmt.eval fuel table context before stmt)
        checkpoint (.ok (.normal after)) := by
  induction index generalizing runtime statements trace with
  | zero =>
    cases ordered with
    | nil => simp at found
    | cons step tail =>
      simp only [List.getElem?_cons_zero, Option.some.injEq] at found
      subst stmt
      exact ⟨_, _, [], _, _, rfl, step⟩
  | succ index ih =>
    cases ordered with
    | nil => simp at found
    | cons step tail =>
      simp only [List.getElem?_cons_succ] at found
      obtain ⟨before, after, first, checkpoint, later, split, run⟩ := ih _ _ _ tail found
      exact ⟨before, after, _, checkpoint, later,
        by rw [split]; exact (List.append_assoc _ _ _).symm, run⟩

theorem path_normal (path : List Nat) (fuel table context runtime body trace final stmt)
    (found : atPath body path = some stmt)
    (run : Interaction.Executes (Stmt.eval fuel table context runtime body)
      trace (.ok (.normal final))) :
    ∃ stepFuel before after first checkpoint later,
      stepFuel + path.length = fuel ∧ trace = first ++ (checkpoint ++ later) ∧
      Interaction.Executes (Stmt.eval stepFuel table context before stmt)
        checkpoint (.ok (.normal after)) := by
  induction path generalizing fuel runtime body trace final with
  | nil =>
    simp only [atPath, Option.some.injEq] at found
    subst stmt
    exact ⟨fuel, runtime, final, [], trace, [], rfl, by simp, run⟩
  | cons index rest ih =>
    cases body <;> try contradiction
    rename_i statements
    cases fuel with
    | zero => rw [Stmt.eval] at run; cases run
    | succ fuel =>
      obtain ⟨inner, _, ordered⟩ := block_ordered _ _ _ _ _ _ _ run
      simp only [atPath] at found
      cases selected : statements[index]? with
      | none => simp [selected] at found
      | some child =>
        simp only [selected, Option.bind_some] at found
        obtain ⟨before, after, first, checkpoint, later, split, childRun⟩ :=
          ordered_at _ _ _ _ _ _ _ _ _ ordered selected
        obtain ⟨stepFuel, entered, exited, a, b, d, fuelEq, childSplit, step⟩ :=
          ih _ _ _ _ _ found childRun
        exact ⟨stepFuel, entered, exited, first ++ a, b, d ++ later,
          by simp only [List.length_cons]; omega,
          by rw [split, childSplit]; simp only [List.append_assoc], step⟩

theorem finish_never_returns (fn targets saved result trace runtime values)
    (run : Interaction.Executes (internalCallFinish fn targets saved result)
      trace (.ok (.returned runtime values))) : False := by
  cases result <;> simp only [internalCallFinish] at run
  all_goals repeat' first | (split at run) | (simp only [internalCallAssign] at run) | cases run

theorem call_never_returns (fuel table context runtime targets key arguments trace final values)
    (run : Interaction.Executes (Stmt.eval (fuel + 1) table context runtime
      (.internalCall targets key arguments)) trace (.ok (.returned final values))) : False := by
  rw [Stmt.eval] at run
  obtain ⟨args, _, _, _, _, tail⟩ := normal_bind _ _ _ _ run
  cases args with
  | error err => cases tail
  | ok pair =>
    obtain ⟨args, evaluated⟩ := pair
    dsimp only at tail
    split at tail
    · cases tail
    · split at tail
      · cases tail
      · obtain ⟨result, _, _, _, _, finishRun⟩ := normal_bind _ _ _ _ tail
        exact finish_never_returns _ _ _ result _ _ _ finishRun

/-- captureReturn cannot fabricate a returned value for an internalCall: the
callee result has already passed through the interpreter's call epilogue. -/
theorem captured_call_normal (fuel table context runtime targets key arguments trace final)
    (run : Interaction.Executes (Stmt.eval (fuel + 2) table context runtime
      (.captureReturn targets (.internalCall targets key arguments))) trace
      (.ok (.normal final))) :
    Interaction.Executes (Stmt.eval (fuel + 1) table context runtime
      (.internalCall targets key arguments)) trace (.ok (.normal final)) := by
  rw [Stmt.eval] at run
  obtain ⟨result, first, later, split, step, tail⟩ := normal_bind _ _ _ _ run
  cases result with
  | normal mid =>
    cases tail
    simp only [List.append_nil] at split
    subst trace
    exact step
  | returned mid values =>
    exact False.elim (call_never_returns _ _ _ _ _ _ _ _ _ _ step)
  | _ => cases tail

/-- The current model's minimum and width sites. These indices select executed
lowered checkpoints, not the high-level Solidity AST. -/
def minimumPath := [4, 0, 3]
def collateralWidthPath := [4, 15]
def repWidthPath := [4, 16]
def haltWidthPath := [4, 17]
def bountyWidthPath := [4, 18]
def mulDivPath := [4, 3, 5]

theorem guard_read_at (path fuel table context runtime body trace final cond reason)
    (found : atPath body path = some (.requireStmt cond reason))
    (run : Interaction.Executes (Stmt.eval fuel table context runtime body)
      trace (.ok (.normal final))) :
    ∃ stepFuel before after first checkpoint later value word,
      stepFuel + 1 + path.length = fuel ∧ trace = first ++ (checkpoint ++ later) ∧
      Interaction.Executes (Stmt.eval (stepFuel + 1) table context before
        (.requireStmt cond reason)) checkpoint (.ok (.normal after)) ∧
      Interaction.Executes (Expr.eval context before cond).caught checkpoint
        (.ok (.ok (value, after))) ∧
      value.expectWord = .ok word ∧ wordTruthy word = true := by
  obtain ⟨stepFuel, before, after, first, checkpoint, later, fuelEq, split, step⟩ :=
    path_normal _ _ _ _ _ _ _ _ _ found run
  cases stepFuel with
  | zero => rw [Stmt.eval] at step; cases step
  | succ n =>
    obtain ⟨value, evaluated, word, expression, read, truth, finalEq⟩ :=
      require_read _ _ _ _ _ _ _ _ step
    subst evaluated
    exact ⟨n, before, after, first, checkpoint, later, value, word,
      fuelEq, split, step, expression, read, truth⟩

/-- The REP amount's actual framed call is recovered from the enclosing quote.
The caller and callee use the same subtrace; no independent mulDiv run is supplied. -/
theorem quote_muldiv_call (n table context runtime body trace final targets key arguments)
    (site : atPath body mulDivPath = some
      (.captureReturn targets (.internalCall targets key arguments)))
    (run : Interaction.Executes (Stmt.eval (n + 5) table context runtime body)
      trace (.ok (.normal final))) :
    ∃ before after first checkpoint later,
      trace = first ++ (checkpoint ++ later) ∧
      Interaction.Executes (Stmt.eval (n + 1) table context before
        (.internalCall targets key arguments)) checkpoint (.ok (.normal after)) := by
  obtain ⟨stepFuel, before, after, first, checkpoint, later, fuelEq, split, step⟩ :=
    path_normal _ _ _ _ _ _ _ _ _ site run
  have eq : stepFuel = n + 2 := by simp only [mulDivPath, List.length_cons, List.length_nil] at fuelEq; omega
  rw [eq] at step
  exact ⟨before, after, first, checkpoint, later, split,
    captured_call_normal _ _ _ _ _ _ _ _ _ step⟩

theorem quote_muldiv_outcomes (n table context runtime body trace final targets key arguments)
    (site : atPath body mulDivPath = some
      (.captureReturn targets (.internalCall targets key arguments)))
    (run : Interaction.Executes (Stmt.eval (n + 5) table context runtime body)
      trace (.ok (.normal final))) :
    ∃ before after fn values evaluated entered saved result first argumentTrace bodyTrace finishTrace later,
      table.lookup? key = some fn ∧
      internalCallEnter? fn values evaluated = some (entered, saved) ∧
      trace = first ++ ((argumentTrace ++ (bodyTrace ++ finishTrace)) ++ later) ∧
      Interaction.Executes (Expr.evalRefArgList context before arguments).caught
        argumentTrace (.ok (.ok (values, evaluated))) ∧
      Interaction.Executes (Stmt.eval n table {context with checked := true} entered fn.body)
        bodyTrace (.ok result) ∧
      Interaction.Executes (internalCallFinish fn targets saved result)
        finishTrace (.ok (.normal after)) := by
  obtain ⟨before, after, first, checkpoint, later, split, call⟩ :=
    quote_muldiv_call _ _ _ _ _ _ _ _ _ _ site run
  obtain ⟨fn, values, evaluated, entered, saved, result, args, bodyTrace, finishTrace,
    found, entry, callSplit, argumentsRun, bodyRun, finishRun⟩ :=
      internal_call_outcomes _ _ _ _ _ _ _ _ _ call
  exact ⟨before, after, fn, values, evaluated, entered, saved, result, first, args, bodyTrace,
    finishTrace, later, found, entry, split.trans (congrArg (fun t => first ++ (t ++ later)) callSplit),
    argumentsRun, bodyRun, finishRun⟩

structure GuardObservation (fuel : Nat) (table : FunctionTable) (context : Context)
    (trace : Interaction.Transcript) (path : List Nat) (cond : Expr) (reason : Option String) where
  stepFuel : Nat
  before : Runtime
  after : Runtime
  first : Interaction.Transcript
  checkpoint : Interaction.Transcript
  later : Interaction.Transcript
  fuelEq : stepFuel + 1 + path.length = fuel
  split : trace = first ++ (checkpoint ++ later)
  run : Interaction.Executes (Stmt.eval (stepFuel + 1) table context before
    (.requireStmt cond reason)) checkpoint (.ok (.normal after))

/-- Canonical-read obligations below refer to this recovered observation from
the given execution, rather than quantifying over unrelated runtime fixtures. -/
noncomputable def recoverGuard (path fuel table context runtime body trace final cond reason)
    (found : atPath body path = some (.requireStmt cond reason))
    (run : Interaction.Executes (Stmt.eval fuel table context runtime body)
      trace (.ok (.normal final))) : GuardObservation fuel table context trace path cond reason :=
  Classical.choice (show Nonempty (GuardObservation fuel table context trace path cond reason) from by
    obtain ⟨stepFuel, before, after, first, checkpoint, later, _, _, fuelEq, split, step, _⟩ :=
      guard_read_at _ _ _ _ _ _ _ _ _ _ found run
    exact ⟨⟨stepFuel, before, after, first, checkpoint, later, fuelEq, split, step⟩⟩)

/-- Funding follows from guard outcomes extracted from one normal quote trace.
The remaining hypotheses name their semantic boundary: canonical minimum
reads, the observed REP field, and the canonical ceiling callee. The latter is
not a theorem about the current registered Math body in this module. -/
theorem quote_funding (fuel table context runtime body trace final
    minimumCond minimumReason repCond repReason floor minimumRep price supplied amount)
    (linked : CurrentQuoteBody table body)
    (minimumSite : atPath body minimumPath = some (.requireStmt minimumCond minimumReason))
    (repSite : atPath body repWidthPath = some (.requireStmt repCond repReason))
    (run : Interaction.Executes (Stmt.eval fuel table context runtime body)
      trace (.ok (.normal final)))
    (positive : 0 < price)
    (canonicalMinimumReads : AuthenticatesBound context
      (recoverGuard minimumPath fuel table context runtime body trace final minimumCond minimumReason
        minimumSite run).before minimumCond (Inv48.minimum floor minimumRep price) supplied)
    (canonicalRepFieldReads : AuthenticatesBound context
      (recoverGuard repWidthPath fuel table context runtime body trace final repCond repReason
        repSite run).before repCond amount (2^128 - 1))
    (canonicalCeilingCallee : amount = Inv03.ceilQuot (supplied * price) (10^18)) :
    CurrentQuoteBody table body ∧ floor ≤ supplied ∧ minimumRep ≤ amount ∧
      supplied * price ≤ (2^128 - 1) * 10^18 := by
  let minimumCut := recoverGuard minimumPath fuel table context runtime body trace final
    minimumCond minimumReason minimumSite run
  let repCut := recoverGuard repWidthPath fuel table context runtime body trace final
    repCond repReason repSite run
  refine ⟨linked, funding_from_checkpoints _ _ _ _ _ positive ?_ canonicalCeilingCallee ?_⟩
  · exact bound_read minimumCut.stepFuel table context minimumCut.before minimumCond minimumReason
      minimumCut.checkpoint minimumCut.after _ _ canonicalMinimumReads minimumCut.run
  · exact bound_read repCut.stepFuel table context repCut.before repCond repReason
      repCut.checkpoint repCut.after _ _ canonicalRepFieldReads repCut.run

/-- Executable authentication of the site parameters used above. This is a
runner gate, not a substitute for kernel-checked execution decomposition or a
proof of the canonical getter/Math/world specifications. -/
def widthSite (index bits : Nat) (message : String) : Option Stmt → Bool
  | some (.requireStmt
      (.binary .le (.castOp .uintCleanup 256 (.index (.var "quote") (.word field)))
        (.castOp .uintCleanup 256 (.word bound))) (some reason)) =>
      field == index && bound == 2^bits - 1 && reason == message
  | _ => false

def currentSites (body : Stmt) : Bool :=
  let minimumOK := match atPath body minimumPath with
    | some (.requireStmt (.binary .ge
        (.castOp .uintCleanup 256 (.var "requestedInitialAttoWeth"))
        (.castOp .uintCleanup 256 (.var "#view42986")))
        (some "Report funding below minimum")) => true
    | _ => false
  let bountyOK := match atPath body bountyWidthPath with
    | some (.requireStmt (.binary .le
        (.castOp .uintCleanup 256 (.var "bountyAttoEth"))
        (.castOp .uintCleanup 256 (.word bound)))
        (some "Oracle settler reward exceeds uint96 maximum")) => bound == 2^96 - 1
    | _ => false
  let ceilingOK := match atPath body mulDivPath with
    | some (.captureReturn ["_ret___library_Math_mulDiv_overload_1_0"]
        (.internalCall ["_ret___library_Math_mulDiv_overload_1_0"] key
          [.var "_ic_arg_0", .var "_ic_arg_1", .var "_ic_arg_2", .var "_ic_arg_3"])) =>
        key == "__internal___library_Math_mulDiv_overload_1(uint256,uint256,uint256,uint8)#[SolidCore.Solidity.Ty.uint 256,\n SolidCore.Solidity.Ty.uint 256,\n SolidCore.Solidity.Ty.uint 256,\n SolidCore.Solidity.Ty.enum { segments := [\"Math\", \"Rounding\"] } 3]"
    | _ => false
  minimumOK && bountyOK && ceilingOK &&
    widthSite 0 128 "WETH report exceeds uint128" (atPath body collateralWidthPath) &&
    widthSite 1 128 "REP report exceeds uint128" (atPath body repWidthPath) &&
    widthSite 2 128 "Oracle escalation halt amount exceeds uint128 maximum" (atPath body haltWidthPath)

#eval match SolidCore.Solidity.TypeCheck.CheckedInput.contract
    SolidCore.Solidity.Target77_2.importedSourceUnit "SharedPoolPriceFeed" with
  | .error _ => "FAIL current quote translation"
  | .ok model => match model.core.table.lookup? quoteKey with
    | none => "FAIL current quote registration"
    | some fn => if currentSites fn.body then "CURRENT_QUOTE_SITES_PASS" else "FAIL current quote sites"

#print axioms quote_muldiv_outcomes
#print axioms quote_muldiv_call
#print axioms quote_funding
#print axioms captured_call_normal
#print axioms ordered_at
#print axioms path_normal
#print axioms guard_read_at
end Inv48.MainExecution

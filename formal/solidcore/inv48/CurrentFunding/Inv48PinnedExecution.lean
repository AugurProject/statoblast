import Inv48QuoteExecution

open SolidCore.Solidity.Source EvmCompiler.Simulation
namespace Inv48.MainExecution

def pinnedMinimumCond : Expr :=
  .binary .ge (.castOp .uintCleanup 256 (.var "requestedInitialAttoWeth"))
    (.castOp .uintCleanup 256 (.var "#view42986"))

def pinnedRepCond : Expr :=
  .binary .le (.castOp .uintCleanup 256 (.index (.var "quote") (.word 1)))
    (.castOp .uintCleanup 256 (.word (2^128 - 1)))

/-- The gate's pattern matching authenticates the exact guard syntax, rather
than an arbitrary comparison supplied separately to the funding theorem. -/
theorem width_site_sound (site : Option Stmt) (index bits : Nat) (message : String)
    (valid : widthSite index bits message site = true) :
    site = some (.requireStmt
      (.binary .le (.castOp .uintCleanup 256 (.index (.var "quote") (.word index)))
        (.castOp .uintCleanup 256 (.word (2^bits - 1)))) (some message)) := by
  unfold widthSite at valid
  split at valid
  · rename_i field bound reason eq
    simp only [Bool.and_eq_true, beq_iff_eq] at valid
    obtain ⟨⟨fieldEq, boundEq⟩, reasonEq⟩ := valid
    simp only [fieldEq, boundEq, reasonEq]
  · contradiction

/-- Kernel interpretation of the existing executable site gate. The gate is
still an explicit authentication premise: CheckedInput translation is opaque
and an executable PASS alone is not a kernel equality. -/
theorem pinned_guard_sites (body : Stmt) (valid : currentSites body = true) :
    atPath body minimumPath = some (.requireStmt pinnedMinimumCond
      (some "Report funding below minimum")) ∧
    atPath body repWidthPath = some (.requireStmt pinnedRepCond
      (some "REP report exceeds uint128")) := by
  unfold currentSites at valid
  simp only [Bool.and_eq_true] at valid
  obtain ⟨⟨⟨⟨⟨minimumOK, _⟩, _⟩, _⟩, repOK⟩, _⟩ := valid
  constructor
  · split at minimumOK
    · assumption
    · contradiction
  · exact width_site_sound _ _ _ _ repOK

/-- Specialization removes the arbitrary minimum/REP source-site parameters.
It retains the unresolved arithmetic and canonical-world obligations openly. -/
theorem pinned_quote_funding (fuel table context runtime body trace final
    floor minimumRep price supplied amount)
    (linked : CurrentQuoteBody table body)
    (sites : currentSites body = true)
    (run : Interaction.Executes (Stmt.eval fuel table context runtime body)
      trace (.ok (.normal final)))
    (positive : 0 < price)
    (canonicalMinimumReads : AuthenticatesBound context
      (recoverGuard minimumPath fuel table context runtime body trace final pinnedMinimumCond
        (some "Report funding below minimum") (pinned_guard_sites body sites).1 run).before
      pinnedMinimumCond (Inv48.minimum floor minimumRep price) supplied)
    (canonicalRepFieldReads : AuthenticatesBound context
      (recoverGuard repWidthPath fuel table context runtime body trace final pinnedRepCond
        (some "REP report exceeds uint128") (pinned_guard_sites body sites).2 run).before
      pinnedRepCond amount (2^128 - 1))
    (canonicalCeilingCallee : amount = Inv03.ceilQuot (supplied * price) (10^18)) :
    CurrentQuoteBody table body ∧ floor ≤ supplied ∧ minimumRep ≤ amount ∧
      supplied * price ≤ (2^128 - 1) * 10^18 :=
  quote_funding _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ linked
    (pinned_guard_sites body sites).1 (pinned_guard_sites body sites).2 run positive
    canonicalMinimumReads canonicalRepFieldReads canonicalCeilingCallee

/-- The production enum declares Ceil at ordinal one, not an assumed flag
chosen only to match the mathematical specification. -/
theorem production_rounding_enum :
    SolidCore.Solidity.Target77_2.importedContractDecl29.items[0]? =
      some (.enumDecl { name := "Rounding", cases := ["Floor", "Ceil", "Trunc", "Expand"] }) := by rfl

def pinnedMathKey := "__internal___library_Math_mulDiv_overload_1(uint256,uint256,uint256,uint8)#[SolidCore.Solidity.Ty.uint 256,\n SolidCore.Solidity.Ty.uint 256,\n SolidCore.Solidity.Ty.uint 256,\n SolidCore.Solidity.Ty.enum { segments := [\"Math\", \"Rounding\"] } 3]"

def pinnedTargets : List String := ["_ret___library_Math_mulDiv_overload_1_0"]
def pinnedArguments : List Expr :=
  [.var "_ic_arg_0", .var "_ic_arg_1", .var "_ic_arg_2", .var "_ic_arg_3"]

theorem pinned_call_site (body : Stmt) (valid : currentSites body = true) :
    atPath body mulDivPath = some (.captureReturn pinnedTargets
      (.internalCall pinnedTargets pinnedMathKey pinnedArguments)) := by
  unfold currentSites at valid
  simp only [Bool.and_eq_true] at valid
  obtain ⟨⟨⟨⟨⟨_, _⟩, ceilingOK⟩, _⟩, _⟩, _⟩ := valid
  split at ceilingOK
  · rename_i selected key shape
    simp only [beq_iff_eq] at ceilingOK
    simpa only [ceilingOK, pinnedTargets, pinnedMathKey, pinnedArguments] using shape
  · contradiction

/-- Additional executable authentication of the REP pipeline: the production
lowering feeds collateral, price, precision and the Ceil enum into the call,
then copies its return through the hoisted local into quote field one. -/
def repPipelineSites (body : Stmt) : Bool :=
  let operands := match atPath body [4, 3] with
    | some (.block [
        .varDecl .uint256 "_ic_arg_0" (some (.castOp .uintCleanup 256
          (.index (.var "quote") (.word 0)))),
        .varDecl .uint256 "_ic_arg_1" (some (.castOp .uintCleanup 256
          (.var "proposedRepPerEthPrice"))),
        .varDecl .uint256 "_ic_arg_2" (some (.ternary (.word 1)
          (.word 1000000000000000000) (.word 1000000000000000000))),
        .varDecl .uint256 "_ic_arg_3" (some (.enumFromUInt 3
          (.castOp .uintCleanup 256 (.word 1)))),
        .varDecl .uint256 "_ret___library_Math_mulDiv_overload_1_0" none,
        .captureReturn ["_ret___library_Math_mulDiv_overload_1_0"]
          (.internalCall ["_ret___library_Math_mulDiv_overload_1_0"] _
            [.var "_ic_arg_0", .var "_ic_arg_1", .var "_ic_arg_2", .var "_ic_arg_3"]),
        .assign (.var "_sol_hoist_0") (.var "_ret___library_Math_mulDiv_overload_1_0")]) => true
    | _ => false
  let writeback := match atPath body [4, 4] with
    | some (.assign (.index (.var "quote") (.word 1))
        (.castOp .uintCleanup 256 (.castOp .uintCast 256 (.var "_sol_hoist_0")))) => true
    | _ => false
  currentSites body && operands && writeback

#eval match SolidCore.Solidity.TypeCheck.CheckedInput.contract
    SolidCore.Solidity.Target77_2.importedSourceUnit "SharedPoolPriceFeed" with
  | .error _ => "FAIL pinned REP translation"
  | .ok model => match model.core.table.lookup? quoteKey with
    | none => "FAIL pinned REP registration"
    | some fn => if repPipelineSites fn.body then "PINNED_REP_PIPELINE_PASS"
      else "FAIL pinned REP pipeline"

/-- Coercion is part of the call boundary: a normal callee collects named
returns, while an explicit nonempty return is coerced before writeback. -/
def CalleeReturn (fn : InternalFunction) (result : Result)
    (callee : Runtime) (values : List Value) : Prop :=
  match result with
  | .normal runtime => callee = runtime ∧ collectReturnBindingsRef fn.returns runtime = .ok values
  | .returned runtime raw => callee = runtime ∧
      (if raw.isEmpty then collectReturnBindingsRef fn.returns runtime
        else coerceReturnBindingsRef fn.returns runtime raw) = .ok values
  | _ => False

theorem assign_normal_writeback (runtime targets values trace after)
    (nonempty : targets.isEmpty = false)
    (run : Interaction.Executes (internalCallAssign runtime targets values)
      trace (.ok (.normal after))) :
    trace = [] ∧ runtime.assignNamedValuesRef? targets values = some after := by
  unfold internalCallAssign at run
  rw [nonempty] at run
  simp only [Bool.false_eq_true, ite_false] at run
  split at run
  · rename_i updated assigned
    cases run
    exact ⟨rfl, assigned⟩
  · cases run

/-- Successful finish cannot fabricate a value, skip coercion, or discard a
nonempty target list. This includes implicit named returns. -/
theorem finish_normal_writeback (fn targets saved result trace after)
    (nonempty : targets.isEmpty = false)
    (run : Interaction.Executes (internalCallFinish fn targets saved result)
      trace (.ok (.normal after))) :
    ∃ callee values, CalleeReturn fn result callee values ∧ trace = [] ∧
      ({callee with locals := saved} : Runtime).assignNamedValuesRef? targets values = some after := by
  cases result with
  | normal runtime =>
    simp only [internalCallFinish] at run
    cases collected : collectReturnBindingsRef fn.returns runtime with
    | error err => rw [collected] at run; cases run
    | ok values =>
      rw [collected] at run
      exact ⟨runtime, values, ⟨rfl, collected⟩,
        assign_normal_writeback _ _ _ _ _ nonempty run⟩
  | returned runtime raw =>
    simp only [internalCallFinish] at run
    cases collected : (if raw.isEmpty then collectReturnBindingsRef fn.returns runtime
        else coerceReturnBindingsRef fn.returns runtime raw) with
    | error err => rw [collected] at run; cases run
    | ok values =>
      rw [collected] at run
      exact ⟨runtime, values, ⟨rfl, collected⟩,
        assign_normal_writeback _ _ _ _ _ nonempty run⟩
  | _ => cases run

/-- The assigned values come from the very callee execution selected out of
the enclosing quote trace. The epilogue has no interactions and restores the
saved caller locals before its reference-aware target assignment. -/
theorem quote_muldiv_writeback (n table context runtime body trace final targets key arguments)
    (site : atPath body mulDivPath = some
      (.captureReturn targets (.internalCall targets key arguments)))
    (nonempty : targets.isEmpty = false)
    (run : Interaction.Executes (Stmt.eval (n + 5) table context runtime body)
      trace (.ok (.normal final))) :
    ∃ before after fn values evaluated entered saved result callee returned
        first argumentTrace bodyTrace later,
      table.lookup? key = some fn ∧
      internalCallEnter? fn values evaluated = some (entered, saved) ∧
      trace = first ++ ((argumentTrace ++ bodyTrace) ++ later) ∧
      Interaction.Executes (Expr.evalRefArgList context before arguments).caught
        argumentTrace (.ok (.ok (values, evaluated))) ∧
      Interaction.Executes (Stmt.eval n table {context with checked := true} entered fn.body)
        bodyTrace (.ok result) ∧
      CalleeReturn fn result callee returned ∧
      ({callee with locals := saved} : Runtime).assignNamedValuesRef? targets returned = some after := by
  obtain ⟨before, after, fn, values, evaluated, entered, saved, result, first,
    argumentTrace, bodyTrace, finishTrace, later, found, entry, split, args, calleeRun, finish⟩ :=
    quote_muldiv_outcomes _ _ _ _ _ _ _ _ _ _ site run
  obtain ⟨callee, returned, collected, finishEmpty, assigned⟩ :=
    finish_normal_writeback _ _ _ _ _ _ nonempty finish
  subst finishTrace
  simp only [List.append_nil] at split
  exact ⟨before, after, fn, values, evaluated, entered, saved, result, callee, returned,
    first, argumentTrace, bodyTrace, later, found, entry, split, args, calleeRun, collected, assigned⟩

#print axioms pinned_call_site
#print axioms quote_muldiv_writeback
#print axioms assign_normal_writeback
#print axioms finish_normal_writeback
#print axioms width_site_sound
#print axioms pinned_guard_sites
#print axioms pinned_quote_funding
#print axioms production_rounding_enum
end Inv48.MainExecution

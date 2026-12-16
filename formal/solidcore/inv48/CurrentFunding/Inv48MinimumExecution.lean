import Inv48QuoteSuffix
open SolidCore.Solidity.Source EvmCompiler.Simulation
namespace Inv48.MainExecution
set_option maxRecDepth 65536
set_option maxHeartbeats 4000000

/-- Exact lowered minimum body, including both guards and the observed token
minimum, Ceil mulDiv and Math.max call sites. -/
def observedMinimumBody : Stmt :=
Stmt.block
            [Stmt.assign
               (LValue.var "proposedRepPerEthPrice")
               (Expr.castOp
                 (CastKind.uintCleanup)
                 256
                 (Expr.var "proposedRepPerEthPrice")),
             Stmt.skip,
             Stmt.block
               [Stmt.requireStmt
                  (Expr.binary
                    (BinaryOp.ne)
                    (Expr.castOp
                      (CastKind.uintCleanup)
                      256
                      (Expr.var "proposedRepPerEthPrice"))
                    (Expr.word 0))
                  (some "Initial oracle price zero"),
                Stmt.block
                  [Stmt.varDecl (Ty.uint256) "_sol_hoist_0" none,
                   Stmt.block
                     [Stmt.varDecl
                        (Ty.uint256)
                        "_ic_arg_0"
                        (some (Expr.castOp
                           (CastKind.uintCleanup)
                           256
                           (Expr.var "proposedRepPerEthPrice"))),
                      Stmt.varDecl
                        (Ty.uint256)
                        "_ic_arg_1"
                        (some (Expr.castOp
                           (CastKind.uintCleanup)
                           256
                           (Expr.immutable "targetPriceErrorForDispute"))),
                      Stmt.varDecl
                        (Ty.uint256)
                        "_ret___library_OraclePriceMath_liquidationPrice_0"
                        none,
                      Stmt.captureReturn
                        ["_ret___library_OraclePriceMath_liquidationPrice_0"]
                        (Stmt.internalCall
                          ["_ret___library_OraclePriceMath_liquidationPrice_0"]
                          "__internal___library_OraclePriceMath_liquidationPrice(uint256,uint256)#[SolidCore.Solidity.Ty.uint 256, SolidCore.Solidity.Ty.uint 256]"
                          [Expr.var "_ic_arg_0",
                           Expr.var "_ic_arg_1"]),
                      Stmt.assign
                        (LValue.var "_sol_hoist_0")
                        (Expr.var "_ret___library_OraclePriceMath_liquidationPrice_0")],
                   Stmt.varDecl
                     (Ty.uint256)
                     "#view42510"
                     (some (Expr.castOp
                        (CastKind.uintCleanup)
                        256
                        (Expr.castOp
                          (CastKind.uintCast)
                          256
                          (Expr.var "_sol_hoist_0")))),
                   Stmt.requireStmt
                     (Expr.binary
                       (BinaryOp.ne)
                       (Expr.castOp
                         (CastKind.uintCleanup)
                         256
                         (Expr.var "#view42510"))
                       (Expr.word 0))
                     (some "Oracle liquidation price is zero")],
                Stmt.varDecl (Ty.uint256) "_sol_hoist_0" none,
                Stmt.block
                  [Stmt.varDecl
                     (Ty.uint256)
                     "_ret_minimumToken1ReportAttoEth_0"
                     none,
                   Stmt.captureReturn
                     ["_ret_minimumToken1ReportAttoEth_0"]
                     (Stmt.internalCall
                       ["_ret_minimumToken1ReportAttoEth_0"]
                       "__internal_minimumToken1ReportAttoEth()#[]"
                       []),
                   Stmt.assign
                     (LValue.var "_sol_hoist_0")
                     (Expr.var "_ret_minimumToken1ReportAttoEth_0")],
                Stmt.varDecl (Ty.uint256) "_sol_hoist_1" none,
                Stmt.block
                  [Stmt.varDecl
                     (Ty.uint256)
                     "_ret_minimumToken2ReportAttoRep_0"
                     none,
                   Stmt.captureReturn
                     ["_ret_minimumToken2ReportAttoRep_0"]
                     (Stmt.internalCall
                       ["_ret_minimumToken2ReportAttoRep_0"]
                       "__internal_minimumToken2ReportAttoRep()#[]"
                       []),
                   Stmt.assign
                     (LValue.var "_sol_hoist_1")
                     (Expr.var "_ret_minimumToken2ReportAttoRep_0")],
                Stmt.varDecl (Ty.uint256) "_sol_hoist_2" none,
                Stmt.block
                  [Stmt.varDecl
                     (Ty.uint256)
                     "_ic_arg_0"
                     (some (Expr.castOp
                        (CastKind.uintCleanup)
                        256
                        (Expr.var "_sol_hoist_1"))),
                   Stmt.varDecl
                     (Ty.uint256)
                     "_ic_arg_1"
                     (some (Expr.ternary
                        (Expr.word 1)
                        (Expr.word 1000000000000000000)
                        (Expr.word 1000000000000000000))),
                   Stmt.varDecl
                     (Ty.uint256)
                     "_ic_arg_2"
                     (some (Expr.castOp
                        (CastKind.uintCleanup)
                        256
                        (Expr.var "proposedRepPerEthPrice"))),
                   Stmt.varDecl
                     (Ty.uint256)
                     "_ic_arg_3"
                     (some (Expr.enumFromUInt
                        3
                        (Expr.castOp
                          (CastKind.uintCleanup)
                          256
                          (Expr.word 1)))),
                   Stmt.varDecl
                     (Ty.uint256)
                     "_ret___library_Math_mulDiv_overload_1_0"
                     none,
                   Stmt.captureReturn
                     ["_ret___library_Math_mulDiv_overload_1_0"]
                     (Stmt.internalCall
                       ["_ret___library_Math_mulDiv_overload_1_0"]
                       "__internal___library_Math_mulDiv_overload_1(uint256,uint256,uint256,uint8)#[SolidCore.Solidity.Ty.uint 256,\n SolidCore.Solidity.Ty.uint 256,\n SolidCore.Solidity.Ty.uint 256,\n SolidCore.Solidity.Ty.enum { segments := [\"Math\", \"Rounding\"] } 3]"
                       [Expr.var "_ic_arg_0",
                        Expr.var "_ic_arg_1",
                        Expr.var "_ic_arg_2",
                        Expr.var "_ic_arg_3"]),
                   Stmt.assign
                     (LValue.var "_sol_hoist_2")
                     (Expr.var "_ret___library_Math_mulDiv_overload_1_0")],
                Stmt.varDecl (Ty.uint256) "_sol_hoist_3" none,
                Stmt.block
                  [Stmt.varDecl
                     (Ty.uint256)
                     "_ic_arg_0"
                     (some (Expr.castOp
                        (CastKind.uintCleanup)
                        256
                        (Expr.var "_sol_hoist_0"))),
                   Stmt.varDecl
                     (Ty.uint256)
                     "_ic_arg_1"
                     (some (Expr.castOp
                        (CastKind.uintCleanup)
                        256
                        (Expr.castOp
                          (CastKind.uintCast)
                          256
                          (Expr.var "_sol_hoist_2")))),
                   Stmt.varDecl
                     (Ty.uint256)
                     "_ret___library_Math_max_0"
                     none,
                   Stmt.captureReturn
                     ["_ret___library_Math_max_0"]
                     (Stmt.internalCall
                       ["_ret___library_Math_max_0"]
                       "__internal___library_Math_max(uint256,uint256)#[SolidCore.Solidity.Ty.uint 256, SolidCore.Solidity.Ty.uint 256]"
                       [Expr.var "_ic_arg_0",
                        Expr.var "_ic_arg_1"]),
                   Stmt.assign
                     (LValue.var "_sol_hoist_3")
                     (Expr.var "_ret___library_Math_max_0")],
                Stmt.returnValues
                  [Expr.castOp
                     (CastKind.uintCleanup)
                     256
                     (Expr.castOp
                       (CastKind.uintCast)
                       256
                       (Expr.var "_sol_hoist_3"))]]]

/-- Authenticate the entire nested body, rather than a detached arithmetic fixture. -/
def observedMinimumSites (body : Stmt) : Bool :=
  match body with
  | Stmt.block
            [Stmt.assign
               (LValue.var "proposedRepPerEthPrice")
               (Expr.castOp
                 (CastKind.uintCleanup)
                 256
                 (Expr.var "proposedRepPerEthPrice")),
             Stmt.skip,
             Stmt.block
               [Stmt.requireStmt
                  (Expr.binary
                    (BinaryOp.ne)
                    (Expr.castOp
                      (CastKind.uintCleanup)
                      256
                      (Expr.var "proposedRepPerEthPrice"))
                    (Expr.word 0))
                  (some "Initial oracle price zero"),
                Stmt.block
                  [Stmt.varDecl (Ty.uint256) "_sol_hoist_0" none,
                   Stmt.block
                     [Stmt.varDecl
                        (Ty.uint256)
                        "_ic_arg_0"
                        (some (Expr.castOp
                           (CastKind.uintCleanup)
                           256
                           (Expr.var "proposedRepPerEthPrice"))),
                      Stmt.varDecl
                        (Ty.uint256)
                        "_ic_arg_1"
                        (some (Expr.castOp
                           (CastKind.uintCleanup)
                           256
                           (Expr.immutable "targetPriceErrorForDispute"))),
                      Stmt.varDecl
                        (Ty.uint256)
                        "_ret___library_OraclePriceMath_liquidationPrice_0"
                        none,
                      Stmt.captureReturn
                        ["_ret___library_OraclePriceMath_liquidationPrice_0"]
                        (Stmt.internalCall
                          ["_ret___library_OraclePriceMath_liquidationPrice_0"]
                          "__internal___library_OraclePriceMath_liquidationPrice(uint256,uint256)#[SolidCore.Solidity.Ty.uint 256, SolidCore.Solidity.Ty.uint 256]"
                          [Expr.var "_ic_arg_0",
                           Expr.var "_ic_arg_1"]),
                      Stmt.assign
                        (LValue.var "_sol_hoist_0")
                        (Expr.var "_ret___library_OraclePriceMath_liquidationPrice_0")],
                   Stmt.varDecl
                     (Ty.uint256)
                     "#view42510"
                     (some (Expr.castOp
                        (CastKind.uintCleanup)
                        256
                        (Expr.castOp
                          (CastKind.uintCast)
                          256
                          (Expr.var "_sol_hoist_0")))),
                   Stmt.requireStmt
                     (Expr.binary
                       (BinaryOp.ne)
                       (Expr.castOp
                         (CastKind.uintCleanup)
                         256
                         (Expr.var "#view42510"))
                       (Expr.word 0))
                     (some "Oracle liquidation price is zero")],
                Stmt.varDecl (Ty.uint256) "_sol_hoist_0" none,
                Stmt.block
                  [Stmt.varDecl
                     (Ty.uint256)
                     "_ret_minimumToken1ReportAttoEth_0"
                     none,
                   Stmt.captureReturn
                     ["_ret_minimumToken1ReportAttoEth_0"]
                     (Stmt.internalCall
                       ["_ret_minimumToken1ReportAttoEth_0"]
                       "__internal_minimumToken1ReportAttoEth()#[]"
                       []),
                   Stmt.assign
                     (LValue.var "_sol_hoist_0")
                     (Expr.var "_ret_minimumToken1ReportAttoEth_0")],
                Stmt.varDecl (Ty.uint256) "_sol_hoist_1" none,
                Stmt.block
                  [Stmt.varDecl
                     (Ty.uint256)
                     "_ret_minimumToken2ReportAttoRep_0"
                     none,
                   Stmt.captureReturn
                     ["_ret_minimumToken2ReportAttoRep_0"]
                     (Stmt.internalCall
                       ["_ret_minimumToken2ReportAttoRep_0"]
                       "__internal_minimumToken2ReportAttoRep()#[]"
                       []),
                   Stmt.assign
                     (LValue.var "_sol_hoist_1")
                     (Expr.var "_ret_minimumToken2ReportAttoRep_0")],
                Stmt.varDecl (Ty.uint256) "_sol_hoist_2" none,
                Stmt.block
                  [Stmt.varDecl
                     (Ty.uint256)
                     "_ic_arg_0"
                     (some (Expr.castOp
                        (CastKind.uintCleanup)
                        256
                        (Expr.var "_sol_hoist_1"))),
                   Stmt.varDecl
                     (Ty.uint256)
                     "_ic_arg_1"
                     (some (Expr.ternary
                        (Expr.word 1)
                        (Expr.word 1000000000000000000)
                        (Expr.word 1000000000000000000))),
                   Stmt.varDecl
                     (Ty.uint256)
                     "_ic_arg_2"
                     (some (Expr.castOp
                        (CastKind.uintCleanup)
                        256
                        (Expr.var "proposedRepPerEthPrice"))),
                   Stmt.varDecl
                     (Ty.uint256)
                     "_ic_arg_3"
                     (some (Expr.enumFromUInt
                        3
                        (Expr.castOp
                          (CastKind.uintCleanup)
                          256
                          (Expr.word 1)))),
                   Stmt.varDecl
                     (Ty.uint256)
                     "_ret___library_Math_mulDiv_overload_1_0"
                     none,
                   Stmt.captureReturn
                     ["_ret___library_Math_mulDiv_overload_1_0"]
                     (Stmt.internalCall
                       ["_ret___library_Math_mulDiv_overload_1_0"]
                       "__internal___library_Math_mulDiv_overload_1(uint256,uint256,uint256,uint8)#[SolidCore.Solidity.Ty.uint 256,\n SolidCore.Solidity.Ty.uint 256,\n SolidCore.Solidity.Ty.uint 256,\n SolidCore.Solidity.Ty.enum { segments := [\"Math\", \"Rounding\"] } 3]"
                       [Expr.var "_ic_arg_0",
                        Expr.var "_ic_arg_1",
                        Expr.var "_ic_arg_2",
                        Expr.var "_ic_arg_3"]),
                   Stmt.assign
                     (LValue.var "_sol_hoist_2")
                     (Expr.var "_ret___library_Math_mulDiv_overload_1_0")],
                Stmt.varDecl (Ty.uint256) "_sol_hoist_3" none,
                Stmt.block
                  [Stmt.varDecl
                     (Ty.uint256)
                     "_ic_arg_0"
                     (some (Expr.castOp
                        (CastKind.uintCleanup)
                        256
                        (Expr.var "_sol_hoist_0"))),
                   Stmt.varDecl
                     (Ty.uint256)
                     "_ic_arg_1"
                     (some (Expr.castOp
                        (CastKind.uintCleanup)
                        256
                        (Expr.castOp
                          (CastKind.uintCast)
                          256
                          (Expr.var "_sol_hoist_2")))),
                   Stmt.varDecl
                     (Ty.uint256)
                     "_ret___library_Math_max_0"
                     none,
                   Stmt.captureReturn
                     ["_ret___library_Math_max_0"]
                     (Stmt.internalCall
                       ["_ret___library_Math_max_0"]
                       "__internal___library_Math_max(uint256,uint256)#[SolidCore.Solidity.Ty.uint 256, SolidCore.Solidity.Ty.uint 256]"
                       [Expr.var "_ic_arg_0",
                        Expr.var "_ic_arg_1"]),
                   Stmt.assign
                     (LValue.var "_sol_hoist_3")
                     (Expr.var "_ret___library_Math_max_0")],
                Stmt.returnValues
                  [Expr.castOp
                     (CastKind.uintCleanup)
                     256
                     (Expr.castOp
                       (CastKind.uintCast)
                       256
                       (Expr.var "_sol_hoist_3"))]]] => true
  | _ => false

theorem observed_minimum_source (body : Stmt) (sites : observedMinimumSites body=true) :
    body=observedMinimumBody := by
  unfold observedMinimumSites at sites
  split at sites
  · rfl
  · contradiction

/-- The non-returning grammar actually used before the minimum's final return. -/
inductive MinimumPrelude : Stmt → Prop
  | skip : MinimumPrelude .skip
  | declaration (ty name init) : MinimumPrelude (.varDecl ty name init)
  | assignment (name expr) : MinimumPrelude (.assign (.var name) expr)
  | guard (cond reason) : MinimumPrelude (.requireStmt cond reason)
  | capture (targets stmt) : MinimumPrelude (.captureReturn targets stmt)
  | block (statements) (children : ∀ stmt ∈ statements, MinimumPrelude stmt) :
      MinimumPrelude (.block statements)

/-- The prelude grammar excludes an early return even when a helper itself
returns: captureReturn consumes that helper result at its actual boundary. -/
theorem minimum_prelude_never_returns (fuel table context runtime stmt trace final values)
    (grammar : MinimumPrelude stmt)
    (run : Interaction.Executes (Stmt.eval fuel table context runtime stmt)
      trace (.ok (.returned final values))) : False := by
  induction fuel generalizing runtime stmt trace final values with
  | zero => rw [Stmt.eval] at run; cases run
  | succ fuel ih =>
    cases grammar with
    | skip => rw [Stmt.eval] at run; cases run
    | declaration ty name init =>
      cases init <;> rw [Stmt.eval] at run
      · cases run
      · obtain ⟨value,_,_,_,_,tail⟩ := normal_bind _ _ _ _ run
        cases value with
        | error err => cases tail
        | ok pair =>
          dsimp only at tail
          split at tail <;> cases tail
    | assignment name expr =>
      rw [Stmt.eval] at run
      dsimp only at run
      repeat' first
        | split at run
        | obtain ⟨value,_,_,_,_,run⟩ := normal_bind _ _ _ _ run
        | cases run
    | guard cond reason =>
      rw [Stmt.eval] at run
      obtain ⟨value,_,_,_,_,tail⟩ := normal_bind _ _ _ _ run
      cases value with
      | error err => cases tail
      | ok pair =>
        dsimp only at tail
        repeat' first | split at tail | cases tail
    | capture targets stmt =>
      rw [Stmt.eval] at run
      obtain ⟨value,_,_,_,_,tail⟩ := normal_bind _ _ _ _ run
      cases value <;> dsimp only at tail
      all_goals repeat' first | split at tail | cases tail
    | block statements children =>
      obtain ⟨inner,_,actual⟩ := block_returned _ _ _ _ _ _ _ _ run
      obtain ⟨prelude,selected,suffix,before,first,checkpoint,shape,_,_,step⟩ :=
        ordered_before_return _ _ _ _ _ _ _ _ actual
      exact ih _ _ _ _ _ (children selected (by rw [shape]; simp)) step

#print axioms observed_minimum_source
#print axioms minimum_prelude_never_returns

/-- Actual statements in the innermost minimum block. -/
def observedMinimumStatements : List Stmt :=
  match observedMinimumBody with
  | .block [_,_,.block statements] => statements
  | _ => []

def observedMinimumOuterPrefix : List Stmt := [
  .assign (.var "proposedRepPerEthPrice") (.castOp .uintCleanup 256 (.var "proposedRepPerEthPrice")),.skip]

def observedMinimumPrefix := observedMinimumStatements.dropLast

def observedMinimumReturn : Stmt := .returnValues [
  .castOp .uintCleanup 256 (.castOp .uintCast 256 (.var "_sol_hoist_3"))]

theorem observed_minimum_terminal :
    observedMinimumStatements=observedMinimumPrefix ++ [observedMinimumReturn] := by rfl

theorem observed_minimum_prefix_syntax :
    ∀ stmt ∈ observedMinimumPrefix, MinimumPrelude stmt := by
  intro stmt member
  simp only [observedMinimumPrefix,observedMinimumStatements,observedMinimumBody,
    List.dropLast] at member
  aesop (add safe constructors MinimumPrelude)

/-- The minimum's successful final return entails execution of every actual
preceding statement; an internal helper's return cannot skip that prelude. -/
theorem minimum_list_return (fuel table context runtime prelude selected trace final values)
    (grammar : ∀ stmt ∈ prelude, MinimumPrelude stmt)
    (run : Interaction.Executes (Stmt.evalList fuel table context runtime
      (prelude ++ [selected])) trace (.ok (.returned final values))) :
    ∃ before first checkpoint, trace=first ++ checkpoint ∧
      Ordered fuel table context runtime prelude first before ∧
      Interaction.Executes (Stmt.eval fuel table context before selected)
        checkpoint (.ok (.returned final values)) := by
  induction prelude generalizing runtime trace with
  | nil =>
    rw [List.nil_append,Stmt.evalList] at run
    obtain ⟨result,first,later,split,step,tail⟩ := normal_bind _ _ _ _ run
    cases result <;> simp only [Stmt.evalList] at tail <;> cases tail
    simp only [List.append_nil] at split
    subst trace
    exact ⟨runtime,[],first,rfl,.nil _,step⟩
  | cons stmt rest ih =>
    rw [List.cons_append,Stmt.evalList] at run
    obtain ⟨result,first,later,split,step,tail⟩ := normal_bind _ _ _ _ run
    cases result with
    | normal mid =>
      obtain ⟨before,a,b,partition,prior,last⟩ :=
        ih _ _ (fun s h => grammar s (by simp [h])) tail
      exact ⟨before,first ++ a,b,by rw [split,partition,List.append_assoc],
        .cons step prior,last⟩
    | returned mid raw =>
      exact False.elim (minimum_prelude_never_returns _ _ _ _ _ _ _ _
        (grammar stmt (by simp)) step)
    | _ => cases tail

#print axioms observed_minimum_prefix_syntax
#print axioms minimum_list_return

theorem minimum_return_never_normal (fuel table context runtime exprs trace final)
    (run : Interaction.Executes (Stmt.eval fuel table context runtime (.returnValues exprs))
      trace (.ok (.normal final))) : False := by
  cases fuel with
  | zero => rw [Stmt.eval] at run; cases run
  | succ fuel =>
    rw [Stmt.eval] at run
    obtain ⟨value,_,_,_,_,tail⟩ := normal_bind _ _ _ _ run
    cases value <;> cases tail

theorem observed_minimum_never_normal (fuel table context runtime trace final)
    (run : Interaction.Executes (Stmt.eval fuel table context runtime observedMinimumBody)
      trace (.ok (.normal final))) : False := by
  obtain ⟨stepFuel,before,after,_,checkpoint,_,_,_,step⟩ :=
    path_normal [2] _ _ _ _ _ _ _ (.block observedMinimumStatements) (by rfl) run
  cases stepFuel with
  | zero => rw [Stmt.eval] at step; cases step
  | succ fuel =>
    obtain ⟨inner,_,ordered⟩ := block_ordered _ _ _ _ _ _ _ step
    rw [observed_minimum_terminal] at ordered
    obtain ⟨_,_,_,_,_,_,_,last,_⟩ :=
      ordered_checkpoint _ _ _ _ _ _ _ _ _ ordered
    exact minimum_return_never_normal _ _ _ _ _ _ _ last

/-- The actual two outer statements precede the actual returning block; the
inner prelude is complete, with its own original transcript and scope entry. -/
theorem observed_minimum_return_prefix (fuel table context runtime trace final values)
    (run : Interaction.Executes (Stmt.eval (fuel+3) table context runtime observedMinimumBody)
      trace (.ok (.returned final values))) :
    ∃ entered inner before first checkpoint last,
      final=inner.popScope.popScope ∧ trace=first ++ (checkpoint ++ last) ∧
      Ordered (fuel+2) table context runtime.pushScope observedMinimumOuterPrefix first entered ∧
      Ordered (fuel+1) table context entered.pushScope observedMinimumPrefix checkpoint before ∧
      Interaction.Executes (Stmt.eval (fuel+1) table context before observedMinimumReturn)
        last (.ok (.returned inner values)) := by
  obtain ⟨outer,exit,actual⟩ := block_returned _ _ _ _ _ _ _ _ run
  change Interaction.Executes (Stmt.evalList (fuel+2) table context runtime.pushScope
    ([.assign (.var "proposedRepPerEthPrice") (.castOp .uintCleanup 256 (.var "proposedRepPerEthPrice")),.skip] ++
      [.block observedMinimumStatements])) trace (.ok (.returned outer values)) at actual
  obtain ⟨entered,first,later,split,outerPrior,body⟩ := minimum_list_return _ _ _ _ _ _ _ _ _
    (by intro s h; simp only [List.mem_cons,List.mem_nil_iff,or_false] at h
        rcases h with rfl | rfl
        · exact .assignment _ _
        · exact .skip) actual
  obtain ⟨inner,innerExit,innerRun⟩ := block_returned _ _ _ _ _ _ _ _ body
  rw [observed_minimum_terminal] at innerRun
  obtain ⟨before,checkpoint,last,partition,prior,returned⟩ :=
    minimum_list_return _ _ _ _ _ _ _ _ _ observed_minimum_prefix_syntax innerRun
  exact ⟨entered,inner,before,first,checkpoint,last,
    by rw [exit,innerExit],by rw [split,partition],outerPrior,prior,returned⟩

#print axioms minimum_return_never_normal
#print axioms observed_minimum_never_normal
#print axioms observed_minimum_return_prefix

/-- Numeric reading of the exact generated nonzero guard. -/
theorem minimum_nonzero_read (context runtime name word)
    (fit : word<Inv32Division.R)
    (read : runtime.lookupLocal? name=some (.word word)) :
    Expr.eval context runtime (.binary .ne (.castOp .uintCleanup 256 (.var name)) (.word 0))=
      pure (.word (boolWord (decide (word≠0))),runtime) := by
  change Expr.evalFuel 5 context runtime
    (.binary .ne (.castOp .uintCleanup 256 (.var name)) (.word 0)) = _
  apply Inv32Eval.binary 4 _ _ _ (by intro h; cases h) (by intro h; cases h) _ _ (.word word) (.word 0)
  · exact Inv32Guards.clean _ _ _ _ _ fit (Inv32Guards.readWord _ _ _ _ _ read)
  · rw [Expr.evalFuel]; rfl
  · simp [BinaryOp.apply,Value.forceAbiLazy,Bind.bind,Except.bind,
      wordEq,SolidCore.Solidity.Shared.norm,
      show word % SolidCore.Solidity.Shared.wordModulus=word from Nat.mod_eq_of_lt fit]
    cases word <;> rfl

theorem minimum_guard_positive (fuel table context runtime name reason trace final word)
    (fit : word<Inv32Division.R)
    (read : runtime.lookupLocal? name=some (.word word))
    (run : Interaction.Executes (Stmt.eval (fuel+1) table context runtime
      (.requireStmt (.binary .ne (.castOp .uintCleanup 256 (.var name)) (.word 0)) reason))
      trace (.ok (.normal final))) : 0<word := by
  have positive := require_normal _ _ _ _ _ _ _ _ _ _
    (minimum_nonzero_read _ _ _ _ fit read) run
  have nonzero : word≠0 := of_decide_eq_true positive
  omega

#print axioms minimum_nonzero_read
#print axioms minimum_guard_positive

/-- Apply the preceding return boundary to the registered current minimum.
The named-normal-return alternative is impossible for this exact body. -/
theorem quote_observed_current_minimum (n table context runtime body trace final)
    (sites : minimumQuoteSites body=true) (minimumFn : InternalFunction)
    (found : table.lookup? "__internal_minimumToken1ReportAttoEthForPrice(uint256)#[SolidCore.Solidity.Ty.uint 256]"=some minimumFn)
    (shape : observedMinimumSites minimumFn.body=true)
    (signature : minimumScalarSignature minimumFn=true)
    (run : Interaction.Executes (Stmt.eval (n+22) table context runtime body)
      trace (.ok (.normal final))) :
    ∃ (price : Nat) (caller after entered callee : Runtime) (values raw : List Value)
      (first checkpoint later : Interaction.Transcript)
      (minimumEntered inner before : Runtime) (a b d : Interaction.Transcript),
      price<Inv32Division.R ∧ trace=first ++ (checkpoint ++ later) ∧
      entered=({caller with locals := []} : Runtime).withFrame
        [("proposedRepPerEthPrice",.word price),("_ret0",.word 0)] ∧
      Interaction.Executes (Stmt.eval (n+16) table {context with checked := true} entered minimumFn.body)
        checkpoint (.ok (.returned callee raw)) ∧
      ({callee with locals := caller.locals} : Runtime).assignNamedValuesRef?
        ["_ret_minimumToken1ReportAttoEthForPrice_0"] values=some after ∧
      callee=inner.popScope.popScope ∧ checkpoint=a ++ (b ++ d) ∧
      Ordered (n+15) table {context with checked := true} entered.pushScope
        observedMinimumOuterPrefix a minimumEntered ∧
      Ordered (n+14) table {context with checked := true} minimumEntered.pushScope
        observedMinimumPrefix b before ∧
      Interaction.Executes (Stmt.eval (n+14) table {context with checked := true} before observedMinimumReturn)
        d (.ok (.returned inner raw)) := by
  have actualShape := observed_minimum_source _ shape
  obtain ⟨price,caller,after,entered,callee,result,values,first,checkpoint,later,
    fit,split,entry,_,_,_,_,actual,assigned,boundary⟩ :=
    quote_observed_minimum_return _ _ _ _ _ _ _ sites minimumFn
      [.assign (.var "proposedRepPerEthPrice") (.castOp .uintCleanup 256 (.var "proposedRepPerEthPrice")),
        .skip,.block observedMinimumStatements]
      found (by rw [actualShape]; rfl) signature run
  rcases boundary with normal | explicit
  · obtain ⟨equal,_⟩ := normal
    rw [equal,actualShape] at actual
    exact False.elim (observed_minimum_never_normal _ _ _ _ _ _ actual)
  · obtain ⟨raw,_,_,_,_,_,_,_,equal,_⟩ := explicit
    rw [equal] at actual
    have bodyRun := actual
    rw [actualShape] at bodyRun
    obtain ⟨minimumEntered,inner,before,a,b,d,exit,partition,outerPrior,prior,last⟩ :=
      observed_minimum_return_prefix (n+13) _ _ _ _ _ _ bodyRun
    exact ⟨price,caller,after,entered,callee,values,raw,first,checkpoint,later,
      minimumEntered,inner,before,a,b,d,fit,split,entry,actual,assigned,
      exit,partition,outerPrior,prior,last⟩

#print axioms quote_observed_current_minimum

/-- The actual outer cleanup transports the entered proposed price to the
first guard; both scope entries preserve that same scalar binding. -/
theorem minimum_outer_price (n table context runtime trace after price)
    (fit : price<Inv32Division.R)
    (read : runtime.lookupLocal? "proposedRepPerEthPrice"=some (.word price))
    (run : Ordered (n+1) table context runtime observedMinimumOuterPrefix trace after) :
    after.pushScope.lookupLocal? "proposedRepPerEthPrice"=some (.word price) := by
  cases run with
  | cons cleanup tail =>
    cases tail with
    | cons skip rest =>
      rw [Stmt.eval] at skip
      cases skip
      cases rest
      obtain ⟨_,assigned⟩ := cleanup_self_execution _ _ _ _ _ _ _ _ read fit cleanup
      exact (lookup_push_scope _ _).trans (assign_word_lookup _ _ _ _ _ read assigned)

def observedLiquidationStatements : List Stmt :=
  match observedMinimumStatements[1]? with
  | some (Stmt.block statements) => statements
  | _ => []

/-- Both nonzero guards are recovered from the completed actual minimum
prelude. The liquidation value is taken from its own declaration immediately
before its guard, without identifying any external response worlds. -/
theorem minimum_observed_guards (n table context runtime trace after price)
    (fit : price<Inv32Division.R)
    (read : runtime.lookupLocal? "proposedRepPerEthPrice"=some (.word price))
    (run : Ordered (n+3) table context runtime observedMinimumPrefix trace after) :
    0<price ∧ ∃ (liquidation : Nat) (before after : Runtime) (checkpoint : Interaction.Transcript),
      0<liquidation ∧ liquidation<Inv32Division.R ∧
      before.lookupLocal? "#view42510"=some (.word liquidation) ∧
      Interaction.Executes (Stmt.eval (n+2) table context before
        (.requireStmt (.binary .ne (.castOp .uintCleanup 256 (.var "#view42510")) (.word 0))
          (some "Oracle liquidation price is zero"))) checkpoint (.ok (.normal after)) := by
  cases run with
  | cons guard tail =>
    have positive := minimum_guard_positive _ _ _ _ _ _ _ _ _ fit read guard
    obtain ⟨before,after,_,checkpoint,_,_,body⟩ := ordered_at (n+3) _ _ _ _ _ _ 0 _ tail (by rfl :
      (observedMinimumPrefix.tail)[0]?=some (.block observedLiquidationStatements))
    obtain ⟨inner,_,ordered⟩ := block_ordered _ _ _ _ _ _ _ body
    obtain ⟨before,declared,after,_,declTrace,guardTrace,_,_,_,decl,guard,_⟩ :=
      ordered_adjacent _ _ _ _ observedLiquidationStatements _ _ 2
        (.varDecl .uint256 "#view42510" (some (.castOp .uintCleanup 256
          (.castOp .uintCast 256 (.var "_sol_hoist_0")))))
        (.requireStmt (.binary .ne (.castOp .uintCleanup 256 (.var "#view42510")) (.word 0))
          (some "Oracle liquidation price is zero")) ordered (by rfl) (by rfl)
    obtain ⟨liquidation,small,binding⟩ := cleanup_declaration_word _ _ _ _ _ _ _ _ decl
    exact ⟨positive,liquidation,declared,after,guardTrace,
      minimum_guard_positive _ _ _ _ _ _ _ _ _ small binding guard,small,binding,guard⟩

#print axioms minimum_outer_price
#print axioms minimum_observed_guards

/-- The registered quote yields a positive proposed price and a positive
liquidation output from the two guards of its own minimum execution. -/
theorem quote_observed_minimum_guards (n table context runtime body trace final)
    (sites : minimumQuoteSites body=true) (minimumFn : InternalFunction)
    (found : table.lookup? "__internal_minimumToken1ReportAttoEthForPrice(uint256)#[SolidCore.Solidity.Ty.uint 256]"=some minimumFn)
    (shape : observedMinimumSites minimumFn.body=true)
    (signature : minimumScalarSignature minimumFn=true)
    (run : Interaction.Executes (Stmt.eval (n+22) table context runtime body)
      trace (.ok (.normal final))) :
    ∃ (price liquidation : Nat) (caller entered callee guardBefore guardAfter : Runtime)
      (raw : List Value) (first checkpoint later guardTrace : Interaction.Transcript),
      0<price ∧ price<Inv32Division.R ∧ 0<liquidation ∧ liquidation<Inv32Division.R ∧
      trace=first ++ (checkpoint ++ later) ∧
      entered=({caller with locals := []} : Runtime).withFrame
        [("proposedRepPerEthPrice",.word price),("_ret0",.word 0)] ∧
      Interaction.Executes (Stmt.eval (n+16) table {context with checked := true} entered minimumFn.body)
        checkpoint (.ok (.returned callee raw)) ∧
      guardBefore.lookupLocal? "#view42510"=some (.word liquidation) ∧
      Interaction.Executes (Stmt.eval (n+13) table {context with checked := true} guardBefore
        (.requireStmt (.binary .ne (.castOp .uintCleanup 256 (.var "#view42510")) (.word 0))
          (some "Oracle liquidation price is zero"))) guardTrace (.ok (.normal guardAfter)) := by
  obtain ⟨price,caller,_,entered,callee,_,raw,first,checkpoint,later,
    minimumEntered,_,_,a,b,_,fit,split,entry,actual,_,_,_,outerPrior,prior,_⟩ :=
    quote_observed_current_minimum _ _ _ _ _ _ _ sites minimumFn found shape signature run
  have initial : entered.pushScope.lookupLocal? "proposedRepPerEthPrice"=some (.word price) := by
    rw [entry]
    simp [Runtime.withFrame,Runtime.pushScope,Runtime.lookupLocal?,LocalEnv.lookup?,Frame.lookup?]
  have binding := minimum_outer_price (n+14) _ _ _ _ _ _ fit initial outerPrior
  obtain ⟨positive,liquidation,before,after,guardTrace,nonzero,small,read,guard⟩ :=
    minimum_observed_guards (n+11) _ _ _ _ _ _ fit binding prior
  exact ⟨price,liquidation,caller,entered,callee,before,after,raw,first,checkpoint,later,
    guardTrace,positive,fit,nonzero,small,split,entry,actual,read,guard⟩

/-- The exact current arithmetic hoists selected from the observed prefix. -/
def minimumRoundedStatements : List Stmt :=
  match observedMinimumStatements[7]? with
  | some (Stmt.block statements) => statements
  | _ => []

def minimumMaxStatements : List Stmt :=
  match observedMinimumStatements[9]? with
  | some (Stmt.block statements) => statements
  | _ => []

def minimumMaxKey := "__internal___library_Math_max(uint256,uint256)#[SolidCore.Solidity.Ty.uint 256, SolidCore.Solidity.Ty.uint 256]"

/-- These are the actual Ceil and Math.max calls reached after the observed
minimum helpers, each with its own caller runtime and transcript partition. -/
theorem minimum_arithmetic_checkpoints (n table context runtime trace after)
    (run : Ordered (n+4) table context runtime observedMinimumPrefix trace after) :
    ∃ (ceilBefore ceilAfter maxBefore maxAfter : Runtime)
      (a ceilTrace b c maxTrace d : Interaction.Transcript),
      trace=a ++ (ceilTrace ++ b) ∧ trace=c ++ (maxTrace ++ d) ∧
      Interaction.Executes (Stmt.eval (n+4) table context ceilBefore (.block minimumRoundedStatements))
        ceilTrace (.ok (.normal ceilAfter)) ∧
      Interaction.Executes (Stmt.eval (n+4) table context maxBefore (.block minimumMaxStatements))
        maxTrace (.ok (.normal maxAfter)) := by
  obtain ⟨ceilBefore,ceilAfter,a,ceilTrace,b,split,ceilRun⟩ :=
    ordered_at (n+4) _ _ _ _ _ _ 7 (.block minimumRoundedStatements) run (by rfl)
  obtain ⟨maxBefore,maxAfter,c,maxTrace,d,maxSplit,maxRun⟩ :=
    ordered_at (n+4) _ _ _ _ _ _ 9 (.block minimumMaxStatements) run (by rfl)
  exact ⟨ceilBefore,ceilAfter,maxBefore,maxAfter,a,ceilTrace,b,c,maxTrace,d,
    split,maxSplit,ceilRun,maxRun⟩

#print axioms quote_observed_minimum_guards
#print axioms minimum_arithmetic_checkpoints

/-- Cleanup of an already observed scalar local performs no external read. -/
theorem minimum_clean_local (context runtime name word)
    (fit : word<Inv32Division.R)
    (read : runtime.lookupLocal? name=some (.word word)) :
    Expr.eval context runtime (.castOp .uintCleanup 256 (.var name))=
      pure (.word word,runtime) := by
  change Expr.evalFuel 3 context runtime (.castOp .uintCleanup 256 (.var name)) = _
  exact Inv32Guards.clean _ _ _ _ _ fit (Inv32Guards.readWord _ _ _ _ _ read)

/-- Numeric execution of the actual minimum's Ceil hoist, using the observed
REP-minimum scalar and proposed price at its entry. Successful execution derives
fit and the rounded output; neither is an input assumption. -/
theorem minimum_rounded_hoist (n table context runtime trace after minimumRep price)
    (links : MathLinked table) (rejectionLinks : Inv32Rejection.Links table)
    (repFit : minimumRep<Inv32Division.R) (priceFit : price<Inv32Division.R)
    (positive : 0<price)
    (repRead : runtime.lookupLocal? "_sol_hoist_1"=some (.word minimumRep))
    (priceRead : runtime.lookupLocal? "proposedRepPerEthPrice"=some (.word price))
    (hoistRead : runtime.lookupLocal? "_sol_hoist_2"=some (.word 0))
    (run : Interaction.Executes (Stmt.eval (n+4) table context runtime (.block minimumRoundedStatements))
      trace (.ok (.normal after))) :
    Inv03.ceilQuot (minimumRep*10^18) price<Inv32Division.R ∧
      after.lookupLocal? "_sol_hoist_2"=some (.word (Inv03.ceilQuot (minimumRep*10^18) price)) ∧
      after.memory=runtime.memory ∧ after.nextMemory=runtime.nextMemory ∧
      after.nextMemoryByte=runtime.nextMemoryByte := by
  obtain ⟨inner,exit,ordered⟩ := block_ordered _ _ _ _ _ _ _ run
  obtain ⟨r0,_,_,_,decl0,tail0⟩ := ordered_head _ _ _ _ _ _ _ _ ordered
  obtain ⟨r1,_,_,_,decl1,tail1⟩ := ordered_head _ _ _ _ _ _ _ _ tail0
  obtain ⟨r2,_,_,_,decl2,tail2⟩ := ordered_head _ _ _ _ _ _ _ _ tail1
  obtain ⟨r3,_,_,_,decl3,tail3⟩ := ordered_head _ _ _ _ _ _ _ _ tail2
  obtain ⟨r4,_,_,_,decl4,tail4⟩ := ordered_head _ _ _ _ _ _ _ _ tail3
  obtain ⟨r5,_,_,_,captured,tail5⟩ := ordered_head _ _ _ _ _ _ _ _ tail4
  obtain ⟨r6,_,_,_,copy,done⟩ := ordered_head _ _ _ _ _ _ _ _ tail5
  have d0 := Inv32Hoist.declEval (n+2) table context runtime.pushScope "_ic_arg_0" .uint256
    (.castOp .uintCleanup 256 (.var "_sol_hoist_1")) minimumRep
    (minimum_clean_local _ _ _ _ repFit ((lookup_push_scope _ _).trans repRead)) (by rfl)
  rw [d0] at decl0
  have E0 : r0=runtime.pushScope.declareLocal "_ic_arg_0" (.word minimumRep) := by cases decl0; rfl
  have d1 := Inv32Hoist.declEval (n+2) table context r0 "_ic_arg_1" .uint256
    (.ternary (.word 1) (.word 1000000000000000000) (.word 1000000000000000000)) (10^18) (by rfl) (by rfl)
  rw [d1] at decl1
  have E1 : r1=r0.declareLocal "_ic_arg_1" (.word (10^18)) := by cases decl1; rfl
  have priceBinding : r1.lookupLocal? "proposedRepPerEthPrice"=some (.word price) := by
    rw [E1,E0]
    simp only [lookup_declare_other,lookup_push_scope,ne_eq,String.reduceEq,not_false_eq_true]
    exact priceRead
  have d2 := Inv32Hoist.declEval (n+2) table context r1 "_ic_arg_2" .uint256
    (.castOp .uintCleanup 256 (.var "proposedRepPerEthPrice")) price
    (minimum_clean_local _ _ _ _ priceFit priceBinding) (by rfl)
  rw [d2] at decl2
  have E2 : r2=r1.declareLocal "_ic_arg_2" (.word price) := by cases decl2; rfl
  rw [mode_declaration] at decl3
  have E3 : r3=r2.declareLocal "_ic_arg_3" (.word 1) := by cases decl3; rfl
  rw [Stmt.eval] at decl4
  have E4 : r4=r3.declareLocal "_ret___library_Math_mulDiv_overload_1_0" (.word 0) := by cases decl4; simp only [Ty.defaultValue]
  have actual := captured_call_normal _ _ _ _ _ _ _ _ _ captured
  obtain ⟨fit,empty,assigned⟩ := successful_rounded_call _ _ _ _ "_ic_arg_0" "_ic_arg_1"
    "_ic_arg_2" "_ic_arg_3" pinnedTargets minimumRep (10^18) price true _ _ links rejectionLinks
    repFit (by decide) priceFit positive
    (by simp [E4,E3,E2,E1,E0,lookup_declare_other,lookup_declare_self])
    (by simp [E4,E3,E2,E1,E0,lookup_declare_other,lookup_declare_self])
    (by simp [E4,E3,E2,E1,E0,lookup_declare_other,lookup_declare_self])
    (by simp [E4,E3,E2,E1,E0,lookup_declare_other,lookup_declare_self,boolWord]) (by decide) actual
  rw [RoundedMulDiv.roundedCeil _ _ _ positive] at fit assigned
  have destination : r4.lookupLocal? "_ret___library_Math_mulDiv_overload_1_0"=some (.word 0) :=
    by rw [E4]; exact lookup_declare_self _ _ _
  obtain ⟨memory,other⟩ := single_word_return_frame _ _ _ _ _ destination assigned
  simp only [pinnedTargets,Runtime.assignNamedValuesRef?,Runtime.assignLocalRefAware?] at assigned
  change (match r4.assignLocal? "_ret___library_Math_mulDiv_overload_1_0"
      (.word (Inv03.ceilQuot (minimumRep*10^18) price)) with
    | some updated => some updated | none => none)=some r5 at assigned
  cases write : r4.assignLocal? "_ret___library_Math_mulDiv_overload_1_0"
      (.word (Inv03.ceilQuot (minimumRep*10^18) price)) with
  | none => rw [write] at assigned; cases assigned
  | some changed =>
    rw [write] at assigned
    simp only [Option.some.injEq] at assigned
    subst r5
    have returned := assign_word_lookup _ _ _ _ _ destination write
    have hoist : changed.lookupLocal? "_sol_hoist_2"=some (.word 0) := by
      rw [other _ (by decide),E4,E3,E2,E1,E0]
      simp only [lookup_declare_other,lookup_push_scope,ne_eq,String.reduceEq,not_false_eq_true]
      exact hoistRead
    obtain ⟨_,copied,_⟩ := copy_word_readback _ _ _ _ _ _ _ _ _ _ hoist returned copy
    have missing : topLookup changed "_sol_hoist_2"=none := by
      rw [assign_word_top_other _ _ _ _ _ _ (by decide) destination write]
      rw [E4,E3,E2,E1,E0]
      repeat rw [top_declare_other _ _ _ _ (by decide)]
      rfl
    have output := assign_word_pop_lookup _ _ _ _ _ hoist missing copied
    have copyMemory := assign_word_memory _ _ _ _ _ hoist copied
    have returnAllocation := assign_word_allocation _ _ _ _ _ destination write
    have copyAllocation := assign_word_allocation _ _ _ _ _ hoist copied
    cases done
    rw [exit]
    refine ⟨fit,output,?_,?_,?_⟩
    · simpa [E4,E3,E2,E1,E0,Runtime.declareLocal,Runtime.pushScope,Runtime.popScope] using copyMemory.trans memory
    · simpa [E4,E3,E2,E1,E0,Runtime.declareLocal,Runtime.pushScope,Runtime.popScope] using
        copyAllocation.1.trans returnAllocation.1
    · simpa [E4,E3,E2,E1,E0,Runtime.declareLocal,Runtime.pushScope,Runtime.popScope] using
        copyAllocation.2.trans returnAllocation.2

#print axioms minimum_clean_local
#print axioms minimum_rounded_hoist

#eval match SolidCore.Solidity.TypeCheck.CheckedInput.contract
    SolidCore.Solidity.Target77_2.importedSourceUnit "SharedPoolPriceFeed" with
  | .error _ => "FAIL minimum translation"
  | .ok model => match model.core.table.lookup?
      "__internal_minimumToken1ReportAttoEthForPrice(uint256)#[SolidCore.Solidity.Ty.uint 256]" with
    | none => "FAIL minimum registration"
    | some fn => if observedMinimumSites fn.body && minimumScalarSignature fn
        then "CURRENT_MINIMUM_BODY_PASS" else "FAIL minimum body"

end Inv48.MainExecution

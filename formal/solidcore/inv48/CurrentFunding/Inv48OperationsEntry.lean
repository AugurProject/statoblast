import Inv48OperationsLoop
open SolidCore.Solidity.Source EvmCompiler.Simulation
namespace Inv48.OperationsPrefix
open Inv48.MainExecution
set_option maxRecDepth 262144
set_option maxHeartbeats 12000000

def conditionAt (i : Nat) : Expr :=
  match validationRows[i]? with
  | some (.requireStmt e _) => e
  | _ => .word 0

theorem deadlineRead : Read (conditionAt 0) := by
  change Read (.binary .ge _ _)
  repeat' constructor
  all_goals intro h; cases h

theorem priceRead : Read (conditionAt 1) := by
  change Read (.binary .boolAnd _ _)
  apply Read.boolAnd <;> repeat' constructor
  all_goals intro h; cases h

theorem lengthRead : Read (conditionAt 2) := by
  change Read (.binary .ne _ _)
  repeat' constructor
  all_goals intro h; cases h

theorem budgetRead : Read (conditionAt 5) := by
  change Read (.binary .le _ _)
  repeat' constructor
  all_goals intro h; cases h

def budgetExpr : Expr := .castOp .uintCleanup 32 (.index (.var "batch") (.word 0))

theorem budget_eval (c : Context) (r : Runtime) (budget : Nat) (tail : List Value)
    (fit : budget<2^32)
    (batch : r.lookupLocal? "batch"=some (.tuple (.word budget::tail))) :
    Expr.eval c r budgetExpr=pure (.word budget,r) := by
  have wide : budget<Inv32Division.R := lt_trans fit (by decide)
  have norm : SolidCore.Solidity.Shared.norm budget=budget := Nat.mod_eq_of_lt wide
  have clean : uintCleanup? c.checked 32 (.word budget)=.ok (.word budget) := by
    change budget<4294967296 at fit
    simp [uintCleanup?,uintCast?,Value.forceAbiLazy,Value.asStorageWord?,norm,
      Nat.mod_eq_of_lt fit,Nat.not_le_of_gt fit,Bind.bind,Except.bind]
  simp [Expr.eval,budgetExpr,Expr.orderFuel,Expr.evalFuel,
    Expr.hasStorageRoot,Expr.hasStorageRefRoot,Runtime.lookupStorageBase?,
    batch,Runtime.derefMemoryValue,Expr.evalListFuel,
    Bind.bind,Pure.pure,Interaction.pure,
    normWord,SolidCore.Solidity.Shared.norm,SolidCore.Solidity.Shared.wordModulus,
    EvmYul.UInt256.size,liftM,MonadLiftT.monadLift,MonadLift.monadLift,SolI.ofExcept]
  unfold_current_quote_index
  simp [Value.expectWord,Runtime.derefMemoryValue,Value.index?,
    SolidCore.Solidity.Shared.norm,SolidCore.Solidity.Shared.wordModulus,
    EvmYul.UInt256.size,listGet?]
  rw [clean]
  rfl

/-- The actual deadline, price, nonempty, gas initialization, arbitrary loop,
budget guard and batch-budget declaration preserve the original source inputs.
The budget read is derived from the entry batch, not a checkpoint binding. -/
theorem validation_prefix (n t c r trace after p a b budget tail)
    (fit : budget<2^32)
    (inputs : Inputs r p a b (.tuple (.word budget::tail)))
    (run : Ordered (n+1) t c r validationRows trace after) :
    Inputs after p a b (.tuple (.word budget::tail)) ∧
      after.lookupLocal? "_sol_hoist_1"=some (.word budget) := by
  obtain ⟨r0,_,_,_,first,rest⟩ := ordered_head _ _ _ _ _ _ _ _ run
  have eq0 := requireRuntime (n+1) t c (conditionAt 0) _ deadlineRead _ _ _ first
  subst r0
  obtain ⟨r1,_,_,_,second,rest⟩ := ordered_head _ _ _ _ _ _ _ _ rest
  have eq1 := requireRuntime (n+1) t c (conditionAt 1) _ priceRead _ _ _ second
  subst r1
  obtain ⟨r2,_,_,_,third,rest⟩ := ordered_head _ _ _ _ _ _ _ _ rest
  have eq2 := requireRuntime (n+1) t c (conditionAt 2) _ lengthRead _ _ _ third
  subst r2
  obtain ⟨r3,_,_,_,decl,rest⟩ := ordered_head _ _ _ _ _ _ _ _ rest
  rw [Stmt.eval] at decl
  dsimp only at decl
  rw [Ty.defaultValue] at decl
  cases decl
  obtain ⟨r4,_,_,_,loopRun,rest⟩ := ordered_head _ _ _ _ _ _ _ _ rest
  have start : Inputs (r.declareLocal "requiredGas" (.word 0)) p a b (.tuple (.word budget::tail)) := by
    simpa [Inputs,lookup_declare_other] using inputs
  have retained := validationInputs (n+1) c _ r4 p a b 0 _ _ start (lookup_declare_self _ _ _) loopRun
  obtain ⟨r5,_,_,_,guard,rest⟩ := ordered_head _ _ _ _ _ _ _ _ rest
  have eq5 := requireRuntime (n+1) t c (conditionAt 5) _ budgetRead _ _ _ guard
  subst r5
  obtain ⟨r6,_,_,_,budgetDecl,last⟩ := ordered_head _ _ _ _ _ _ _ _ rest
  change ExecutesOK (Stmt.eval (n+1) t c r4 (.varDecl .uint256 "_sol_hoist_1" (some budgetExpr))) _ (.normal r6) at budgetDecl
  rw [Inv32Hoist.declEval n t c r4 "_sol_hoist_1" .uint256 budgetExpr budget
    (budget_eval c r4 budget tail fit retained.2.2.2) rfl] at budgetDecl
  cases budgetDecl
  cases last
  refine ⟨?_,lookup_declare_self _ _ _⟩
  simpa [Inputs,lookup_declare_other] using retained

/-- The validation prefix and authenticated callback suffix feed one actual
private request with all four numeric source arguments. -/
theorem operations_request (fn : InternalFunction) (n t c r suffix trace after p a b budget tail)
    (found : t.lookup? Inv48.RequestTransport.gasGetterKey=some fn)
    (valid : Inv48.RequestTransport.gasGetterCheck fn=true)
    (hp : p<Inv32Division.R) (ha : a<Inv32Division.R) (hb : b<Inv32Division.R)
    (fit : budget<2^32) (inputs : Inputs r p a b (.tuple (.word budget::tail)))
    (run : Ordered (n+6) t c r (validationRows ++
      Inv48.RequestTransport.operationsCallbackPrefix ++ [Inv48.RequestFields.publicBlock true suffix]) trace after) :
    Inv48.RequestFields.NumericCallee (n+3) t c Inv48.RequestExecution.requestKey
      [.word p,.word a,.word b,.word (4000000+budget)] ∧ 4000000+budget≤10000000 := by
  rw [List.append_assoc] at run
  obtain ⟨mid,_,_,_,prior,rest⟩ := ordered_split _ _ _ _ _ _ _ _ run
  obtain ⟨retained,batch⟩ := validation_prefix (n+5) t c r _ mid p a b budget tail fit inputs prior
  exact Inv48.RequestTransport.operations_callback_request fn n t c mid suffix _ after p a b budget
    found valid hp ha hb fit retained.1 retained.2.1 retained.2.2.1 batch rest

/-- Exact, fail-closed authentication of all seven pre-callback statements. -/
def validationSite (body : Stmt) : Bool :=
  match atPath body [5] with
  | some (.block rows) => match rows.take 7 with
    | [
Stmt.requireStmt
      (Expr.binary
        (BinaryOp.ge)
        (Expr.castOp
          (CastKind.uintCleanup)
          256
          (Expr.index
            (Expr.var "batch")
            (Expr.word 3)))
        (Expr.castOp
          (CastKind.uintCleanup)
          256
          (Expr.castOp
            (CastKind.uintCleanup)
            256
            (Expr.binary
              (BinaryOp.add)
              (Expr.castOp
                (CastKind.uintCleanup)
                256
                (Expr.env (EnvWord.blockTimestamp)))
              (Expr.castOp
                (CastKind.uintCleanup)
                256
                (Expr.immutable "settlementTime"))))))
      (some "Report operations expire before settlement"),
Stmt.requireStmt
      (Expr.binary
        (BinaryOp.boolAnd)
        (Expr.binary
          (BinaryOp.ge)
          (Expr.castOp
            (CastKind.uintCleanup)
            256
            (Expr.index
              (Expr.var "batch")
              (Expr.word 2)))
          (Expr.castOp
            (CastKind.uintCleanup)
            256
            (Expr.index
              (Expr.var "batch")
              (Expr.word 1))))
        (Expr.binary
          (BinaryOp.ne)
          (Expr.castOp
            (CastKind.uintCleanup)
            256
            (Expr.index
              (Expr.var "batch")
              (Expr.word 2)))
          (Expr.word 0)))
      (some "Invalid operation price bounds"),
Stmt.requireStmt
      (Expr.binary
        (BinaryOp.ne)
        (Expr.castOp
          (CastKind.uintCleanup)
          256
          (Expr.length
            (Expr.index
              (Expr.var "batch")
              (Expr.word 4))))
        (Expr.word 0))
      (some "No report operations"),
Stmt.varDecl (Ty.uint256) "requiredGas" none,
Stmt.block
      [Stmt.varDecl
         (Ty.uint256)
         "index"
         (some (Expr.word 0)),
       Stmt.forLoop
         (Stmt.skip)
         (Expr.binary
           (BinaryOp.lt)
           (Expr.castOp
             (CastKind.uintCleanup)
             256
             (Expr.var "index"))
           (Expr.castOp
             (CastKind.uintCleanup)
             256
             (Expr.length
               (Expr.index
                 (Expr.var "batch")
                 (Expr.word 4)))))
         (Stmt.exprStmt
           (Expr.incDec
             (BinaryOp.add)
             true
             (some (ValueCleanup.uint 256))
             (Expr.var "index")))
         (Stmt.block
           [Stmt.requireStmt
              (Expr.binary
                (BinaryOp.ne)
                (Expr.castOp
                  (CastKind.uintCleanup)
                  32
                  (Expr.index
                    (Expr.index
                      (Expr.index
                        (Expr.var "batch")
                        (Expr.word 4))
                      (Expr.var "index"))
                    (Expr.word 0)))
                (Expr.castOp
                  (CastKind.uintCast)
                  32
                  (Expr.word 0)))
              (some "Operation gas zero"),
            Stmt.requireStmt
              (Expr.binary
                (BinaryOp.le)
                (Expr.castOp
                  (CastKind.uintCleanup)
                  256
                  (Expr.length
                    (Expr.index
                      (Expr.index
                        (Expr.index
                          (Expr.var "batch")
                          (Expr.word 4))
                        (Expr.var "index"))
                      (Expr.word 1))))
                (Expr.ternary
                  (Expr.word 1)
                  (Expr.word 512)
                  (Expr.word 512)))
              (some "Operation data too large"),
            Stmt.exprStmt
              (Expr.assignment
                (some (BinaryOp.add))
                (some (ValueCleanup.uint 256))
                (Expr.var "requiredGas")
                (Expr.castOp
                  (CastKind.uintCleanup)
                  256
                  (Expr.castOp
                    (CastKind.uintCleanup)
                    256
                    (Expr.binary
                      (BinaryOp.add)
                      (Expr.castOp
                        (CastKind.uintCleanup)
                        256
                        (Expr.castOp
                          (CastKind.uintCast)
                          256
                          (Expr.index
                            (Expr.index
                              (Expr.index
                                (Expr.var "batch")
                                (Expr.word 4))
                              (Expr.var "index"))
                            (Expr.word 0))))
                      (Expr.ternary
                        (Expr.word 1)
                        (Expr.castOp
                          (CastKind.uintCast)
                          32
                          (Expr.word 100000))
                        (Expr.castOp
                          (CastKind.uintCast)
                          32
                          (Expr.word 100000)))))))])],
Stmt.requireStmt
      (Expr.binary
        (BinaryOp.le)
        (Expr.castOp
          (CastKind.uintCleanup)
          256
          (Expr.var "requiredGas"))
        (Expr.castOp
          (CastKind.uintCleanup)
          256
          (Expr.index
            (Expr.var "batch")
            (Expr.word 0))))
      (some "Operation gas budget insufficient"),
Stmt.varDecl
      (Ty.uint256)
      "_sol_hoist_1"
      (some (Expr.castOp
         (CastKind.uintCleanup)
         32
         (Expr.index
           (Expr.var "batch")
           (Expr.word 0))))] => true
    | _ => false
  | _ => false

theorem validation_source (body : Stmt) (valid : validationSite body=true) :
    ∃ rows, atPath body [5]=some (.block rows) ∧
      rows.take 7=validationRows := by
  unfold validationSite at valid
  split at valid
  · split at valid
    · exact ⟨_,by assumption,by assumption⟩
    · contradiction
  · contradiction

end Inv48.OperationsPrefix

#print axioms Inv48.OperationsPrefix.deadlineRead
#print axioms Inv48.OperationsPrefix.priceRead
#print axioms Inv48.OperationsPrefix.lengthRead
#print axioms Inv48.OperationsPrefix.budgetRead
#print axioms Inv48.OperationsPrefix.budget_eval
#print axioms Inv48.OperationsPrefix.validation_prefix
#print axioms Inv48.OperationsPrefix.operations_request

#print axioms Inv48.OperationsPrefix.validation_source

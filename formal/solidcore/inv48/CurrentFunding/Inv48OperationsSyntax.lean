import Inv48OperationsPrefix
open SolidCore.Solidity.Source EvmCompiler.Simulation
namespace Inv48.OperationsPrefix
open Inv48.MainExecution
set_option maxRecDepth 262144
set_option maxHeartbeats 12000000

def validationRows : List Stmt := [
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
           (Expr.word 0))))]

def loop : Stmt := (validationRows[4]?).getD .skip

def loopParts : Expr × Stmt × Stmt :=
  match loop with
  | .block [_,.forLoop _ cond post body] => (cond,post,body)
  | _ => (.word 0,.skip,.skip)
def loopCondition := loopParts.1
def loopPost := loopParts.2.1
def loopIteration := loopParts.2.2

theorem actualLoopShape : loop = .block [
    .varDecl .uint256 "index" (some (.word 0)),
    .forLoop .skip loopCondition loopPost loopIteration] := by rfl

def bodyRhs : Expr :=
  match loopIteration with
  | .block [_,_,.exprStmt (.assignment _ _ _ rhs)] => rhs
  | _ => .word 0

def gasUpdate (c : Context) (r : Runtime) (rhs : Value) : Except RevertData (Value × Runtime) := do
  let old ← ResolvedLValue.read c r (.local "requiredGas")
  let next ← BinaryOp.apply c.checked .add old rhs
  let value ← ValueCleanup.apply c.checked (.uint 256) next
  let final ← ResolvedLValue.write c r (.local "requiredGas") value
  pure (value,final)

theorem actualAssignmentShape :
    ∃ first second, loopIteration =
      .block [first,second,.exprStmt (.assignment (some .add) (some (.uint 256))
        (.var "requiredGas") bodyRhs)] := by
  exact ⟨_,_,rfl⟩

def firstCondition : Expr :=
  match loopIteration with
  | .block [.requireStmt e _,_,_] => e
  | _ => .word 0

def secondCondition : Expr :=
  match loopIteration with
  | .block [_,.requireStmt e _,_] => e
  | _ => .word 0

theorem conditionRead : Read loopCondition := by
  change Read (.binary .lt _ _)
  repeat' constructor
  all_goals intro h; cases h

theorem firstRead : Read firstCondition := by
  change Read (.binary .ne _ _)
  repeat' constructor
  all_goals intro h; cases h

theorem secondRead : Read secondCondition := by
  change Read (.binary .le _ _)
  repeat' constructor
  all_goals intro h; cases h

theorem rhsRead : Read bodyRhs := by
  change Read (.castOp .uintCleanup 256 _)
  repeat' constructor
  all_goals intro h; cases h

theorem conditionFrozen (c : Context) (r : Runtime) :
    Frozen r (Expr.eval c r loopCondition) := frozen c r _ conditionRead

theorem firstFrozen (c : Context) (r : Runtime) :
    Frozen r (Expr.eval c r firstCondition) := frozen c r _ firstRead

theorem secondFrozen (c : Context) (r : Runtime) :
    Frozen r (Expr.eval c r secondCondition) := frozen c r _ secondRead

theorem rhsFrozen (c : Context) (r : Runtime) :
    Frozen r (Expr.eval c r bodyRhs) := frozen c r _ rhsRead

theorem iterationShape : loopIteration = .block [
    .requireStmt firstCondition (some "Operation gas zero"),
    .requireStmt secondCondition (some "Operation data too large"),
    .exprStmt (.assignment (some .add) (some (.uint 256)) (.var "requiredGas") bodyRhs)] := rfl

end Inv48.OperationsPrefix

#print axioms Inv48.OperationsPrefix.actualLoopShape
#print axioms Inv48.OperationsPrefix.actualAssignmentShape
#print axioms Inv48.OperationsPrefix.conditionRead
#print axioms Inv48.OperationsPrefix.firstRead
#print axioms Inv48.OperationsPrefix.secondRead
#print axioms Inv48.OperationsPrefix.rhsRead
#print axioms Inv48.OperationsPrefix.conditionFrozen
#print axioms Inv48.OperationsPrefix.firstFrozen
#print axioms Inv48.OperationsPrefix.secondFrozen
#print axioms Inv48.OperationsPrefix.rhsFrozen
#print axioms Inv48.OperationsPrefix.iterationShape

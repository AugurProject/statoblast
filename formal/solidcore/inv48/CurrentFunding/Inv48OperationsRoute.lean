import Inv48OperationsEntry
open SolidCore.Solidity.Source EvmCompiler.Simulation
namespace Inv48.OperationsPrefix
open Inv48.MainExecution
set_option maxRecDepth 262144
set_option maxHeartbeats 12000000

open Inv48.RequestTransport Inv48.RequestFields Inv48.RequestExecution

def operationsBody (callBlock : Stmt) (later outerLater : List Stmt) : Stmt :=
  .block (sourceCleanups ++ [.skip,.skip,
    .block (validationRows ++ operationsCallbackPrefix ++ callBlock::later)] ++ outerLater)

/-- The complete public body carries entry scalars and batch through its real
cleanup, lexical scopes, validation loop and callback suffix to the request. -/
theorem operations_route (fn : InternalFunction) (n t c r suffix later outerLater trace after p a b budget tail)
    (found : t.lookup? gasGetterKey=some fn) (valid : gasGetterCheck fn=true)
    (hp : p<Inv32Division.R) (ha : a<Inv32Division.R) (hb : b<Inv32Division.R)
    (fit : budget<2^32) (inputs : Inputs r p a b (.tuple (.word budget::tail)))
    (run : ExecutesOK (Stmt.eval (n+8) t c r
      (operationsBody (publicBlock true suffix) later outerLater)) trace (.normal after)) :
    NumericCallee (n+3) t c requestKey [.word p,.word a,.word b,.word (4000000+budget)] ∧
      4000000+budget≤10000000 := by
  obtain ⟨inner,_,ordered⟩ := block_ordered _ _ _ _ _ _ _ run
  change Ordered (n+7) t c r.pushScope (sourceCleanups ++ _) _ inner at ordered
  obtain ⟨cleaned,_,_,_,cleanups,rest⟩ := ordered_split _ _ _ _ _ _ _ _ ordered
  obtain ⟨same,_⟩ := source_prefix (n+6) t c r.pushScope _ cleaned p a b hp ha hb
    inputs.1 inputs.2.1 inputs.2.2.1 cleanups
  subst cleaned
  obtain ⟨r0,_,_,_,skip0,rest⟩ := ordered_head _ _ _ _ _ _ _ _ rest
  rw [Stmt.eval] at skip0
  cases skip0
  obtain ⟨r1,_,_,_,skip1,rest⟩ := ordered_head _ _ _ _ _ _ _ _ rest
  rw [Stmt.eval] at skip1
  cases skip1
  obtain ⟨r2,_,_,_,nested,_⟩ := ordered_head _ _ _ _ _ _ _ _ rest
  obtain ⟨nestedInner,_,nestedOrder⟩ := block_ordered _ _ _ _ _ _ _ nested
  change Ordered (n+6) t c r.pushScope.pushScope
    ((validationRows ++ operationsCallbackPrefix ++ [publicBlock true suffix]) ++ later) _ nestedInner at nestedOrder
  obtain ⟨requested,_,_,_,prior,_⟩ := ordered_split _ _ _ _ _ _ _ _ nestedOrder
  exact operations_request fn n t c r.pushScope.pushScope suffix _ requested p a b budget tail
    found valid hp ha hb fit inputs prior

def operationsSkeletonSite (body : Stmt) : Bool :=
  match body with
  | .block (
      .assign (.var "proposedRepPerEthPrice") (.castOp .uintCleanup 256 (.var "proposedRepPerEthPrice")) ::
      .assign (.var "requestedInitialAttoWeth") (.castOp .uintCleanup 256 (.var "requestedInitialAttoWeth")) ::
      .assign (.var "bountyAttoEth") (.castOp .uintCleanup 256 (.var "bountyAttoEth")) ::
      .skip :: .skip :: .block (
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
      (some "Report operations expire before settlement") ::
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
      (some "Invalid operation price bounds") ::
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
      (some "No report operations") ::
Stmt.varDecl (Ty.uint256) "requiredGas" none ::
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
                          (Expr.word 100000)))))))])] ::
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
      (some "Operation gas budget insufficient") ::
Stmt.varDecl
      (Ty.uint256)
      "_sol_hoist_1"
      (some (Expr.castOp
         (CastKind.uintCleanup)
         32
         (Expr.index
           (Expr.var "batch")
           (Expr.word 0)))) ::
Stmt.varDecl (Ty.uint256) "_sol_hoist_0" none ::
Stmt.block
      [Stmt.varDecl
         (Ty.uint256)
         "_ret_getSettlementCallbackGasLimit_0"
         none,
       Stmt.captureReturn
         ["_ret_getSettlementCallbackGasLimit_0"]
         (Stmt.internalCall
           ["_ret_getSettlementCallbackGasLimit_0"]
           "__internal_getSettlementCallbackGasLimit()#[]"
           []),
       Stmt.assign
         (LValue.var "_sol_hoist_0")
         (Expr.var "_ret_getSettlementCallbackGasLimit_0")] ::
Stmt.varDecl
      (Ty.uint256)
      "callbackGas"
      (some (Expr.castOp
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
                 (Expr.var "_sol_hoist_0")))
             (Expr.castOp
               (CastKind.uintCleanup)
               256
               (Expr.var "_sol_hoist_1")))))) ::
Stmt.requireStmt
      (Expr.binary
        (BinaryOp.le)
        (Expr.castOp
          (CastKind.uintCleanup)
          256
          (Expr.var "callbackGas"))
        (Expr.ternary
          (Expr.word 1)
          (Expr.word 10000000)
          (Expr.word 10000000)))
      (some "Callback gas exceeds limit") ::
Stmt.varDecl (Ty.uint256) "_sol_hoist_0" none :: _call :: _later) :: _outerLater) => true
  | _ => false

theorem operations_skeleton_source (body : Stmt) (valid : operationsSkeletonSite body=true) :
    ∃ callBlock later outerLater, body=operationsBody callBlock later outerLater := by
  unfold operationsSkeletonSite at valid
  split at valid
  · exact ⟨_,_,_,rfl⟩
  · contradiction

theorem operations_route_source (body : Stmt) (skeleton : operationsSkeletonSite body=true)
    (site : publicSite true body=true) :
    ∃ suffix later outerLater, body=operationsBody (publicBlock true suffix) later outerLater := by
  obtain ⟨callBlock,later,outerLater,same⟩ := operations_skeleton_source body skeleton
  obtain ⟨suffix,selected⟩ := public_source true body site
  subst body
  have found : callBlock=publicBlock true suffix := by
    simpa [publicBlockPath,operationsBody,sourceCleanups,validationRows,operationsCallbackPrefix,atPath] using selected
  subst callBlock
  exact ⟨suffix,later,outerLater,rfl⟩

/-- The same public execution enters the private request with its original
funding inputs and the derived batch callback budget. -/
theorem operations_source_request (getter requestFn : InternalFunction)
    (n t c r body trace after p a b budget tail)
    (getterFound : t.lookup? gasGetterKey=some getter) (getterValid : gasGetterCheck getter=true)
    (requestFound : t.lookup? requestKey=some requestFn) (requestValid : requestSignature requestFn=true)
    (skeleton : operationsSkeletonSite body=true) (site : publicSite true body=true)
    (hp : p<Inv32Division.R) (ha : a<Inv32Division.R) (hb : b<Inv32Division.R)
    (fit : budget<2^32) (inputs : Inputs r p a b (.tuple (.word budget::tail)))
    (run : ExecutesOK (Stmt.eval (n+8) t c r body) trace (.normal after)) :
    ∃ (entered : Runtime) (result : Result) (requestTrace : Interaction.Transcript),
      entered.lookupLocal? "proposedRepPerEthPrice"=some (.word p) ∧
      entered.lookupLocal? "requestedInitialAttoWeth"=some (.word a) ∧
      entered.lookupLocal? "bountyAttoEth"=some (.word b) ∧
      entered.lookupLocal? "callbackGasLimit"=some (.word (4000000+budget)) ∧
      Interaction.Executes (Stmt.eval (n+3) t {c with checked:=true} entered requestFn.body)
        requestTrace (.ok result) ∧ 4000000+budget≤10000000 := by
  obtain ⟨suffix,later,outerLater,same⟩ := operations_route_source body skeleton site
  subst body
  obtain ⟨actual,bound⟩ := operations_route getter n t c r suffix later outerLater trace after p a b budget tail
    getterFound getterValid hp ha hb fit inputs run
  obtain ⟨fn,entered,result,requestTrace,found,P,S,B,G,requestRun⟩ :=
    numeric_request_entry (n+3) t c p a b (4000000+budget) (by
      intro fn found
      have same := Option.some.inj (found.symm.trans requestFound)
      subst fn
      exact request_signature requestFn requestValid) actual
  have same := Option.some.inj (found.symm.trans requestFound)
  subst fn
  exact ⟨entered,result,requestTrace,P,S,B,G,requestRun,bound⟩

end Inv48.OperationsPrefix

#print axioms Inv48.OperationsPrefix.operations_route

#print axioms Inv48.OperationsPrefix.operations_skeleton_source

#print axioms Inv48.OperationsPrefix.operations_route_source

#print axioms Inv48.OperationsPrefix.operations_source_request

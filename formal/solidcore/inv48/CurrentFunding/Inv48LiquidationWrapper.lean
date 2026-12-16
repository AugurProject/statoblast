import Inv48LiquidationPrelude
open SolidCore.Solidity.Source EvmCompiler.Simulation Inv32Division Inv32Shapes
namespace Inv48.CurrentLiquidation
set_option maxRecDepth 262144
set_option maxHeartbeats 20000000
variable (t : FunctionTable)

/-- The actual liquidation body cannot complete by an implicit named return. -/
theorem never_normal (fuel table context runtime trace final)
    (run : Interaction.Executes (Stmt.eval fuel table context runtime body)
      trace (.ok (.normal final))) : False := by
  open Inv48.MainExecution in
    obtain ⟨stepFuel,before,after,_,checkpoint,_,_,_,step⟩ :=
      path_normal [3] _ _ _ _ _ _ _ (.block inner) (by rfl) run
    cases stepFuel with
    | zero => rw [Stmt.eval] at step; cases step
    | succ fuel =>
      obtain ⟨inside,_,ordered⟩ := block_ordered _ _ _ _ _ _ _ step
      change Ordered fuel table context before.pushScope
        ([requireU,.varDecl .uint256 "_sol_hoist_0" none,.block (setup++[nested,copy])] ++ [ret])
        checkpoint inside at ordered
      obtain ⟨_,_,_,_,_,_,_,last,_⟩ := ordered_checkpoint _ _ _ _ _ _ _ _ _ ordered
      exact minimum_return_never_normal _ _ _ _ _ _ _ last

/-- The observed call supplies the uncertainty guard from its own body before
reusing the deterministic call frame. Argument reads and return coercion are
part of this same call, including the impossible implicit-return alternative. -/
theorem observed_call (product : Inv32Internal.ProductLinked t) (floor : Inv32FloorCall.FloorLinked t)
    (fn : InternalFunction) (n : Nat) (c : Context) (r after : Runtime) (p u old : Nat)
    (x y target : String) (found : t.lookup? key=some fn) (checked : bodyCheck fn=true)
    (hp : p<R) (hu : u<R)
    (P : r.lookupLocal? x=some (.word p)) (U : r.lookupLocal? y=some (.word u))
    (destination : r.lookupLocal? target=some (.word old))
    (trace : Interaction.Transcript)
    (run : Interaction.Executes (Stmt.eval (n+18) t c r (.internalCall [target] key [.var x,.var y]))
      trace (.ok (.normal after))) :
    u<10000000 ∧ trace=[] ∧ after.lookupLocal? target=some (.word (quotient p u)) ∧
      after.memory=r.memory ∧ after.nextMemory=r.nextMemory ∧
      after.nextMemoryByte=r.nextMemoryByte ∧
      ∀ other, other≠target → after.lookupLocal? other=r.lookupLocal? other := by
  open Inv48.MainExecution in
    obtain ⟨actualFn,arguments,evaluated,entered,saved,result,a,b,d,
      lookup,enter,split,reads,actual,finish⟩ :=
      internal_call_outcomes (n+17) _ _ _ _ _ _ _ _ run
    have same : actualFn=fn := Option.some.inj (lookup.symm.trans found)
    subst actualFn
    have args : Expr.evalRefArgList c r [.var x,.var y]=pure ([.word p,.word u],r) := by
      change Expr.evalRefArgListFuel 3 c r [.var x,.var y]=_
      simp only [Expr.evalRefArgListFuel,Inv32ProductCall.wordArg _ _ _ _ P,
        Inv32ProductCall.wordArg _ _ _ _ U,Inv48.CurrentClone.bindPure]
    rw [args] at reads
    cases reads
    obtain ⟨ps,rs,bd⟩ := body_sound fn checked
    have canonical : internalCallEnter? fn [.word p,.word u] r=
        some (entry {r with locals:=[]} p u [("_ret0",.word 0)],r.locals) := by
      unfold internalCallEnter? InternalFunction.initialFrame? InternalFunction.returnDefaultBindings
      rw [ps,rs]
      simp [BindingDecl.bindArgsRef?,BindingDecl.bindArgRef?,BindingDecl.bindArg?,
        BindingDecl.defaultBinding,Ty.coerceValue?,Ty.defaultValue,entry,Runtime.withFrame]
    rw [canonical] at enter
    cases enter
    rw [bd] at actual
    obtain ⟨callee,values,returned,_,_⟩ := finish_normal_writeback _ _ _ _ _ _ rfl finish
    have bound : u<10000000 := by
      cases result with
      | normal runtime => exact False.elim (never_normal _ _ _ _ _ _ actual)
      | returned runtime raw =>
        exact (observed_result t product floor n _ _ _ p u _ hp hu rfl b raw actual).1
      | _ => exact False.elim returned
    exact ⟨bound,caller_frame t product floor fn n c r after p u old x y target
      found checked hp bound P U destination trace run⟩

def wrapperRet := "_ret___library_OraclePriceMath_liquidationPrice_0"
def wrapper : Stmt := .block [
  .varDecl .uint256 "_ic_arg_0" (some (.castOp .uintCleanup 256 (.var "proposedRepPerEthPrice"))),
  .varDecl .uint256 "_ic_arg_1" (some (.castOp .uintCleanup 256 (.immutable "targetPriceErrorForDispute"))),
  .varDecl .uint256 wrapperRet none,
  .captureReturn [wrapperRet] (.internalCall [wrapperRet] key [.var "_ic_arg_0",.var "_ic_arg_1"]),
  .assign (.var "_sol_hoist_0") (.var wrapperRet)]

/-- Both operands originate in the wrapper's actual declarations. The
immutable read preserves runtime, and the original proposed price reaches the
actual library call without a replacement response world. -/
theorem wrapper_call (product : Inv32Internal.ProductLinked t) (floor : Inv32FloorCall.FloorLinked t)
    (fn : InternalFunction) (n : Nat) (c : Context) (r after : Runtime) (p : Nat)
    (found : t.lookup? key=some fn) (checked : bodyCheck fn=true)
    (hp : p<R) (P : r.lookupLocal? "proposedRepPerEthPrice"=some (.word p))
    (trace : Interaction.Transcript)
    (run : Interaction.Executes (Stmt.eval (n+20) t c r wrapper) trace (.ok (.normal after))) :
    ∃ (u : Nat) (caller returned : Runtime) (callTrace : Interaction.Transcript),
      u<10000000 ∧
      caller=(r.pushScope.declareLocal "_ic_arg_0" (.word p)
        |>.declareLocal "_ic_arg_1" (.word u) |>.declareLocal wrapperRet (.word 0)) ∧
      Interaction.Executes (Stmt.eval (n+18) t c caller
        (.internalCall [wrapperRet] key [.var "_ic_arg_0",.var "_ic_arg_1"]))
        callTrace (.ok (.normal returned)) ∧
      callTrace=[] ∧ returned.lookupLocal? wrapperRet=some (.word (quotient p u)) ∧
      returned.memory=r.memory ∧ returned.nextMemory=r.nextMemory ∧
      returned.nextMemoryByte=r.nextMemoryByte ∧
      returned.lookupLocal? "proposedRepPerEthPrice"=some (.word p) ∧
      ∃ inner copyTrace, after=inner.popScope ∧
        Interaction.Executes (Stmt.eval (n+19) t c returned
          (.assign (.var "_sol_hoist_0") (.var wrapperRet))) copyTrace (.ok (.normal inner)) := by
  open Inv48.MainExecution in
    obtain ⟨inner,exit,ordered⟩ := block_ordered _ _ _ _ _ _ _ run
    obtain ⟨r0,_,_,_,decl0,tail0⟩ := ordered_head _ _ _ _ _ _ _ _ ordered
    obtain ⟨r1,_,_,_,decl1,tail1⟩ := ordered_head _ _ _ _ _ _ _ _ tail0
    obtain ⟨r2,_,_,_,decl2,tail2⟩ := ordered_head _ _ _ _ _ _ _ _ tail1
    obtain ⟨r3,callTrace,_,_,captured,tail3⟩ := ordered_head _ _ _ _ _ _ _ _ tail2
    have read : r.pushScope.lookupLocal? "proposedRepPerEthPrice"=some (.word p) :=
      (lookup_push_scope _ _).trans P
    have declaration : Stmt.eval (n+19) t c r.pushScope
        (.varDecl .uint256 "_ic_arg_0" (some (.castOp .uintCleanup 256 (.var "proposedRepPerEthPrice"))))=
        pure (.normal (r.pushScope.declareLocal "_ic_arg_0" (.word p))) := by
      apply Inv32Hoist.declEval
      exact minimum_clean_local _ _ _ _ hp read
      rfl
    rw [declaration] at decl0
    cases decl0
    obtain ⟨u,hu,B⟩ := cleanup_immutable_declaration _ _ _ _ _ _ _ _ decl1
    rw [Stmt.eval] at decl2
    dsimp only at decl2
    rw [Ty.defaultValue] at decl2
    cases decl2
    have actual := captured_call_normal (n+17) _ _ _ _ _ _ _ _ captured
    have input : (r1.declareLocal wrapperRet (.word 0)).lookupLocal? "_ic_arg_0"=some (.word p) := by
      rw [B]
      simp [wrapperRet,lookup_declare_other,lookup_declare_self]
    have uncertainty : (r1.declareLocal wrapperRet (.word 0)).lookupLocal? "_ic_arg_1"=some (.word u) := by
      rw [B]
      simp [wrapperRet,lookup_declare_other,lookup_declare_self]
    obtain ⟨bound,empty,value,memory,frontier,bytes,locals⟩ :=
      observed_call t product floor fn n c _ r3 p u 0 "_ic_arg_0" "_ic_arg_1" wrapperRet
        found checked hp hu input uncertainty (lookup_declare_self _ _ _) callTrace actual
    refine ⟨u,_,r3,callTrace,bound,?_,actual,empty,value,?_,?_,?_,?_,?_⟩
    · rw [B]
    · simpa only [B,Runtime.declareLocal,Runtime.pushScope] using memory
    · simpa only [B,Runtime.declareLocal,Runtime.pushScope] using frontier
    · simpa only [B,Runtime.declareLocal,Runtime.pushScope] using bytes
    · rw [locals _ (by decide),B]
      simpa [wrapperRet,lookup_declare_other,lookup_push_scope] using P
    · obtain ⟨last,a,b,_,copy,done⟩ := ordered_head _ _ _ _ _ _ _ _ tail3
      cases done
      exact ⟨inner,a,exit,copy⟩

/-- The wrapper's actual copy and scope exit preserve the original price,
quote binding, complete memory and both allocation frontiers. -/
theorem wrapper_frame (product : Inv32Internal.ProductLinked t) (floor : Inv32FloorCall.FloorLinked t)
    (fn : InternalFunction) (n : Nat) (c : Context) (r after : Runtime) (p : Nat)
    (found : t.lookup? key=some fn) (checked : bodyCheck fn=true)
    (hp : p<R) (P : r.lookupLocal? "proposedRepPerEthPrice"=some (.word p))
    (H : r.lookupLocal? "_sol_hoist_0"=some (.word 0))
    (trace : Interaction.Transcript)
    (run : Interaction.Executes (Stmt.eval (n+20) t c r wrapper) trace (.ok (.normal after))) :
    ∃ u, u<10000000 ∧ after.memory=r.memory ∧ after.nextMemory=r.nextMemory ∧
      after.nextMemoryByte=r.nextMemoryByte ∧
      after.lookupLocal? "proposedRepPerEthPrice"=some (.word p) ∧
      after.lookupLocal? "quote"=r.lookupLocal? "quote" := by
  open Inv48.MainExecution in
    obtain ⟨u,caller,returned,callTrace,bound,callerEq,call,empty,value,memory,frontier,bytes,price,
      inner,copyTrace,exit,copy⟩ := wrapper_call t product floor fn n c r after p found checked hp P trace run
    have ret0 : caller.lookupLocal? wrapperRet=some (.word 0) := by
      rw [callerEq]; exact lookup_declare_self _ _ _
    have p0 : caller.lookupLocal? "_ic_arg_0"=some (.word p) := by
      rw [callerEq]; simp [wrapperRet,lookup_declare_other,lookup_declare_self]
    have u0 : caller.lookupLocal? "_ic_arg_1"=some (.word u) := by
      rw [callerEq]; simp [wrapperRet,lookup_declare_other,lookup_declare_self]
    rw [callerRun t product floor fn n c caller p u "_ic_arg_0" "_ic_arg_1" [wrapperRet]
      found checked hp bound p0 u0] at call
    obtain ⟨_,assigned⟩ := assign_normal_writeback _ _ _ _ _ rfl call
    have write : caller.assignLocal? wrapperRet (.word (quotient p u))=some returned := by
      simp only [Runtime.assignNamedValuesRef?,Runtime.assignLocalRefAware?] at assigned
      change (match caller.assignLocal? wrapperRet (.word (quotient p u)) with
        | some updated => some updated | none => none)=some returned at assigned
      cases eqn : caller.assignLocal? wrapperRet (.word (quotient p u)) <;> simp_all
    have hoist : returned.lookupLocal? "_sol_hoist_0"=some (.word 0) := by
      rw [assign_word_other _ _ _ _ _ _ (by decide : "_sol_hoist_0"≠wrapperRet) ret0 write,callerEq]
      simpa [wrapperRet,lookup_declare_other,lookup_push_scope] using H
    obtain ⟨_,copied,_⟩ := copy_word_readback _ _ _ _ _ _ _ _ _ _ hoist value copy
    have mem := assign_word_memory _ _ _ _ _ hoist copied
    have alloc := assign_word_allocation _ _ _ _ _ hoist copied
    have retained (other : String) (d0 : other≠"_ic_arg_0") (d1 : other≠"_ic_arg_1")
        (dr : other≠wrapperRet) (dh : other≠"_sol_hoist_0") :
        after.lookupLocal? other=r.lookupLocal? other := by
      have missing : topLookup inner other=none := by
        rw [assign_word_top_other _ _ _ _ _ _ dh hoist copied,
          assign_word_top_other _ _ _ _ _ _ dr ret0 write,callerEq]
        repeat rw [top_declare_other _ _ _ _ (by assumption)]
        rfl
      rw [exit,lookup_pop_missing _ _ missing,
        assign_word_other _ _ _ _ _ _ dh hoist copied,
        assign_word_other _ _ _ _ _ _ dr ret0 write,callerEq]
      simp only [lookup_declare_other _ _ _ _ dr,lookup_declare_other _ _ _ _ d1,
        lookup_declare_other _ _ _ _ d0,lookup_push_scope]
    refine ⟨u,bound,?_,?_,?_,?_,retained "quote" (by decide) (by decide) (by decide) (by decide)⟩
    · rw [exit]; exact mem.trans memory
    · rw [exit]; exact alloc.1.trans frontier
    · rw [exit]; exact alloc.2.trans bytes
    · rw [retained "proposedRepPerEthPrice" (by decide) (by decide) (by decide) (by decide)]
      exact P

/-- The wrapper is the exact nested source statement reached by the minimum. -/
theorem wrapper_source : Inv48.MainExecution.observedLiquidationStatements[1]?=some wrapper := rfl

end Inv48.CurrentLiquidation

#print axioms Inv48.CurrentLiquidation.never_normal
#print axioms Inv48.CurrentLiquidation.observed_call
#print axioms Inv48.CurrentLiquidation.wrapper_call

#print axioms Inv48.CurrentLiquidation.wrapper_frame
#print axioms Inv48.CurrentLiquidation.wrapper_source

import Inv48LiquidationWrapper
import Inv48MinimumDerived
open SolidCore.Solidity.Source EvmCompiler.Simulation Inv32Division Inv32Shapes
namespace Inv48.MinimumJoined
open Inv48.MainExecution Inv48.CurrentLiquidation
set_option maxRecDepth 262144
set_option maxHeartbeats 20000000

/-- Assigning a different scalar preserves a lookup at any enclosing depth. -/
theorem assign_drop_other (r : Runtime) (name other : String) (old word depth : Nat) (after : Runtime)
    (different : other≠name) (previous : r.lookupLocal? name=some (.word old))
    (assigned : r.assignLocal? name (.word word)=some after) :
    LocalEnv.lookup? (after.locals.drop depth) other=LocalEnv.lookup? (r.locals.drop depth) other := by
  simp only [Runtime.assignLocal?,previous,Value.coerceLike?] at assigned
  cases found : LocalEnv.assign? r.locals name (.word word) with
  | none => simp [found] at assigned
  | some changed =>
    simp only [found,Option.some.injEq] at assigned
    subst after
    suffices ∀ (frames : LocalEnv) (updated : LocalEnv) (depth : Nat),
        LocalEnv.assign? frames name (.word word)=some updated →
        LocalEnv.lookup? (updated.drop depth) other=LocalEnv.lookup? (frames.drop depth) other by
      exact this _ _ _ found
    intro frames
    induction frames with
    | nil => intro updated depth run; simp [LocalEnv.assign?] at run
    | cons frame rest ih =>
      intro updated depth run
      simp only [LocalEnv.assign?] at run
      cases first : Frame.assign? frame name (.word word) with
      | some changed =>
        simp only [first,Option.some.injEq] at run
        subst updated
        cases depth with
        | zero =>
          simp only [List.drop_zero,LocalEnv.lookup?]
          rw [frame_assign_other _ _ _ _ _ different first]
        | succ depth => rfl
      | none =>
        simp only [first] at run
        cases later : LocalEnv.assign? rest name (.word word) with
        | none => simp [later] at run
        | some changed =>
          simp only [later,Option.some.injEq] at run
          subst updated
          cases depth with
          | zero =>
            simp only [List.drop_zero,LocalEnv.lookup?]
            have stable := ih _ 0 later
            simp only [List.drop_zero] at stable
            rw [stable]
          | succ depth => exact ih _ depth later

/-- The wrapper's copy writes the quotient into the enclosing hoist, rather
than leaving the library result in a temporary return slot. -/
theorem wrapper_output (t : FunctionTable)
    (product : Inv32Internal.ProductLinked t) (floor : Inv32FloorCall.FloorLinked t)
    (fn : InternalFunction) (n : Nat) (c : Context) (r after : Runtime) (p : Nat)
    (found : t.lookup? key=some fn) (checked : bodyCheck fn=true)
    (hp : p<R) (P : r.lookupLocal? "proposedRepPerEthPrice"=some (.word p))
    (H : r.lookupLocal? "_sol_hoist_0"=some (.word 0))
    (trace : Interaction.Transcript)
    (run : Interaction.Executes (Stmt.eval (n+20) t c r wrapper) trace (.ok (.normal after))) :
    ∃ u, u<10000000 ∧ after.lookupLocal? "_sol_hoist_0"=some (.word (quotient p u)) ∧
      ∀ other depth, other≠"_sol_hoist_0" → other≠wrapperRet →
        LocalEnv.lookup? (after.locals.drop depth) other=LocalEnv.lookup? (r.locals.drop depth) other := by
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
  obtain ⟨_,copied,read⟩ := copy_word_readback _ _ _ _ _ _ _ _ _ _ hoist value copy
  have missing : topLookup returned "_sol_hoist_0"=none := by
    rw [assign_word_top_other _ _ _ _ _ _ (by decide : "_sol_hoist_0"≠wrapperRet) ret0 write,callerEq]
    repeat rw [top_declare_other _ _ _ _ (by decide)]
    rfl
  refine ⟨u,bound,?_,?_⟩
  · rw [exit]
    exact assign_word_pop_lookup _ _ _ _ _ hoist missing copied
  · intro other depth dh dr
    have a := assign_drop_other _ _ other _ _ (depth+1) _ dh hoist copied
    have b := assign_drop_other _ _ other _ _ (depth+1) _ dr ret0 write
    rw [exit]
    change LocalEnv.lookup? ((inner.locals.drop 1).drop depth) other=_
    rw [List.drop_drop,Nat.add_comm 1 depth,a,b,callerEq]
    simp only [Runtime.declareLocal,Runtime.pushScope,LocalEnv.declare,List.drop_succ_cons]

private theorem declare_drop (r : Runtime) (name : String) (value : Value) (depth : Nat) :
    (r.declareLocal name value).locals.drop (depth+1)=r.locals.drop (depth+1) := by
  cases shape : r.locals <;> simp [Runtime.declareLocal,LocalEnv.declare,shape]

/-- A successful observed nonzero guard retains its own runtime. -/
theorem guard_frame (n t c r name reason trace after word)
    (fit : word<R) (read : r.lookupLocal? name=some (.word word))
    (run : Interaction.Executes (Stmt.eval (n+1) t c r
      (.requireStmt (.binary .ne (.castOp .uintCleanup 256 (.var name)) (.word 0)) reason))
      trace (.ok (.normal after))) : after=r := by
  have positive := minimum_guard_positive _ _ _ _ _ _ _ _ _ fit read run
  have expression := minimum_nonzero_read c r name word fit read
  have nonzero : decide (word≠0)=true := by simp; omega
  rw [nonzero] at expression
  rw [Stmt.eval] at run
  dsimp only at run
  rw [expression] at run
  cases reason <;> cases run <;> rfl

/-- The actual liquidation prelude preserves the original proposed price and
quote, and both guards authenticate the values read by that execution. -/
theorem prelude_frame (t : FunctionTable)
    (product : Inv32Internal.ProductLinked t) (floor : Inv32FloorCall.FloorLinked t)
    (fn : InternalFunction) (n : Nat) (c : Context) (r after : Runtime) (p : Nat)
    (found : t.lookup? key=some fn) (checked : bodyCheck fn=true)
    (hp : p<R) (P : r.lookupLocal? "proposedRepPerEthPrice"=some (.word p))
    (trace : Interaction.Transcript)
    (run : Ordered (n+22) t c r (observedMinimumPrefix.take 2) trace after) :
    0<p ∧ ∃ u, u<10000000 ∧ 0<quotient p u ∧
      after.memory=r.memory ∧ after.nextMemory=r.nextMemory ∧ after.nextMemoryByte=r.nextMemoryByte ∧
      after.lookupLocal? "proposedRepPerEthPrice"=some (.word p) ∧
      after.lookupLocal? "quote"=r.lookupLocal? "quote" := by
  obtain ⟨guarded,_,_,_,guard,tail⟩ := ordered_head _ _ _ _ _ _ _ _ run
  have positive := minimum_guard_positive _ _ _ _ _ _ _ _ _ hp P guard
  have same := guard_frame _ _ _ _ _ _ _ _ _ hp P guard
  subst guarded
  obtain ⟨done,_,_,_,block,tail⟩ := ordered_head _ _ _ _ _ _ _ _ tail
  cases tail
  obtain ⟨inner,exit,ordered⟩ := block_ordered _ _ _ _ _ _ _ block
  obtain ⟨declared,_,_,_,decl0,tail⟩ := ordered_head _ _ _ _ _ _ _ _ ordered
  rw [Stmt.eval] at decl0
  dsimp only at decl0
  rw [Ty.defaultValue] at decl0
  cases decl0
  obtain ⟨wrapped,wrapperTrace,_,_,wrap,tail⟩ := ordered_head _ _ _ _ _ _ _ _ tail
  have input : (r.pushScope.declareLocal "_sol_hoist_0" (.word 0)).lookupLocal? "proposedRepPerEthPrice"=some (.word p) := by
    simpa [lookup_declare_other,lookup_push_scope] using P
  obtain ⟨u,bound,value,locals⟩ := wrapper_output t product floor fn (n+1) c _ wrapped p found checked hp input
    (lookup_declare_self _ _ _) wrapperTrace wrap
  obtain ⟨_,_,memory,frontier,bytes,_,_⟩ := wrapper_frame t product floor fn (n+1) c _ wrapped p found checked hp input
    (lookup_declare_self _ _ _) wrapperTrace wrap
  obtain ⟨declared,_,_,_,decl,tail⟩ := ordered_head _ _ _ _ _ _ _ _ tail
  have declaration : Stmt.eval (n+21) t c wrapped
      (.varDecl .uint256 "#view42510" (some (.castOp .uintCleanup 256
        (.castOp .uintCast 256 (.var "_sol_hoist_0")))))=
      pure (.normal (wrapped.declareLocal "#view42510" (.word (quotient p u)))) := by
    apply Inv32Hoist.declEval
    exact Inv48.MinimumMax.cast_local _ _ _ _ (quotientFits p u hp) value
    rfl
  rw [declaration] at decl
  cases decl
  obtain ⟨last,_,_,_,liquidationGuard,tail⟩ := ordered_head _ _ _ _ _ _ _ _ tail
  cases tail
  have liquidationRead := lookup_declare_self wrapped "#view42510" (.word (quotient p u))
  have nonzero := minimum_guard_positive _ _ _ _ _ _ _ _ _ (quotientFits p u hp) liquidationRead liquidationGuard
  have unchanged := guard_frame _ _ _ _ _ _ _ _ _ (quotientFits p u hp) liquidationRead liquidationGuard
  subst inner
  have price := locals "proposedRepPerEthPrice" 1 (by decide) (by decide)
  have quote := locals "quote" 1 (by decide) (by decide)
  refine ⟨positive,u,bound,nonzero,?_,?_,?_,?_,?_⟩
  · rw [exit]; exact memory
  · rw [exit]; exact frontier
  · rw [exit]; exact bytes
  · rw [exit]
    change LocalEnv.lookup? ((wrapped.declareLocal "#view42510" (.word (quotient p u))).locals.drop 1)
      "proposedRepPerEthPrice"=some (.word p)
    rw [declare_drop wrapped "#view42510" (.word (quotient p u)) 0,price]
    exact P
  · rw [exit]
    change LocalEnv.lookup? ((wrapped.declareLocal "#view42510" (.word (quotient p u))).locals.drop 1)
      "quote"=r.lookupLocal? "quote"
    rw [declare_drop wrapped "#view42510" (.word (quotient p u)) 0,quote]
    rfl

/-- The outer cleanup preserves allocated memory before either helper runs. -/
theorem outer_frame (n t c r trace after p)
    (fit : p<R) (read : r.lookupLocal? "proposedRepPerEthPrice"=some (.word p))
    (run : Ordered (n+1) t c r observedMinimumOuterPrefix trace after) :
    after.memory=r.memory ∧ after.nextMemory=r.nextMemory ∧ after.nextMemoryByte=r.nextMemoryByte := by
  cases run with
  | cons cleanup tail =>
    cases tail with
    | cons skip rest =>
      rw [Stmt.eval] at skip
      cases skip
      cases rest
      obtain ⟨_,assigned⟩ := cleanup_self_execution _ _ _ _ _ _ _ _ read fit cleanup
      exact ⟨assign_word_memory _ _ _ _ _ read assigned,assign_word_allocation _ _ _ _ _ read assigned⟩

/-- One complete minimum execution supplies the original price, both guards,
helper checkpoints, arithmetic, terminal return and both enclosing scope exits.
The environment is indexed by those actual helper runtimes and transcripts. -/
theorem whole_return (t : FunctionTable)
    (product : Inv32Internal.ProductLinked t) (floor : Inv32FloorCall.FloorLinked t)
    (fn : InternalFunction) (n : Nat) (c : Context) (runtime final : Runtime) (p : Nat)
    (found : t.lookup? key=some fn) (checked : bodyCheck fn=true)
    (fit : p<R) (read : runtime.lookupLocal? "proposedRepPerEthPrice"=some (.word p))
    (trace : Interaction.Transcript) (raw : List Value)
    (links : MathLinked t) (rejectionLinks : Inv32Rejection.Links t)
    (maxLinked : Inv32Library.LinkAt t minimumMaxKey [.word "a",.word "b"] [.word "_ret0"] Inv48.MinimumMax.body)
    (run : Interaction.Executes (Stmt.eval (n+93) t c runtime observedMinimumBody)
      trace (.ok (.returned final raw))) :
    ∃ (r middle : Runtime) (first second : Interaction.Transcript),
      0<p ∧ r.lookupLocal? "proposedRepPerEthPrice"=some (.word p) ∧
      ∃ u, u<10000000 ∧ 0<quotient p u ∧
      ∀ (rows : ScriptedResponder) (env : Inv48.MinimumDerived.Environment t c r middle rows first second),
        raw=[.word (max (Inv48.MinimumDerived.collateralValue env)
          (Inv03.ceilQuot (Inv48.MinimumDerived.repValue env*10^18) p))] ∧
        Inv48.QuoteFrontier.Preserves runtime final := by
  obtain ⟨entered,r,middle,arithmetic,before,inner,outerTrace,priorTrace,first,second,suffixTrace,terminalTrace,
    exit,outer,prior,collateral,rep,suffix,terminal⟩ := Inv48.MinimumDerived.whole_checkpoints (n+22) _ _ _ _ _ _ run
  have initial : runtime.pushScope.lookupLocal? "proposedRepPerEthPrice"=some (.word p) :=
    (lookup_push_scope _ _).trans read
  have binding := minimum_outer_price (n+91) _ _ _ _ _ _ fit initial outer
  have positive : 0<p := by
    obtain ⟨guardEntered,_,_,_,_,_,_,_,guardOuter,guardPrior,_⟩ :=
      observed_minimum_return_prefix (n+90) _ _ _ _ _ _ run
    have guardBinding := minimum_outer_price (n+91) _ _ _ _ _ _ fit initial guardOuter
    exact (minimum_observed_guards (n+88) _ _ _ _ _ _ fit guardBinding guardPrior).1
  obtain ⟨memory,frontier,bytes⟩ := outer_frame (n+91) _ _ _ _ _ _ fit initial outer
  obtain ⟨_,u,bound,nonzero,preMemory,preFrontier,preBytes,price,quote⟩ :=
    prelude_frame t product floor fn (n+69) c entered.pushScope r p found checked fit binding priorTrace prior
  refine ⟨r,middle,first,second,positive,price,u,bound,nonzero,?_⟩
  intro rows env
  obtain ⟨value,frame⟩ := Inv48.MinimumDerived.pair_arithmetic_return (n+22) t c r middle arithmetic before inner rows
    first second suffixTrace terminalTrace p raw env links rejectionLinks maxLinked fit positive price
    collateral rep suffix terminal
  have pre : Inv48.QuoteFrontier.Preserves runtime r := by
    apply Inv48.QuoteFrontier.of_memory
    · exact preMemory.trans memory
    · exact le_of_eq (preFrontier.trans frontier).symm
    · exact le_of_eq (preBytes.trans bytes).symm
  refine ⟨value,?_⟩
  rw [exit]
  have complete := Inv48.QuoteFrontier.trans _ _ _ pre frame
  exact ⟨complete.frontier,complete.byteFrontier,complete.cells⟩

/-- The actual minimum call restores saved caller locals and writes its derived
scalar while retaining every cell allocated before the call. -/
theorem caller_writeback (t : FunctionTable)
    (product : Inv32Internal.ProductLinked t) (floor : Inv32FloorCall.FloorLinked t)
    (liquidationFn minimumFn : InternalFunction) (n : Nat) (c : Context)
    (caller after : Runtime) (p old : Nat) (argument target : String)
    (found : t.lookup? key=some liquidationFn) (checked : bodyCheck liquidationFn=true)
    (minimumFound : t.lookup? "__internal_minimumToken1ReportAttoEthForPrice(uint256)#[SolidCore.Solidity.Ty.uint 256]"=some minimumFn)
    (params : minimumFn.params=[⟨"proposedRepPerEthPrice",.uint256,false⟩])
    (returns : minimumFn.returns=[⟨"_ret0",.uint256,false⟩])
    (body : minimumFn.body=observedMinimumBody)
    (fit : p<R) (read : caller.lookupLocal? argument=some (.word p))
    (destination : caller.lookupLocal? target=some (.word old))
    (different : "quote"≠target)
    (trace : Interaction.Transcript)
    (links : MathLinked t) (rejectionLinks : Inv32Rejection.Links t)
    (maxLinked : Inv32Library.LinkAt t minimumMaxKey [.word "a",.word "b"] [.word "_ret0"] Inv48.MinimumMax.body)
    (run : Interaction.Executes (Stmt.eval (n+95) t c caller
      (.internalCall [target] "__internal_minimumToken1ReportAttoEthForPrice(uint256)#[SolidCore.Solidity.Ty.uint 256]" [.var argument]))
      trace (.ok (.normal after))) :
    ∃ (r middle : Runtime) (first second : Interaction.Transcript), 0<p ∧
      ∀ (rows : ScriptedResponder)
        (env : Inv48.MinimumDerived.Environment t {c with checked:=true} r middle rows first second),
        after.lookupLocal? target=some (.word (max (Inv48.MinimumDerived.collateralValue env)
          (Inv03.ceilQuot (Inv48.MinimumDerived.repValue env*10^18) p))) ∧
        after.lookupLocal? "quote"=caller.lookupLocal? "quote" ∧
        Inv48.QuoteFrontier.Preserves caller after := by
  obtain ⟨actualFn,arguments,evaluated,entered,saved,result,a,b,d,
    lookup,enter,split,reads,actual,finish⟩ := internal_call_outcomes (n+94) _ _ _ _ _ _ _ _ run
  have same : actualFn=minimumFn := Option.some.inj (lookup.symm.trans minimumFound)
  subst actualFn
  have args : Expr.evalRefArgList c caller [.var argument]=pure ([.word p],caller) := by
    change Expr.evalRefArgListFuel 2 c caller [.var argument]=_
    simp only [Expr.evalRefArgListFuel,Inv32ProductCall.wordArg _ _ _ _ read,Inv48.CurrentClone.bindPure]
  rw [args] at reads
  cases reads
  have entry : internalCallEnter? minimumFn [.word p] caller=
      some (({caller with locals:=[]} : Runtime).withFrame
        [("proposedRepPerEthPrice",.word p),("_ret0",.word 0)],caller.locals) := by
    unfold internalCallEnter? InternalFunction.initialFrame? InternalFunction.returnDefaultBindings
    rw [params,returns]
    simp [BindingDecl.bindArgsRef?,BindingDecl.bindArgRef?,BindingDecl.bindArg?,BindingDecl.defaultBinding,
      Ty.coerceValue?,Ty.defaultValue,Runtime.withFrame]
  rw [entry] at enter
  cases enter
  rw [body] at actual
  obtain ⟨callee,values,returned,_,_⟩ := finish_normal_writeback _ _ _ _ _ _ rfl finish
  cases result with
  | normal runtime => exact False.elim (observed_minimum_never_normal _ _ _ _ _ _ actual)
  | returned callee raw =>
    have initial : (({caller with locals:=[]} : Runtime).withFrame
        [("proposedRepPerEthPrice",.word p),("_ret0",.word 0)]).lookupLocal? "proposedRepPerEthPrice"=some (.word p) := by
      simp [Runtime.withFrame,Runtime.lookupLocal?,LocalEnv.lookup?,Frame.lookup?]
    obtain ⟨r,middle,first,second,positive,price,u,bound,nonzero,derived⟩ :=
      whole_return t product floor liquidationFn (n+1) {c with checked:=true} _ callee p found checked fit initial
        b raw links rejectionLinks maxLinked actual
    refine ⟨r,middle,first,second,positive,?_⟩
    intro rows env
    obtain ⟨value,frame⟩ := derived rows env
    rw [value] at finish
    have original : Inv48.QuoteFrontier.Preserves caller callee :=
      ⟨frame.frontier,frame.byteFrontier,frame.cells⟩
    obtain ⟨retained,output,locals⟩ := Inv48.QuoteFrontier.restored_return minimumFn caller callee after target old _ d
      returns destination original finish
    exact ⟨output,locals "quote" different,retained⟩
  | _ => exact False.elim returned

end Inv48.MinimumJoined
#print axioms Inv48.MinimumJoined.wrapper_output

#print axioms Inv48.MinimumJoined.assign_drop_other
#print axioms Inv48.MinimumJoined.guard_frame
#print axioms Inv48.MinimumJoined.prelude_frame

#print axioms Inv48.MinimumJoined.outer_frame
#print axioms Inv48.MinimumJoined.whole_return

#print axioms Inv48.MinimumJoined.caller_writeback

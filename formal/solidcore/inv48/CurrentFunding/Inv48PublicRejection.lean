import Inv48Catalogue
import Inv48NormalEvidence
open SolidCore.Solidity.Source EvmCompiler.Simulation Inv32Division Inv32Shapes
namespace Inv48.PublicRejection
open Inv48.MainExecution Inv48.RequestExecution Inv48.RequestFields
set_option maxRecDepth 262144
set_option maxHeartbeats 20000000

/-- A reached failure skips every remaining statement in its enclosing list. -/
theorem list_reverts (n t c r pre selected suffix first before checkpoint final err)
    (prior : Ordered n t c r pre first before)
    (failure : Interaction.Executes (Stmt.eval n t c before selected)
      checkpoint (.ok (Result.reverted final err))) :
    Interaction.Executes (Stmt.evalList n t c r (pre ++ selected :: suffix))
      (first ++ checkpoint) (.ok (Result.reverted final err)) := by
  induction prior with
  | nil =>
    simp only [List.nil_append, Stmt.evalList]
    rw [← List.append_nil checkpoint]
    apply Interaction.Executes.bind_ok failure
    exact .done _
  | cons step tail ih =>
    rw [List.cons_append, Stmt.evalList, List.append_assoc]
    apply Interaction.Executes.bind_ok step
    exact ih failure

/-- Reverts leave each lexical block with its scope popped. -/
theorem block_reverts (n t c r pre selected suffix first before checkpoint final err)
    (prior : Ordered n t c r.pushScope pre first before)
    (failure : Interaction.Executes (Stmt.eval n t c before selected)
      checkpoint (.ok (Result.reverted final err))) :
    Interaction.Executes (Stmt.eval (n+1) t c r (.block (pre ++ selected :: suffix)))
      (first ++ checkpoint) (.ok (Result.reverted final.popScope err)) := by
  rw [Stmt.eval]
  simpa only [List.append_nil, Bind.bind, Pure.pure] using Interaction.Executes.bind_ok
    (next := fun result => pure (result.mapRuntime Runtime.popScope))
    (list_reverts n t c r.pushScope pre selected suffix first before checkpoint final err prior failure)
    (Interaction.Executes.done (.ok (Result.reverted final.popScope err)))

/-- captureReturn consumes successful helper returns, but preserves failure. -/
theorem capture_reverts (n t c r targets stmt trace final err)
    (failure : Interaction.Executes (Stmt.eval n t c r stmt) trace (.ok (Result.reverted final err))) :
    Interaction.Executes (Stmt.eval (n+1) t c r (.captureReturn targets stmt))
      trace (.ok (Result.reverted final err)) := by
  rw [Stmt.eval, ← List.append_nil trace]
  apply Interaction.Executes.bind_ok failure
  exact .done _

/-- Actual argument evaluation, table lookup and frame entry suffice to carry a
callee rejection to its caller; no successful enclosing execution is assumed. -/
theorem call_reverts (n t c r targets key args values evaluated fn entered saved
    first checkpoint final err)
    (arguments : Interaction.Executes (Expr.evalRefArgList c r args).caught first
      (.ok (.ok (values,evaluated))))
    (found : t.lookup? key=some fn)
    (entry : internalCallEnter? fn values evaluated=some (entered,saved))
    (failure : Interaction.Executes (Stmt.eval n t {c with checked:=true} entered fn.body)
      checkpoint (.ok (Result.reverted final err))) :
    Interaction.Executes (Stmt.eval (n+1) t c r (.internalCall targets key args))
      (first ++ checkpoint) (.ok (Result.reverted final err)) := by
  rw [Stmt.eval]
  apply Interaction.Executes.bind_ok arguments
  simp only [found,entry]
  simpa only [List.append_nil, Bind.bind, Pure.pure] using Interaction.Executes.bind_ok (next := internalCallFinish fn targets saved) failure
    (Interaction.Executes.done (.ok (Result.reverted final err)))

/-- An executable prior from a particular enclosing invocation to a selected
statement. Constructors carry the actual syntax, argument trace, production
lookup and frame entry. This is reachability evidence, not an implication from
successful completion of the enclosing invocation. -/
inductive Reaches (t : FunctionTable) :
    Nat → Context → Runtime → Stmt → Nat → Context → Runtime → Stmt →
      Interaction.Transcript → Prop
  | here (n c r stmt) : Reaches t n c r stmt n c r stmt []
  | block {n c r pre selected suffix first before k innerC innerR innerStmt later}
      (prior : Ordered n t c r.pushScope pre first before)
      (child : Reaches t n c before selected k innerC innerR innerStmt later) :
      Reaches t (n+1) c r (.block (pre ++ selected :: suffix)) k innerC innerR innerStmt (first ++ later)
  | capture {n c r targets stmt k innerC innerR innerStmt first}
      (child : Reaches t n c r stmt k innerC innerR innerStmt first) :
      Reaches t (n+1) c r (.captureReturn targets stmt) k innerC innerR innerStmt first
  | call {n c r targets key args values evaluated fn entered saved first k innerC innerR innerStmt later}
      (arguments : Interaction.Executes (Expr.evalRefArgList c r args).caught first
        (.ok (.ok (values,evaluated))))
      (found : t.lookup? key=some fn)
      (entry : internalCallEnter? fn values evaluated=some (entered,saved))
      (child : Reaches t n {c with checked:=true} entered fn.body k innerC innerR innerStmt later) :
      Reaches t (n+1) c r (.internalCall targets key args) k innerC innerR innerStmt (first ++ later)

/-- Compose through every enclosing minimum, quote, private request and public
body represented by the reached path. The exact rejection reason survives. -/
theorem reaches_reverts {t n c r stmt k innerC innerR innerStmt first}
    (path : Reaches t n c r stmt k innerC innerR innerStmt first)
    (checkpoint final err)
    (failure : Interaction.Executes (Stmt.eval k t innerC innerR innerStmt)
      checkpoint (.ok (Result.reverted final err))) :
    ∃ after, Interaction.Executes (Stmt.eval n t c r stmt)
      (first ++ checkpoint) (.ok (Result.reverted after err)) := by
  induction path with
  | here => exact ⟨final,failure⟩
  | block prior child ih =>
    obtain ⟨after,run⟩ := ih failure
    exact ⟨after.popScope,by simpa only [List.append_assoc] using block_reverts _ _ _ _ _ _ _ _ _ _ _ _ prior run⟩
  | capture child ih =>
    obtain ⟨after,run⟩ := ih failure
    exact ⟨after,capture_reverts _ _ _ _ _ _ _ _ _ run⟩
  | call arguments found entry child ih =>
    obtain ⟨after,run⟩ := ih failure
    exact ⟨after,by simpa only [List.append_assoc] using call_reverts _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ arguments found entry run⟩

/-- Zero proposed price or zero rounded liquidation at its actual reached guard
rejects the enclosing invocation, including a public body when that is the root.
There is no successful public/quote premise and no oracle environment premise. -/
theorem reached_zero_reverts (t n c r body k innerC innerR name message first)
    (path : Reaches t n c r body (k+1) innerC innerR
      (.requireStmt (.binary .ne (.castOp .uintCleanup 256 (.var name)) (.word 0)) (some message)) first)
    (read : innerR.lookupLocal? name=some (.word 0)) :
    ∃ after, Interaction.Executes (Stmt.eval n t c r body) first
      (.ok (Result.reverted after (RevertData.error message))) := by
  have failure := Inv48.Catalogue.zero_guard_reverts k t innerC innerR name message read
  have run : Interaction.Executes (Stmt.eval (k+1) t innerC innerR
      (.requireStmt (.binary .ne (.castOp .uintCleanup 256 (.var name)) (.word 0)) (some message)))
      [] (.ok (Result.reverted innerR (RevertData.error message))) := by
    rw [failure]
    exact .done _
  simpa only [List.append_nil, Bind.bind, Pure.pure] using reaches_reverts path [] innerR (RevertData.error message) run

/-- An overflowing REP-side ceiling rejects through the same actual enclosing
continuations. Operands are read at the reached production rounded call. -/
theorem reached_overflow_reverts (t : FunctionTable) (links : MathLinked t)
    (rejectionLinks : Inv32Rejection.Links t) (n : Nat) (c : Context) (r : Runtime) (body : Stmt)
    (k : Nat) (innerC : Context) (innerR : Runtime) (a b den mode : String) (targets : List String)
    (rep price : Nat) (first : Interaction.Transcript)
    (path : Reaches t n c r body (k+33) innerC innerR
      (.internalCall targets Inv32Bodies.Ceil.key [.var a,.var b,.var den,.var mode]) first)
    (repFit : rep<R) (priceFit : price<R) (positive : 0<price)
    (over : R≤Inv03.ceilQuot (rep*10^18) price)
    (X : innerR.lookupLocal? a=some (.word rep))
    (Y : innerR.lookupLocal? b=some (.word (10^18)))
    (D : innerR.lookupLocal? den=some (.word price))
    (U : innerR.lookupLocal? mode=some (.word 1)) :
    ∃ after err, Interaction.Executes (Stmt.eval n t c r body) first (.ok (Result.reverted after err)) := by
  obtain ⟨final,err,failure⟩ := Inv48.Catalogue.rep_bound_reverts t links rejectionLinks k innerC innerR
    a b den mode targets rep price repFit priceFit positive over X Y D U
  have run : Interaction.Executes (Stmt.eval (k+33) t innerC innerR
      (.internalCall targets Inv32Bodies.Ceil.key [.var a,.var b,.var den,.var mode]))
      [] (.ok (Result.reverted final err)) := by
    rw [failure]
    exact .done _
  obtain ⟨after,result⟩ := reaches_reverts path [] final err run
  exact ⟨after,err,by simpa only [List.append_nil, Bind.bind, Pure.pure] using result⟩

/-- The actual minimum's first guard rejects zero from its entered price
binding. Only the two executed cleanup/skip statements precede the failure;
neither helper execution nor a successful minimum result is assumed. -/
theorem minimum_zero_reverts (n t c r entered first)
    (read : r.lookupLocal? "proposedRepPerEthPrice"=some (.word 0))
    (prior : Ordered (n+2) t c r.pushScope observedMinimumOuterPrefix first entered) :
    ∃ after, Interaction.Executes (Stmt.eval (n+3) t c r observedMinimumBody) first
      (.ok (Result.reverted after (RevertData.error "Initial oracle price zero"))) := by
  have readScope : r.pushScope.lookupLocal? "proposedRepPerEthPrice"=some (.word 0) :=
    (lookup_push_scope _ _).trans read
  have binding := minimum_outer_price (n+1) t c r.pushScope first entered 0 (by decide) readScope prior
  have path : Reaches t (n+3) c r observedMinimumBody (n+1) c entered.pushScope
      (.requireStmt (.binary .ne (.castOp .uintCleanup 256 (.var "proposedRepPerEthPrice")) (.word 0))
        (some "Initial oracle price zero")) first := by
    change Reaches t (n+3) c r
      (.block (observedMinimumOuterPrefix ++ [.block observedMinimumStatements])) _ _ _ _ _
    have child : Reaches t (n+2) c entered (.block observedMinimumStatements) (n+1) c entered.pushScope
        (.requireStmt (.binary .ne (.castOp .uintCleanup 256 (.var "proposedRepPerEthPrice")) (.word 0))
          (some "Initial oracle price zero")) [] := by
      change Reaches t (n+2) c entered (.block ([] ++ _ :: _)) _ _ _ _ _
      exact .block (.nil _) (.here _ _ _ _)
    simpa only [List.append_nil] using Reaches.block (suffix := []) prior child
  exact reached_zero_reverts _ _ _ _ _ _ _ _ _ _ _ path binding

/-- A concrete input witness: a zero-price minimum rejects for arbitrary state,
context and function table, without executing either external helper. -/
theorem zero_minimum_witness (n : Nat) (t : FunctionTable) (c : Context) (base : Runtime) :
    ∃ after, Interaction.Executes (Stmt.eval (n+3) t c
      {base with locals:=[[ ("proposedRepPerEthPrice",.word 0),("_ret0",.word 0) ]]} observedMinimumBody) []
      (.ok (Result.reverted after (RevertData.error "Initial oracle price zero"))) := by
  let r : Runtime := {base with locals:=[[ ("proposedRepPerEthPrice",.word 0),("_ret0",.word 0) ]]}
  apply minimum_zero_reverts n t c r r.pushScope []
  · rfl
  · unfold observedMinimumOuterPrefix
    apply Ordered.cons (first:=[]) (later:=[]) (mid:=r.pushScope)
      (stmt := .assign (.var "proposedRepPerEthPrice") (.castOp .uintCleanup 256 (.var "proposedRepPerEthPrice")))
      (rest := [.skip])
    · have read : r.pushScope.lookupLocal? "proposedRepPerEthPrice"=some (.word 0) := rfl
      have rhs : Expr.eval c r.pushScope (.castOp .uintCleanup 256 (.var "proposedRepPerEthPrice"))=
          pure (.word 0,r.pushScope) := by
        change Expr.evalFuel 3 c r.pushScope (.castOp .uintCleanup 256 (.var "proposedRepPerEthPrice"))=_
        apply Inv32Guards.clean 2 _ _ _ _ (by decide)
        exact variable_word_eval _ _ _ _ _ read
      have preserving := cast_rhs_preserving _ _ _ _ _ _ rhs
      have resolver : ((LValue.var "proposedRepPerEthPrice").resolveWithRuntime c r.pushScope).caught=
          pure (.ok (.local "proposedRepPerEthPrice",r.pushScope)) := by
        simp [LValue.resolveWithRuntime,LValue.toExpr,Expr.resolveLValue,Expr.resolveLValueFuel,
          Runtime.lookupStorageBase?,read,SolI.caught,Pure.pure,Interaction.pure,
          MonadExcept.tryCatch,tryCatchThe,MonadExceptOf.tryCatch]
        rfl
      have caughtPure {α : Type} (x : α) : (pure x : SolI α).caught=pure (.ok x) := rfl
      have thenPure {α β : Type} (x : α) (next : α → SolI β) :
          (pure x >>= next)=next x := rfl
      rw [Stmt.eval]
      dsimp only
      simp only [rhs,preserving,ite_self,caughtPure,thenPure,resolver]
      simp [ResolvedLValue.write,r,Runtime.pushScope,Runtime.assignLocal?,Value.coerceLike?,
        Runtime.lookupLocal?,LocalEnv.lookup?,Frame.lookup?,LocalEnv.assign?,Frame.assign?]
      exact .done _
    · apply Ordered.cons (first:=[]) (later:=[]) (mid:=r.pushScope) (stmt := .skip) (rest := [])
      · rw [Stmt.eval]
        exact .done _
      · exact .nil _

/-- The runtime made by the public function boundary from its original state,
initial argument frame and the interpreter's actual value credit. -/
def publicEntry (c : Context) (state : State) (frame : Frame) : Runtime :=
  { state := {state with
      selfBalance := SolidCore.Solidity.Shared.addWord
        (SolidCore.Solidity.Shared.Account.balanceAt c.accountBalances c.self) c.value
      worldMutatedSinceAdoption := true}
    locals := [frame] }

/-- Carry body rejection through the public epilogue, including restoration of
exactly the original state. A body-level revert is not the final call result. -/
theorem public_call_reverts (n t c fn state args frame trace final err)
    (accepts : fn.acceptsValue c.value=true)
    (initial : fn.initialFrame? args=some frame)
    (failure : Interaction.Executes (Stmt.eval n t c (publicEntry c state frame) fn.body)
      trace (.ok (Result.reverted final err))) :
    ∃ call, FunctionDef.call n t c fn state args=some call ∧
      Interaction.Executes call trace (.ok (CallResult.reverted state err.untagFixedBytes)) := by
  refine ⟨Interaction.map (FunctionDef.callBodyResult fn state)
    (Stmt.eval n t c (publicEntry c state frame) fn.body),?_,?_⟩
  · simp only [FunctionDef.call,FunctionDef.evalBodyEntry,accepts,initial,ite_true,Option.map_some]
    rfl
  · unfold Interaction.map
    rw [← List.append_nil trace]
    apply Interaction.Executes.bind_ok failure
    exact .done _

/-- A reached zero guard of either production public route rejects its public
call with the original state restored. The production table is fixed by the
pinned imported source, and every intervening call uses Reaches.call's actual
table lookup and argument/frame evidence. Reached-path construction remains an
explicit obligation; no successful public invocation is used to prove failure. -/
theorem production_public_zero_reverts (model)
    (production : SolidCore.Solidity.TypeCheck.CheckedInput.contract
      SolidCore.Solidity.Target77_2.importedSourceUnit "SharedPoolPriceFeed"=.ok model)
    (operations : Bool) (fn : FunctionDef)
    (found : model.core.functions.find? (fun (f : FunctionDef) =>
      f.name==(if operations then "requestSecurityPoolPriceWithOperations" else "requestSecurityPoolPrice"))=some fn)
    (n : Nat) (c : Context) (state : State) (args : List Value) (frame : Frame)
    (accepts : fn.acceptsValue c.value=true) (initial : fn.initialFrame? args=some frame)
    (k : Nat) (innerC : Context) (innerR : Runtime) (name message : String) (first : Interaction.Transcript)
    (path : Reaches model.core.table n c (publicEntry c state frame) fn.body (k+1) innerC innerR
      (.requireStmt (.binary .ne (.castOp .uintCleanup 256 (.var name)) (.word 0)) (some message)) first)
    (read : innerR.lookupLocal? name=some (.word 0)) :
    ∃ call, FunctionDef.call n model.core.table c fn state args=some call ∧
      Interaction.Executes call first
        (.ok (CallResult.reverted state (RevertData.error message).untagFixedBytes)) := by
  have _ := production
  have _ := found
  obtain ⟨after,failure⟩ := reached_zero_reverts _ _ _ _ _ _ _ _ _ _ _ path read
  exact public_call_reverts _ _ _ _ _ _ _ _ _ _ accepts initial failure

/-- Once an actual public invocation enters the production minimum with a zero
price argument, rejection is constructed from that input through the complete
minimum body and every enclosing continuation to the public rollback. The
minimum has its real parameter/return frame and retains the caller's memory.
No guard execution, helper execution or completed quote is assumed. -/
theorem production_public_zero_minimum_reverts (model)
    (production : SolidCore.Solidity.TypeCheck.CheckedInput.contract
      SolidCore.Solidity.Target77_2.importedSourceUnit "SharedPoolPriceFeed"=.ok model)
    (operations : Bool) (fn : FunctionDef)
    (found : model.core.functions.find? (fun (f : FunctionDef) =>
      f.name==(if operations then "requestSecurityPoolPriceWithOperations" else "requestSecurityPoolPrice"))=some fn)
    (n : Nat) (c : Context) (state : State) (args : List Value) (frame : Frame)
    (accepts : fn.acceptsValue c.value=true) (initial : fn.initialFrame? args=some frame)
    (k : Nat) (innerC : Context) (base : Runtime) (first : Interaction.Transcript)
    (path : Reaches model.core.table n c (publicEntry c state frame) fn.body (k+3) innerC
      {base with locals:=[[ ("proposedRepPerEthPrice",.word 0),("_ret0",.word 0) ]]} observedMinimumBody first) :
    ∃ call, FunctionDef.call n model.core.table c fn state args=some call ∧
      Interaction.Executes call first
        (.ok (CallResult.reverted state (RevertData.error "Initial oracle price zero").untagFixedBytes)) := by
  have _ := production
  have _ := found
  obtain ⟨minimumAfter,minimumFailure⟩ := zero_minimum_witness k model.core.table innerC base
  obtain ⟨after,failure⟩ := reaches_reverts path [] minimumAfter
    (RevertData.error "Initial oracle price zero") minimumFailure
  simp only [List.append_nil] at failure
  exact public_call_reverts _ _ _ _ _ _ _ _ _ _ accepts initial failure

/-- The actual REP-side overflow also reaches the production public epilogue.
The ceiling is tested on recovered operands, before uint256 truncation. -/
theorem production_public_overflow_reverts (model)
    (production : SolidCore.Solidity.TypeCheck.CheckedInput.contract
      SolidCore.Solidity.Target77_2.importedSourceUnit "SharedPoolPriceFeed"=.ok model)
    (operations : Bool) (fn : FunctionDef)
    (found : model.core.functions.find? (fun (f : FunctionDef) =>
      f.name==(if operations then "requestSecurityPoolPriceWithOperations" else "requestSecurityPoolPrice"))=some fn)
    (links : MathLinked model.core.table) (rejectionLinks : Inv32Rejection.Links model.core.table)
    (n : Nat) (c : Context) (state : State) (args : List Value) (frame : Frame)
    (accepts : fn.acceptsValue c.value=true) (initial : fn.initialFrame? args=some frame)
    (k : Nat) (innerC : Context) (innerR : Runtime) (a b den mode : String) (targets : List String)
    (rep price : Nat) (first : Interaction.Transcript)
    (path : Reaches model.core.table n c (publicEntry c state frame) fn.body (k+33) innerC innerR
      (.internalCall targets Inv32Bodies.Ceil.key [.var a,.var b,.var den,.var mode]) first)
    (repFit : rep<R) (priceFit : price<R) (positive : 0<price)
    (over : R≤Inv03.ceilQuot (rep*10^18) price)
    (X : innerR.lookupLocal? a=some (.word rep))
    (Y : innerR.lookupLocal? b=some (.word (10^18)))
    (D : innerR.lookupLocal? den=some (.word price))
    (U : innerR.lookupLocal? mode=some (.word 1)) :
    ∃ call, ∃ err : RevertData, FunctionDef.call n model.core.table c fn state args=some call ∧
      Interaction.Executes call first (.ok (CallResult.reverted state err.untagFixedBytes)) := by
  have _ := production
  have _ := found
  obtain ⟨after,err,failure⟩ := reached_overflow_reverts _ links rejectionLinks n c
    (publicEntry c state frame) fn.body k innerC innerR a b den mode targets rep price first path
    repFit priceFit positive over X Y D U
  obtain ⟨call,entry,result⟩ := public_call_reverts _ _ _ _ _ _ _ _ _ _ accepts initial failure
  exact ⟨call,err,entry,result⟩

/-- The actual uncertainty guard rejects an out-of-range observed word. -/
theorem uncertainty_guard_reverts (n t c r u)
    (fit : u<R) (invalid : 10000000≤u)
    (read : r.lookupLocal? "uncertainty"=some (.word u)) :
    Stmt.eval (n+1) t c r Inv48.CurrentLiquidation.uncertaintyRequire=
      pure (.reverted r (RevertData.error "Invalid oracle uncertainty")) := by
  unfold Inv48.CurrentLiquidation.uncertaintyRequire
  rw [Stmt.eval]
  dsimp only
  rw [Inv48.CurrentLiquidation.uncertaintyEval c r u fit read]
  simp only [show ¬u<10000000 by omega,ite_false]
  rfl

/-- Construct the rejection from the actual library argument frame and cleanup
prologue. The floor arithmetic and its helpers are never executed. -/
theorem uncertainty_body_reverts (n : Nat) (t : FunctionTable) (c : Context)
    (base : Runtime) (p u : Nat) (tail : Frame) (priceFit : p<R)
    (fit : u<R) (invalid : 10000000≤u) :
    ∃ after, Interaction.Executes (Stmt.eval (n+3) t c
      (Inv48.CurrentLiquidation.entry base p u tail) Inv48.CurrentLiquidation.body) []
      (.ok (.reverted after (RevertData.error "Invalid oracle uncertainty"))) := by
  let r := Inv48.CurrentLiquidation.entry base p u tail
  have prior : Ordered (n+2) t c r.pushScope
      [Inv48.CurrentLiquidation.clean "price",Inv48.CurrentLiquidation.clean "uncertainty",.skip] [] r.pushScope := by
    apply ordered_of_normal
    rw [Inv48.CurrentLiquidation.prologue t (n+1) c base p u tail priceFit fit]
    exact .done _
  have read : r.pushScope.pushScope.lookupLocal? "uncertainty"=some (.word u) := by
    simp [r,Inv48.CurrentLiquidation.entry,Runtime.withFrame,Runtime.pushScope,
      Runtime.lookupLocal?,LocalEnv.lookup?,Frame.lookup?]
  have failure : Interaction.Executes (Stmt.eval (n+1) t c r.pushScope.pushScope
      Inv48.CurrentLiquidation.uncertaintyRequire) []
      (.ok (.reverted r.pushScope.pushScope (RevertData.error "Invalid oracle uncertainty"))) := by
    rw [uncertainty_guard_reverts n t c _ u fit invalid read]
    exact .done _
  have child := block_reverts (n+1) t c r.pushScope []
    Inv48.CurrentLiquidation.uncertaintyRequire
    [.varDecl .uint256 "_sol_hoist_0" none,
      .block (Inv48.CurrentLiquidation.setup ++ [Inv48.CurrentLiquidation.nested,Inv48.CurrentLiquidation.copy]),
      Inv48.CurrentLiquidation.ret] [] r.pushScope.pushScope [] r.pushScope.pushScope
    (RevertData.error "Invalid oracle uncertainty") (.nil _) failure
  have whole := block_reverts (n+2) t c r _ _ [] [] r.pushScope [] _
    (RevertData.error "Invalid oracle uncertainty") prior child
  refine ⟨r.pushScope.pushScope.popScope.popScope,?_⟩
  rw [Inv48.CurrentLiquidation.bodyShape]
  exact whole

#print axioms uncertainty_guard_reverts
#print axioms uncertainty_body_reverts

/-- The wrapper reads its uncertainty from the actual runtime immutable loader,
then enters the authenticated library frame. No successful wrapper is assumed. -/
theorem uncertainty_wrapper_reverts (n : Nat) (t : FunctionTable) (c : Context)
    (r : Runtime) (p u : Nat) (fn : InternalFunction)
    (found : t.lookup? Inv48.CurrentLiquidation.key=some fn)
    (checked : Inv48.CurrentLiquidation.bodyCheck fn=true)
    (priceFit : p<R) (fit : u<R) (invalid : 10000000≤u)
    (price : r.lookupLocal? "proposedRepPerEthPrice"=some (.word p))
    (immutable : r.loadImmutableField c "targetPriceErrorForDispute"=.ok (.word u)) :
    ∃ after, Interaction.Executes (Stmt.eval (n+6) t c r Inv48.CurrentLiquidation.wrapper) []
      (.ok (.reverted after (RevertData.error "Invalid oracle uncertainty"))) := by
  open Inv48.CurrentLiquidation in
    let r0 := r.pushScope.declareLocal "_ic_arg_0" (.word p)
    let r1 := r0.declareLocal "_ic_arg_1" (.word u)
    let r2 := r1.declareLocal wrapperRet (.word 0)
    have d0 := Inv32Hoist.declEval (n+4) t c r.pushScope "_ic_arg_0" .uint256
      (.castOp .uintCleanup 256 (.var "proposedRepPerEthPrice")) p
      (minimum_clean_local _ _ _ _ priceFit ((lookup_push_scope _ _).trans price)) rfl
    have imm : r0.loadImmutableField c "targetPriceErrorForDispute"=.ok (.word u) := immutable
    have raw : Expr.evalFuel 1 c r0 (.immutable "targetPriceErrorForDispute")=pure (.word u,r0) := by
      rw [Expr.evalFuel,imm]
      rfl
    have cleaned : Expr.eval c r0 (.castOp .uintCleanup 256 (.immutable "targetPriceErrorForDispute"))=
        pure (.word u,r0) := by
      exact Inv32Guards.clean 1 c r0 _ u fit raw
    have d1 := Inv32Hoist.declEval (n+4) t c r0 "_ic_arg_1" .uint256
      (.castOp .uintCleanup 256 (.immutable "targetPriceErrorForDispute")) u cleaned rfl
    have d2 : Stmt.eval (n+5) t c r1 (.varDecl .uint256 wrapperRet none)=pure (.normal r2) :=
      Inv32FloorStart.zero (n+4) t c r1 wrapperRet
    have P : r2.lookupLocal? "_ic_arg_0"=some (.word p) := by
      simp [r2,r1,r0,wrapperRet,lookup_declare_other,lookup_declare_self]
    have U : r2.lookupLocal? "_ic_arg_1"=some (.word u) := by
      simp [r2,r1,wrapperRet,lookup_declare_other,lookup_declare_self]
    have args : Expr.evalRefArgList c r2 [.var "_ic_arg_0",.var "_ic_arg_1"]=pure ([.word p,.word u],r2) := by
      change Expr.evalRefArgListFuel 3 c r2 [.var "_ic_arg_0",.var "_ic_arg_1"]=pure ([.word p,.word u],r2)
      simp only [Expr.evalRefArgListFuel,Inv32ProductCall.wordArg _ _ _ _ P,
        Inv32ProductCall.wordArg _ _ _ _ U,Inv48.CurrentClone.bindPure]
    obtain ⟨ps,rs,bd⟩ := body_sound fn checked
    have entered : internalCallEnter? fn [.word p,.word u] r2=
        some (entry {r2 with locals:=[]} p u [("_ret0",.word 0)],r2.locals) := by
      unfold internalCallEnter? InternalFunction.initialFrame? InternalFunction.returnDefaultBindings
      rw [ps,rs]
      simp [BindingDecl.bindArgsRef?,BindingDecl.bindArgRef?,BindingDecl.bindArg?,
        BindingDecl.defaultBinding,Ty.coerceValue?,Ty.defaultValue,entry,Runtime.withFrame]
    obtain ⟨final,failure⟩ := uncertainty_body_reverts n t {c with checked:=true}
      {r2 with locals:=[]} p u [("_ret0",.word 0)] priceFit fit invalid
    rw [← bd] at failure
    have arguments : Interaction.Executes (Expr.evalRefArgList c r2
        [.var "_ic_arg_0",.var "_ic_arg_1"]).caught [] (.ok (.ok ([.word p,.word u],r2))) := by
      rw [args]; exact .done _
    have call := call_reverts (n+3) t c r2 [wrapperRet] key _ _ _ fn _ r2.locals
      [] [] final _ arguments found entered failure
    have captured := capture_reverts (n+4) t c r2 [wrapperRet] _ [] final _ call
    have prior : Ordered (n+5) t c r.pushScope
        [ .varDecl .uint256 "_ic_arg_0" (some (.castOp .uintCleanup 256 (.var "proposedRepPerEthPrice"))),
          .varDecl .uint256 "_ic_arg_1" (some (.castOp .uintCleanup 256 (.immutable "targetPriceErrorForDispute"))),
          .varDecl .uint256 wrapperRet none] [] r2 := by
      apply Ordered.cons (first:=[]) (later:=[]) (by rw [d0]; exact .done _)
      apply Ordered.cons (first:=[]) (later:=[]) (by rw [d1]; exact .done _)
      apply Ordered.cons (first:=[]) (later:=[]) (by rw [d2]; exact .done _)
      exact .nil _
    exact ⟨final.popScope,block_reverts (n+5) t c r _ _
      [.assign (.var "_sol_hoist_0") (.var wrapperRet)] [] r2 [] final _ prior captured⟩

#print axioms uncertainty_wrapper_reverts

/-- A zero quotient is produced by the actual immutable-reading wrapper and
copied back to its existing zero local. Every wrapper statement is executed. -/
theorem zero_liquidation_wrapper (n : Nat) (t : FunctionTable) (c : Context)
    (r : Runtime) (p u : Nat) (fn : InternalFunction)
    (product : Inv32Internal.ProductLinked t) (floor : Inv32FloorCall.FloorLinked t)
    (found : t.lookup? Inv48.CurrentLiquidation.key=some fn)
    (checked : Inv48.CurrentLiquidation.bodyCheck fn=true)
    (priceFit : p<R) (valid : u<10000000) (zero : Inv48.CurrentLiquidation.quotient p u=0)
    (price : r.lookupLocal? "proposedRepPerEthPrice"=some (.word p))
    (destination : r.lookupLocal? "_sol_hoist_0"=some (.word 0))
    (immutable : r.loadImmutableField c "targetPriceErrorForDispute"=.ok (.word u)) :
    Stmt.eval (n+20) t c r Inv48.CurrentLiquidation.wrapper=pure (.normal r) := by
  open Inv48.CurrentLiquidation in
    let r0 := r.pushScope.declareLocal "_ic_arg_0" (.word p)
    let r1 := r0.declareLocal "_ic_arg_1" (.word u)
    let r2 := r1.declareLocal wrapperRet (.word 0)
    have fit : u<R := lt_trans valid (by decide)
    have d0 := Inv32Hoist.declEval (n+18) t c r.pushScope "_ic_arg_0" .uint256
      (.castOp .uintCleanup 256 (.var "proposedRepPerEthPrice")) p
      (minimum_clean_local _ _ _ _ priceFit ((lookup_push_scope _ _).trans price)) rfl
    have imm : r0.loadImmutableField c "targetPriceErrorForDispute"=.ok (.word u) := immutable
    have raw : Expr.evalFuel 1 c r0 (.immutable "targetPriceErrorForDispute")=pure (.word u,r0) := by
      rw [Expr.evalFuel,imm]; rfl
    have cleaned : Expr.eval c r0 (.castOp .uintCleanup 256 (.immutable "targetPriceErrorForDispute"))=
        pure (.word u,r0) := Inv32Guards.clean 1 c r0 _ u fit raw
    have d1 := Inv32Hoist.declEval (n+18) t c r0 "_ic_arg_1" .uint256
      (.castOp .uintCleanup 256 (.immutable "targetPriceErrorForDispute")) u cleaned rfl
    have d2 : Stmt.eval (n+19) t c r1 (.varDecl .uint256 wrapperRet none)=pure (.normal r2) :=
      Inv32FloorStart.zero (n+18) t c r1 wrapperRet
    have P : r2.lookupLocal? "_ic_arg_0"=some (.word p) := by
      simp [r2,r1,r0,wrapperRet,lookup_declare_other,lookup_declare_self]
    have U : r2.lookupLocal? "_ic_arg_1"=some (.word u) := by
      simp [r2,r1,wrapperRet,lookup_declare_other,lookup_declare_self]
    have ret : r2.lookupLocal? wrapperRet=some (.word 0) := lookup_declare_self _ _ _
    have dst : r2.lookupLocal? "_sol_hoist_0"=some (.word 0) := by
      simpa [r2,r1,r0,wrapperRet,lookup_declare_other,lookup_push_scope] using destination
    have unchanged (name : String) (read : r2.lookupLocal? name=some (.word 0)) :
        r2.assignLocal? name (.word 0)=some r2 := by
      simp only [Runtime.assignLocal?,read,Value.coerceLike?]
      rw [Inv48.RequestTransport.locals_assign_same _ _ _ read]
    have store : r2.assignNamedValuesRef? [wrapperRet] [.word 0]=some r2 := by
      simp [Runtime.assignNamedValuesRef?,Runtime.assignLocalRefAware?,unchanged _ ret]
    have call : Stmt.eval (n+18) t c r2 (.internalCall [wrapperRet] key [.var "_ic_arg_0",.var "_ic_arg_1"])=
        pure (.normal r2) := by
      rw [callerRun t product floor fn n c r2 p u "_ic_arg_0" "_ic_arg_1" [wrapperRet]
        found checked priceFit valid P U,zero]
      simp [internalCallAssign,store]
    have captured := Inv32Internal.capture (n+18) t c r2 r2 [wrapperRet] _ call
    have copied := Inv32Temps.copy (n+18) t c r2 r2 "_sol_hoist_0" wrapperRet 0 0 dst ret (unchanged _ dst)
    have sequence : Stmt.evalList (n+19) t c r.pushScope
        [ .varDecl .uint256 "_ic_arg_0" (some (.castOp .uintCleanup 256 (.var "proposedRepPerEthPrice"))),
          .varDecl .uint256 "_ic_arg_1" (some (.castOp .uintCleanup 256 (.immutable "targetPriceErrorForDispute"))),
          .varDecl .uint256 wrapperRet none,
          .captureReturn [wrapperRet] (.internalCall [wrapperRet] key [.var "_ic_arg_0",.var "_ic_arg_1"]),
          .assign (.var "_sol_hoist_0") (.var wrapperRet)] = pure (.normal r2) := by
      rw [Inv32FloorStart.seqStep _ _ _ _ _ _ _ d0,
        Inv32FloorStart.seqStep _ _ _ _ _ _ _ d1,
        Inv32FloorStart.seqStep _ _ _ _ _ _ _ d2,
        Inv32FloorStart.seqStep _ _ _ _ _ _ _ captured,
        Inv32FloorStart.seqStep _ _ _ _ _ _ _ copied,Stmt.evalList]
    rw [wrapper,Stmt.eval]
    dsimp only
    rw [sequence]
    rfl

/-- The wrapper's actual zero result reaches the exact nonzero liquidation
require before any exposure helper or REP-side arithmetic is executed. -/
theorem zero_liquidation_block_reverts (n : Nat) (t : FunctionTable) (c : Context)
    (r : Runtime) (p u : Nat) (fn : InternalFunction)
    (product : Inv32Internal.ProductLinked t) (floor : Inv32FloorCall.FloorLinked t)
    (found : t.lookup? Inv48.CurrentLiquidation.key=some fn)
    (checked : Inv48.CurrentLiquidation.bodyCheck fn=true)
    (priceFit : p<R) (valid : u<10000000) (zero : Inv48.CurrentLiquidation.quotient p u=0)
    (price : r.lookupLocal? "proposedRepPerEthPrice"=some (.word p))
    (immutable : r.loadImmutableField c "targetPriceErrorForDispute"=.ok (.word u)) :
    ∃ after, Interaction.Executes (Stmt.eval (n+21) t c r (.block observedLiquidationStatements)) []
      (.ok (.reverted after (RevertData.error "Oracle liquidation price is zero"))) := by
  let d := r.pushScope.declareLocal "_sol_hoist_0" (.word 0)
  let view := d.declareLocal "#view42510" (.word 0)
  have P : d.lookupLocal? "proposedRepPerEthPrice"=some (.word p) := by
    simpa [d,lookup_declare_other,lookup_push_scope] using price
  have immutableD : d.loadImmutableField c "targetPriceErrorForDispute"=.ok (.word u) := immutable
  have wrapper := zero_liquidation_wrapper n t c d p u fn product floor found checked priceFit valid zero
    P (lookup_declare_self _ _ _) immutableD
  have decl := Inv32FloorStart.zero (n+19) t c r.pushScope "_sol_hoist_0"
  have value : Expr.eval c d (.castOp .uintCleanup 256 (.castOp .uintCast 256 (.var "_sol_hoist_0")))=
      pure (.word 0,d) := by
    exact Inv48.MinimumMax.cast_local c d "_sol_hoist_0" 0 (by decide) (lookup_declare_self _ _ _)
  have declaration := Inv32Hoist.declEval (n+19) t c d "#view42510" .uint256
    (.castOp .uintCleanup 256 (.castOp .uintCast 256 (.var "_sol_hoist_0"))) 0 value rfl
  dsimp only [Inv48.CurrentLiquidation.wrapper,Inv48.CurrentLiquidation.wrapperRet,
    Inv48.CurrentLiquidation.key] at wrapper
  have prior : Ordered (n+20) t c r.pushScope (observedLiquidationStatements.take 3) [] view := by
    apply Ordered.cons (first:=[]) (later:=[]) (mid:=d) (by rw [decl]; exact .done _)
    apply Ordered.cons (first:=[]) (later:=[]) (mid:=d) (by rw [wrapper]; exact .done _)
    apply Ordered.cons (first:=[]) (later:=[]) (mid:=view) (by rw [declaration]; exact .done _)
    exact .nil _
  have failure := Inv48.Catalogue.zero_guard_reverts (n+19) t c view "#view42510"
    "Oracle liquidation price is zero" (lookup_declare_self _ _ _)
  refine ⟨view.popScope,?_⟩
  exact block_reverts (n+20) t c r (observedLiquidationStatements.take 3)
    (.requireStmt (.binary .ne (.castOp .uintCleanup 256 (.var "#view42510")) (.word 0))
      (some "Oracle liquidation price is zero")) [] [] view [] view _ prior (by rw [failure]; exact .done _)

#print axioms zero_liquidation_wrapper
#print axioms zero_liquidation_block_reverts

/-- Construct the five actual rounded-call declarations before overflow.
The REP scalar and price are copied from the minimum helper checkpoint. -/
theorem minimum_rounded_reverts (n : Nat) (t : FunctionTable) (c : Context) (r : Runtime)
    (rep price : Nat) (links : MathLinked t) (rejectionLinks : Inv32Rejection.Links t)
    (repFit : rep<R) (priceFit : price<R) (positive : 0<price)
    (over : R≤Inv03.ceilQuot (rep*10^18) price)
    (repRead : r.lookupLocal? "_sol_hoist_1"=some (.word rep))
    (priceRead : r.lookupLocal? "proposedRepPerEthPrice"=some (.word price)) :
    ∃ after err, Interaction.Executes (Stmt.eval (n+35) t c r (.block minimumRoundedStatements)) []
      (.ok (.reverted after err)) := by
  let r0 := r.pushScope.declareLocal "_ic_arg_0" (.word rep)
  let r1 := r0.declareLocal "_ic_arg_1" (.word (10^18))
  let r2 := r1.declareLocal "_ic_arg_2" (.word price)
  let r3 := r2.declareLocal "_ic_arg_3" (.word 1)
  let r4 := r3.declareLocal "_ret___library_Math_mulDiv_overload_1_0" (.word 0)
  have d0 := Inv32Hoist.declEval (n+33) t c r.pushScope "_ic_arg_0" .uint256
    (.castOp .uintCleanup 256 (.var "_sol_hoist_1")) rep
    (minimum_clean_local _ _ _ _ repFit ((lookup_push_scope _ _).trans repRead)) rfl
  have d1 := Inv32Hoist.declEval (n+33) t c r0 "_ic_arg_1" .uint256
    (.ternary (.word 1) (.word 1000000000000000000) (.word 1000000000000000000))
    (10^18) (by rfl) rfl
  have P : r1.lookupLocal? "proposedRepPerEthPrice"=some (.word price) := by
    simp only [r1,r0,lookup_declare_other,lookup_push_scope,ne_eq,String.reduceEq,not_false_eq_true]
    exact priceRead
  have d2 := Inv32Hoist.declEval (n+33) t c r1 "_ic_arg_2" .uint256
    (.castOp .uintCleanup 256 (.var "proposedRepPerEthPrice")) price
    (minimum_clean_local _ _ _ _ priceFit P) rfl
  have d3 := mode_declaration (n+33) t c r2
  have d4 : Stmt.eval (n+34) t c r3
      (.varDecl .uint256 "_ret___library_Math_mulDiv_overload_1_0" none)=pure (.normal r4) :=
    Inv32FloorStart.zero (n+33) t c r3 "_ret___library_Math_mulDiv_overload_1_0"
  obtain ⟨after,err,overflow⟩ := Inv48.Catalogue.rep_bound_reverts t links rejectionLinks n c r4
    "_ic_arg_0" "_ic_arg_1" "_ic_arg_2" "_ic_arg_3" pinnedTargets rep price
    repFit priceFit positive over
    (by simp [r4,r3,r2,r1,r0,lookup_declare_other,lookup_declare_self])
    (by simp [r4,r3,r2,r1,r0,lookup_declare_other,lookup_declare_self])
    (by simp [r4,r3,r2,r1,r0,lookup_declare_other,lookup_declare_self])
    (by simp [r4,r3,r2,r1,r0,lookup_declare_other,lookup_declare_self])
  have failure : Interaction.Executes (Stmt.eval (n+33) t c r4
      (.internalCall pinnedTargets Inv32Bodies.Ceil.key
        [.var "_ic_arg_0",.var "_ic_arg_1",.var "_ic_arg_2",.var "_ic_arg_3"])) []
      (.ok (.reverted after err)) := by
    rw [overflow]
    exact .done _
  have captured := capture_reverts (n+33) t c r4 pinnedTargets _ [] after err failure
  have prior : Ordered (n+34) t c r.pushScope (minimumRoundedStatements.take 5) [] r4 := by
    change Ordered _ _ _ _ [_,_,_,_,_] _ _
    apply Ordered.cons (first:=[]) (later:=[]) (by rw [d0]; exact .done _)
    apply Ordered.cons (first:=[]) (later:=[]) (by rw [d1]; exact .done _)
    apply Ordered.cons (first:=[]) (later:=[]) (by rw [d2]; exact .done _)
    apply Ordered.cons (first:=[]) (later:=[]) (by rw [d3]; exact .done _)
    apply Ordered.cons (first:=[]) (later:=[]) (by rw [d4]; exact .done _)
    exact .nil _
  refine ⟨after.popScope,err,?_⟩
  exact block_reverts (n+34) t c r (minimumRoundedStatements.take 5) _
    (minimumRoundedStatements.drop 6) [] r4 [] after err prior captured

/-- The REP-side overflow operand is derived from the exact observed helper
responses. No REP-minimum return value or rounded-call operand is assumed. -/
theorem observed_helpers_overflow (n : Nat) (t : FunctionTable) (c : Context)
    (r middle after : Runtime) (rows : ScriptedResponder) (first second : Interaction.Transcript)
    (price : Nat) (env : Inv48.MinimumDerived.Environment t c r middle rows first second)
    (links : MathLinked t) (rejectionLinks : Inv32Rejection.Links t)
    (priceFit : price<R) (positive : 0<price)
    (priceRead : r.lookupLocal? "proposedRepPerEthPrice"=some (.word price))
    (collateralRun : Interaction.Executes (Stmt.eval (n+69) t c (r.declareLocal "_sol_hoist_0" (.word 0))
      (Inv48.MinimumScalars.scalarHoist Inv48.MinimumScalars.collateralRet "_sol_hoist_0"
        Inv48.CurrentCollateralMinimum.key)) first (.ok (.normal middle)))
    (repRun : Interaction.Executes (Stmt.eval (n+69) t c (middle.declareLocal "_sol_hoist_1" (.word 0))
      (Inv48.MinimumScalars.scalarHoist Inv48.MinimumScalars.repRet "_sol_hoist_1"
        Inv48.CurrentRepMinimum.key)) second (.ok (.normal after)))
    (over : R≤Inv03.ceilQuot (Inv48.MinimumDerived.repValue env*10^18) price) :
    ∃ final err, Interaction.Executes (Stmt.eval (n+35) t c
      (after.declareLocal "_sol_hoist_2" (.word 0)) (.block minimumRoundedStatements)) []
      (.ok (.reverted final err)) := by
  obtain ⟨_,repRead,P,_⟩ := Inv48.MinimumDerived.pair_result n t c r middle after rows first second price
    env priceRead collateralRun repRun
  exact minimum_rounded_reverts n t c _ (Inv48.MinimumDerived.repValue env) price links rejectionLinks
    (Inv48.CurrentRepMinimum.ceilingFits _ env.rep.fit) priceFit positive over
    ((lookup_declare_other _ _ _ _ (by decide)).trans repRead)
    ((lookup_declare_other _ _ _ _ (by decide)).trans P)

#print axioms minimum_rounded_reverts
#print axioms observed_helpers_overflow

/-- Compose both observed helper executions and the rounded overflow at the
same list fuel. The caller is the original minimum's inner-block runtime after
its two guards; all later minimum statements are skipped. -/
theorem minimum_helpers_overflow_reverts (n : Nat) (t : FunctionTable) (c : Context)
    (entered r middle after : Runtime) (rows : ScriptedResponder)
    (pre first second : Interaction.Transcript) (price : Nat)
    (env : Inv48.MinimumDerived.Environment t c r middle rows first second)
    (links : MathLinked t) (rejectionLinks : Inv32Rejection.Links t)
    (priceFit : price<R) (positive : 0<price)
    (priceRead : r.lookupLocal? "proposedRepPerEthPrice"=some (.word price))
    (guards : Ordered (n+69) t c entered.pushScope (observedMinimumStatements.take 2) pre r)
    (collateralRun : Interaction.Executes (Stmt.eval (n+69) t c (r.declareLocal "_sol_hoist_0" (.word 0))
      (Inv48.MinimumScalars.scalarHoist Inv48.MinimumScalars.collateralRet "_sol_hoist_0"
        Inv48.CurrentCollateralMinimum.key)) first (.ok (.normal middle)))
    (repRun : Interaction.Executes (Stmt.eval (n+69) t c (middle.declareLocal "_sol_hoist_1" (.word 0))
      (Inv48.MinimumScalars.scalarHoist Inv48.MinimumScalars.repRet "_sol_hoist_1"
        Inv48.CurrentRepMinimum.key)) second (.ok (.normal after)))
    (over : R≤Inv03.ceilQuot (Inv48.MinimumDerived.repValue env*10^18) price) :
    ∃ final err, Interaction.Executes (Stmt.eval (n+70) t c entered (.block observedMinimumStatements))
      (pre++first++second) (.ok (.reverted final err)) := by
  obtain ⟨_,repRead,P,_⟩ := Inv48.MinimumDerived.pair_result n t c r middle after rows first second price
    env priceRead collateralRun repRun
  let rounded := after.declareLocal "_sol_hoist_2" (.word 0)
  obtain ⟨final,err,failure⟩ := minimum_rounded_reverts (n+34) t c rounded
    (Inv48.MinimumDerived.repValue env) price links rejectionLinks
    (Inv48.CurrentRepMinimum.ceilingFits _ env.rep.fit) priceFit positive over
    ((lookup_declare_other _ _ _ _ (by decide)).trans repRead)
    ((lookup_declare_other _ _ _ _ (by decide)).trans P)
  have d0 := Inv32FloorStart.zero (n+68) t c r "_sol_hoist_0"
  have d1 := Inv32FloorStart.zero (n+68) t c middle "_sol_hoist_1"
  have d2 := Inv32FloorStart.zero (n+68) t c after "_sol_hoist_2"
  have helpers : Ordered (n+69) t c r ((observedMinimumStatements.drop 2).take 5)
      (first++second) rounded := by
    change Ordered _ _ _ _ [_,_,_,_,_] _ _
    apply Ordered.cons (first:=[]) (later:=first++second) (by rw [d0]; exact .done _)
    apply Ordered.cons (first:=first) (later:=second)
      collateralRun
    apply Ordered.cons (first:=[]) (later:=second) (by rw [d1]; exact .done _)
    have last : Ordered (n+69) t c after [.varDecl .uint256 "_sol_hoist_2" none] [] rounded :=
      .cons (by rw [d2]; exact .done _) (.nil _)
    simpa only [List.append_nil,Inv48.MinimumScalars.scalarHoist,Inv48.MinimumScalars.repRet,
      Inv48.CurrentRepMinimum.key] using Ordered.cons repRun last
  have prior : Ordered (n+69) t c entered.pushScope (observedMinimumStatements.take 7)
      (pre++first++second) rounded := by
    have combine {x y z xs ys a b}
        (left : Ordered (n+69) t c x xs a y) (right : Ordered (n+69) t c y ys b z) :
        Ordered (n+69) t c x (xs++ys) (a++b) z := by
      induction left with
      | nil => exact right
      | cons step tail ih =>
        simpa only [List.cons_append,List.append_assoc] using Ordered.cons step (ih right)
    have combined := combine guards helpers
    have partition : observedMinimumStatements.take 7=observedMinimumStatements.take 2 ++
        (observedMinimumStatements.drop 2).take 5 := rfl
    rw [partition]
    simpa only [List.append_assoc] using combined
  refine ⟨final.popScope,err,?_⟩
  have shape : observedMinimumStatements=observedMinimumStatements.take 7 ++
      .block minimumRoundedStatements :: observedMinimumStatements.drop 8 := rfl
  rw [shape]
  simpa only [List.append_nil] using block_reverts (n+69) t c entered
    (observedMinimumStatements.take 7) (.block minimumRoundedStatements)
    (observedMinimumStatements.drop 8) (pre++first++second) rounded [] final err prior failure

#print axioms minimum_helpers_overflow_reverts

/-- Assemble the minimum environment at the exact recovered helper callers
and transcripts. REP is a decoded oracle observation, not an assumed minimum
helper return. Collateral still supplies its two separately indexed observations. -/
def observedMinimumEnvironment (t : FunctionTable) (c : Context) (r middle : Runtime)
    (rows : ScriptedResponder) (first second : Interaction.Transcript)
    (collateralFn repFn : InternalFunction)
    (collateralFound : t.lookup? Inv48.CurrentCollateralMinimum.key=some collateralFn)
    (collateralChecked : Inv48.CurrentCollateralMinimum.bodyCheck collateralFn=true)
    (repFound : t.lookup? Inv48.CurrentRepMinimum.key=some repFn)
    (repChecked : Inv48.CurrentRepMinimum.bodyCheck repFn=true)
    (collateral : Inv48.CollateralObserved.Environment t {c with checked:=true}
      {Inv48.MinimumDerived.collateralCaller r with locals:=[]} rows)
    (compatible : ScriptedCompatible rows first)
    (repRows : ScriptedResponder) (repCompatible : ScriptedCompatible repRows second)
    (size : (Inv48.CurrentClone.bytes {c with checked:=true}
      {Inv48.MinimumDerived.repCaller middle with locals:=[]}).length=141)
    (rep : Inv48.CollateralObserved.WordObservation {c with checked:=true}
      {Inv48.MinimumDerived.repCaller middle with locals:=[]} repRows
      (Inv48.CurrentAggregateBody.poolValue {c with checked:=true}
        (Inv48.CurrentRepMinimum.start {Inv48.MinimumDerived.repCaller middle with locals:=[]}))
      (Inv48.CurrentRepMinimum.wire (Inv48.CurrentAggregateBody.universeValue {c with checked:=true}
        (Inv48.CurrentRepMinimum.start {Inv48.MinimumDerived.repCaller middle with locals:=[]})))) :
    Inv48.MinimumDerived.Environment t c r middle rows first second :=
  { collateralFn,collateralFound,collateralChecked,collateral,collateralCompatible:=compatible,
    repFn,repFound,repChecked,
    rep := {
      linked:=collateral.linked
      ceilLinked:=collateral.ceilLinked
      uintLinked:=collateral.uintLinked
      rows:=repRows
      compatible:=repCompatible
      value:=rep.value
      response:=rep.response
      size:=size
      fit:=rep.fit
      away:=rep.away
      ok:=rep.ok
      answer:=rep.answer
      decoded:=rep.decoded} }

/-- Bind the separately rounded initial REP to the actual numeric escrow
callee entry. This establishes the argument binding, without token-ledger claims. -/
theorem initial_rep_callee_binding (n : Nat) (t : FunctionTable) (c : Context)
    (supplied price halt bounty gas : Nat)
    (params : ∀ fn, t.lookup? escrowKey=some fn → fn.params=Inv48.PrivatePrefix.escrowParams)
    (actual : NumericCallee n t c escrowKey
      [.word c.sender,.word supplied,.word (Inv03.ceilQuot (supplied*price) (10^18)),
        .word halt,.word bounty,.word gas]) :
    ∃ (fn : InternalFunction) (entered : Runtime) (result : Result) (trace : Interaction.Transcript),
      t.lookup? escrowKey=some fn ∧
      entered.lookupLocal? "repAmount"=some (.word (Inv03.ceilQuot (supplied*price) (10^18))) ∧
      Inv48.OperationsPrefix.ExecutesOK (Stmt.eval n t {c with checked:=true} entered fn.body) trace result ∧
      ∀ amount, Inv03.ceilQuot (supplied*price) (10^18)≤amount ↔ supplied*price≤amount*10^18 := by
  obtain ⟨fn,entered,result,trace,found,_,_,rep,_,_,_,run⟩ :=
    Inv48.PrivatePrefix.numeric_escrow_entry n t c supplied (Inv03.ceilQuot (supplied*price) (10^18))
      halt bounty gas params actual
  exact ⟨fn,entered,result,trace,found,rep,run,fun amount => Inv48.initialRep supplied price amount⟩

/-- At the transfer checkpoint, the production REP transfer's cast preserves
that separately rounded amount. The source site and checkpoint read stay explicit;
this is neither a custody theorem nor a claim that entry locals survive the prefix. -/
theorem initial_rep_transfer_binding (c : Context) (r : Runtime) (body : Stmt)
    (supplied price : Nat) (source : Inv48.NormalCapture.escrowRepSite body=true)
    (fit : Inv03.ceilQuot (supplied*price) (10^18)<R)
    (read : r.lookupLocal? "repAmount"=some (.word (Inv03.ceilQuot (supplied*price) (10^18)))) :
    atPath body [8,9]=some Inv48.NormalCapture.escrowRep ∧
      Expr.eval c r (.castOp .uintCast 256 (.var "repAmount"))=
        pure (.word (Inv03.ceilQuot (supplied*price) (10^18)),r) := by
  refine ⟨Inv48.NormalCapture.escrow_rep_source body source,?_⟩
  exact Inv48.CurrentClone.castBits (Inv08.localReads c r _ _ read) 256
    (by decide) (by decide) fit _ (by decide)

#print axioms initial_rep_callee_binding
#print axioms initial_rep_transfer_binding

/-- The selected public minimum has the exact generated scalar entry and body.
The replay checks this predicate on the selector-selected pinned production entry. -/
def minimumEntryCheck (fn : FunctionDef) : Bool :=
  match fn.params,fn.returns with
  | [⟨"proposedRepPerEthPrice",.uint256,false⟩],[⟨"_ret0",.uint256,false⟩] =>
      fn.name=="minimumToken1ReportAttoEthForPrice" && observedMinimumSites fn.body
  | _,_ => false

/-- Zero is the decoded public argument itself. No reached path, successful
quote, helper execution or oracle environment is needed for public rollback. -/
theorem minimum_entry_zero_reverts (fn : FunctionDef) (valid : minimumEntryCheck fn=true)
    (n : Nat) (t : FunctionTable) (c : Context) (state : State)
    (accepts : fn.acceptsValue c.value=true) :
    ∃ call, FunctionDef.call (n+3) t c fn state [.word 0]=some call ∧
      Interaction.Executes call []
        (.ok (CallResult.reverted state (RevertData.error "Initial oracle price zero").untagFixedBytes)) := by
  unfold minimumEntryCheck at valid
  split at valid
  next params returns =>
    have sites : observedMinimumSites fn.body=true := by
      have both : (fn.name=="minimumToken1ReportAttoEthForPrice")=true ∧ observedMinimumSites fn.body=true := by
        simpa only [Bool.and_eq_true] using valid
      exact both.2
    have body := observed_minimum_source fn.body sites
    have initial : fn.initialFrame? [.word 0]=some
        [("proposedRepPerEthPrice",.word 0),("_ret0",.word 0)] := by
      simp [FunctionDef.initialFrame?,FunctionDef.returnDefaultBindings,params,returns,
        BindingDecl.bindArgs?,BindingDecl.bindArg?,BindingDecl.defaultBinding,Ty.coerceValue?,Ty.defaultValue]
    obtain ⟨after,failure⟩ := zero_minimum_witness n t c
      (publicEntry c state [("proposedRepPerEthPrice",.word 0),("_ret0",.word 0)])
    rw [← body] at failure
    exact public_call_reverts _ _ _ _ _ _ _ _ _ _ accepts initial failure
  next => contradiction

/-- Starting with the public argument frame, construct cleanup, the positive
price guard, the liquidation local and its wrapper before invalid uncertainty.
The immutable premise is the interpreter's actual load from this public state. -/
theorem minimum_entry_uncertainty_reverts (fn : FunctionDef) (valid : minimumEntryCheck fn=true)
    (n : Nat) (t : FunctionTable) (c : Context) (state : State) (p u : Nat)
    (library : InternalFunction) (found : t.lookup? Inv48.CurrentLiquidation.key=some library)
    (checked : Inv48.CurrentLiquidation.bodyCheck library=true)
    (priceFit : p<R) (positive : 0<p) (fit : u<R) (invalid : 10000000≤u)
    (accepts : fn.acceptsValue c.value=true)
    (immutable : (publicEntry c state [("proposedRepPerEthPrice",.word p),("_ret0",.word 0)]).loadImmutableField c "targetPriceErrorForDispute"=.ok (.word u)) :
    ∃ call, FunctionDef.call (n+9) t c fn state [.word p]=some call ∧
      Interaction.Executes call []
        (.ok (CallResult.reverted state (RevertData.error "Invalid oracle uncertainty").untagFixedBytes)) := by
  unfold minimumEntryCheck at valid
  split at valid
  next params returns =>
    have sites : observedMinimumSites fn.body=true := by
      have both : (fn.name=="minimumToken1ReportAttoEthForPrice")=true ∧ observedMinimumSites fn.body=true := by
        simpa only [Bool.and_eq_true] using valid
      exact both.2
    have body := observed_minimum_source fn.body sites
    have initial : fn.initialFrame? [.word p]=some
        [("proposedRepPerEthPrice",.word p),("_ret0",.word 0)] := by
      simp [FunctionDef.initialFrame?,FunctionDef.returnDefaultBindings,params,returns,
        BindingDecl.bindArgs?,BindingDecl.bindArg?,BindingDecl.defaultBinding,Ty.coerceValue?,Ty.defaultValue]
    let r := publicEntry c state [("proposedRepPerEthPrice",.word p),("_ret0",.word 0)]
    have price : r.pushScope.lookupLocal? "proposedRepPerEthPrice"=some (.word p) := rfl
    have same : r.pushScope.assignLocal? "proposedRepPerEthPrice" (.word p)=some r.pushScope := by
      simp [r,publicEntry,Runtime.pushScope,Runtime.assignLocal?,LocalEnv.assign?,Frame.assign?,
        Value.coerceLike?,Runtime.lookupLocal?,LocalEnv.lookup?,Frame.lookup?]
    have cleanup := Inv32FloorFastPath.cleanParamExec (n+7) t c r.pushScope
      "proposedRepPerEthPrice" p priceFit price same
    change Stmt.eval (n+8) t c r.pushScope
      (.assign (.var "proposedRepPerEthPrice") (.castOp .uintCleanup 256 (.var "proposedRepPerEthPrice")))=
      pure (.normal r.pushScope) at cleanup
    have prior : Ordered (n+8) t c r.pushScope observedMinimumOuterPrefix [] r.pushScope := by
      apply Ordered.cons (first:=[]) (later:=[]) (mid:=r.pushScope) (by rw [cleanup]; exact .done _)
      apply Ordered.cons (first:=[]) (later:=[]) (mid:=r.pushScope) (by rw [Stmt.eval]; exact .done _)
      exact .nil _
    let b := r.pushScope.pushScope
    have P : b.lookupLocal? "proposedRepPerEthPrice"=some (.word p) := rfl
    have guard : Stmt.eval (n+7) t c b ((observedMinimumStatements[0]?).getD .skip)=pure (.normal b) := by
      change Stmt.eval (n+7) t c b (.requireStmt
        (.binary .ne (.castOp .uintCleanup 256 (.var "proposedRepPerEthPrice")) (.word 0))
        (some "Initial oracle price zero"))=_
      rw [Stmt.eval]
      dsimp only
      rw [minimum_nonzero_read c b _ p priceFit P]
      rw [show decide (p≠0)=true from decide_eq_true (by omega)]
      rfl
    let d := b.pushScope.declareLocal "_sol_hoist_0" (.word 0)
    have D : d.lookupLocal? "proposedRepPerEthPrice"=some (.word p) := by
      simpa [d,lookup_declare_other,lookup_push_scope] using P
    have immutableD : d.loadImmutableField c "targetPriceErrorForDispute"=.ok (.word u) := immutable
    obtain ⟨after,wrapper⟩ := uncertainty_wrapper_reverts n t c d p u library found checked
      priceFit fit invalid D immutableD
    have decl : Stmt.eval (n+6) t c b.pushScope (.varDecl .uint256 "_sol_hoist_0" none)=pure (.normal d) :=
      Inv32FloorStart.zero (n+5) t c b.pushScope "_sol_hoist_0"
    have localPrior : Ordered (n+6) t c b.pushScope [.varDecl .uint256 "_sol_hoist_0" none] [] d := by
      exact .cons (by rw [decl]; exact .done _) (.nil _)
    have liquidation := block_reverts (n+6) t c b _ Inv48.CurrentLiquidation.wrapper
      (observedLiquidationStatements.drop 2) [] d [] after _ localPrior wrapper
    have guardPrior : Ordered (n+7) t c b [(observedMinimumStatements[0]?).getD .skip] [] b := by
      exact .cons (by rw [guard]; exact .done _) (.nil _)
    have inside := block_reverts (n+7) t c r.pushScope _
      (.block observedLiquidationStatements) (observedMinimumStatements.drop 2)
      [] b [] after.popScope _ guardPrior liquidation
    have whole := block_reverts (n+8) t c r observedMinimumOuterPrefix
      (.block observedMinimumStatements) [] [] r.pushScope [] after.popScope.popScope _ prior inside
    have failure : Interaction.Executes (Stmt.eval (n+9) t c r fn.body) []
        (.ok (.reverted after.popScope.popScope.popScope (RevertData.error "Invalid oracle uncertainty"))) := by
      rw [body]
      exact whole
    exact public_call_reverts _ _ _ _ _ _ _ _ _ _ accepts initial failure
  next => contradiction

/-- Invalid uncertainty rejects through original selector dispatch and restores
its input state. The decoded price and immutable are bound before library entry. -/
theorem minimum_selector_uncertainty_reverts (contract : Contract) (fn : FunctionDef)
    (selected : contract.findFunctionBySelector? 0xfa2b13dc=some fn)
    (valid : minimumEntryCheck fn=true) (n : Nat) (state : State) (p u : Nat)
    (library : InternalFunction)
    (found : contract.table.lookup? Inv48.CurrentLiquidation.key=some library)
    (checked : Inv48.CurrentLiquidation.bodyCheck library=true)
    (priceFit : p<R) (positive : 0<p) (fit : u<R) (invalid : 10000000≤u)
    (accepts : fn.acceptsValue contract.context.value=true)
    (immutable : (publicEntry contract.context state [("proposedRepPerEthPrice",.word p),("_ret0",.word 0)]).loadImmutableField contract.context "targetPriceErrorForDispute"=.ok (.word u)) :
    ∃ call, contract.call (n+9) (.selector 0xfa2b13dc) state [.word p]=some call ∧
      Interaction.Executes call []
        (.ok (CallResult.reverted state (RevertData.error "Invalid oracle uncertainty").untagFixedBytes)) := by
  obtain ⟨call,entry,result⟩ := minimum_entry_uncertainty_reverts fn valid n contract.table
    contract.context state p u library found checked priceFit positive fit invalid accepts immutable
  exact ⟨call,by simpa only [Contract.call,Contract.resolveCallFunction?,selected] using entry,result⟩

#print axioms minimum_entry_uncertainty_reverts
#print axioms minimum_selector_uncertainty_reverts

/-- Construct the zero-liquidation rejection from the public argument frame,
actual immutable read and deterministic library execution. -/
theorem minimum_entry_zero_liquidation_reverts (fn : FunctionDef) (valid : minimumEntryCheck fn=true)
    (n : Nat) (t : FunctionTable) (c : Context) (state : State) (p u : Nat)
    (library : InternalFunction) (found : t.lookup? Inv48.CurrentLiquidation.key=some library)
    (checked : Inv48.CurrentLiquidation.bodyCheck library=true)
    (product : Inv32Internal.ProductLinked t) (floor : Inv32FloorCall.FloorLinked t)
    (priceFit : p<R) (positive : 0<p) (bound : u<10000000)
    (zero : Inv48.CurrentLiquidation.quotient p u=0)
    (accepts : fn.acceptsValue c.value=true)
    (immutable : (publicEntry c state [("proposedRepPerEthPrice",.word p),("_ret0",.word 0)]).loadImmutableField c "targetPriceErrorForDispute"=.ok (.word u)) :
    ∃ call, FunctionDef.call (n+23) t c fn state [.word p]=some call ∧
      Interaction.Executes call []
        (.ok (CallResult.reverted state (RevertData.error "Oracle liquidation price is zero").untagFixedBytes)) := by
  unfold minimumEntryCheck at valid
  split at valid
  next params returns =>
    have sites : observedMinimumSites fn.body=true := by
      have both : (fn.name=="minimumToken1ReportAttoEthForPrice")=true ∧ observedMinimumSites fn.body=true := by
        simpa only [Bool.and_eq_true] using valid
      exact both.2
    have body := observed_minimum_source fn.body sites
    have initial : fn.initialFrame? [.word p]=some
        [("proposedRepPerEthPrice",.word p),("_ret0",.word 0)] := by
      simp [FunctionDef.initialFrame?,FunctionDef.returnDefaultBindings,params,returns,
        BindingDecl.bindArgs?,BindingDecl.bindArg?,BindingDecl.defaultBinding,Ty.coerceValue?,Ty.defaultValue]
    let r := publicEntry c state [("proposedRepPerEthPrice",.word p),("_ret0",.word 0)]
    have price : r.pushScope.lookupLocal? "proposedRepPerEthPrice"=some (.word p) := rfl
    have same : r.pushScope.assignLocal? "proposedRepPerEthPrice" (.word p)=some r.pushScope := by
      simp [r,publicEntry,Runtime.pushScope,Runtime.assignLocal?,LocalEnv.assign?,Frame.assign?,
        Value.coerceLike?,Runtime.lookupLocal?,LocalEnv.lookup?,Frame.lookup?]
    have cleanup := Inv32FloorFastPath.cleanParamExec (n+21) t c r.pushScope
      "proposedRepPerEthPrice" p priceFit price same
    change Stmt.eval (n+22) t c r.pushScope
      (.assign (.var "proposedRepPerEthPrice") (.castOp .uintCleanup 256 (.var "proposedRepPerEthPrice")))=
      pure (.normal r.pushScope) at cleanup
    have prior : Ordered (n+22) t c r.pushScope observedMinimumOuterPrefix [] r.pushScope := by
      apply Ordered.cons (first:=[]) (later:=[]) (mid:=r.pushScope) (by rw [cleanup]; exact .done _)
      apply Ordered.cons (first:=[]) (later:=[]) (mid:=r.pushScope) (by rw [Stmt.eval]; exact .done _)
      exact .nil _
    let b := r.pushScope.pushScope
    have P : b.lookupLocal? "proposedRepPerEthPrice"=some (.word p) := rfl
    have guard : Stmt.eval (n+21) t c b ((observedMinimumStatements[0]?).getD .skip)=pure (.normal b) := by
      change Stmt.eval (n+21) t c b (.requireStmt
        (.binary .ne (.castOp .uintCleanup 256 (.var "proposedRepPerEthPrice")) (.word 0))
        (some "Initial oracle price zero"))=_
      rw [Stmt.eval]
      dsimp only
      rw [minimum_nonzero_read c b _ p priceFit P]
      rw [show decide (p≠0)=true from decide_eq_true (by omega)]
      rfl
    have immutableB : b.loadImmutableField c "targetPriceErrorForDispute"=.ok (.word u) := immutable
    obtain ⟨after,liquidation⟩ := zero_liquidation_block_reverts n t c b p u library product floor
      found checked priceFit bound zero P immutableB
    have guardPrior : Ordered (n+21) t c b [(observedMinimumStatements[0]?).getD .skip] [] b := by
      exact .cons (by rw [guard]; exact .done _) (.nil _)
    have inside := block_reverts (n+21) t c r.pushScope _
      (.block observedLiquidationStatements) (observedMinimumStatements.drop 2)
      [] b [] after _ guardPrior liquidation
    have whole := block_reverts (n+22) t c r observedMinimumOuterPrefix
      (.block observedMinimumStatements) [] [] r.pushScope [] after.popScope _ prior inside
    have failure : Interaction.Executes (Stmt.eval (n+23) t c r fn.body) []
        (.ok (.reverted after.popScope.popScope (RevertData.error "Oracle liquidation price is zero"))) := by
      rw [body]
      exact whole
    exact public_call_reverts _ _ _ _ _ _ _ _ _ _ accepts initial failure
  next => contradiction

/-- Zero liquidation rejects through the original public selector and restores
its input state after the immutable-reading arithmetic wrapper executes. -/
theorem minimum_selector_zero_liquidation_reverts (contract : Contract) (fn : FunctionDef)
    (selected : contract.findFunctionBySelector? 0xfa2b13dc=some fn)
    (valid : minimumEntryCheck fn=true) (n : Nat) (state : State) (p u : Nat)
    (library : InternalFunction)
    (found : contract.table.lookup? Inv48.CurrentLiquidation.key=some library)
    (checked : Inv48.CurrentLiquidation.bodyCheck library=true)
    (product : Inv32Internal.ProductLinked contract.table)
    (floor : Inv32FloorCall.FloorLinked contract.table)
    (priceFit : p<R) (positive : 0<p) (bound : u<10000000)
    (zero : Inv48.CurrentLiquidation.quotient p u=0)
    (accepts : fn.acceptsValue contract.context.value=true)
    (immutable : (publicEntry contract.context state [("proposedRepPerEthPrice",.word p),("_ret0",.word 0)]).loadImmutableField contract.context "targetPriceErrorForDispute"=.ok (.word u)) :
    ∃ call, contract.call (n+23) (.selector 0xfa2b13dc) state [.word p]=some call ∧
      Interaction.Executes call []
        (.ok (CallResult.reverted state (RevertData.error "Oracle liquidation price is zero").untagFixedBytes)) := by
  obtain ⟨call,entry,result⟩ := minimum_entry_zero_liquidation_reverts fn valid n contract.table
    contract.context state p u library found checked product floor priceFit positive bound zero accepts immutable
  exact ⟨call,by simpa only [Contract.call,Contract.resolveCallFunction?,selected] using entry,result⟩

#print axioms minimum_entry_zero_liquidation_reverts
#print axioms minimum_selector_zero_liquidation_reverts

/-- Actual helper prefixes compose with the constructed overflow and original
public rollback. The cleanup and guard prefixes remain explicit executions;
there is no assumed rounded operand or successful enclosing minimum. -/
theorem minimum_selector_helpers_overflow_reverts (contract : Contract) (fn : FunctionDef)
    (selected : contract.findFunctionBySelector? 0xfa2b13dc=some fn)
    (valid : minimumEntryCheck fn=true) (n : Nat) (state : State) (price : Nat)
    (entered r middle after : Runtime) (rows : ScriptedResponder)
    (outerTrace pre first second : Interaction.Transcript)
    (env : Inv48.MinimumDerived.Environment contract.table contract.context r middle rows first second)
    (links : MathLinked contract.table) (rejectionLinks : Inv32Rejection.Links contract.table)
    (priceFit : price<R) (positive : 0<price)
    (accepts : fn.acceptsValue contract.context.value=true)
    (outer : Ordered (n+70) contract.table contract.context
      (publicEntry contract.context state [("proposedRepPerEthPrice",.word price),("_ret0",.word 0)]).pushScope
      observedMinimumOuterPrefix outerTrace entered)
    (priceRead : r.lookupLocal? "proposedRepPerEthPrice"=some (.word price))
    (guards : Ordered (n+69) contract.table contract.context entered.pushScope
      (observedMinimumStatements.take 2) pre r)
    (collateralRun : Interaction.Executes (Stmt.eval (n+69) contract.table contract.context
      (r.declareLocal "_sol_hoist_0" (.word 0))
      (Inv48.MinimumScalars.scalarHoist Inv48.MinimumScalars.collateralRet "_sol_hoist_0"
        Inv48.CurrentCollateralMinimum.key)) first (.ok (.normal middle)))
    (repRun : Interaction.Executes (Stmt.eval (n+69) contract.table contract.context
      (middle.declareLocal "_sol_hoist_1" (.word 0))
      (Inv48.MinimumScalars.scalarHoist Inv48.MinimumScalars.repRet "_sol_hoist_1"
        Inv48.CurrentRepMinimum.key)) second (.ok (.normal after)))
    (over : R≤Inv03.ceilQuot (Inv48.MinimumDerived.repValue env*10^18) price) :
    ∃ (call : SolI CallResult) (err : RevertData), contract.call (n+71) (.selector 0xfa2b13dc) state [.word price]=some call ∧
      Interaction.Executes call (outerTrace++(pre++first++second))
        (.ok (CallResult.reverted state err.untagFixedBytes)) := by
  obtain ⟨final,err,inside⟩ := minimum_helpers_overflow_reverts n contract.table contract.context
    entered r middle after rows pre first second price env links rejectionLinks priceFit positive
    priceRead guards collateralRun repRun over
  have whole := block_reverts (n+70) contract.table contract.context
    (publicEntry contract.context state [("proposedRepPerEthPrice",.word price),("_ret0",.word 0)])
    observedMinimumOuterPrefix (.block observedMinimumStatements) [] outerTrace entered
    (pre++first++second) final err outer inside
  unfold minimumEntryCheck at valid
  split at valid
  next params returns =>
    have sites : observedMinimumSites fn.body=true := by
      have both : (fn.name=="minimumToken1ReportAttoEthForPrice")=true ∧ observedMinimumSites fn.body=true := by
        simpa only [Bool.and_eq_true] using valid
      exact both.2
    have body := observed_minimum_source fn.body sites
    have initial : fn.initialFrame? [.word price]=some
        [("proposedRepPerEthPrice",.word price),("_ret0",.word 0)] := by
      simp [FunctionDef.initialFrame?,FunctionDef.returnDefaultBindings,params,returns,
        BindingDecl.bindArgs?,BindingDecl.bindArg?,BindingDecl.defaultBinding,Ty.coerceValue?,Ty.defaultValue]
    have failure : Interaction.Executes (Stmt.eval (n+71) contract.table contract.context
        (publicEntry contract.context state [("proposedRepPerEthPrice",.word price),("_ret0",.word 0)]) fn.body)
        (outerTrace++(pre++first++second)) (.ok (.reverted final.popScope err)) := by
      rw [body]
      exact whole
    obtain ⟨call,entry,result⟩ := public_call_reverts _ _ _ _ _ _ _ _ _ _ accepts initial failure
    exact ⟨call,err,by simpa only [Contract.call,Contract.resolveCallFunction?,selected] using entry,result⟩
  next => contradiction

#print axioms minimum_selector_helpers_overflow_reverts

/-- A raw scalar minimum return passes the actual public return coercion and
state epilogue, retaining the derived uint256 bound at this boundary. -/
theorem minimum_entry_success_return (fn : FunctionDef) (valid : minimumEntryCheck fn=true)
    (fuel : Nat) (t : FunctionTable) (c : Context) (state : State) (p value : Nat)
    (final : Runtime) (trace : Interaction.Transcript) (_fit : value<R)
    (accepts : fn.acceptsValue c.value=true)
    (run : Interaction.Executes (Stmt.eval fuel t c
      (publicEntry c state [("proposedRepPerEthPrice",.word p),("_ret0",.word 0)]) fn.body)
      trace (.ok (.returned final [.word value]))) :
    ∃ call, FunctionDef.call fuel t c fn state [.word p]=some call ∧
      Interaction.Executes call trace (.ok (CallResult.returned
        {final.state with constructorOutput? := none,rawReturnData? := none} [.word value])) := by
  unfold minimumEntryCheck at valid
  split at valid
  next params returns =>
    have initial : fn.initialFrame? [.word p]=some
        [("proposedRepPerEthPrice",.word p),("_ret0",.word 0)] := by
      simp [FunctionDef.initialFrame?,FunctionDef.returnDefaultBindings,params,returns,
        BindingDecl.bindArgs?,BindingDecl.bindArg?,BindingDecl.defaultBinding,Ty.coerceValue?,Ty.defaultValue]
    have coerce : fn.coerceReturnValues final [.word value]=.ok [.word value] := by
      simp [FunctionDef.coerceReturnValues,coerceReturnBindings,coerceReturnBindings.coerce,
        returns,Runtime.derefMemoryValueDeep,Runtime.derefMemoryValueWithFuel,Ty.coerceValue?,
        Bind.bind,Except.bind]
    refine ⟨Interaction.map (FunctionDef.callBodyResult fn state)
      (Stmt.eval fuel t c (publicEntry c state [("proposedRepPerEthPrice",.word p),("_ret0",.word 0)]) fn.body),?_,?_⟩
    · simp only [FunctionDef.call,FunctionDef.evalBodyEntry,accepts,initial,ite_true,Option.map_some]
      rfl
    · unfold Interaction.map
      rw [← List.append_nil trace]
      apply Interaction.Executes.bind_ok run
      simp only [FunctionDef.callBodyResult,List.isEmpty_cons,Bool.false_eq_true,ite_false,
        coerce,List.map_cons,List.map_nil,Value.untagFixedBytes]
      exact .done _
  next => contradiction

/-- The selected successful public minimum returns the catalogue's least
collateral amount, with the REP-side fit and fixed-exposure price monotonicity.
Each environment still refers to the observations of this same body execution. -/
theorem minimum_selector_catalogue_success (contract : Contract) (fn : FunctionDef)
    (selected : contract.findFunctionBySelector? 0xfa2b13dc=some fn)
    (valid : minimumEntryCheck fn=true) (n : Nat) (state : State) (p : Nat)
    (library : InternalFunction)
    (found : contract.table.lookup? Inv48.CurrentLiquidation.key=some library)
    (checked : Inv48.CurrentLiquidation.bodyCheck library=true)
    (product : Inv32Internal.ProductLinked contract.table)
    (floor : Inv32FloorCall.FloorLinked contract.table)
    (links : MathLinked contract.table) (rejectionLinks : Inv32Rejection.Links contract.table)
    (maxLinked : Inv32Library.LinkAt contract.table minimumMaxKey [.word "a",.word "b"] [.word "_ret0"] Inv48.MinimumMax.body)
    (fit : p<R) (accepts : fn.acceptsValue contract.context.value=true)
    (final : Runtime) (raw : List Value) (trace : Interaction.Transcript)
    (run : Interaction.Executes (Stmt.eval (n+93) contract.table contract.context
      (publicEntry contract.context state [("proposedRepPerEthPrice",.word p),("_ret0",.word 0)]) fn.body)
      trace (.ok (.returned final raw))) :
    ∃ (r middle : Runtime) (first second : Interaction.Transcript), 0<p ∧
      ∃ u, u<10000000 ∧ 0<Inv48.CurrentLiquidation.quotient p u ∧
      ∀ (rows : ScriptedResponder)
        (env : Inv48.MinimumDerived.Environment contract.table contract.context r middle rows first second),
        ∃ call, contract.call (n+93) (.selector 0xfa2b13dc) state [.word p]=some call ∧
          Interaction.Executes call trace (.ok (CallResult.returned
            {final.state with constructorOutput? := none,rawReturnData? := none}
            [.word (Inv48.minimum (Inv48.MinimumDerived.collateralValue env) (Inv48.MinimumDerived.repValue env) p)])) ∧
          Inv03.ceilQuot (Inv48.MinimumDerived.repValue env*10^18) p<R ∧
          (∀ a, Inv48.minimum (Inv48.MinimumDerived.collateralValue env) (Inv48.MinimumDerived.repValue env) p≤a ↔
            Inv48.MinimumDerived.collateralValue env≤a ∧ Inv48.MinimumDerived.repValue env*10^18≤a*p) ∧
          (∀ q, p≤q → Inv48.minimum (Inv48.MinimumDerived.collateralValue env) (Inv48.MinimumDerived.repValue env) q≤
            Inv48.minimum (Inv48.MinimumDerived.collateralValue env) (Inv48.MinimumDerived.repValue env) p) := by
  have sites : observedMinimumSites fn.body=true := by
    unfold minimumEntryCheck at valid
    split at valid
    · simpa only [Bool.and_eq_true] using (show (fn.name=="minimumToken1ReportAttoEthForPrice")=true ∧
        observedMinimumSites fn.body=true from by simpa only [Bool.and_eq_true] using valid).2
    · contradiction
  have body := observed_minimum_source fn.body sites
  have observed := run
  rw [body] at observed
  obtain ⟨r,middle,first,second,positive,price,u,bound,nonzero,properties⟩ :=
    Inv48.Catalogue.minimum_execution contract.table product floor library n contract.context
      (publicEntry contract.context state [("proposedRepPerEthPrice",.word p),("_ret0",.word 0)]) final p
      found checked fit rfl trace raw links rejectionLinks maxLinked observed
  refine ⟨r,middle,first,second,positive,u,bound,nonzero,?_⟩
  intro rows env
  obtain ⟨value,_,ceilFit,least,monotone⟩ := properties rows env
  have minimumFit : Inv48.minimum (Inv48.MinimumDerived.collateralValue env) (Inv48.MinimumDerived.repValue env) p<R :=
    max_lt (Inv48.MinimumDerived.collateral_fits env) ceilFit
  rw [value] at run
  obtain ⟨call,entry,result⟩ := minimum_entry_success_return fn valid (n+93) contract.table contract.context state p
    (Inv48.minimum (Inv48.MinimumDerived.collateralValue env) (Inv48.MinimumDerived.repValue env) p)
    final trace minimumFit accepts run
  exact ⟨call,by simpa only [Contract.call,Contract.resolveCallFunction?,selected] using entry,
    result,ceilFit,least,monotone⟩

#print axioms minimum_entry_success_return
#print axioms minimum_selector_catalogue_success

/-- Selector dispatch to the catalogue's public minimum rejects the decoded
zero argument and restores the original public state. -/
theorem minimum_selector_zero_reverts (contract : Contract) (selector : Nat) (fn : FunctionDef)
    (selected : contract.findFunctionBySelector? selector=some fn)
    (valid : minimumEntryCheck fn=true) (n : Nat) (state : State)
    (accepts : fn.acceptsValue contract.context.value=true) :
    ∃ call, contract.call (n+3) (.selector selector) state [.word 0]=some call ∧
      Interaction.Executes call []
        (.ok (CallResult.reverted state (RevertData.error "Initial oracle price zero").untagFixedBytes)) := by
  obtain ⟨call,entry,result⟩ := minimum_entry_zero_reverts fn valid n contract.table contract.context state accepts
  exact ⟨call,by simpa only [Contract.call,Contract.resolveCallFunction?,selected] using entry,result⟩

/-- The catalogue selector is fixed, independently of the two request entry
routes. The argument list is the decoded ABI price supplied to public dispatch. -/
theorem production_minimum_zero_reverts (model)
    (production : SolidCore.Solidity.TypeCheck.CheckedInput.contract
      SolidCore.Solidity.Target77_2.importedSourceUnit "SharedPoolPriceFeed"=.ok model)
    (fn : FunctionDef)
    (selected : model.core.findFunctionBySelector? 0xfa2b13dc=some fn)
    (valid : minimumEntryCheck fn=true) (n : Nat) (state : State)
    (accepts : fn.acceptsValue model.core.context.value=true) :
    ∃ call, model.core.call (n+3) (.selector 0xfa2b13dc) state [.word 0]=some call ∧
      Interaction.Executes call []
        (.ok (CallResult.reverted state (RevertData.error "Initial oracle price zero").untagFixedBytes)) := by
  have _ := production
  exact minimum_selector_zero_reverts model.core 0xfa2b13dc fn selected valid n state accepts

#eval match SolidCore.Solidity.TypeCheck.CheckedInput.contract
    SolidCore.Solidity.Target77_2.importedSourceUnit "SharedPoolPriceFeed" with
  | .error _ => "FAIL public minimum translation"
  | .ok model => match model.core.findFunctionBySelector? 0xfa2b13dc with
    | none => "FAIL public minimum selector"
    | some fn => if minimumEntryCheck fn then "CURRENT_PUBLIC_MINIMUM_ENTRY_PASS"
      else "FAIL public minimum entry"

#print axioms production_minimum_zero_reverts
#print axioms minimum_entry_zero_reverts
#print axioms minimum_selector_zero_reverts
#print axioms production_public_zero_minimum_reverts
#print axioms zero_minimum_witness
#print axioms minimum_zero_reverts
#print axioms public_call_reverts
#print axioms production_public_zero_reverts
#print axioms production_public_overflow_reverts
#print axioms list_reverts
#print axioms block_reverts
#print axioms capture_reverts
#print axioms call_reverts
#print axioms reaches_reverts
#print axioms reached_zero_reverts
#print axioms reached_overflow_reverts
end Inv48.PublicRejection

open SolidCore.Solidity.Source EvmCompiler.Simulation Inv32Division Inv32Shapes
namespace Inv48.PublicRejection
open Inv48.MainExecution Inv48.OperationsPrefix Inv48.PrivateFrame Inv48.NormalCapture
open Inv48.PrivatePrefix Inv48.RequestNumeric Inv48.RequestTransport
set_option maxRecDepth 262144
set_option maxHeartbeats 20000000
private theorem repPB {α β : Type} (a : α) (k : α → SolI β) : pure a >>= k = k a := rfl
private theorem repCP {α : Type} (a : α) : (pure a : SolI α).caught = pure (.ok a) := rfl

/-- A void internal call restores the actual saved caller locals, regardless
of the callee's allocations, adopted worlds, or local bindings. -/
theorem void_call_locals (n : Nat) (t : FunctionTable) (c : Context)
    (r final : Runtime) (key : String) (names : List String) (trace : Interaction.Transcript)
    (run : ExecutesOK (Stmt.eval (n+2) t c r
      (.captureReturn [] (.internalCall [] key (names.map Expr.var)))) trace (.normal final)) :
    final.locals=r.locals := by
  have actual := captured_call_normal n t c r [] key (names.map Expr.var) trace final run
  obtain ⟨fn,arguments,evaluated,entered,saved,result,a,b,d,found,entry,split,reads,body,finish⟩ :=
    internal_call_outcomes n t c r [] key (names.map Expr.var) trace final actual
  obtain ⟨result,eq⟩ := refVarsFrozen (Expr.listEvalFuel (names.map Expr.var)) c r names
  change Expr.evalRefArgList c r (names.map Expr.var)=_ at eq
  cases result with
  | error err => rw [eq] at reads; cases err <;> cases reads
  | ok values =>
    obtain ⟨_,same,_⟩ := Inv48.RequestArguments.argument_readback c r evaluated
      (names.map Expr.var) arguments values a eq reads
    subst evaluated
    have savedEq := enteredSaved fn arguments r entered saved entry
    cases result <;> simp only [internalCallFinish] at finish
    all_goals try { cases finish }
    all_goals
      split at finish
      · simp only [internalCallAssign,List.isEmpty_nil,ite_true] at finish
        have same := (pureResult _ _ _ finish).2
        cases same
        exact savedEq
      · cases finish

/-- All temporary arguments of the actual collateral-pull wrapper disappear
on its normal exit; the void callee cannot replace the enclosing REP scalar. -/
theorem escrow_pull_locals (n : Nat) (t : FunctionTable) (c : Context)
    (r final : Runtime) (trace : Interaction.Transcript)
    (run : ExecutesOK (Stmt.eval (n+4) t c r escrowPull) trace (.normal final)) :
    final.locals=r.locals := by
  obtain ⟨inner,body,pop⟩ := blockNormal (n+3) t c r final _ trace run
  obtain ⟨a,bt,aft,_,decl,body⟩ := sequenceNormal (n+3) t c r.pushScope inner _ _ _ body
  obtain ⟨av,_,aeq⟩ := declarationNormal (n+2) t c r.pushScope a .address "_ic_arg_0"
    (.var "collateral") (varFrozen c r.pushScope _) bt decl
  obtain ⟨b,bt,aft,_,decl,body⟩ := sequenceNormal (n+3) t c a inner _ _ _ body
  obtain ⟨bv,_,beq⟩ := declarationNormal (n+2) t c a b .address "_ic_arg_1"
    (.var "sponsor") (varFrozen c a _) bt decl
  obtain ⟨d,bt,aft,_,decl,body⟩ := sequenceNormal (n+3) t c b inner _ _ _ body
  obtain ⟨dv,_,deq⟩ := declarationNormal (n+2) t c b d .address "_ic_arg_2"
    (.var "escrow") (varFrozen c b _) bt decl
  obtain ⟨e,bt,aft,_,decl,body⟩ := sequenceNormal (n+3) t c d inner _ _ _ body
  obtain ⟨ev,_,eeq⟩ := declarationNormal (n+2) t c d e .uint256 "_ic_arg_3"
    (.castOp .uintCleanup 256 (.var "wethAmount")) (cleanupVarFrozen c d _ _) bt decl
  rw [singleList] at body
  have locals := void_call_locals (n+1) t c e inner _
    ["_ic_arg_0","_ic_arg_1","_ic_arg_2","_ic_arg_3"] aft body
  simp only [pop,Runtime.popScope,locals,eeq,deq,beq,aeq,Runtime.declareLocal,
    Runtime.pushScope,LocalEnv.declare,List.drop_succ_cons,List.drop_zero]

def escrowGetterRows : List Stmt := [
  .varDecl .address "_sol_hoist_0" none,
  .block [.varDecl .address "_ret_reputationToken_0" none,
    .captureReturn ["_ret_reputationToken_0"]
      (.internalCall ["_ret_reputationToken_0"] "__internal_reputationToken()#[]" []),
    .assign (.var "_sol_hoist_0") (.var "_ret_reputationToken_0")],
  .varDecl .address "rep" (some (.var "_sol_hoist_0")),
  .varDecl .address "_sol_hoist_0" none,
  .block [.varDecl .address "_ret_collateralToken_0" none,
    .captureReturn ["_ret_collateralToken_0"]
      (.internalCall ["_ret_collateralToken_0"] "__internal_collateralToken()#[]" []),
    .assign (.var "_sol_hoist_0") (.var "_ret_collateralToken_0")],
  .varDecl .address "collateral" (some (.var "_sol_hoist_0"))]

/-- The two actual clone-backed getter calls may change state and memory.
Their generated scalar return wrappers preserve the enclosing REP argument. -/
theorem escrow_getters_rep (n : Nat) (t : FunctionTable) (c : Context)
    (r final : Runtime) (amount : Nat) (trace : Interaction.Transcript)
    (read : r.lookupLocal? "repAmount"=some (.word amount))
    (run : Ordered (n+3) t c r.pushScope escrowGetterRows trace final) :
    final.lookupLocal? "repAmount"=some (.word amount) := by
  obtain ⟨a,bt,aft,_,decl,rest⟩ := ordered_head _ _ _ _ _ _ _ _ run
  have aeq := defaultNormal (n+2) t c r.pushScope a .address hoist bt decl
  have ashape : a.locals=[(hoist,.word 0)]::r.locals := by
    rw [aeq]; simp [Runtime.declareLocal,Runtime.pushScope,LocalEnv.declare,Ty.defaultValue]
  obtain ⟨b,bt,aft,_,call,rest⟩ := ordered_head _ _ _ _ _ _ _ _ rest
  obtain ⟨bv,bs⟩ := scalarBlock n t c a b .address "_ret_reputationToken_0"
    "__internal_reputationToken()#[]" [] [] r.locals (by rw [Ty.defaultValue]) (by decide) ashape bt call
  obtain ⟨d,bt,aft,_,decl,rest⟩ := ordered_head _ _ _ _ _ _ _ _ rest
  obtain ⟨dv,_,deq⟩ := declarationNormal (n+2) t c b d .address "rep"
    (.var hoist) (varFrozen c b _) bt decl
  obtain ⟨e,bt,aft,_,decl,rest⟩ := ordered_head _ _ _ _ _ _ _ _ rest
  have eeq := defaultNormal (n+2) t c d e .address hoist bt decl
  have eshape : e.locals=[(hoist,.word 0),("rep",dv),(hoist,bv)]::r.locals := by
    rw [eeq,deq]; simp only [Runtime.declareLocal,LocalEnv.declare,bs,Ty.defaultValue]
  obtain ⟨f,bt,aft,_,call,rest⟩ := ordered_head _ _ _ _ _ _ _ _ rest
  obtain ⟨fv,fs⟩ := scalarBlock n t c e f .address "_ret_collateralToken_0"
    "__internal_collateralToken()#[]" [] [("rep",dv),(hoist,bv)] r.locals (by rw [Ty.defaultValue])
    (by decide) eshape bt call
  obtain ⟨g,bt,aft,_,decl,last⟩ := ordered_head _ _ _ _ _ _ _ _ rest
  obtain ⟨gv,_,geq⟩ := declarationNormal (n+2) t c f g .address "collateral"
    (.var hoist) (varFrozen c f _) bt decl
  cases last
  simpa [geq,Runtime.declareLocal,LocalEnv.declare,Runtime.lookupLocal?,fs,
    LocalEnv.lookup?,Frame.lookup?,hoist,↓reduceIte] using read

def escrowConstructorArgs : Expr := .encode .plain none []
  [.address,.address,.address,.address,.uint256]
  [.var "sponsor",.immutable "openOracle",.var "collateral",.var "rep",.var "callbackGasLimit"]

theorem escrow_create_expr_locals (n : Nat) (c : Context) (r after : Runtime)
    (arguments : Expr) (args : List Byte) (value : Value) (trace : Interaction.Transcript)
    (encoded : Expr.evalFuel (n+1) c r arguments=pure (.bytes args,r))
    (clean : args.map normByte=args)
    (run : ExecutesOK (Expr.evalFuel (n+2) c r
      (.contractCreate "SharedPoolReportEscrow" arguments (.word 0) none true)) trace (value,after)) :
    ∃ word, value=.word word ∧ after.locals=r.locals := by
  rw [escrow_creation_tree n c r arguments args encoded clean] at run
  cases run with
  | request answer rest =>
    unfold escrowCreationReply at rest
    split at rest
    · have eq := (pureResult _ _ _ rest).2
      cases eq
      exact ⟨_,rfl,rfl⟩
    · cases rest

/-- The actual CREATE expression and assignment only replace the escrow
return slot. The REP binding is inherited from before CREATE. -/
theorem escrow_create_rep (n : Nat) (t : FunctionTable) (c : Context)
    (r final : Runtime) (old amount : Nat) (args : List Byte) (trace : Interaction.Transcript)
    (slot : r.lookupLocal? "escrow"=some (.word old))
    (read : r.lookupLocal? "repAmount"=some (.word amount))
    (encoded : Expr.evalFuel 14 c r escrowConstructorArgs=pure (.bytes args,r))
    (clean : args.map normByte=args)
    (run : ExecutesOK (Stmt.eval (n+1) t c r escrowCreate) trace (.normal final)) :
    final.lookupLocal? "repAmount"=some (.word amount) := by
  have notMem : (LValue.var "escrow").wantsMemoryRefRhs r=false := by
    simp [LValue.wantsMemoryRefRhs,Runtime.lookupMemoryRef?,slot]
  rw [Stmt.eval] at run
  dsimp only [escrowCreate] at run
  rw [notMem] at run
  obtain ⟨out,first,later,split,expression,tail⟩ := normal_bind _ _ _ _ run
  cases out with
  | error err => cases tail
  | ok pair =>
    obtain ⟨value,evaluated⟩ := pair
    have raw := caught_success _ _ _ expression
    obtain ⟨word,valueEq,locals⟩ := escrow_create_expr_locals 13 c r evaluated
      escrowConstructorArgs args value first encoded clean raw
    subst value
    have eslot : evaluated.lookupLocal? "escrow"=some (.word old) := by
      simpa only [Runtime.lookupLocal?,locals] using slot
    have eread : evaluated.lookupLocal? "repAmount"=some (.word amount) := by
      simpa only [Runtime.lookupLocal?,locals] using read
    dsimp only at tail
    rw [Inv32Writes.resolve c evaluated "escrow" old eslot] at tail
    simp only [repCP,repPB] at tail
    simp only [ResolvedLValue.write,ResolvedLValue.asStoragePath?,ite_self] at tail
    split at tail
    next updated write =>
      have eq := (pureResult _ _ _ tail).2
      cases eq
      cases assigned : evaluated.assignLocal? "escrow" (.word word) with
      | none => simp only [assigned] at write; contradiction
      | some changed =>
        simp only [assigned,Except.ok.injEq] at write
        cases write
        exact (assign_word_other _ _ _ _ _ _ (by decide) eslot assigned).trans eread
    next bad => cases tail

def escrowCleanupRows : List Stmt := [.skip,
  .assign (.var "wethAmount") (.castOp .uintCleanup 256 (.var "wethAmount")),
  .assign (.var "repAmount") (.castOp .uintCleanup 256 (.var "repAmount")),
  .assign (.var "haltAmount") (.castOp .uintCleanup 256 (.var "haltAmount")),
  .assign (.var "bounty") (.castOp .uintCleanup 256 (.var "bounty")),
  .assign (.var "callbackGasLimit") (.castOp .uintCleanup 32 (.var "callbackGasLimit")),
  .skip,.skip]

private theorem repOrderedIdentity (fuel t c r rows trace after)
    (identity : ∀ stmt ∈ rows, Stmt.eval fuel t c r stmt=pure (.normal r))
    (run : Ordered fuel t c r rows trace after) : after=r := by
  induction rows generalizing trace after with
  | nil => cases run; rfl
  | cons stmt rows ih =>
    obtain ⟨mid,bt,aft,_,step,rest⟩ := ordered_head _ _ _ _ _ _ _ _ run
    rw [identity stmt (by simp)] at step
    have same := (pureResult _ _ _ step).2
    cases same
    exact ih aft after (fun s mem => identity s (by simp [mem])) rest

theorem escrow_cleanup_identity (n t c r trace after weth rep halt bounty gas)
    (W : r.lookupLocal? "wethAmount"=some (.word weth))
    (P : r.lookupLocal? "repAmount"=some (.word rep))
    (H : r.lookupLocal? "haltAmount"=some (.word halt))
    (B : r.lookupLocal? "bounty"=some (.word bounty))
    (G : r.lookupLocal? "callbackGasLimit"=some (.word gas))
    (WF : weth<R) (PF : rep<R) (HF : halt<R) (BF : bounty<R) (GF : gas<2^32)
    (run : Ordered (n+1) t c r escrowCleanupRows trace after) : after=r := by
  have clean (name : String) (value : Nat) (read : r.lookupLocal? name=some (.word value))
      (fit : value<R) : Stmt.eval (n+1) t c r
      (.assign (.var name) (.castOp .uintCleanup 256 (.var name)))=pure (.normal r) := by
    apply Inv32Assign.scalarCast n t c r r name value value .uintCleanup 256
      (.var name) read (minimum_clean_local c r name value fit read)
    simp only [Runtime.assignLocal?,read,Value.coerceLike?]
    rw [Inv48.RequestTransport.locals_assign_same _ _ _ read]
  apply repOrderedIdentity _ _ _ _ _ _ _ ?_ run
  intro stmt member
  simp only [escrowCleanupRows,List.mem_cons,List.not_mem_nil,or_false] at member
  rcases member with h|h|h|h|h|h|h|h <;> subst stmt
  · rw [Stmt.eval]
  · exact clean _ _ W WF
  · exact clean _ _ P PF
  · exact clean _ _ H HF
  · exact clean _ _ B BF
  · exact Inv48.PrivatePrefix.gas_cleanup n t c r gas GF G
  · rw [Stmt.eval]
  · rw [Stmt.eval]

/-- The REP operand is derived from the numeric escrow entry and its actual
ordered prefix, including both getters, CREATE/assignment, collateral pull and
the bool declaration. CREATE needs only its actual scalar destination and byte
encoding, never a REP read at a later checkpoint. -/
theorem escrow_prefix_rep_operand (n : Nat) (t : FunctionTable) (c : Context)
    (r final : Runtime) (weth amount halt bounty gas : Nat) (suffix : List Stmt)
    (trace : Interaction.Transcript)
    (W : r.lookupLocal? "wethAmount"=some (.word weth))
    (P : r.lookupLocal? "repAmount"=some (.word amount))
    (H : r.lookupLocal? "haltAmount"=some (.word halt))
    (B : r.lookupLocal? "bounty"=some (.word bounty))
    (G : r.lookupLocal? "callbackGasLimit"=some (.word gas))
    (WF : weth<R) (PF : amount<R) (HF : halt<R) (BF : bounty<R) (GF : gas<2^32)
    (creation : ∀ before first,
      Ordered (n+4) t c r.pushScope.pushScope escrowGetterRows first before →
      ∃ old args, before.lookupLocal? "escrow"=some (.word old) ∧
        Expr.evalFuel 14 c before escrowConstructorArgs=pure (.bytes args,before) ∧
        args.map normByte=args)
    (run : ExecutesOK (Stmt.eval (n+6) t c r
      (.block (escrowCleanupRows ++ [.block (escrowGetterRows ++
        [escrowCreate,escrowPull,.varDecl .bool "_sol_hoist_0" none,escrowRep] ++ suffix)])))
      trace (.normal final)) :
    ∃ before after checkpoint,
      before.lookupLocal? "repAmount"=some (.word amount) ∧
      Expr.eval c before (.castOp .uintCast 256 (.var "repAmount"))=pure (.word amount,before) ∧
      ExecutesOK (Stmt.eval (n+4) t c before escrowRep) checkpoint (.normal after) := by
  obtain ⟨outer,pop,ordered⟩ := block_ordered _ _ _ _ _ _ _ run
  obtain ⟨cleaned,first,later,_,clean,rest⟩ := ordered_split _ _ _ _ _ _ _ _ ordered
  have same := escrow_cleanup_identity (n+4) t c r.pushScope first cleaned weth amount halt bounty gas
    (by simpa only [lookup_push_scope] using W) (by simpa only [lookup_push_scope] using P)
    (by simpa only [lookup_push_scope] using H) (by simpa only [lookup_push_scope] using B)
    (by simpa only [lookup_push_scope] using G) WF PF HF BF GF clean
  subst cleaned
  obtain ⟨endInner,bt,aft,_,innerRun,last⟩ := ordered_head _ _ _ _ _ _ _ _ rest
  obtain ⟨inner,popInner,inside⟩ := block_ordered _ _ _ _ _ _ _ innerRun
  rw [List.append_assoc] at inside
  obtain ⟨createdBefore,getterTrace,restTrace,_,getters,rest⟩ := ordered_split _ _ _ _ _ _ _ _ inside
  have repRead := escrow_getters_rep (n+1) t c r.pushScope createdBefore amount getterTrace
    (by simpa only [lookup_push_scope] using P) getters
  obtain ⟨old,args,slot,encoded,clean⟩ := creation createdBefore getterTrace getters
  obtain ⟨created,bt,aft,_,createRun,rest⟩ := ordered_head _ _ _ _ _ _ _ _ rest
  have createdRead := escrow_create_rep (n+3) t c createdBefore created old amount args bt
    slot repRead encoded clean createRun
  obtain ⟨pulled,bt,aft,_,pullRun,rest⟩ := ordered_head _ _ _ _ _ _ _ _ rest
  have pulledLocals := escrow_pull_locals n t c created pulled bt pullRun
  have pulledRead : pulled.lookupLocal? "repAmount"=some (.word amount) := by
    simpa only [Runtime.lookupLocal?,pulledLocals] using createdRead
  obtain ⟨before,bt,aft,_,decl,rest⟩ := ordered_head _ _ _ _ _ _ _ _ rest
  have beforeEq := defaultNormal (n+3) t c pulled before .bool "_sol_hoist_0" bt decl
  have beforeRead : before.lookupLocal? "repAmount"=some (.word amount) := by
    simpa [beforeEq,lookup_declare_other] using pulledRead
  obtain ⟨after,checkpoint,later,_,transfer,rest⟩ := ordered_head _ _ _ _ _ _ _ _ rest
  refine ⟨before,after,checkpoint,beforeRead,?_,transfer⟩
  exact Inv48.CurrentClone.castBits (Inv08.localReads c before _ _ beforeRead) 256
    (by decide) (by decide) PF _ (by decide)

/-- Authenticate every statement preceding the initial REP transfer, rather
than only the transfer site. The remaining escrow suffix is unrestricted. -/
def escrowPrefixSite (body : Stmt) : Bool :=
  match body with
  | .block [.skip,
  .assign (.var "wethAmount") (.castOp .uintCleanup 256 (.var "wethAmount")),
  .assign (.var "repAmount") (.castOp .uintCleanup 256 (.var "repAmount")),
  .assign (.var "haltAmount") (.castOp .uintCleanup 256 (.var "haltAmount")),
  .assign (.var "bounty") (.castOp .uintCleanup 256 (.var "bounty")),
  .assign (.var "callbackGasLimit") (.castOp .uintCleanup 32 (.var "callbackGasLimit")),
  .skip,
  .skip,
  .block (.varDecl .address "_sol_hoist_0" none ::
    .block [.varDecl .address "_ret_reputationToken_0" none,
    .captureReturn ["_ret_reputationToken_0"]
      (.internalCall ["_ret_reputationToken_0"] "__internal_reputationToken()#[]" []),
    .assign (.var "_sol_hoist_0") (.var "_ret_reputationToken_0")] ::
    .varDecl .address "rep" (some (.var "_sol_hoist_0")) ::
    .varDecl .address "_sol_hoist_0" none ::
    .block [.varDecl .address "_ret_collateralToken_0" none,
    .captureReturn ["_ret_collateralToken_0"]
      (.internalCall ["_ret_collateralToken_0"] "__internal_collateralToken()#[]" []),
    .assign (.var "_sol_hoist_0") (.var "_ret_collateralToken_0")] ::
    .varDecl .address "collateral" (some (.var "_sol_hoist_0")) ::
    .assign (.var "escrow") (.contractCreate "SharedPoolReportEscrow"
  (.encode .plain none [] [.address,.address,.address,.address,.uint256]
    [.var "sponsor",.immutable "openOracle",.var "collateral",.var "rep",.var "callbackGasLimit"])
  (.word 0) none true) ::
    .block [
  .varDecl .address "_ic_arg_0" (some (.var "collateral")),
  .varDecl .address "_ic_arg_1" (some (.var "sponsor")),
  .varDecl .address "_ic_arg_2" (some (.var "escrow")),
  .varDecl .uint256 "_ic_arg_3" (some (.castOp .uintCleanup 256 (.var "wethAmount"))),
  .captureReturn [] (.internalCall [] "__internal___library_Collateral_pull(address,address,address,uint256)#[SolidCore.Solidity.Ty.user { segments := [\"IERC20_1\"] },\n SolidCore.Solidity.Ty.address false,\n SolidCore.Solidity.Ty.address false,\n SolidCore.Solidity.Ty.uint 256]"
    [.var "_ic_arg_0",.var "_ic_arg_1",.var "_ic_arg_2",.var "_ic_arg_3"])] ::
    .varDecl .bool "_sol_hoist_0" none ::
    .tryExternalCall .call (.var "rep")
  (.encode .withSelector (some (.word 599290589)) [] [.address,.address,.uint256]
    [.var "sponsor",.var "escrow",.castOp .uintCast 256 (.var "repAmount")])
  (.word 0) none false false [⟨"__ext0",.bool,false⟩] [.none]
  (.assign (.var "_sol_hoist_0") (.var "__ext0")) [] ::
    _suffix)] => true
  | _ => false

theorem escrow_prefix_source (body : Stmt) (valid : escrowPrefixSite body=true) :
    ∃ suffix, body=.block (escrowCleanupRows ++ [.block (escrowGetterRows ++
      [escrowCreate,escrowPull,.varDecl .bool "_sol_hoist_0" none,escrowRep] ++ suffix)]) := by
  unfold escrowPrefixSite at valid
  split at valid
  · exact ⟨_,rfl⟩
  · contradiction

/-- Environment obligations for the actual CREATE checkpoint. These concern
constructor encoding and its destination only, not preservation of REP. -/
def EscrowCreationEnvironment (n : Nat) (t : FunctionTable) (c : Context) (entered : Runtime) : Prop :=
  ∀ before first,
    Ordered (n+4) t c entered.pushScope.pushScope escrowGetterRows first before →
    ∃ old args, before.lookupLocal? "escrow"=some (.word old) ∧
      Expr.evalFuel 14 c before escrowConstructorArgs=pure (.bytes args,before) ∧
      args.map normByte=args

/-- Consumable initial-REP endpoint for the successful numeric escrow call
recovered from either request route. Its actual entry and successful finish
select one callee execution. No later REP read or token-ledger premise is used. -/
theorem initial_rep_finished_operand (n : Nat) (t : FunctionTable) (c : Context)
    (supplied price halt bounty gas : Nat)
    (params : ∀ fn, t.lookup? Inv48.RequestExecution.escrowKey=some fn → fn.params=Inv48.PrivatePrefix.escrowParams)
    (source : ∀ fn, t.lookup? Inv48.RequestExecution.escrowKey=some fn → escrowNoReturn fn.body=true)
    (prefixValid : ∀ fn, t.lookup? Inv48.RequestExecution.escrowKey=some fn → escrowPrefixSite fn.body=true)
    (WF : supplied<R) (PF : Inv03.ceilQuot (supplied*price) (10^18)<R)
    (HF : halt<R) (BF : bounty<R) (GF : gas<2^32)
    (creation : ∀ fn caller entered saved,
      t.lookup? Inv48.RequestExecution.escrowKey=some fn →
      internalCallEnter? fn [.word c.sender,.word supplied,
        .word (Inv03.ceilQuot (supplied*price) (10^18)),.word halt,.word bounty,.word gas]
        caller=some (entered,saved) →
      EscrowCreationEnvironment n t {c with checked:=true} entered)
    (actual : FinishedCallee (n+6) t c Inv48.RequestExecution.escrowKey
      [.word c.sender,.word supplied,.word (Inv03.ceilQuot (supplied*price) (10^18)),
        .word halt,.word bounty,.word gas]
      ["_ret__createReportEscrow_0","_ret__createReportEscrow_1"]) :
    ∃ (fn : InternalFunction) (entered callee before after : Runtime)
      (bodyTrace checkpoint : Interaction.Transcript),
      t.lookup? Inv48.RequestExecution.escrowKey=some fn ∧
      entered.lookupLocal? "repAmount"=some (.word (Inv03.ceilQuot (supplied*price) (10^18))) ∧
      ExecutesOK (Stmt.eval (n+6) t {c with checked:=true} entered fn.body) bodyTrace (.normal callee) ∧
      before.lookupLocal? "repAmount"=some (.word (Inv03.ceilQuot (supplied*price) (10^18))) ∧
      Expr.eval {c with checked:=true} before (.castOp .uintCast 256 (.var "repAmount"))=
        pure (.word (Inv03.ceilQuot (supplied*price) (10^18)),before) ∧
      ExecutesOK (Stmt.eval (n+4) t {c with checked:=true} before escrowRep) checkpoint (.normal after) ∧
      ∀ amount, Inv03.ceilQuot (supplied*price) (10^18)≤amount ↔ supplied*price≤amount*10^18 := by
  obtain ⟨fn,caller,entered,returned,saved,result,bodyTrace,finishTrace,found,entry,body,finish⟩ := actual
  obtain ⟨S,W,P,H,B,G,_,_⟩ := Inv48.PrivatePrefix.escrow_entry fn caller entered saved
    c.sender supplied (Inv03.ceilQuot (supplied*price) (10^18)) halt bounty gas (params fn found) entry
  obtain ⟨callee,_,normal,completed⟩ := escrow_finish_refines_normal (n+6) t {c with checked:=true}
    entered fn _ saved result bodyTrace finishTrace returned (by decide) (source fn found) body finish
  obtain ⟨suffix,shape⟩ := escrow_prefix_source fn.body (prefixValid fn found)
  have selected := normal
  rw [shape] at selected
  obtain ⟨before,after,checkpoint,read,operand,transfer⟩ :=
    escrow_prefix_rep_operand n t {c with checked:=true} entered callee supplied
      (Inv03.ceilQuot (supplied*price) (10^18)) halt bounty gas suffix bodyTrace
      W P H B G WF PF HF BF GF (creation fn caller entered saved found entry) selected
  exact ⟨fn,entered,callee,before,after,bodyTrace,checkpoint,found,P,normal,read,operand,
    transfer,fun amount => Inv48.initialRep supplied price amount⟩

/-- Join the canonical final funding cell to the escrow operand in the same
common private request invocation. The existing quote arithmetic endpoint can
supply this cell; both public routes recover this same private request. -/
theorem request_initial_rep_operand (n : Nat) (t : FunctionTable) (c : Context)
    (r final : Runtime) (body : Stmt) (trace : Interaction.Transcript)
    (price supplied bounty gas : Nat)
    (hp : price<R) (hs : supplied<R) (hb : bounty<R) (hg : gas<2^32)
    (inputs : Inv48.PrivatePrefix.Inputs r price supplied bounty gas)
    (valid : Inv48.PrivatePrefix.prefixSite body=true)
    (quoteSite : Inv48.PrivatePrefix.quoteCopySite body=true)
    (transport : Inv48.RequestTransport.transportSite body=true)
    (escrow : Inv48.RequestFields.escrowSite body=true)
    (quoteSource : ∀ fn, t.lookup? quoteKey=some fn → noReturn fn.body=true)
    (quoteParams : ∀ fn, t.lookup? quoteKey=some fn → fn.params=Inv48.RequestTransport.requestParams.take 3)
    (params : ∀ fn, t.lookup? Inv48.RequestExecution.escrowKey=some fn → fn.params=Inv48.PrivatePrefix.escrowParams)
    (source : ∀ fn, t.lookup? Inv48.RequestExecution.escrowKey=some fn → escrowNoReturn fn.body=true)
    (prefixValid : ∀ fn, t.lookup? Inv48.RequestExecution.escrowKey=some fn → escrowPrefixSite fn.body=true)
    (run : ExecutesOK (Stmt.eval (n+11) t c r body) trace (.normal final)) :
    ∃ (fn : InternalFunction) (caller entered quoteFinal : Runtime) (saved : LocalEnv)
      (quoteTrace : Interaction.Transcript),
      t.lookup? quoteKey=some fn ∧
      internalCallEnter? fn [.word price,.word supplied,.word bounty] caller=some (entered,saved) ∧
      ExecutesOK (Stmt.eval (n+6) t {c with checked:=true} entered fn.body) quoteTrace (.normal quoteFinal) ∧
      ∀ id halt fee,
        fn.returns=[⟨"quote",Inv48.MainExecution.quoteType,false⟩] →
        quoteFinal.lookupLocal? "quote"=some (.memoryRef id) →
        quoteFinal.loadMemory? id=some (quoteTuple supplied (Inv03.ceilQuot (supplied*price) (10^18)) halt fee) →
        Inv03.ceilQuot (supplied*price) (10^18)<R → halt<R →
        (∀ escrowFn escrowCaller escrowEntered escrowSaved,
          t.lookup? Inv48.RequestExecution.escrowKey=some escrowFn →
          internalCallEnter? escrowFn [.word c.sender,.word supplied,
            .word (Inv03.ceilQuot (supplied*price) (10^18)),.word halt,.word bounty,.word gas]
            escrowCaller=some (escrowEntered,escrowSaved) →
          EscrowCreationEnvironment n t {c with checked:=true} escrowEntered) →
        ∃ before after checkpoint,
          before.lookupLocal? "repAmount"=some (.word (Inv03.ceilQuot (supplied*price) (10^18))) ∧
          Expr.eval {c with checked:=true} before (.castOp .uintCast 256 (.var "repAmount"))=
            pure (.word (Inv03.ceilQuot (supplied*price) (10^18)),before) ∧
          ExecutesOK (Stmt.eval (n+4) t {c with checked:=true} before escrowRep) checkpoint (.normal after) ∧
          ∀ amount, Inv03.ceilQuot (supplied*price) (10^18)≤amount ↔ supplied*price≤amount*10^18 := by
  obtain ⟨fn,caller,entered,saved,quoteFinal,quoteTrace,found,entry,P,S,B,quoteRun,joined⟩ :=
    request_quote_escrow_finished (n+3) t c r body trace final price supplied bounty gas
      hp hs hb hg inputs valid quoteSite transport escrow quoteSource quoteParams run
  refine ⟨fn,caller,entered,quoteFinal,saved,quoteTrace,found,entry,quoteRun,?_⟩
  intro id halt fee returns binding cell repFit haltFit creation
  have actual := joined id supplied (Inv03.ceilQuot (supplied*price) (10^18)) halt fee
    returns binding cell hs repFit haltFit
  obtain ⟨escrowFn,escrowEntered,callee,before,after,bodyTrace,checkpoint,
    _,_,_,read,operand,transfer,least⟩ := initial_rep_finished_operand n t c supplied price halt bounty gas
      params source prefixValid hs repFit haltFit hb hg creation actual
  exact ⟨before,after,checkpoint,read,operand,transfer,least⟩

/-- The actual quote calculation and the escrow operand are composed through
one common request execution. Indexed oracle and fee environments remain
explicit. The initial REP amount is computed here, not supplied as a final-cell
hypothesis. This claims the operand and its ceiling law, not token custody. -/
theorem request_catalogue_initial_rep (n : Nat) (t : FunctionTable) (c : Context)
    (r final : Runtime) (body : Stmt) (trace : Interaction.Transcript)
    (p supplied bounty gas : Nat) (liquidationFn minimumFn : InternalFunction)
    (hp : p<R) (hs : supplied<R) (hb : bounty<R) (hg : gas<2^32)
    (inputs : Inputs r p supplied bounty gas) (valid : prefixSite body=true)
    (quoteSite : quoteCopySite body=true) (transport : transportSite body=true)
    (escrow : Inv48.RequestFields.escrowSite body=true)
    (quoteSource : ∀ fn, t.lookup? quoteKey=some fn → noReturn fn.body=true)
    (quoteParams : ∀ fn, t.lookup? quoteKey=some fn → fn.params=requestParams.take 3)
    (quoteReturns : ∀ fn, t.lookup? quoteKey=some fn → fn.returns=[⟨"quote",quoteType,false⟩])
    (quoteShape : ∀ fn, t.lookup? quoteKey=some fn →
      fn.body=.block (quoteParameterNames.map parameterCleanup ++
        [.memoryLocalize quoteType "quote",.block (.block
          (.varDecl .uint256 "_sol_hoist_0" none :: minimumQuoteHoist :: minimumGuardTail) ::
          ((fundingMiddle ++ (repCheckPrefix ++ repCheckTail.take 1)) ++
            (haltMax :: fundingGuards ++ feeTail)))]))
    (product : Inv32Internal.ProductLinked t) (floor : Inv32FloorCall.FloorLinked t)
    (found : t.lookup? Inv48.CurrentLiquidation.key=some liquidationFn)
    (checked : Inv48.CurrentLiquidation.bodyCheck liquidationFn=true)
    (minimumFound : t.lookup? "__internal_minimumToken1ReportAttoEthForPrice(uint256)#[SolidCore.Solidity.Ty.uint 256]"=some minimumFn)
    (minimumParams : minimumFn.params=[⟨"proposedRepPerEthPrice",.uint256,false⟩])
    (minimumReturns : minimumFn.returns=[⟨"_ret0",.uint256,false⟩])
    (minimumBody : minimumFn.body=observedMinimumBody)
    (links : MathLinked t) (rejectionLinks : Inv32Rejection.Links t)
    (maxLinked : Inv32Library.LinkAt t minimumMaxKey [.word "a",.word "b"] [.word "_ret0"] Inv48.MinimumMax.body)
    (ceilLinked : Inv32Library.LinkAt t Inv48.CurrentCeilDiv.ceilKey
      [.word "a",.word "b"] [.word "_ret0"] Inv48.CurrentCeilDiv.ceilShape.value)
    (uintLinked : Inv32Library.LinkAt t Inv32Bodies.ToUint.key
      [.flag "b"] [.word "u"] Inv32Bodies.ToUint.body)
    (params : ∀ fn, t.lookup? Inv48.RequestExecution.escrowKey=some fn → fn.params=escrowParams)
    (source : ∀ fn, t.lookup? Inv48.RequestExecution.escrowKey=some fn → escrowNoReturn fn.body=true)
    (prefixValid : ∀ fn, t.lookup? Inv48.RequestExecution.escrowKey=some fn → escrowPrefixSite fn.body=true)
    (creation : ∀ halt fn caller entered saved,
      t.lookup? Inv48.RequestExecution.escrowKey=some fn →
      internalCallEnter? fn [.word c.sender,.word supplied,
        .word (Inv03.ceilQuot (supplied*p) (10^18)),.word halt,.word bounty,.word gas]
        caller=some (entered,saved) →
      EscrowCreationEnvironment (n+94) t {c with checked:=true} entered)
    (run : ExecutesOK (Stmt.eval (n+105) t c r body) trace (.normal final)) :
    ∃ (minimumCaller middle : Runtime) (first second : Interaction.Transcript),
      0<p ∧ ∀ (rows : ScriptedResponder)
        (env : Inv48.MinimumDerived.Environment t {c with checked:=true} minimumCaller middle rows first second),
        max (Inv48.MinimumDerived.collateralValue env)
          (Inv03.ceilQuot (Inv48.MinimumDerived.repValue env*10^18) p)≤supplied ∧
        ∃ (aggregateCaller aggregateReturned feeCaller : Runtime)
          (callTrace later : Interaction.Transcript),
          ExecutesOK (Stmt.eval (n+96) t {c with checked:=true} aggregateCaller
            (.internalCall ["_ret_aggregateExposureAttoEth_0"] Inv48.CurrentAggregateBody.key []))
            callTrace (.normal aggregateReturned) ∧
          ∀ (_aggregate : AggregateEnvironment t {c with checked:=true} aggregateCaller callTrace)
            (fee : PriorityEnvironment (n+29) t {c with checked:=true} feeCaller),
            ScriptedCompatible fee.rows later →
            ∃ (afterFee : Runtime),
              ∀ base factor,
                EnvWord.blockBasefee.eval {c with checked:=true}=base →
                afterFee.loadImmutableField {c with checked:=true} "maxSettlementBaseFeeMultiplierBps"=.ok (.word factor) →
                base<R → base+fee.priority<R → factor<R → (base+fee.priority)*factor/10000<R →
                ∃ before after checkpoint,
                  before.lookupLocal? "repAmount"=some (.word (Inv03.ceilQuot (supplied*p) (10^18))) ∧
                  Expr.eval {c with checked:=true} before (.castOp .uintCast 256 (.var "repAmount"))=
                    pure (.word (Inv03.ceilQuot (supplied*p) (10^18)),before) ∧
                  ExecutesOK (Stmt.eval (n+98) t {c with checked:=true} before escrowRep) checkpoint (.normal after) ∧
                  ∀ amount, Inv03.ceilQuot (supplied*p) (10^18)≤amount ↔ supplied*p≤amount*10^18 := by
  obtain ⟨fn,caller,entered,saved,quoteFinal,quoteTrace,quoteFound,entry,P,S,B,quoteRun,joined⟩ :=
    request_quote_escrow_finished (n+97) t c r body trace final p supplied bounty gas
      hp hs hb hg inputs valid quoteSite transport escrow quoteSource quoteParams run
  obtain ⟨minimumCaller,middle,done,inner,first,second,suffixTrace,exit,empty,positive,properties⟩ :=
    quote_allocated_funding_priority_terminal fn liquidationFn minimumFn caller entered quoteFinal saved
      p supplied bounty n t {c with checked:=true} [] quoteTrace hp hs hb
      (quoteParams fn quoteFound) (quoteReturns fn quoteFound)
      (by simpa only [List.append_nil] using quoteShape fn quoteFound) entry product floor found checked
      minimumFound minimumParams minimumReturns minimumBody links rejectionLinks maxLinked ceilLinked uintLinked quoteRun
  cases empty
  refine ⟨minimumCaller,middle,first,second,positive,?_⟩
  intro rows env
  obtain ⟨bound,x,y,aggregateCaller,aggregateReturned,feeCaller,callTrace,later,
    X,Y,hx,hy,repFit,call,derived⟩ := properties rows env
  subst x
  subst y
  refine ⟨bound,aggregateCaller,aggregateReturned,feeCaller,callTrace,later,call,?_⟩
  intro aggregate fee compatible
  obtain ⟨a,b,ha,hb',fees⟩ := derived aggregate
  obtain ⟨afterFee,world,terminal⟩ := fees fee compatible
  refine ⟨afterFee,?_⟩
  intro base factor baseRead factorRead baseFit sumFit factorFit feeFit
  obtain ⟨binding,cell,suppliedBound,repBound,haltBound,bountyBound⟩ :=
    terminal base factor baseRead factorRead baseFit sumFit factorFit feeFit
  rw [← exit] at binding cell
  have actual := joined entered.nextMemory supplied (Inv03.ceilQuot (supplied*p) (10^18))
    (max (a*b/10000) (Inv03.ceilQuot aggregate.value 100)) ((base+fee.priority)*factor/10000)
    (quoteReturns fn quoteFound) binding cell hs repFit (lt_trans haltBound (by decide))
  obtain ⟨escrowFn,escrowEntered,callee,before,after,bodyTrace,checkpoint,
    _,_,_,read,operand,transfer,least⟩ := initial_rep_finished_operand (n+94) t c supplied p
      (max (a*b/10000) (Inv03.ceilQuot aggregate.value 100)) bounty gas params source prefixValid
      hs repFit (lt_trans haltBound (by decide)) hb hg (creation _) actual
  exact ⟨before,after,checkpoint,read,operand,transfer,least⟩

#print axioms request_catalogue_initial_rep

#print axioms request_initial_rep_operand

#print axioms initial_rep_finished_operand

#eval match SolidCore.Solidity.TypeCheck.CheckedInput.contract
    SolidCore.Solidity.Target77_2.importedSourceUnit "SharedPoolPriceFeed" with
  | .error _ => "FAIL initial REP prefix translation"
  | .ok model => match model.core.table.lookup? Inv48.RequestExecution.escrowKey with
    | none => "FAIL initial REP escrow registration"
    | some fn => if escrowPrefixSite fn.body then "CURRENT_INITIAL_REP_PREFIX_PASS"
      else "FAIL initial REP prefix source"

#print axioms escrow_prefix_source

#print axioms escrow_cleanup_identity
#print axioms escrow_prefix_rep_operand

#print axioms escrow_create_rep

#print axioms escrow_create_expr_locals

#print axioms escrow_getters_rep

#print axioms void_call_locals
#print axioms escrow_pull_locals
end Inv48.PublicRejection

open SolidCore.Solidity.Source EvmCompiler.Simulation Inv32Division Inv32Shapes
namespace Inv48.PublicRejection
open Inv48.MainExecution Inv48.OperationsPrefix
set_option maxRecDepth 262144
set_option maxHeartbeats 20000000

/-- The immutable-reading liquidation wrapper runs at a fresh scoped result
slot and copies its actual nonzero arithmetic value back into that slot. -/
theorem liquidation_wrapper_scoped (n : Nat) (t : FunctionTable) (c : Context)
    (base : Runtime) (p u : Nat) (fn : InternalFunction)
    (product : Inv32Internal.ProductLinked t) (floor : Inv32FloorCall.FloorLinked t)
    (found : t.lookup? Inv48.CurrentLiquidation.key=some fn)
    (checked : Inv48.CurrentLiquidation.bodyCheck fn=true)
    (priceFit : p<R) (valid : u<10000000)
    (price : base.lookupLocal? "proposedRepPerEthPrice"=some (.word p))
    (immutable : base.loadImmutableField c "targetPriceErrorForDispute"=.ok (.word u)) :
    Stmt.eval (n+20) t c (base.pushScope.declareLocal "_sol_hoist_0" (.word 0))
      Inv48.CurrentLiquidation.wrapper=pure (.normal
        (base.pushScope.declareLocal "_sol_hoist_0" (.word (Inv48.CurrentLiquidation.quotient p u)))) := by
  open Inv48.CurrentLiquidation in
    let d := base.pushScope.declareLocal "_sol_hoist_0" (.word 0)
    let q := quotient p u
    let updated := base.pushScope.declareLocal "_sol_hoist_0" (.word q)
    let args (r : Runtime) := (r.pushScope.declareLocal "_ic_arg_0" (.word p)).declareLocal "_ic_arg_1" (.word u)
    let r0 := d.pushScope.declareLocal "_ic_arg_0" (.word p)
    let r1 := args d
    let r2 := r1.declareLocal wrapperRet (.word 0)
    let returned := r1.declareLocal wrapperRet (.word q)
    let copied := (args updated).declareLocal wrapperRet (.word q)
    have fit : u<R := lt_trans valid (by decide)
    have D : d.pushScope.lookupLocal? "proposedRepPerEthPrice"=some (.word p) := by
      simpa [d,lookup_push_scope,lookup_declare_other] using price
    have d0 := Inv32Hoist.declEval (n+18) t c d.pushScope "_ic_arg_0" .uint256
      (.castOp .uintCleanup 256 (.var "proposedRepPerEthPrice")) p
      (minimum_clean_local c d.pushScope _ p priceFit D) rfl
    have raw : Expr.evalFuel 1 c r0 (.immutable "targetPriceErrorForDispute")=pure (.word u,r0) := by
      have imm : r0.loadImmutableField c "targetPriceErrorForDispute"=.ok (.word u) := immutable
      rw [Expr.evalFuel,imm]; rfl
    have cleaned : Expr.eval c r0 (.castOp .uintCleanup 256 (.immutable "targetPriceErrorForDispute"))=
        pure (.word u,r0) := Inv32Guards.clean 1 c r0 _ u fit raw
    have d1 := Inv32Hoist.declEval (n+18) t c r0 "_ic_arg_1" .uint256
      (.castOp .uintCleanup 256 (.immutable "targetPriceErrorForDispute")) u cleaned rfl
    have d2 : Stmt.eval (n+19) t c r1 (.varDecl .uint256 wrapperRet none)=pure (.normal r2) :=
      Inv32FloorStart.zero (n+18) t c r1 wrapperRet
    have P : r2.lookupLocal? "_ic_arg_0"=some (.word p) := by
      simp [r2,r1,args,wrapperRet,lookup_declare_other,lookup_declare_self]
    have U : r2.lookupLocal? "_ic_arg_1"=some (.word u) := by
      simp [r2,r1,args,wrapperRet,lookup_declare_other,lookup_declare_self]
    have store : internalCallAssign r2 [wrapperRet] [.word q]=pure (.normal returned) := by
      simp [internalCallAssign,Runtime.assignNamedValuesRef?,Runtime.assignLocalRefAware?,
        Runtime.assignLocal?,Runtime.lookupLocal?,Runtime.declareLocal,LocalEnv.declare,
        LocalEnv.lookup?,LocalEnv.assign?,Frame.lookup?,Frame.assign?,Value.coerceLike?,r2,returned,r1,args,d,Runtime.pushScope,wrapperRet]
    have call : Stmt.eval (n+18) t c r2 (.internalCall [wrapperRet] key [.var "_ic_arg_0",.var "_ic_arg_1"])=
        pure (.normal returned) := by
      rw [callerRun t product floor fn n c r2 p u "_ic_arg_0" "_ic_arg_1" [wrapperRet]
        found checked priceFit valid P U]
      exact store
    have captured := Inv32Internal.capture (n+18) t c r2 returned [wrapperRet] _ call
    have dst : returned.lookupLocal? "_sol_hoist_0"=some (.word 0) := by
      simp [returned,r1,args,d,wrapperRet,lookup_declare_other,lookup_push_scope,lookup_declare_self]
    have ret : returned.lookupLocal? wrapperRet=some (.word q) := lookup_declare_self _ _ _
    have assigned : returned.assignLocal? "_sol_hoist_0" (.word q)=some copied := by
      simp [returned,copied,r1,args,d,updated,wrapperRet,Runtime.assignLocal?,Runtime.lookupLocal?,
        Runtime.declareLocal,Runtime.pushScope,LocalEnv.declare,LocalEnv.lookup?,LocalEnv.assign?,
        Frame.lookup?,Frame.assign?,Value.coerceLike?]
    have copy := Inv32Temps.copy (n+18) t c returned copied "_sol_hoist_0" wrapperRet 0 q dst ret assigned
    have sequence : Stmt.evalList (n+19) t c d.pushScope
        [ .varDecl .uint256 "_ic_arg_0" (some (.castOp .uintCleanup 256 (.var "proposedRepPerEthPrice"))),
          .varDecl .uint256 "_ic_arg_1" (some (.castOp .uintCleanup 256 (.immutable "targetPriceErrorForDispute"))),
          .varDecl .uint256 wrapperRet none,
          .captureReturn [wrapperRet] (.internalCall [wrapperRet] key [.var "_ic_arg_0",.var "_ic_arg_1"]),
          .assign (.var "_sol_hoist_0") (.var wrapperRet)] = pure (.normal copied) := by
      rw [Inv32FloorStart.seqStep _ _ _ _ _ _ _ d0,
        Inv32FloorStart.seqStep _ _ _ _ _ _ _ d1,
        Inv32FloorStart.seqStep _ _ _ _ _ _ _ d2,
        Inv32FloorStart.seqStep _ _ _ _ _ _ _ captured,
        Inv32FloorStart.seqStep _ _ _ _ _ _ _ copy,Stmt.evalList]
    rw [wrapper,Stmt.eval]
    dsimp only
    rw [sequence]
    rfl

/-- Valid, nonzero immutable liquidation arithmetic constructs the entire
second public guard block, including its scope exit, without an observed run. -/
theorem liquidation_block_success (n : Nat) (t : FunctionTable) (c : Context)
    (r : Runtime) (p u : Nat) (fn : InternalFunction)
    (product : Inv32Internal.ProductLinked t) (floor : Inv32FloorCall.FloorLinked t)
    (found : t.lookup? Inv48.CurrentLiquidation.key=some fn)
    (checked : Inv48.CurrentLiquidation.bodyCheck fn=true)
    (priceFit : p<R) (valid : u<10000000) (positive : 0<Inv48.CurrentLiquidation.quotient p u)
    (price : r.lookupLocal? "proposedRepPerEthPrice"=some (.word p))
    (immutable : r.loadImmutableField c "targetPriceErrorForDispute"=.ok (.word u)) :
    Stmt.eval (n+21) t c r (.block observedLiquidationStatements)=pure (.normal r) := by
  let q := Inv48.CurrentLiquidation.quotient p u
  let d := r.pushScope.declareLocal "_sol_hoist_0" (.word 0)
  let updated := r.pushScope.declareLocal "_sol_hoist_0" (.word q)
  let view := updated.declareLocal "#view42510" (.word q)
  have wrapper := liquidation_wrapper_scoped n t c r p u fn product floor found checked priceFit valid price immutable
  have decl := Inv32FloorStart.zero (n+19) t c r.pushScope "_sol_hoist_0"
  have fit : q<R := Inv48.CurrentLiquidation.quotientFits p u priceFit
  have value : Expr.eval c updated (.castOp .uintCleanup 256 (.castOp .uintCast 256 (.var "_sol_hoist_0")))=
      pure (.word q,updated) :=
    Inv48.MinimumMax.cast_local c updated "_sol_hoist_0" q fit (lookup_declare_self _ _ _)
  have declaration := Inv32Hoist.declEval (n+19) t c updated "#view42510" .uint256
    (.castOp .uintCleanup 256 (.castOp .uintCast 256 (.var "_sol_hoist_0"))) q value rfl
  have guard : Stmt.eval (n+20) t c view
      (.requireStmt (.binary .ne (.castOp .uintCleanup 256 (.var "#view42510")) (.word 0))
        (some "Oracle liquidation price is zero"))=pure (.normal view) := by
    rw [Stmt.eval]
    dsimp only
    rw [minimum_nonzero_read c view _ q fit (lookup_declare_self _ _ _)]
    rw [show decide (q≠0)=true from decide_eq_true (by omega)]
    rfl
  dsimp only [Inv48.CurrentLiquidation.wrapper,Inv48.CurrentLiquidation.wrapperRet,
    Inv48.CurrentLiquidation.key] at wrapper
  have sequence : Stmt.evalList (n+20) t c r.pushScope observedLiquidationStatements=pure (.normal view) := by
    change Stmt.evalList (n+20) t c r.pushScope [_,_,_,_]=_
    rw [Inv32FloorStart.seqStep _ _ _ _ _ _ _ decl,
      Inv32FloorStart.seqStep _ _ _ _ _ _ _ wrapper,
      Inv32FloorStart.seqStep _ _ _ _ _ _ _ declaration,
      Inv32FloorStart.seqStep _ _ _ _ _ _ _ guard,Stmt.evalList]
  rw [Stmt.eval]
  dsimp only
  rw [sequence]
  rfl

/-- The actual public cleanup and both guards are constructed from entry
words and immutable liquidation arithmetic, rather than accepted as prefixes. -/
theorem minimum_prefix_constructed (n : Nat) (t : FunctionTable) (c : Context)
    (r : Runtime) (p u : Nat) (fn : InternalFunction)
    (product : Inv32Internal.ProductLinked t) (floor : Inv32FloorCall.FloorLinked t)
    (found : t.lookup? Inv48.CurrentLiquidation.key=some fn)
    (checked : Inv48.CurrentLiquidation.bodyCheck fn=true)
    (priceFit : p<R) (positive : 0<p) (valid : u<10000000)
    (nonzero : 0<Inv48.CurrentLiquidation.quotient p u)
    (price : r.lookupLocal? "proposedRepPerEthPrice"=some (.word p))
    (immutable : r.loadImmutableField c "targetPriceErrorForDispute"=.ok (.word u)) :
    Ordered (n+70) t c r.pushScope observedMinimumOuterPrefix [] r.pushScope ∧
    Ordered (n+69) t c r.pushScope.pushScope (observedMinimumStatements.take 2) [] r.pushScope.pushScope := by
  have P : r.pushScope.lookupLocal? "proposedRepPerEthPrice"=some (.word p) :=
    (lookup_push_scope _ _).trans price
  have cleanup := Inv48.RequestTransport.source_cleanup (n+69) t c r.pushScope
    "proposedRepPerEthPrice" p priceFit P
  have outer : Ordered (n+70) t c r.pushScope observedMinimumOuterPrefix [] r.pushScope := by
    change Stmt.eval (n+70) t c r.pushScope
      (.assign (.var "proposedRepPerEthPrice") (.castOp .uintCleanup 256 (.var "proposedRepPerEthPrice")))=
      pure (.normal r.pushScope) at cleanup
    apply Ordered.cons (first:=[]) (later:=[]) (mid:=r.pushScope) (by rw [cleanup]; exact .done _)
    apply Ordered.cons (first:=[]) (later:=[]) (by rw [Stmt.eval]; exact .done _)
    exact .nil _
  let b := r.pushScope.pushScope
  have BP : b.lookupLocal? "proposedRepPerEthPrice"=some (.word p) :=
    (lookup_push_scope _ _).trans P
  have guard : Stmt.eval (n+69) t c b
      (.requireStmt (.binary .ne (.castOp .uintCleanup 256 (.var "proposedRepPerEthPrice")) (.word 0))
        (some "Initial oracle price zero"))=pure (.normal b) := by
    rw [Stmt.eval]
    dsimp only
    rw [minimum_nonzero_read c b _ p priceFit BP]
    rw [show decide (p≠0)=true from decide_eq_true (by omega)]
    rfl
  have liquidation := liquidation_block_success (n+48) t c b p u fn product floor found checked
    priceFit valid nonzero BP immutable
  refine ⟨outer,?_⟩
  change Ordered _ _ _ _ [_,_] _ _
  apply Ordered.cons (first:=[]) (later:=[]) (by rw [guard]; exact .done _)
  apply Ordered.cons (first:=[]) (later:=[]) (mid:=b)
    (by change ExecutesOK (Stmt.eval (n+69) t c b (.block observedLiquidationStatements)) [] (.normal b)
        rw [liquidation]; exact .done _)
  exact .nil _

def minimumPublicHelperEntry (c : Context) (state : State) (p : Nat) : Runtime :=
  (publicEntry c state [("proposedRepPerEthPrice",.word p),("_ret0",.word 0)]).pushScope.pushScope

/-- Public REP-side overflow rejection now constructs its own cleanup and
both guards. Actual observed helper runs and their indexed compatible
environment remain explicit; no successful public minimum or guard run is
assumed, and the original public state is restored. -/
theorem minimum_selector_overflow_reverts (contract : Contract) (fn : FunctionDef)
    (selected : contract.findFunctionBySelector? 0xfa2b13dc=some fn)
    (entryValid : minimumEntryCheck fn=true) (n : Nat) (state : State) (p u : Nat)
    (library : InternalFunction)
    (product : Inv32Internal.ProductLinked contract.table) (floor : Inv32FloorCall.FloorLinked contract.table)
    (found : contract.table.lookup? Inv48.CurrentLiquidation.key=some library)
    (checked : Inv48.CurrentLiquidation.bodyCheck library=true)
    (priceFit : p<R) (positive : 0<p) (valid : u<10000000)
    (nonzero : 0<Inv48.CurrentLiquidation.quotient p u)
    (immutable : (publicEntry contract.context state [("proposedRepPerEthPrice",.word p),("_ret0",.word 0)]).loadImmutableField contract.context "targetPriceErrorForDispute"=.ok (.word u))
    (middle after : Runtime) (rows : ScriptedResponder) (first second : Interaction.Transcript)
    (env : Inv48.MinimumDerived.Environment contract.table contract.context
      (minimumPublicHelperEntry contract.context state p) middle rows first second)
    (links : MathLinked contract.table) (rejectionLinks : Inv32Rejection.Links contract.table)
    (accepts : fn.acceptsValue contract.context.value=true)
    (collateralRun : Interaction.Executes (Stmt.eval (n+69) contract.table contract.context
      ((minimumPublicHelperEntry contract.context state p).declareLocal "_sol_hoist_0" (.word 0))
      (Inv48.MinimumScalars.scalarHoist Inv48.MinimumScalars.collateralRet "_sol_hoist_0"
        Inv48.CurrentCollateralMinimum.key)) first (.ok (.normal middle)))
    (repRun : Interaction.Executes (Stmt.eval (n+69) contract.table contract.context
      (middle.declareLocal "_sol_hoist_1" (.word 0))
      (Inv48.MinimumScalars.scalarHoist Inv48.MinimumScalars.repRet "_sol_hoist_1"
        Inv48.CurrentRepMinimum.key)) second (.ok (.normal after)))
    (over : R≤Inv03.ceilQuot (Inv48.MinimumDerived.repValue env*10^18) p) :
    ∃ (call : SolI CallResult) (err : RevertData), contract.call (n+71) (.selector 0xfa2b13dc) state [.word p]=some call ∧
      Interaction.Executes call (first++second) (.ok (CallResult.reverted state err.untagFixedBytes)) := by
  let r := publicEntry contract.context state [("proposedRepPerEthPrice",.word p),("_ret0",.word 0)]
  have P : r.lookupLocal? "proposedRepPerEthPrice"=some (.word p) := rfl
  obtain ⟨outer,guards⟩ := minimum_prefix_constructed n contract.table contract.context r p u library
    product floor found checked priceFit positive valid nonzero P immutable
  obtain ⟨call,err,entry,rollback⟩ := minimum_selector_helpers_overflow_reverts contract fn selected entryValid
    n state p r.pushScope (minimumPublicHelperEntry contract.context state p) middle after rows [] [] first second
    env links rejectionLinks priceFit positive accepts outer rfl guards collateralRun repRun over
  exact ⟨call,err,entry,by simpa only [List.nil_append] using rollback⟩

#print axioms minimum_prefix_constructed
#print axioms minimum_selector_overflow_reverts

#print axioms liquidation_wrapper_scoped
#print axioms liquidation_block_success
end Inv48.PublicRejection

open SolidCore.Solidity.Source EvmCompiler.Simulation Inv32Division Inv32Shapes
namespace Inv48.PublicRejection
open Inv48.MainExecution Inv48.NormalCapture Inv48.RequestFields Inv48.RequestTransport
open Inv48.RequestExecution Inv48.RequestNumeric Inv48.RequestArguments Inv48.OperationsPrefix
set_option maxRecDepth 262144
set_option maxHeartbeats 20000000

theorem public_block_arguments_finished (operations : Bool) (n t c r suffix trace after p supplied bounty gas)
    (hp : p<R) (hs : supplied<R) (hb : bounty<R) (hg : gas<2^32)
    (P : r.lookupLocal? "proposedRepPerEthPrice"=some (.word p))
    (S : r.lookupLocal? "requestedInitialAttoWeth"=some (.word supplied))
    (B : r.lookupLocal? "bountyAttoEth"=some (.word bounty))
    (G : r.lookupLocal? (gasSource operations)=some (.word gas))
    (run : Interaction.Executes (Stmt.eval (n+3) t c r (publicBlock operations suffix)) trace (.ok (.normal after))) :
    FinishedCallee n t c requestKey [.word p,.word supplied,.word bounty,.word gas] ["_ret__requestPrice_0"] := by
  apply prefix_call_finished n t c r _ _ _ _ _ _ trace after _ run
  intro caller checkpoint prior
  exact public_prefix_words operations (n+1) t c r.pushScope checkpoint caller p supplied bounty gas hp hs hb hg
    ((lookup_push_scope _ _).trans P) ((lookup_push_scope _ _).trans S)
    ((lookup_push_scope _ _).trans B) ((lookup_push_scope _ _).trans G) prior

theorem plain_request_numeric_finished (fn : InternalFunction) (n t c r suffix trace after p supplied bounty)
    (found : t.lookup? gasGetterKey=some fn) (valid : gasGetterCheck fn=true)
    (hp : p<R) (hs : supplied<R) (hb : bounty<R)
    (P : r.lookupLocal? "proposedRepPerEthPrice"=some (.word p))
    (S : r.lookupLocal? "requestedInitialAttoWeth"=some (.word supplied))
    (B : r.lookupLocal? "bountyAttoEth"=some (.word bounty))
    (run : Ordered (n+6) t c r (plainGasPrefix ++ [publicBlock false suffix]) trace after) :
    FinishedCallee (n+3) t c requestKey [.word p,.word supplied,.word bounty,.word 4000000] ["_ret__requestPrice_0"] := by
  obtain ⟨before,_,_,_,prior,tail⟩ := ordered_split _ _ _ _ _ _ _ _ run
  have same := plain_gas_prefix fn n t c r _ before found valid prior
  subst before
  obtain ⟨last,_,_,_,call,tail⟩ := ordered_head _ _ _ _ _ _ _ _ tail
  cases tail
  apply public_block_arguments_finished false (n+3) t c (plainReady r) suffix _ after p supplied bounty 4000000 hp hs hb (by decide)
  · simpa [plainReady,lookup_declare_other] using P
  · simpa [plainReady,lookup_declare_other] using S
  · simpa [plainReady,lookup_declare_other] using B
  · simp [gasSource,plainReady,lookup_declare_other,lookup_declare_self]
  · exact call

theorem plain_route_numeric_finished (fn : InternalFunction) (n t c r suffix later refund trace after p supplied bounty)
    (found : t.lookup? gasGetterKey=some fn) (valid : gasGetterCheck fn=true)
    (hp : p<R) (hs : supplied<R) (hb : bounty<R)
    (P : r.lookupLocal? "proposedRepPerEthPrice"=some (.word p))
    (S : r.lookupLocal? "requestedInitialAttoWeth"=some (.word supplied))
    (B : r.lookupLocal? "bountyAttoEth"=some (.word bounty))
    (run : Interaction.Executes (Stmt.eval (n+9) t c r
      (plainBody (publicBlock false suffix) later refund)) trace (.ok (.normal after))) :
    FinishedCallee (n+3) t c requestKey [.word p,.word supplied,.word bounty,.word 4000000] ["_ret__requestPrice_0"] := by
  obtain ⟨inner,_,ordered⟩ := block_ordered _ _ _ _ _ _ _ run
  obtain ⟨cleaned,_,_,_,cleanups,tail⟩ := ordered_split _ _ _ _ _ _ _ _ ordered
  obtain ⟨same,_⟩ := source_prefix (n+7) t c r.pushScope _ cleaned p supplied bounty hp hs hb
    ((lookup_push_scope _ _).trans P) ((lookup_push_scope _ _).trans S)
    ((lookup_push_scope _ _).trans B) cleanups
  subst cleaned
  obtain ⟨skipped,_,_,_,skipRun,tail⟩ := ordered_head _ _ _ _ _ _ _ _ tail
  rw [Stmt.eval] at skipRun
  cases skipRun
  obtain ⟨nested,_,_,_,nestedRun,_⟩ := ordered_head _ _ _ _ _ _ _ _ tail
  obtain ⟨nestedInner,_,nestedOrder⟩ := block_ordered _ _ _ _ _ _ _ nestedRun
  obtain ⟨requested,_,_,_,requestRun,_⟩ := ordered_head _ _ _ _ _ _ _ _ nestedOrder
  obtain ⟨requestInner,_,requestOrder⟩ := block_ordered _ _ _ _ _ _ _ requestRun
  change Ordered (n+6) t c r.pushScope.pushScope.pushScope
    ((plainGasPrefix ++ [publicBlock false suffix]) ++ later) _ requestInner at requestOrder
  obtain ⟨before,_,_,_,prior,_⟩ := ordered_split _ _ _ _ _ _ _ _ requestOrder
  exact plain_request_numeric_finished fn n t c r.pushScope.pushScope.pushScope suffix _ before p supplied bounty
    found valid hp hs hb
    ((lookup_push_scope _ _).trans ((lookup_push_scope _ _).trans ((lookup_push_scope _ _).trans P)))
    ((lookup_push_scope _ _).trans ((lookup_push_scope _ _).trans ((lookup_push_scope _ _).trans S)))
    ((lookup_push_scope _ _).trans ((lookup_push_scope _ _).trans ((lookup_push_scope _ _).trans B))) prior

theorem operations_callback_request_finished (fn : InternalFunction) (n t c r suffix trace after p supplied bounty budget)
    (found : t.lookup? gasGetterKey=some fn) (valid : gasGetterCheck fn=true)
    (hp : p<R) (hs : supplied<R) (hb : bounty<R) (fit : budget<2^32)
    (P : r.lookupLocal? "proposedRepPerEthPrice"=some (.word p))
    (S : r.lookupLocal? "requestedInitialAttoWeth"=some (.word supplied))
    (B : r.lookupLocal? "bountyAttoEth"=some (.word bounty))
    (batch : r.lookupLocal? "_sol_hoist_1"=some (.word budget))
    (run : Ordered (n+6) t c r (operationsCallbackPrefix ++ [publicBlock true suffix]) trace after) :
    FinishedCallee (n+3) t c requestKey [.word p,.word supplied,.word bounty,.word (4000000+budget)] ["_ret__requestPrice_0"] ∧
      4000000+budget≤10000000 := by
  obtain ⟨before,_,_,_,prior,tail⟩ := ordered_split _ _ _ _ _ _ _ _ run
  obtain ⟨same,bound,width⟩ := operations_callback_prefix fn n t c r _ before budget found valid fit batch prior
  subst before
  obtain ⟨last,_,_,_,call,tail⟩ := ordered_head _ _ _ _ _ _ _ _ tail
  cases tail
  refine ⟨?_,bound⟩
  apply public_block_arguments_finished true (n+3) t c (operationsReady r budget) suffix _ after p supplied bounty (4000000+budget) hp hs hb width
  · simpa [operationsReady,lookup_declare_other] using P
  · simpa [operationsReady,lookup_declare_other] using S
  · simpa [operationsReady,lookup_declare_other] using B
  · simp [gasSource,operationsReady,lookup_declare_other,lookup_declare_self]
  · exact call

theorem operations_request_finished (fn : InternalFunction) (n t c r suffix trace after p a b budget tail)
    (found : t.lookup? Inv48.RequestTransport.gasGetterKey=some fn)
    (valid : Inv48.RequestTransport.gasGetterCheck fn=true)
    (hp : p<Inv32Division.R) (ha : a<Inv32Division.R) (hb : b<Inv32Division.R)
    (fit : budget<2^32) (inputs : Inputs r p a b (.tuple (.word budget::tail)))
    (run : Ordered (n+6) t c r (validationRows ++
      Inv48.RequestTransport.operationsCallbackPrefix ++ [Inv48.RequestFields.publicBlock true suffix]) trace after) :
    FinishedCallee (n+3) t c Inv48.RequestExecution.requestKey
      [.word p,.word a,.word b,.word (4000000+budget)] ["_ret__requestPrice_0"] ∧ 4000000+budget≤10000000 := by
  rw [List.append_assoc] at run
  obtain ⟨mid,_,_,_,prior,rest⟩ := ordered_split _ _ _ _ _ _ _ _ run
  obtain ⟨retained,batch⟩ := validation_prefix (n+5) t c r _ mid p a b budget tail fit inputs prior
  exact operations_callback_request_finished fn n t c mid suffix _ after p a b budget
    found valid hp ha hb fit retained.1 retained.2.1 retained.2.2.1 batch rest

theorem operations_route_finished (fn : InternalFunction) (n t c r suffix later outerLater trace after p a b budget tail)
    (found : t.lookup? gasGetterKey=some fn) (valid : gasGetterCheck fn=true)
    (hp : p<Inv32Division.R) (ha : a<Inv32Division.R) (hb : b<Inv32Division.R)
    (fit : budget<2^32) (inputs : Inputs r p a b (.tuple (.word budget::tail)))
    (run : ExecutesOK (Stmt.eval (n+8) t c r
      (operationsBody (publicBlock true suffix) later outerLater)) trace (.normal after)) :
    FinishedCallee (n+3) t c requestKey [.word p,.word a,.word b,.word (4000000+budget)] ["_ret__requestPrice_0"] ∧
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
  exact operations_request_finished fn n t c r.pushScope.pushScope suffix _ requested p a b budget tail
    found valid hp ha hb fit inputs prior

end Inv48.PublicRejection

namespace Inv48.PublicRejection
open SolidCore.Solidity.Source EvmCompiler.Simulation Inv32Division Inv32Shapes
open Inv48.MainExecution Inv48.NormalCapture Inv48.RequestFields Inv48.RequestTransport
open Inv48.RequestExecution Inv48.RequestNumeric Inv48.RequestArguments Inv48.OperationsPrefix
open Inv48.PrivatePrefix
set_option maxRecDepth 262144
set_option maxHeartbeats 20000000

def RequestInitialRepResult (n : Nat) (t : FunctionTable) (c : Context)
    (p supplied : Nat) : Prop :=
    ∃ (minimumCaller middle : Runtime) (first second : Interaction.Transcript),
      0<p ∧ ∀ (rows : ScriptedResponder)
        (env : Inv48.MinimumDerived.Environment t {c with checked:=true} minimumCaller middle rows first second),
        max (Inv48.MinimumDerived.collateralValue env)
          (Inv03.ceilQuot (Inv48.MinimumDerived.repValue env*10^18) p)≤supplied ∧
        ∃ (aggregateCaller aggregateReturned feeCaller : Runtime)
          (callTrace later : Interaction.Transcript),
          ExecutesOK (Stmt.eval (n+96) t {c with checked:=true} aggregateCaller
            (.internalCall ["_ret_aggregateExposureAttoEth_0"] Inv48.CurrentAggregateBody.key []))
            callTrace (.normal aggregateReturned) ∧
          ∀ (_aggregate : AggregateEnvironment t {c with checked:=true} aggregateCaller callTrace)
            (fee : PriorityEnvironment (n+29) t {c with checked:=true} feeCaller),
            ScriptedCompatible fee.rows later →
            ∃ (afterFee : Runtime),
              ∀ base factor,
                EnvWord.blockBasefee.eval {c with checked:=true}=base →
                afterFee.loadImmutableField {c with checked:=true} "maxSettlementBaseFeeMultiplierBps"=.ok (.word factor) →
                base<R → base+fee.priority<R → factor<R → (base+fee.priority)*factor/10000<R →
                ∃ before after checkpoint,
                  before.lookupLocal? "repAmount"=some (.word (Inv03.ceilQuot (supplied*p) (10^18))) ∧
                  Expr.eval {c with checked:=true} before (.castOp .uintCast 256 (.var "repAmount"))=
                    pure (.word (Inv03.ceilQuot (supplied*p) (10^18)),before) ∧
                  ExecutesOK (Stmt.eval (n+98) t {c with checked:=true} before escrowRep) checkpoint (.normal after) ∧
                  ∀ amount, Inv03.ceilQuot (supplied*p) (10^18)≤amount ↔ supplied*p≤amount*10^18

/-- The original public invocation supplies both numeric entry words and the
successful finish of the same captured request before applying its REP theorem. -/
theorem plain_catalogue_initial_rep (n : Nat) (t : FunctionTable) (c : Context)
    (r final : Runtime) (body : Stmt) (trace : Interaction.Transcript)
    (p supplied bounty : Nat) (getter requestFn liquidationFn minimumFn : InternalFunction)
    (getterFound : t.lookup? gasGetterKey=some getter) (getterValid : gasGetterCheck getter=true)
    (requestFound : t.lookup? requestKey=some requestFn)
    (requestParamsValid : requestFn.params=requestParams)
    (requestFree : noReturn requestFn.body=true)
    (skeleton : plainSkeletonSite body=true) (site : publicSite false body=true)
    (P : r.lookupLocal? "proposedRepPerEthPrice"=some (.word p))
    (S : r.lookupLocal? "requestedInitialAttoWeth"=some (.word supplied))
    (B : r.lookupLocal? "bountyAttoEth"=some (.word bounty))
    (hp : p<R) (hs : supplied<R) (hb : bounty<R) (hg : 4000000<2^32)
    (valid : prefixSite requestFn.body=true)
    (quoteSite : quoteCopySite requestFn.body=true) (transport : transportSite requestFn.body=true)
    (escrow : Inv48.RequestFields.escrowSite requestFn.body=true)
    (quoteSource : ∀ fn, t.lookup? quoteKey=some fn → noReturn fn.body=true)
    (quoteParams : ∀ fn, t.lookup? quoteKey=some fn → fn.params=requestParams.take 3)
    (quoteReturns : ∀ fn, t.lookup? quoteKey=some fn → fn.returns=[⟨"quote",quoteType,false⟩])
    (quoteShape : ∀ fn, t.lookup? quoteKey=some fn →
      fn.body=.block (quoteParameterNames.map parameterCleanup ++
        [.memoryLocalize quoteType "quote",.block (.block
          (.varDecl .uint256 "_sol_hoist_0" none :: minimumQuoteHoist :: minimumGuardTail) ::
          ((fundingMiddle ++ (repCheckPrefix ++ repCheckTail.take 1)) ++
            (haltMax :: fundingGuards ++ feeTail)))]))
    (product : Inv32Internal.ProductLinked t) (floor : Inv32FloorCall.FloorLinked t)
    (liquidationFound : t.lookup? Inv48.CurrentLiquidation.key=some liquidationFn)
    (checked : Inv48.CurrentLiquidation.bodyCheck liquidationFn=true)
    (minimumFound : t.lookup? "__internal_minimumToken1ReportAttoEthForPrice(uint256)#[SolidCore.Solidity.Ty.uint 256]"=some minimumFn)
    (minimumParams : minimumFn.params=[⟨"proposedRepPerEthPrice",.uint256,false⟩])
    (minimumReturns : minimumFn.returns=[⟨"_ret0",.uint256,false⟩])
    (minimumBody : minimumFn.body=observedMinimumBody)
    (links : MathLinked t) (rejectionLinks : Inv32Rejection.Links t)
    (maxLinked : Inv32Library.LinkAt t minimumMaxKey [.word "a",.word "b"] [.word "_ret0"] Inv48.MinimumMax.body)
    (ceilLinked : Inv32Library.LinkAt t Inv48.CurrentCeilDiv.ceilKey
      [.word "a",.word "b"] [.word "_ret0"] Inv48.CurrentCeilDiv.ceilShape.value)
    (uintLinked : Inv32Library.LinkAt t Inv32Bodies.ToUint.key
      [.flag "b"] [.word "u"] Inv32Bodies.ToUint.body)
    (params : ∀ fn, t.lookup? Inv48.RequestExecution.escrowKey=some fn → fn.params=escrowParams)
    (source : ∀ fn, t.lookup? Inv48.RequestExecution.escrowKey=some fn → escrowNoReturn fn.body=true)
    (prefixValid : ∀ fn, t.lookup? Inv48.RequestExecution.escrowKey=some fn → escrowPrefixSite fn.body=true)
    (creation : ∀ halt fn caller entered saved,
      t.lookup? Inv48.RequestExecution.escrowKey=some fn →
      internalCallEnter? fn [.word {c with checked:=true}.sender,.word supplied,
        .word (Inv03.ceilQuot (supplied*p) (10^18)),.word halt,.word bounty,.word 4000000]
        caller=some (entered,saved) →
      EscrowCreationEnvironment (n+94) t {c with checked:=true} entered)
    (run : ExecutesOK (Stmt.eval (n+111) t c r body) trace (.normal final)) :
    ∃ (caller entered callee returned : Runtime) (saved : LocalEnv)
      (bodyTrace finishTrace : Interaction.Transcript),
      internalCallEnter? requestFn [.word p,.word supplied,.word bounty,.word 4000000]
        caller=some (entered,saved) ∧
      Inv48.PrivatePrefix.Inputs entered p supplied bounty 4000000 ∧
      ExecutesOK (Stmt.eval (n+105) t {c with checked:=true} entered requestFn.body)
        bodyTrace (.normal callee) ∧
      ExecutesOK (internalCallFinish requestFn ["_ret__requestPrice_0"] saved (.normal callee))
        finishTrace (.normal returned) ∧
      RequestInitialRepResult n t {c with checked:=true} p supplied := by
  obtain ⟨suffix,later,refund,shape⟩ := plain_route_source body skeleton site
  have actual := run
  rw [shape] at actual
  have finished := plain_route_numeric_finished getter (n+102) t c r suffix later refund trace final
    p supplied bounty getterFound getterValid hp hs hb P S B actual
  obtain ⟨fn,caller,entered,returned,saved,result,bodyTrace,finishTrace,found,entry,requestRun,finish⟩ := finished
  have same := Option.some.inj (found.symm.trans requestFound)
  subst fn
  obtain ⟨P,S,B,G,_,_⟩ := request_entry requestFn caller entered saved p supplied bounty 4000000
    requestParamsValid entry
  obtain ⟨callee,_,normal,completed⟩ := finish_refines_normal (n+105) t {c with checked:=true}
    entered requestFn ["_ret__requestPrice_0"] saved result bodyTrace finishTrace returned
    (by decide) requestFree requestRun finish
  refine ⟨caller,entered,callee,returned,saved,bodyTrace,finishTrace,entry,⟨P,S,B,G⟩,normal,completed,?_⟩
  exact request_catalogue_initial_rep n t {c with checked:=true} entered callee requestFn.body bodyTrace
    p supplied bounty 4000000 liquidationFn minimumFn hp hs hb hg ⟨P,S,B,G⟩ valid quoteSite transport escrow
    quoteSource quoteParams quoteReturns quoteShape product floor liquidationFound checked minimumFound minimumParams
    minimumReturns minimumBody links rejectionLinks maxLinked ceilLinked uintLinked params source prefixValid creation normal

/-- The original public invocation supplies both numeric entry words and the
successful finish of the same captured request before applying its REP theorem. -/
theorem operations_catalogue_initial_rep (n : Nat) (t : FunctionTable) (c : Context)
    (r final : Runtime) (body : Stmt) (trace : Interaction.Transcript)
    (p supplied bounty : Nat) (budget : Nat) (tail : List Value)
    (getter requestFn liquidationFn minimumFn : InternalFunction)
    (getterFound : t.lookup? gasGetterKey=some getter) (getterValid : gasGetterCheck getter=true)
    (requestFound : t.lookup? requestKey=some requestFn)
    (requestParamsValid : requestFn.params=requestParams)
    (requestFree : noReturn requestFn.body=true)
    (skeleton : operationsSkeletonSite body=true) (site : publicSite true body=true)
    (fit : budget<2^32)
    (publicInputs : Inv48.OperationsPrefix.Inputs r p supplied bounty (.tuple (.word budget::tail)))
    (hp : p<R) (hs : supplied<R) (hb : bounty<R) (hg : (4000000+budget)<2^32)
    (valid : prefixSite requestFn.body=true)
    (quoteSite : quoteCopySite requestFn.body=true) (transport : transportSite requestFn.body=true)
    (escrow : Inv48.RequestFields.escrowSite requestFn.body=true)
    (quoteSource : ∀ fn, t.lookup? quoteKey=some fn → noReturn fn.body=true)
    (quoteParams : ∀ fn, t.lookup? quoteKey=some fn → fn.params=requestParams.take 3)
    (quoteReturns : ∀ fn, t.lookup? quoteKey=some fn → fn.returns=[⟨"quote",quoteType,false⟩])
    (quoteShape : ∀ fn, t.lookup? quoteKey=some fn →
      fn.body=.block (quoteParameterNames.map parameterCleanup ++
        [.memoryLocalize quoteType "quote",.block (.block
          (.varDecl .uint256 "_sol_hoist_0" none :: minimumQuoteHoist :: minimumGuardTail) ::
          ((fundingMiddle ++ (repCheckPrefix ++ repCheckTail.take 1)) ++
            (haltMax :: fundingGuards ++ feeTail)))]))
    (product : Inv32Internal.ProductLinked t) (floor : Inv32FloorCall.FloorLinked t)
    (liquidationFound : t.lookup? Inv48.CurrentLiquidation.key=some liquidationFn)
    (checked : Inv48.CurrentLiquidation.bodyCheck liquidationFn=true)
    (minimumFound : t.lookup? "__internal_minimumToken1ReportAttoEthForPrice(uint256)#[SolidCore.Solidity.Ty.uint 256]"=some minimumFn)
    (minimumParams : minimumFn.params=[⟨"proposedRepPerEthPrice",.uint256,false⟩])
    (minimumReturns : minimumFn.returns=[⟨"_ret0",.uint256,false⟩])
    (minimumBody : minimumFn.body=observedMinimumBody)
    (links : MathLinked t) (rejectionLinks : Inv32Rejection.Links t)
    (maxLinked : Inv32Library.LinkAt t minimumMaxKey [.word "a",.word "b"] [.word "_ret0"] Inv48.MinimumMax.body)
    (ceilLinked : Inv32Library.LinkAt t Inv48.CurrentCeilDiv.ceilKey
      [.word "a",.word "b"] [.word "_ret0"] Inv48.CurrentCeilDiv.ceilShape.value)
    (uintLinked : Inv32Library.LinkAt t Inv32Bodies.ToUint.key
      [.flag "b"] [.word "u"] Inv32Bodies.ToUint.body)
    (params : ∀ fn, t.lookup? Inv48.RequestExecution.escrowKey=some fn → fn.params=escrowParams)
    (source : ∀ fn, t.lookup? Inv48.RequestExecution.escrowKey=some fn → escrowNoReturn fn.body=true)
    (prefixValid : ∀ fn, t.lookup? Inv48.RequestExecution.escrowKey=some fn → escrowPrefixSite fn.body=true)
    (creation : ∀ halt fn caller entered saved,
      t.lookup? Inv48.RequestExecution.escrowKey=some fn →
      internalCallEnter? fn [.word {c with checked:=true}.sender,.word supplied,
        .word (Inv03.ceilQuot (supplied*p) (10^18)),.word halt,.word bounty,.word (4000000+budget)]
        caller=some (entered,saved) →
      EscrowCreationEnvironment (n+94) t {c with checked:=true} entered)
    (run : ExecutesOK (Stmt.eval (n+110) t c r body) trace (.normal final)) :
    ∃ (caller entered callee returned : Runtime) (saved : LocalEnv)
      (bodyTrace finishTrace : Interaction.Transcript),
      internalCallEnter? requestFn [.word p,.word supplied,.word bounty,.word (4000000+budget)]
        caller=some (entered,saved) ∧
      Inv48.PrivatePrefix.Inputs entered p supplied bounty (4000000+budget) ∧
      ExecutesOK (Stmt.eval (n+105) t {c with checked:=true} entered requestFn.body)
        bodyTrace (.normal callee) ∧
      ExecutesOK (internalCallFinish requestFn ["_ret__requestPrice_0"] saved (.normal callee))
        finishTrace (.normal returned) ∧
      RequestInitialRepResult n t {c with checked:=true} p supplied := by
  obtain ⟨suffix,later,outerLater,shape⟩ := operations_route_source body skeleton site
  have actual := run
  rw [shape] at actual
  obtain ⟨finished,_⟩ := operations_route_finished getter (n+102) t c r suffix later outerLater
    trace final p supplied bounty budget tail getterFound getterValid hp hs hb fit publicInputs actual
  obtain ⟨fn,caller,entered,returned,saved,result,bodyTrace,finishTrace,found,entry,requestRun,finish⟩ := finished
  have same := Option.some.inj (found.symm.trans requestFound)
  subst fn
  obtain ⟨P,S,B,G,_,_⟩ := request_entry requestFn caller entered saved p supplied bounty (4000000+budget)
    requestParamsValid entry
  obtain ⟨callee,_,normal,completed⟩ := finish_refines_normal (n+105) t {c with checked:=true}
    entered requestFn ["_ret__requestPrice_0"] saved result bodyTrace finishTrace returned
    (by decide) requestFree requestRun finish
  refine ⟨caller,entered,callee,returned,saved,bodyTrace,finishTrace,entry,⟨P,S,B,G⟩,normal,completed,?_⟩
  exact request_catalogue_initial_rep n t {c with checked:=true} entered callee requestFn.body bodyTrace
    p supplied bounty (4000000+budget) liquidationFn minimumFn hp hs hb hg ⟨P,S,B,G⟩ valid quoteSite transport escrow
    quoteSource quoteParams quoteReturns quoteShape product floor liquidationFound checked minimumFound minimumParams
    minimumReturns minimumBody links rejectionLinks maxLinked ceilLinked uintLinked params source prefixValid creation normal

end Inv48.PublicRejection

open SolidCore.Solidity.Source EvmCompiler.Simulation Inv32Division
namespace Inv48.PublicRejection
open Inv48.MainExecution
/-- A successful scripted fold supplies its entire actual transcript and
compatibility at every query, including resource and precompile answers. -/
theorem scripted_success_witness {α : Type} (rows : ScriptedResponder) (tree : SolI α) (value : α)
    (run : tree.runWith rows=.ok value) :
    ∃ trace, Interaction.Executes tree trace (.ok value) ∧ ScriptedCompatible rows trace := by
  induction tree with
  | done result =>
    cases result with
    | ok output =>
      simp only [SolI.runWith,Except.ok.injEq] at run
      subst output
      exact ⟨[],.done _,by simp [ScriptedCompatible]⟩
    | error err => cases run
  | request query resume ih =>
    have extend (answer : Answer query) (hit : scriptedAnswer? rows query=some answer)
        (next : SolI.runWith rows (resume answer)=.ok value) :
        ∃ trace, Interaction.Executes (.request query resume) trace (.ok value) ∧
          ScriptedCompatible rows trace := by
      obtain ⟨trace,execution,compatible⟩ := ih answer next
      refine ⟨{query:=query,answer:=answer}::trace,.request answer execution,?_⟩
      intro event member
      simp only [List.mem_cons] at member
      rcases member with same|member
      · subst event;exact hit
      · exact compatible event member
    cases query with
    | resource resource =>
      exact extend (Query.defaultAnswer (.resource resource)) rfl run
    | external world req =>
      cases req with
      | call request =>
        simp only [SolI.runWith] at run
        cases hit : rows.answerCall? world request with
        | some answer => exact extend answer (by simp only [scriptedAnswer?,hit]) (by simpa only [hit] using run)
        | none =>
          cases fallback : precompileAnswerCall? world request with
          | some answer =>
            exact extend answer (by simp only [scriptedAnswer?,hit,fallback];rfl)
              (by simpa only [hit,fallback] using run)
          | none => simp only [hit,fallback] at run;cases run
      | create request =>
        simp only [SolI.runWith] at run
        cases hit : rows.answerCreate? world request with
        | some answer => exact extend answer hit (by simpa only [hit] using run)
        | none => simp only [hit] at run;cases run
end Inv48.PublicRejection

#print axioms Inv48.PublicRejection.public_block_arguments_finished
#print axioms Inv48.PublicRejection.plain_request_numeric_finished
#print axioms Inv48.PublicRejection.plain_route_numeric_finished
#print axioms Inv48.PublicRejection.operations_callback_request_finished
#print axioms Inv48.PublicRejection.operations_request_finished
#print axioms Inv48.PublicRejection.operations_route_finished
#print axioms Inv48.PublicRejection.plain_catalogue_initial_rep
#print axioms Inv48.PublicRejection.operations_catalogue_initial_rep
#print axioms Inv48.PublicRejection.scripted_success_witness

open SolidCore.Solidity.Source EvmCompiler.Simulation Inv32Division
namespace Inv48.PublicRejection
open Inv48.MainExecution Inv32Shapes
/-- Construct the full helper transcript from its indexed observations.
Compatibility is an output, including both observations and clone work. -/
theorem collateral_environment_transcript (n : Nat) (t : FunctionTable) (c : Context)
    (r : Runtime) (rows : ScriptedResponder)
    (env : Inv48.CollateralObserved.Environment t c r rows) :
    ∃ final trace,
      Interaction.Executes (Stmt.eval (n+66) t c (Inv48.CurrentGetters.entry r) Inv48.CurrentCollateralMinimum.body)
        trace (.ok (.returned final [.word (env.report.value+Inv03.ceilQuot env.aggregate.value 100)])) ∧
      ScriptedCompatible rows trace ∧ Inv48.QuoteFrontier.Preserves r final := by
  obtain ⟨final,run,frame⟩ := Inv48.CollateralObserved.bodyRun t env.linked env.ceilLinked env.uintLinked
    env.reportFn env.aggregateFn n c r rows env.reportFound env.reportChecked env.aggregateFound
    env.aggregateParams env.aggregateReturns env.aggregateSource env.reportSize env.report
    env.aggregateSize env.aggregate env.sum env.addition
  obtain ⟨trace,execution,compatible⟩ := scripted_success_witness rows _ _ run
  exact ⟨final,trace,execution,compatible,frame⟩
end Inv48.PublicRejection

open SolidCore.Solidity.Source EvmCompiler.Simulation Inv32Division
namespace Inv48.PublicRejection
open Inv48.MainExecution
set_option maxRecDepth 262144
set_option maxHeartbeats 20000000

def concreteObservationContext : Context :=
  {Context.empty with self:=1,accountCodes:=[(1,List.replicate 141 0)]}

def concreteObservationRows : ScriptedResponder := [
  .call {
    kind:=.staticcall,target:=0,calldata:=Inv48.CurrentReportMinimum.wire,
    success:=true,output:=wordToBytesBE 32 7},
  .call {
    kind:=.staticcall,target:=0,calldata:=Inv48.CurrentOracleInputs.wire 0,
    success:=true,output:=wordToBytesBE 32 11},
  .call {
    kind:=.staticcall,target:=0,calldata:=Inv48.CurrentRepMinimum.wire 0,
    success:=true,output:=wordToBytesBE 32 101}]

def concreteObservationResponse (r : Runtime) (data : List Byte) (value : Nat) : CallResponse :=
  {success:=true,returnData:=bytesToByteArray (wordToBytesBE 32 value),
    postWorld:=snapshotWorld concreteObservationContext r.state,
    returnedGas:=(buildCallRequest concreteObservationContext .staticcall 0 data 0 none).requestedGas}

/-- Three distinct ABI responses use one concrete responder. Each answer
adopts its own caller's exact echo world; they are not interchangeable helper
results or a claim that every public transcript is compatible. -/
def concreteReportObservation (r : Runtime) :
    Inv48.CollateralObserved.WordObservation concreteObservationContext r concreteObservationRows
      0 Inv48.CurrentReportMinimum.wire :=
  {value:=7,response:=concreteObservationResponse r Inv48.CurrentReportMinimum.wire 7,
    fit:=by decide,away:=by decide,ok:=rfl,answer:=by
      simp +decide [ScriptedResponder.answerCall?, ScriptedResponder.callRows,
        concreteObservationRows, concreteObservationResponse, buildCallRequest,
        SolidCore.Solidity.Shared.Call.Result.matchesRequest,
        SolidCore.Solidity.Shared.Call.Request.matchesRequest,
        SolidCore.Solidity.Shared.Call.wordEq, SolidCore.Solidity.Shared.Call.bytesEq,
        SolidCore.Solidity.Shared.Call.optionWordEq, concreteObservationContext,
        ExternalInteraction.selfBalanceDebit, debitWorldSelf,
        SolidCore.Solidity.Shared.Account.bytesEq,
        SolidCore.Solidity.Shared.Account.normalizeBytes,
        Inv48.CurrentReportMinimum.wire, Inv48.CurrentOracleInputs.wire,
        Inv48.CurrentRepMinimum.wire, bytesToByteArray, byteArrayToBytes],decoded:=by
      dsimp only [concreteObservationResponse]
      simp [bytesToByteArray,byteArrayToBytes,
        wordToBytesBE,normByte,SolidCore.Solidity.Shared.Account.byte]
      simp only [abiDecodeValuesExcept?,Ty.listAbiHeadWords?,Ty.abiHeadWords?,Ty.isDynamicAbi,
        Ty.staticAbiHeadWords?,abiDecodeOpt,abiDecodeValuesAux?,abiDecodeValueAt?,
        abiDecodeValueAtWithFuel?,Ty.abiDecodeFuel,Bind.bind,Except.bind]
      rfl}

def concreteAggregateObservation (r : Runtime) :
    Inv48.CollateralObserved.WordObservation concreteObservationContext r concreteObservationRows
      0 (Inv48.CurrentOracleInputs.wire 0) :=
  {value:=11,response:=concreteObservationResponse r (Inv48.CurrentOracleInputs.wire 0) 11,
    fit:=by decide,away:=by decide,ok:=rfl,answer:=by
      simp +decide [ScriptedResponder.answerCall?, ScriptedResponder.callRows,
        concreteObservationRows, concreteObservationResponse, buildCallRequest,
        SolidCore.Solidity.Shared.Call.Result.matchesRequest,
        SolidCore.Solidity.Shared.Call.Request.matchesRequest,
        SolidCore.Solidity.Shared.Call.wordEq, SolidCore.Solidity.Shared.Call.bytesEq,
        SolidCore.Solidity.Shared.Call.optionWordEq, concreteObservationContext,
        ExternalInteraction.selfBalanceDebit, debitWorldSelf,
        SolidCore.Solidity.Shared.Account.bytesEq,
        SolidCore.Solidity.Shared.Account.normalizeBytes,
        Inv48.CurrentReportMinimum.wire, Inv48.CurrentOracleInputs.wire,
        Inv48.CurrentRepMinimum.wire, bytesToByteArray, byteArrayToBytes],decoded:=by
      dsimp only [concreteObservationResponse]
      simp [bytesToByteArray,byteArrayToBytes,
        wordToBytesBE,normByte,SolidCore.Solidity.Shared.Account.byte]
      simp only [abiDecodeValuesExcept?,Ty.listAbiHeadWords?,Ty.abiHeadWords?,Ty.isDynamicAbi,
        Ty.staticAbiHeadWords?,abiDecodeOpt,abiDecodeValuesAux?,abiDecodeValueAt?,
        abiDecodeValueAtWithFuel?,Ty.abiDecodeFuel,Bind.bind,Except.bind]
      rfl}

def concreteRepObservation (r : Runtime) :
    Inv48.CollateralObserved.WordObservation concreteObservationContext r concreteObservationRows
      0 (Inv48.CurrentRepMinimum.wire 0) :=
  {value:=101,response:=concreteObservationResponse r (Inv48.CurrentRepMinimum.wire 0) 101,
    fit:=by decide,away:=by decide,ok:=rfl,answer:=by
      simp +decide [ScriptedResponder.answerCall?, ScriptedResponder.callRows,
        concreteObservationRows, concreteObservationResponse, buildCallRequest,
        SolidCore.Solidity.Shared.Call.Result.matchesRequest,
        SolidCore.Solidity.Shared.Call.Request.matchesRequest,
        SolidCore.Solidity.Shared.Call.wordEq, SolidCore.Solidity.Shared.Call.bytesEq,
        SolidCore.Solidity.Shared.Call.optionWordEq, concreteObservationContext,
        ExternalInteraction.selfBalanceDebit, debitWorldSelf,
        SolidCore.Solidity.Shared.Account.bytesEq,
        SolidCore.Solidity.Shared.Account.normalizeBytes,
        Inv48.CurrentReportMinimum.wire, Inv48.CurrentOracleInputs.wire,
        Inv48.CurrentRepMinimum.wire, bytesToByteArray, byteArrayToBytes],decoded:=by
      dsimp only [concreteObservationResponse]
      simp [bytesToByteArray,byteArrayToBytes,
        wordToBytesBE,normByte,SolidCore.Solidity.Shared.Account.byte]
      simp only [abiDecodeValuesExcept?,Ty.listAbiHeadWords?,Ty.abiHeadWords?,Ty.isDynamicAbi,
        Ty.staticAbiHeadWords?,abiDecodeOpt,abiDecodeValuesAux?,abiDecodeValueAt?,
        abiDecodeValueAtWithFuel?,Ty.abiDecodeFuel,Bind.bind,Except.bind]
      rfl}

end Inv48.PublicRejection

open SolidCore.Solidity.Source EvmCompiler.Simulation Inv32Division
namespace Inv48.PublicRejection
open Inv48.MainExecution
set_option maxRecDepth 262144
set_option maxHeartbeats 20000000

def concreteObservationRuntime : Runtime := Runtime.ofState State.empty

theorem concrete_echo_code :
    (adoptWorld (snapshotWorld concreteObservationContext State.empty)
      concreteObservationContext State.empty).envAccountCode concreteObservationContext 1=List.replicate 141 0 := by
  simp +decide [State.envAccountCode,State.envAccount?,adoptWorld,snapshotWorld,snapshotWorldSeed,
    concreteObservationContext,State.empty,snapshotSelfAccount,
    RBTree.RBMap.find?_insert,bytesToByteArray,byteArrayToBytes,
    SolidCore.Solidity.Shared.Account.codeAt]

/-- A concrete collateral helper environment uses distinct report and aggregate
answers at their own callers and constructs both actual clone-size witnesses. -/
def concreteCollateralEnvironment (t : FunctionTable)
    (linked : Inv48.CurrentAggregateBody.Links t)
    (ceilLinked : Inv32Library.LinkAt t Inv48.CurrentCeilDiv.ceilKey
      [.word "a",.word "b"] [.word "_ret0"] Inv48.CurrentCeilDiv.ceilShape.value)
    (uintLinked : Inv32Library.LinkAt t Inv32Bodies.ToUint.key
      [.flag "b"] [.word "u"] Inv32Bodies.ToUint.body)
    (reportFn aggregateFn : InternalFunction)
    (reportFound : t.lookup? Inv48.CurrentReportMinimum.key=some reportFn)
    (reportChecked : Inv48.CurrentReportMinimum.bodyCheck reportFn=true)
    (aggregateFound : t.lookup? Inv48.CurrentAggregateBody.key=some aggregateFn)
    (aggregateParams : aggregateFn.params=[])
    (aggregateReturns : aggregateFn.returns=[⟨"_ret0",.uint256,false⟩])
    (aggregateSource : aggregateFn.body=Inv48.CurrentAggregateBody.body) :
    Inv48.CollateralObserved.Environment t concreteObservationContext concreteObservationRuntime concreteObservationRows :=
  {linked,ceilLinked,uintLinked,reportFn,aggregateFn,reportFound,reportChecked,
    aggregateFound,aggregateParams,aggregateReturns,aggregateSource,
    reportSize:=by decide,
    report:=concreteReportObservation _,
    aggregateSize:=by
      change (Inv48.CurrentClone.bytes concreteObservationContext _).length=141
      simp only [Inv48.CurrentClone.bytes,Inv48.CollateralObserved.aggregateBase,
        Inv48.CollateralObserved.aggregateCaller,Inv48.CollateralObserved.reportFinal,
        Inv48.CollateralObserved.reportBase,Inv48.CollateralObserved.reportCaller,
        Inv48.CurrentCollateralMinimum.captured,Inv48.CurrentCollateralMinimum.start,
        Inv48.CurrentCollateralMinimum.afterCollateral,Inv48.CurrentCollateralMinimum.restored,
        Inv48.CurrentGetters.entry,Inv48.CurrentAggregate.wordReply,concreteReportObservation,
        concreteObservationResponse,concreteObservationRuntime,Inv48.CurrentClone.post,
        Runtime.allocMemory,Runtime.pushScope,Runtime.withFrame,Runtime.declareLocal,
        Runtime.recordExternalInteraction]
      simp +decide [State.envAccountCode,State.envAccount?,adoptWorld,snapshotWorld,snapshotWorldSeed,
        concreteObservationContext,State.empty,snapshotSelfAccount,
        bytesToByteArray,byteArrayToBytes,SolidCore.Solidity.Shared.Account.codeAt],
    aggregate:={
      value:=11,
      response:=concreteObservationResponse (Inv48.CollateralObserved.aggregateBase concreteObservationRuntime
          (Inv48.CollateralObserved.reportFinal concreteObservationContext concreteObservationRuntime
            (concreteReportObservation (Inv48.CollateralObserved.reportBase concreteObservationRuntime)).response) 7) (Inv48.CurrentOracleInputs.wire 0) 11,
      fit:=by decide,away:=by
        have observation := (concreteAggregateObservation (Inv48.CollateralObserved.aggregateBase concreteObservationRuntime
          (Inv48.CollateralObserved.reportFinal concreteObservationContext concreteObservationRuntime
            (concreteReportObservation (Inv48.CollateralObserved.reportBase concreteObservationRuntime)).response) 7)).away
        convert observation using 1;
        simp +decide [Inv48.CollateralObserved.aggregateTarget,
          Inv48.CurrentAggregateBody.poolValue,
          Inv48.CurrentAggregateBody.start,Inv48.CurrentClone.bytes,Inv48.CurrentClone.post,
          Inv48.CollateralObserved.aggregateBase,Inv48.CollateralObserved.aggregateCaller,
          Inv48.CollateralObserved.reportFinal,Inv48.CollateralObserved.reportBase,
          Inv48.CollateralObserved.reportCaller,Inv48.CurrentCollateralMinimum.captured,
          Inv48.CurrentCollateralMinimum.start,Inv48.CurrentCollateralMinimum.afterCollateral,
          Inv48.CurrentCollateralMinimum.restored,Inv48.CurrentGetters.entry,
          Inv48.CurrentAggregate.wordReply,concreteReportObservation,concreteObservationResponse,
          concreteObservationRuntime,Runtime.allocMemory,Runtime.pushScope,Runtime.withFrame,
          Runtime.declareLocal,Runtime.recordExternalInteraction,Runtime.ofState,
          Inv48.CollateralObserved.reportTarget,Inv48.CurrentReportMinimum.start,
          Inv48.CurrentClone.prefixWord,Inv48.CurrentClone.byteAt,
          State.envAccountCode,State.envAccount?,adoptWorld,snapshotWorld,snapshotWorldSeed,
          concreteObservationContext,State.empty,snapshotSelfAccount,
          bytesToByteArray,byteArrayToBytes,SolidCore.Solidity.Shared.Account.codeAt],
      ok:=rfl,answer:=by
        have observation := (concreteAggregateObservation (Inv48.CollateralObserved.aggregateBase concreteObservationRuntime
          (Inv48.CollateralObserved.reportFinal concreteObservationContext concreteObservationRuntime
            (concreteReportObservation (Inv48.CollateralObserved.reportBase concreteObservationRuntime)).response) 7)).answer
        convert observation using 1 <;>
        simp +decide [Inv48.CollateralObserved.aggregateTarget,Inv48.CollateralObserved.aggregateData,
          Inv48.CurrentAggregateBody.poolValue,Inv48.CurrentAggregateBody.universeValue,
          Inv48.CurrentAggregateBody.start,Inv48.CurrentClone.bytes,Inv48.CurrentClone.post,
          Inv48.CollateralObserved.aggregateBase,Inv48.CollateralObserved.aggregateCaller,
          Inv48.CollateralObserved.reportFinal,Inv48.CollateralObserved.reportBase,
          Inv48.CollateralObserved.reportCaller,Inv48.CurrentCollateralMinimum.captured,
          Inv48.CurrentCollateralMinimum.start,Inv48.CurrentCollateralMinimum.afterCollateral,
          Inv48.CurrentCollateralMinimum.restored,Inv48.CurrentGetters.entry,
          Inv48.CurrentAggregate.wordReply,concreteReportObservation,concreteObservationResponse,
          concreteObservationRuntime,Runtime.allocMemory,Runtime.pushScope,Runtime.withFrame,
          Runtime.declareLocal,Runtime.recordExternalInteraction,Runtime.ofState,
          Inv48.CollateralObserved.reportTarget,Inv48.CurrentReportMinimum.start,
          Inv48.CurrentClone.prefixWord,Inv48.CurrentClone.byteAt,
          State.envAccountCode,State.envAccount?,adoptWorld,snapshotWorld,snapshotWorldSeed,
          concreteObservationContext,State.empty,snapshotSelfAccount,
          bytesToByteArray,byteArrayToBytes,SolidCore.Solidity.Shared.Account.codeAt]
        all_goals rfl,
      decoded:=(concreteAggregateObservation (Inv48.CollateralObserved.aggregateBase concreteObservationRuntime
          (Inv48.CollateralObserved.reportFinal concreteObservationContext concreteObservationRuntime
            (concreteReportObservation (Inv48.CollateralObserved.reportBase concreteObservationRuntime)).response) 7)).decoded},
    sum:=8,addition:=by rfl}
end Inv48.PublicRejection

namespace Inv48.PublicRejection
open SolidCore.Solidity.Source EvmCompiler.Simulation Inv32Division
open Inv48.MainExecution
theorem concrete_collateral_transcript (n : Nat) (t : FunctionTable)
    (linked : Inv48.CurrentAggregateBody.Links t)
    (ceilLinked : Inv32Library.LinkAt t Inv48.CurrentCeilDiv.ceilKey
      [.word "a",.word "b"] [.word "_ret0"] Inv48.CurrentCeilDiv.ceilShape.value)
    (uintLinked : Inv32Library.LinkAt t Inv32Bodies.ToUint.key
      [.flag "b"] [.word "u"] Inv32Bodies.ToUint.body)
    (reportFn aggregateFn : InternalFunction)
    (reportFound : t.lookup? Inv48.CurrentReportMinimum.key=some reportFn)
    (reportChecked : Inv48.CurrentReportMinimum.bodyCheck reportFn=true)
    (aggregateFound : t.lookup? Inv48.CurrentAggregateBody.key=some aggregateFn)
    (aggregateParams : aggregateFn.params=[])
    (aggregateReturns : aggregateFn.returns=[⟨"_ret0",.uint256,false⟩])
    (aggregateSource : aggregateFn.body=Inv48.CurrentAggregateBody.body) :
    ∃ final trace,
      Interaction.Executes (Stmt.eval (n+66) t concreteObservationContext
        (Inv48.CurrentGetters.entry concreteObservationRuntime) Inv48.CurrentCollateralMinimum.body)
        trace (.ok (.returned final [.word 8])) ∧
      ScriptedCompatible concreteObservationRows trace ∧
      Inv48.QuoteFrontier.Preserves concreteObservationRuntime final := by
  simpa only [concreteCollateralEnvironment,concreteReportObservation,Inv03.ceilQuot] using
    collateral_environment_transcript n t concreteObservationContext concreteObservationRuntime
    concreteObservationRows (concreteCollateralEnvironment t linked ceilLinked uintLinked reportFn
      aggregateFn reportFound reportChecked aggregateFound aggregateParams aggregateReturns aggregateSource)
end Inv48.PublicRejection

#print axioms Inv48.PublicRejection.collateral_environment_transcript
#print axioms Inv48.PublicRejection.concreteReportObservation
#print axioms Inv48.PublicRejection.concreteAggregateObservation
#print axioms Inv48.PublicRejection.concreteRepObservation
#print axioms Inv48.PublicRejection.concrete_echo_code
#print axioms Inv48.PublicRejection.concreteCollateralEnvironment
#print axioms Inv48.PublicRejection.concrete_collateral_transcript

namespace Inv48.PublicRejection
open SolidCore.Solidity.Source EvmCompiler.Simulation Inv48.MainExecution
set_option maxRecDepth 262144
set_option maxHeartbeats 20000000

/-- Construct the entire collateral scalar wrapper at the supplied minimum
caller. Compatibility covers the wrapper and both distinct oracle calls. -/
theorem collateral_scalar_transcript (n : Nat) (t : FunctionTable) (c : Context)
    (r : Runtime) (rows : ScriptedResponder) (fn : InternalFunction)
    (found : t.lookup? Inv48.CurrentCollateralMinimum.key=some fn)
    (checked : Inv48.CurrentCollateralMinimum.bodyCheck fn=true)
    (env : Inv48.CollateralObserved.Environment t {c with checked:=true}
      {Inv48.MinimumDerived.collateralCaller r with locals:=[]} rows) :
    ∃ middle first,
      Interaction.Executes (Stmt.eval (n+69) t c (r.declareLocal "_sol_hoist_0" (.word 0))
        (Inv48.MinimumScalars.scalarHoist Inv48.MinimumScalars.collateralRet "_sol_hoist_0"
          Inv48.CurrentCollateralMinimum.key)) first (.ok (.normal middle)) ∧
      ScriptedCompatible rows first := by
  obtain ⟨ps,rs,body⟩ := Inv48.CurrentCollateralMinimum.body_sound fn checked
  obtain ⟨callee,run,_⟩ := Inv48.CollateralObserved.bodyRun t env.linked env.ceilLinked env.uintLinked
    env.reportFn env.aggregateFn n {c with checked:=true}
    {Inv48.MinimumDerived.collateralCaller r with locals:=[]} rows env.reportFound env.reportChecked
    env.aggregateFound env.aggregateParams env.aggregateReturns env.aggregateSource env.reportSize env.report
    env.aggregateSize env.aggregate env.sum env.addition
  have actual : (Stmt.eval (n+66) t {c with checked:=true}
      (Inv48.CurrentCollateralMinimum.entered (Inv48.MinimumDerived.collateralCaller r)) fn.body).runWith rows=
      .ok (.returned callee [.word (env.report.value+Inv03.ceilQuot env.aggregate.value 100)]) := by
    rw [body]
    exact run
  have wrapper := Inv48.ScalarTransport.hoistRun t fn _ _ _ (n+66) c r callee rows
    (env.report.value+Inv03.ceilQuot env.aggregate.value 100) (by decide) found ps rs actual
  obtain ⟨trace,execution,compatible⟩ := scripted_success_witness rows _ _ wrapper
  exact ⟨_,trace,execution,compatible⟩

/-- Empty-trace REP input records only links, clone size and the indexed
external observation. Its full scalar transcript and compatibility are outputs. -/
theorem rep_scalar_transcript (n : Nat) (t : FunctionTable) (c : Context)
    (middle : Runtime) (fn : InternalFunction)
    (found : t.lookup? Inv48.CurrentRepMinimum.key=some fn)
    (checked : Inv48.CurrentRepMinimum.bodyCheck fn=true)
    (seed : Inv48.MinimumScalars.RepEnvironment t c (Inv48.MinimumDerived.repCaller middle) []) :
    ∃ after second,
      Interaction.Executes (Stmt.eval (n+69) t c (middle.declareLocal "_sol_hoist_1" (.word 0))
        (Inv48.MinimumScalars.scalarHoist Inv48.MinimumScalars.repRet "_sol_hoist_1"
          Inv48.CurrentRepMinimum.key)) second (.ok (.normal after)) ∧
      ScriptedCompatible seed.rows second := by
  obtain ⟨ps,rs,body⟩ := Inv48.CurrentRepMinimum.body_sound fn checked
  let callee := (Inv48.CurrentRepMinimum.finished {c with checked:=true}
    {Inv48.MinimumDerived.repCaller middle with locals:=[]} seed.value seed.response).popScope.popScope.popScope
  have actual : (Stmt.eval (n+66) t {c with checked:=true}
      (Inv48.CurrentCollateralMinimum.entered (Inv48.MinimumDerived.repCaller middle)) fn.body).runWith seed.rows=
      .ok (.returned callee [.word (Inv03.ceilQuot seed.value 100)]) := by
    rw [body]
    exact Inv48.CurrentRepMinimum.bodyRun t seed.linked seed.ceilLinked seed.uintLinked (n+6)
      {c with checked:=true} {Inv48.MinimumDerived.repCaller middle with locals:=[]}
      seed.size seed.value seed.rows seed.response seed.fit seed.away seed.ok seed.answer seed.decoded
  have wrapper := Inv48.ScalarTransport.hoistRun t fn _ _ _ (n+66) c middle callee seed.rows
    (Inv03.ceilQuot seed.value 100) (by decide) found ps rs actual
  obtain ⟨trace,execution,compatible⟩ := scripted_success_witness seed.rows _ _ wrapper
  exact ⟨_,trace,execution,compatible⟩

/-- At any actual minimum-helper caller, construct both complete scalar
executions and their indexed environment. REP inputs are requested only after
collateral has produced its actual middle runtime, so responses cannot be
silently borrowed from a different snapshot. No public success is assumed. -/
theorem minimum_environment_transcripts (n : Nat) (t : FunctionTable) (c : Context)
    (r : Runtime) (rows : ScriptedResponder) (collateralFn repFn : InternalFunction)
    (collateralFound : t.lookup? Inv48.CurrentCollateralMinimum.key=some collateralFn)
    (collateralChecked : Inv48.CurrentCollateralMinimum.bodyCheck collateralFn=true)
    (repFound : t.lookup? Inv48.CurrentRepMinimum.key=some repFn)
    (repChecked : Inv48.CurrentRepMinimum.bodyCheck repFn=true)
    (collateral : Inv48.CollateralObserved.Environment t {c with checked:=true}
      {Inv48.MinimumDerived.collateralCaller r with locals:=[]} rows)
    (repInputs : ∀ middle first,
      Interaction.Executes (Stmt.eval (n+69) t c (r.declareLocal "_sol_hoist_0" (.word 0))
        (Inv48.MinimumScalars.scalarHoist Inv48.MinimumScalars.collateralRet "_sol_hoist_0"
          Inv48.CurrentCollateralMinimum.key)) first (.ok (.normal middle)) →
      ScriptedCompatible rows first →
      Nonempty (Inv48.MinimumScalars.RepEnvironment t c (Inv48.MinimumDerived.repCaller middle) [])) :
    ∃ middle after first second,
      ∃ env : Inv48.MinimumDerived.Environment t c r middle rows first second,
      Interaction.Executes (Stmt.eval (n+69) t c (r.declareLocal "_sol_hoist_0" (.word 0))
        (Inv48.MinimumScalars.scalarHoist Inv48.MinimumScalars.collateralRet "_sol_hoist_0"
          Inv48.CurrentCollateralMinimum.key)) first (.ok (.normal middle)) ∧
      Interaction.Executes (Stmt.eval (n+69) t c (middle.declareLocal "_sol_hoist_1" (.word 0))
        (Inv48.MinimumScalars.scalarHoist Inv48.MinimumScalars.repRet "_sol_hoist_1"
          Inv48.CurrentRepMinimum.key)) second (.ok (.normal after)) ∧
      env.collateral=collateral := by
  obtain ⟨middle,first,firstRun,firstCompatible⟩ := collateral_scalar_transcript n t c r rows
    collateralFn collateralFound collateralChecked collateral
  obtain ⟨seed⟩ := repInputs middle first firstRun firstCompatible
  obtain ⟨after,second,secondRun,secondCompatible⟩ := rep_scalar_transcript n t c middle repFn
    repFound repChecked seed
  exact ⟨middle,after,first,second,
    {collateralFn,collateralFound,collateralChecked,collateral,collateralCompatible:=firstCompatible,
      repFn,repFound,repChecked,rep:={seed with compatible:=secondCompatible}},firstRun,secondRun,rfl⟩
end Inv48.PublicRejection

#print axioms Inv48.PublicRejection.collateral_scalar_transcript
#print axioms Inv48.PublicRejection.rep_scalar_transcript
#print axioms Inv48.PublicRejection.minimum_environment_transcripts

namespace Inv48.PublicRejection
open SolidCore.Solidity.Source EvmCompiler.Simulation Inv32Division Inv48.MainExecution
/-- Genuine indexed collateral and REP observations construct both complete
scalar runs at the actual public caller, then compose overflow with public
rollback. No successful helper execution or preassembled environment is an
input. Reachability of these observation criteria remains a separate claim. -/
theorem minimum_selector_observed_overflow_reverts (contract : Contract) (fn : FunctionDef)
    (selected : contract.findFunctionBySelector? 0xfa2b13dc=some fn)
    (entryValid : minimumEntryCheck fn=true) (n : Nat) (state : State) (p u : Nat)
    (library : InternalFunction)
    (product : Inv32Internal.ProductLinked contract.table) (floor : Inv32FloorCall.FloorLinked contract.table)
    (found : contract.table.lookup? Inv48.CurrentLiquidation.key=some library)
    (checked : Inv48.CurrentLiquidation.bodyCheck library=true)
    (priceFit : p<R) (positive : 0<p) (valid : u<10000000)
    (nonzero : 0<Inv48.CurrentLiquidation.quotient p u)
    (immutable : (publicEntry contract.context state [("proposedRepPerEthPrice",.word p),("_ret0",.word 0)]).loadImmutableField contract.context "targetPriceErrorForDispute"=.ok (.word u))
    (rows : ScriptedResponder) (collateralFn repFn : InternalFunction)
    (collateralFound : contract.table.lookup? Inv48.CurrentCollateralMinimum.key=some collateralFn)
    (collateralChecked : Inv48.CurrentCollateralMinimum.bodyCheck collateralFn=true)
    (repFound : contract.table.lookup? Inv48.CurrentRepMinimum.key=some repFn)
    (repChecked : Inv48.CurrentRepMinimum.bodyCheck repFn=true)
    (collateral : Inv48.CollateralObserved.Environment contract.table {contract.context with checked:=true}
      {Inv48.MinimumDerived.collateralCaller (minimumPublicHelperEntry contract.context state p) with locals:=[]} rows)
    (repInputs : ∀ middle first,
      Interaction.Executes (Stmt.eval (n+69) contract.table contract.context
        ((minimumPublicHelperEntry contract.context state p).declareLocal "_sol_hoist_0" (.word 0))
        (Inv48.MinimumScalars.scalarHoist Inv48.MinimumScalars.collateralRet "_sol_hoist_0"
          Inv48.CurrentCollateralMinimum.key)) first (.ok (.normal middle)) →
      ScriptedCompatible rows first →
      ∃ seed : Inv48.MinimumScalars.RepEnvironment contract.table contract.context
        (Inv48.MinimumDerived.repCaller middle) [],
        R≤Inv03.ceilQuot (Inv03.ceilQuot seed.value 100*10^18) p)
    (links : MathLinked contract.table) (rejectionLinks : Inv32Rejection.Links contract.table)
    (accepts : fn.acceptsValue contract.context.value=true) :
    ∃ (first second : Interaction.Transcript) (repRows : ScriptedResponder)
      (call : SolI CallResult) (err : RevertData),
      ScriptedCompatible rows first ∧ ScriptedCompatible repRows second ∧
      contract.call (n+71) (.selector 0xfa2b13dc) state [.word p]=some call ∧
      Interaction.Executes call (first++second) (.ok (CallResult.reverted state err.untagFixedBytes)) := by
  obtain ⟨middle,first,firstRun,firstCompatible⟩ := collateral_scalar_transcript n contract.table
    contract.context (minimumPublicHelperEntry contract.context state p) rows collateralFn
    collateralFound collateralChecked collateral
  obtain ⟨seed,over⟩ := repInputs middle first firstRun firstCompatible
  obtain ⟨after,second,secondRun,secondCompatible⟩ := rep_scalar_transcript n contract.table
    contract.context middle repFn repFound repChecked seed
  let env : Inv48.MinimumDerived.Environment contract.table contract.context
      (minimumPublicHelperEntry contract.context state p) middle rows first second :=
    {collateralFn,collateralFound,collateralChecked,collateral,collateralCompatible:=firstCompatible,
      repFn,repFound,repChecked,rep:={seed with compatible:=secondCompatible}}
  obtain ⟨call,err,entry,rollback⟩ := minimum_selector_overflow_reverts contract fn selected entryValid
    n state p u library product floor found checked priceFit positive valid nonzero immutable
    middle after rows first second env links rejectionLinks accepts firstRun secondRun over
  exact ⟨first,second,seed.rows,call,err,firstCompatible,secondCompatible,entry,rollback⟩
end Inv48.PublicRejection
#print axioms Inv48.PublicRejection.minimum_selector_observed_overflow_reverts

namespace Inv48.PublicRejection
open SolidCore.Solidity.Source EvmCompiler.Simulation Inv32Division
open Inv48.MainExecution Inv48.OperationsPrefix Inv48.PrivateFrame Inv48.NormalCapture
open Inv48.PrivatePrefix Inv48.RequestNumeric Inv48.RequestTransport

/-- The actual getter wrappers preserve the scalar named CREATE return slot. -/
theorem escrow_getters_escrow (n : Nat) (t : FunctionTable) (c : Context)
    (r final : Runtime) (amount : Nat) (trace : Interaction.Transcript)
    (read : r.lookupLocal? "escrow"=some (.word amount))
    (run : Ordered (n+3) t c r.pushScope escrowGetterRows trace final) :
    final.lookupLocal? "escrow"=some (.word amount) := by
  obtain ⟨a,bt,aft,_,decl,rest⟩ := ordered_head _ _ _ _ _ _ _ _ run
  have aeq := defaultNormal (n+2) t c r.pushScope a .address hoist bt decl
  have ashape : a.locals=[(hoist,.word 0)]::r.locals := by
    rw [aeq]; simp [Runtime.declareLocal,Runtime.pushScope,LocalEnv.declare,Ty.defaultValue]
  obtain ⟨b,bt,aft,_,call,rest⟩ := ordered_head _ _ _ _ _ _ _ _ rest
  obtain ⟨bv,bs⟩ := scalarBlock n t c a b .address "_ret_reputationToken_0"
    "__internal_reputationToken()#[]" [] [] r.locals (by rw [Ty.defaultValue]) (by decide) ashape bt call
  obtain ⟨d,bt,aft,_,decl,rest⟩ := ordered_head _ _ _ _ _ _ _ _ rest
  obtain ⟨dv,_,deq⟩ := declarationNormal (n+2) t c b d .address "rep"
    (.var hoist) (varFrozen c b _) bt decl
  obtain ⟨e,bt,aft,_,decl,rest⟩ := ordered_head _ _ _ _ _ _ _ _ rest
  have eeq := defaultNormal (n+2) t c d e .address hoist bt decl
  have eshape : e.locals=[(hoist,.word 0),("rep",dv),(hoist,bv)]::r.locals := by
    rw [eeq,deq]; simp only [Runtime.declareLocal,LocalEnv.declare,bs,Ty.defaultValue]
  obtain ⟨f,bt,aft,_,call,rest⟩ := ordered_head _ _ _ _ _ _ _ _ rest
  obtain ⟨fv,fs⟩ := scalarBlock n t c e f .address "_ret_collateralToken_0"
    "__internal_collateralToken()#[]" [] [("rep",dv),(hoist,bv)] r.locals (by rw [Ty.defaultValue])
    (by decide) eshape bt call
  obtain ⟨g,bt,aft,_,decl,last⟩ := ordered_head _ _ _ _ _ _ _ _ rest
  obtain ⟨gv,_,geq⟩ := declarationNormal (n+2) t c f g .address "collateral"
    (.var hoist) (varFrozen c f _) bt decl
  cases last
  simpa [geq,Runtime.declareLocal,LocalEnv.declare,Runtime.lookupLocal?,fs,
    LocalEnv.lookup?,Frame.lookup?,hoist,↓reduceIte] using read

/-- Constructor encoding at each actual post-getter runtime follows from its
source bindings and their ABI domains. This is shared by the plain and operations
endpoints. Reachability of these bindings is an explicit input, and no claim
about the world returned by CREATE follows from this encoding proof. -/
theorem escrow_creation_environment_from_bindings (n : Nat) (t : FunctionTable)
    (c : Context) (entered : Runtime) (old : Nat)
    (slot : entered.lookupLocal? "escrow"=some (.word old))
    (bindings : ∀ before first,
      Ordered (n+4) t c entered.pushScope.pushScope escrowGetterRows first before →
      ∃ sponsor oracle collateral rep gas,
        before.lookupLocal? "sponsor"=some (.word sponsor) ∧
        before.loadImmutableField c "openOracle"=.ok (.word oracle) ∧
        before.lookupLocal? "collateral"=some (.word collateral) ∧
        before.lookupLocal? "rep"=some (.word rep) ∧
        before.lookupLocal? "callbackGasLimit"=some (.word gas) ∧
        sponsor<2^160 ∧ oracle<2^160 ∧ collateral<2^160 ∧ rep<2^160 ∧ gas<R) :
    EscrowCreationEnvironment n t c entered := by
  intro before first getters
  obtain ⟨sponsor,oracle,collateral,rep,gas,S,O,C,P,G,SF,OF,CF,PF,GF⟩ :=
    bindings before first getters
  have destination := escrow_getters_escrow (n+1) t c entered.pushScope before old first
    (by simpa only [lookup_push_scope] using slot) getters
  obtain ⟨encoded,clean⟩ := escrow_constructor_encoding sponsor oracle collateral rep gas SF OF CF PF GF
  exact ⟨old,escrowConstructorBytes sponsor oracle collateral rep gas,destination,
    escrow_creation_arguments 6 c before sponsor oracle collateral rep gas _ S O C P G encoded,clean⟩

/-- A successful production CREATE assignment yields a scalar escrow destination
in the actual resulting runtime. This does not identify that destination with
installed code or with a correctly executed constructor. -/
theorem escrow_create_scalar_destination (n : Nat) (t : FunctionTable) (c : Context)
    (r final : Runtime) (old : Nat) (args : List Byte) (trace : Interaction.Transcript)
    (slot : r.lookupLocal? "escrow"=some (.word old))
    (encoded : Expr.evalFuel 14 c r escrowConstructorArgs=pure (.bytes args,r))
    (clean : args.map normByte=args)
    (run : ExecutesOK (Stmt.eval (n+1) t c r escrowCreate) trace (.normal final)) :
    ∃ word, final.lookupLocal? "escrow"=some (.word word) := by
  have notMem : (LValue.var "escrow").wantsMemoryRefRhs r=false := by
    simp [LValue.wantsMemoryRefRhs,Runtime.lookupMemoryRef?,slot]
  rw [Stmt.eval] at run
  dsimp only [escrowCreate] at run
  rw [notMem] at run
  obtain ⟨out,first,later,split,expression,tail⟩ := normal_bind _ _ _ _ run
  cases out with
  | error err => cases tail
  | ok pair =>
    obtain ⟨value,evaluated⟩ := pair
    have raw := caught_success _ _ _ expression
    obtain ⟨word,valueEq,locals⟩ := escrow_create_expr_locals 13 c r evaluated
      escrowConstructorArgs args value first encoded clean raw
    subst value
    have eslot : evaluated.lookupLocal? "escrow"=some (.word old) := by
      simpa only [Runtime.lookupLocal?,locals] using slot
    dsimp only at tail
    rw [Inv32Writes.resolve c evaluated "escrow" old eslot] at tail
    simp only [repCP,repPB] at tail
    simp only [ResolvedLValue.write,ResolvedLValue.asStoragePath?,ite_self] at tail
    split at tail
    next updated write =>
      have eq := (pureResult _ _ _ tail).2
      cases eq
      cases assigned : evaluated.assignLocal? "escrow" (.word word) with
      | none => simp only [assigned] at write; contradiction
      | some changed =>
        simp only [assigned,Except.ok.injEq] at write
        cases write
        exact ⟨word,assign_word_lookup _ _ _ _ _ eslot assigned⟩
    next bad => cases tail

/-- Overflow is arithmetically possible even with a uint256 REP reply, positive
price, valid uncertainty and nonzero rounded liquidation price. This numeric
witness alone does not assert reachability of a compatible public oracle world. -/
theorem overflow_numeric_domain_nonempty :
    ∃ p u rep : Nat, p<R ∧ 0<p ∧ u<10000000 ∧
      0<Inv48.CurrentLiquidation.quotient p u ∧ rep<R ∧
      R≤Inv03.ceilQuot (Inv03.ceilQuot rep 100*10^18) p := by
  refine ⟨1,0,R-1,?_,?_,?_,?_,?_,?_⟩ <;> decide
end Inv48.PublicRejection

#print axioms Inv48.PublicRejection.escrow_creation_environment_from_bindings
#print axioms Inv48.PublicRejection.escrow_create_scalar_destination
#print axioms Inv48.PublicRejection.overflow_numeric_domain_nonempty

#print axioms Inv48.PublicRejection.escrow_getters_escrow

namespace Inv48.PublicRejection
open SolidCore.Solidity.Source EvmCompiler.Simulation Inv32Division Inv48.MainExecution
/-- The REP overflow reply is matched at the supplied caller's own snapshot.
The report and aggregate ABI replies remain distinct. This is an external-world
observation, not a proof of an initialized public call reaching that caller. -/
def overflowObservationRows : ScriptedResponder := [
  .call {
    kind:=.staticcall,target:=0,calldata:=Inv48.CurrentReportMinimum.wire,
    success:=true,output:=wordToBytesBE 32 7},
  .call {
    kind:=.staticcall,target:=0,calldata:=Inv48.CurrentOracleInputs.wire 0,
    success:=true,output:=wordToBytesBE 32 11},
  .call {
    kind:=.staticcall,target:=0,calldata:=Inv48.CurrentRepMinimum.wire 0,
    success:=true,output:=wordToBytesBE 32 (R-1)}]

def overflowRepObservation (r : Runtime) :
    Inv48.CollateralObserved.WordObservation concreteObservationContext r overflowObservationRows
      0 (Inv48.CurrentRepMinimum.wire 0) :=
  {value:=(R-1),response:=concreteObservationResponse r (Inv48.CurrentRepMinimum.wire 0) (R-1),
    fit:=by decide,away:=by decide,ok:=rfl,answer:=by
      simp +decide [ScriptedResponder.answerCall?, ScriptedResponder.callRows,
        overflowObservationRows, concreteObservationResponse, buildCallRequest,
        SolidCore.Solidity.Shared.Call.Result.matchesRequest,
        SolidCore.Solidity.Shared.Call.Request.matchesRequest,
        SolidCore.Solidity.Shared.Call.wordEq, SolidCore.Solidity.Shared.Call.bytesEq,
        SolidCore.Solidity.Shared.Call.optionWordEq, concreteObservationContext,
        ExternalInteraction.selfBalanceDebit, debitWorldSelf,
        SolidCore.Solidity.Shared.Account.bytesEq,
        SolidCore.Solidity.Shared.Account.normalizeBytes,
        Inv48.CurrentReportMinimum.wire, Inv48.CurrentOracleInputs.wire,
        Inv48.CurrentRepMinimum.wire, bytesToByteArray, byteArrayToBytes],decoded:=by
      dsimp only [concreteObservationResponse]
      simp [bytesToByteArray,byteArrayToBytes,
        wordToBytesBE,normByte,SolidCore.Solidity.Shared.Account.byte]
      simp only [abiDecodeValuesExcept?,Ty.listAbiHeadWords?,Ty.abiHeadWords?,Ty.isDynamicAbi,
        Ty.staticAbiHeadWords?,abiDecodeOpt,abiDecodeValuesAux?,abiDecodeValueAt?,
        abiDecodeValueAtWithFuel?,Ty.abiDecodeFuel,Bind.bind,Except.bind]
      rfl}

end Inv48.PublicRejection
#print axioms Inv48.PublicRejection.overflowRepObservation

namespace Inv48.PublicRejection
open SolidCore.Solidity.Source EvmCompiler.Simulation Inv48.MainExecution
set_option maxRecDepth 262144
set_option maxHeartbeats 20000000

/-- Fail-closed execution retaining every actual query and its caller-specific
answer. Resource queries use the same canonical answers as `SolI.runWith`. -/
def scriptedTrace {α : Type} (rows : ScriptedResponder) : SolI α → Option (α × Interaction.Transcript)
  | .done (.ok value) => some (value,[])
  | .done (.error _) => none
  | .request query resume =>
    match scriptedAnswer? rows query with
    | none => none
    | some answer =>
      match scriptedTrace rows (resume answer) with
      | none => none
      | some (value,trace) => some (value,{query,answer}::trace)

/-- A retained successful trace proves execution and authenticates each answer
at that query's own world; no oracle implementation is inferred. -/
theorem scriptedTrace_sound {α : Type} (rows : ScriptedResponder) (tree : SolI α)
    (value : α) (trace : Interaction.Transcript)
    (run : scriptedTrace rows tree=some (value,trace)) :
    Interaction.Executes tree trace (.ok value) ∧ ScriptedCompatible rows trace := by
  induction tree generalizing value trace with
  | done result =>
    cases result with
    | error err => cases run
    | ok out =>
      simp only [scriptedTrace,Option.some.injEq,Prod.mk.injEq] at run
      obtain ⟨rfl,rfl⟩ := run
      exact ⟨.done _,by simp [ScriptedCompatible]⟩
  | request query resume ih =>
    simp only [scriptedTrace] at run
    cases hit : scriptedAnswer? rows query with
    | none => simp [hit] at run
    | some answer =>
      cases next : scriptedTrace rows (resume answer) with
      | none => simp [hit,next] at run
      | some pair =>
        obtain ⟨out,tail⟩ := pair
        simp only [hit,next,Option.some.injEq,Prod.mk.injEq] at run
        obtain ⟨rfl,rfl⟩ := run
        obtain ⟨execution,compatible⟩ := ih answer out tail next
        refine ⟨.request answer execution,?_⟩
        intro event member
        rcases List.mem_cons.mp member with same|member
        · subst event;exact hit
        · exact compatible event member

/-- A supplied initialized clone world, not a constructor-reachability claim.
The bound oracle is address two and the decoded universe and uncertainty are zero. -/
def publicCloneCode : List Byte :=
  [0x36,0x3d,0x3d,0x37,0x3d,0x3d,0x3d,0x36,0x3d,0x73] ++
  wordToBytesBE 20 256 ++
  [0x5a,0xf4,0x3d,0x82,0x80,0x3e,0x90,0x3d,0x91,0x60,0x2b,0x57,0xfd,0x5b,0xf3] ++
  wordToBytesBE 32 2 ++ wordToBytesBE 32 0 ++ wordToBytesBE 32 0

def publicCloneState (c : Context) : State :=
  let seed := {State.empty with
    immutables:=State.empty.immutables.insert "targetPriceErrorForDispute" (.word 0)}
  adoptWorld (snapshotWorld {c with accountCodes:=[(c.self,publicCloneCode)]} seed) c seed

/-- The supplied world's self account really contains the clone image. -/
theorem publicCloneState_code (contract : Contract) :
    (publicCloneState contract.context).envAccountCode contract.context 0=publicCloneCode := by
  simp +decide [publicCloneState,Contract.context,State.envAccountCode,State.envAccount?,
    adoptWorld,snapshotWorld,snapshotWorldSeed,State.empty,snapshotSelfAccount,
    RBTree.RBMap.find?_insert,bytesToByteArray,byteArrayToBytes,
    SolidCore.Solidity.Shared.Account.codeAt]

/-- The first public helper starts with the production clone-size criterion. -/
theorem publicClone_initial_helper_size (contract : Contract) (price : Nat) :
    (Inv48.CurrentClone.bytes contract.context
      {Inv48.MinimumDerived.collateralCaller
        (minimumPublicHelperEntry contract.context (publicCloneState contract.context) price) with locals:=[]}).length=141 := by
  change ((publicCloneState contract.context).envAccountCode contract.context 0).length=141
  rw [publicCloneState_code]
  decide

/-- The production getter decodes the external oracle rather than self. -/
theorem publicClone_initial_helper_target (contract : Contract) (price : Nat) :
    Inv48.CollateralObserved.reportTarget contract.context
      {Inv48.MinimumDerived.collateralCaller
        (minimumPublicHelperEntry contract.context (publicCloneState contract.context) price) with locals:=[]}=2 := by
  change Inv48.CurrentClone.prefixWord
    ((publicCloneState contract.context).envAccountCode contract.context 0) 45 32 % 2^160=2
  rw [publicCloneState_code]
  decide

/-- Three distinct ABI replies; echo worlds are constructed by the responder at
its actual caller. The REP parameter allows the same world to test overflow. -/
def publicCloneRows (rep : Nat) : ScriptedResponder := [
  .call {
    kind := .staticcall, target := 2, calldata := Inv48.CurrentReportMinimum.wire,
    success:=true,output:=wordToBytesBE 32 7},
  .call {
    kind := .staticcall, target := 2, calldata := Inv48.CurrentOracleInputs.wire 0,
    success:=true,output:=wordToBytesBE 32 11},
  .call {
    kind := .staticcall, target := 2, calldata := Inv48.CurrentRepMinimum.wire 0,
    success:=true,output:=wordToBytesBE 32 rep}]

/-- Public selector dispatch, including its epilogue, with output and transcript
retained together. A missing call or unmatched answer fails closed. -/
def publicMinimumTrace (contract : Contract) (rep price : Nat) :
    Option (CallResult × Interaction.Transcript) := do
  let call ← contract.call 200 (.selector 0xfa2b13dc) (publicCloneState contract.context) [.word price]
  scriptedTrace (publicCloneRows rep) call

/-- Every successful retained public result has its exact selector entry,
execution and caller-indexed compatible transcript. Success is an explicit
computed-result premise; this theorem does not universalize the examples. -/
theorem publicMinimumTrace_sound (contract : Contract) (rep price : Nat)
    (result : CallResult) (trace : Interaction.Transcript)
    (run : publicMinimumTrace contract rep price=some (result,trace)) :
    ∃ call, contract.call 200 (.selector 0xfa2b13dc) (publicCloneState contract.context)
        [.word price]=some call ∧
      Interaction.Executes call trace (.ok result) ∧ ScriptedCompatible (publicCloneRows rep) trace := by
  unfold publicMinimumTrace at run
  cases entry : contract.call 200 (.selector 0xfa2b13dc) (publicCloneState contract.context) [.word price] with
  | none => simp [entry] at run
  | some call =>
    simp only [entry] at run
    exact ⟨call,rfl,scriptedTrace_sound _ _ _ _ run⟩

/-- The trace-retaining evaluator agrees with the existing fail-closed fold. -/
theorem scriptedTrace_runWith {α : Type} (rows : ScriptedResponder) (tree : SolI α)
    (value : α) (trace : Interaction.Transcript)
    (run : scriptedTrace rows tree=some (value,trace)) : tree.runWith rows=.ok value := by
  obtain ⟨execution,compatible⟩ := scriptedTrace_sound rows tree value trace run
  exact scripted_observed_run rows tree trace (.ok value) execution compatible

/-- Retained body evaluation feeds the existing general catalogue theorem.
Both helper criteria remain indexed to the checkpoints recovered from this
very execution, rather than to a separately chosen numerical example. -/
theorem minimumTrace_catalogue (t : FunctionTable)
    (product : Inv32Internal.ProductLinked t) (floor : Inv32FloorCall.FloorLinked t)
    (fn : InternalFunction) (n : Nat) (c : Context) (runtime final : Runtime) (p : Nat)
    (found : t.lookup? Inv48.CurrentLiquidation.key=some fn)
    (checked : Inv48.CurrentLiquidation.bodyCheck fn=true)
    (fit : p<Inv32Division.R)
    (read : runtime.lookupLocal? "proposedRepPerEthPrice"=some (.word p))
    (rows : ScriptedResponder) (trace : Interaction.Transcript) (raw : List Value)
    (links : MathLinked t) (rejectionLinks : Inv32Rejection.Links t)
    (maxLinked : Inv32Library.LinkAt t minimumMaxKey [.word "a",.word "b"] [.word "_ret0"] Inv48.MinimumMax.body)
    (run : scriptedTrace rows (Stmt.eval (n+93) t c runtime observedMinimumBody)=
      some (.returned final raw,trace)) :
    ∃ (r middle : Runtime) (first second : Interaction.Transcript),
      0<p ∧ r.lookupLocal? "proposedRepPerEthPrice"=some (.word p) ∧
      ∃ u, u<10000000 ∧ 0<Inv48.CurrentLiquidation.quotient p u ∧
      ∀ (observations : ScriptedResponder)
        (env : Inv48.MinimumDerived.Environment t c r middle observations first second),
        raw=[.word (max (Inv48.MinimumDerived.collateralValue env)
          (Inv03.ceilQuot (Inv48.MinimumDerived.repValue env*10^18) p))] ∧
        Inv48.QuoteFrontier.Preserves runtime final ∧
        Inv03.ceilQuot (Inv48.MinimumDerived.repValue env*10^18) p<Inv32Division.R ∧
        (∀ a, Inv48.minimum (Inv48.MinimumDerived.collateralValue env)
          (Inv48.MinimumDerived.repValue env) p≤a ↔
          Inv48.MinimumDerived.collateralValue env≤a ∧
          Inv48.MinimumDerived.repValue env*10^18≤a*p) ∧
        (∀ q, p≤q → Inv48.minimum (Inv48.MinimumDerived.collateralValue env)
          (Inv48.MinimumDerived.repValue env) q≤
          Inv48.minimum (Inv48.MinimumDerived.collateralValue env) (Inv48.MinimumDerived.repValue env) p) := by
  exact Inv48.Catalogue.minimum_execution t product floor fn n c runtime final p found checked fit read
    trace raw links rejectionLinks maxLinked (scriptedTrace_sound rows _ _ trace run).1

/-- Compact export of the external call portion; the full transcript remains
in `publicMinimumTrace`, including all world snapshots and resource answers. -/
def publicTraceCalls (trace : Interaction.Transcript) : List (Nat × List Byte × List Byte) :=
  trace.filterMap fun event => match event with
    | ⟨.external _ (.call request),answer⟩ =>
      some (addressToWord request.codeAddress,byteArrayToBytes request.calldata,byteArrayToBytes answer.returnData)
    | _ => none

def publicExpectedCalls (rep : Nat) : List (Nat × List Byte × List Byte) := [
  (2,Inv48.CurrentReportMinimum.wire,wordToBytesBE 32 7),
  (2,Inv48.CurrentOracleInputs.wire 0,wordToBytesBE 32 11),
  (2,Inv48.CurrentRepMinimum.wire 0,wordToBytesBE 32 rep)]

/- Executable examples authenticate concrete outputs and complete call order.
These checks are replay evidence, not kernel proofs of universal reachability. -/
#eval do
  match SolidCore.Solidity.TypeCheck.CheckedInput.contract
      SolidCore.Solidity.Target77_2.importedSourceUnit "SharedPoolPriceFeed" with
  | .error _ => IO.println "FAIL public concrete translation"
  | .ok model =>
    match publicMinimumTrace model.core 101 (10^18) with
    | some (.returned _ [.word 8],trace) =>
      if trace.length==3 && publicTraceCalls trace==publicExpectedCalls 101 then
        IO.println "CURRENT_PUBLIC_CONCRETE_SUCCESS_PASS"
        IO.println ("public success transcript: " ++ reprStr (publicTraceCalls trace))
      else IO.println "FAIL public concrete success result or transcript"
    | _ => IO.println "FAIL public concrete success execution"
    match publicMinimumTrace model.core (2^256-1) 1 with
    | some (.reverted _ (.panic 17),trace) =>
      if trace.length==3 &&
          publicTraceCalls trace==publicExpectedCalls (2^256-1) then
        IO.println "CURRENT_PUBLIC_CONCRETE_OVERFLOW_PASS"
        IO.println ("public overflow transcript: " ++ reprStr (publicTraceCalls trace))
      else IO.println "FAIL public concrete overflow reason or transcript"
    | _ => IO.println "FAIL public concrete overflow execution"

end Inv48.PublicRejection
#print axioms Inv48.PublicRejection.scriptedTrace_sound
#print axioms Inv48.PublicRejection.publicMinimumTrace_sound

#print axioms Inv48.PublicRejection.scriptedTrace_runWith
#print axioms Inv48.PublicRejection.minimumTrace_catalogue

#print axioms Inv48.PublicRejection.publicCloneState_code
#print axioms Inv48.PublicRejection.publicClone_initial_helper_size
#print axioms Inv48.PublicRejection.publicClone_initial_helper_target

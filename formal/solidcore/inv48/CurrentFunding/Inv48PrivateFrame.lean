import Inv48OperationsRoute
open SolidCore.Solidity.Source EvmCompiler.Simulation
namespace Inv48.PrivateFrame
open Inv48.MainExecution Inv48.OperationsPrefix
set_option maxRecDepth 262144
set_option maxHeartbeats 12000000

def hoist := "_sol_hoist_0"

theorem varFrozen (c : Context) (r : Runtime) (name : String) :
    Frozen r (Expr.eval c r (.var name)) := by
  unfold Expr.eval
  rw [Expr.evalFuel]
  cases storage : r.lookupStorageBase? name with
  | some base =>
    simp only
    cases loaded : r.loadStorageBasePath c base [] with
    | ok value => exact ⟨.ok value,rfl⟩
    | error err => exact ⟨.error (.revert err),rfl⟩
  | none =>
    simp only
    cases binding : r.lookupLocal? name with
    | none => exact ⟨.error (.revert .typeMismatch),rfl⟩
    | some value =>
      simp only
      cases loaded : r.derefMemoryValue value with
      | ok value => exact ⟨.ok value,rfl⟩
      | error err => exact ⟨.error (.revert err),rfl⟩

theorem refVarFrozen (c : Context) (r : Runtime) (name : String) :
    Frozen r (Expr.evalRefArg c r (.var name)) := by
  simp only [Expr.evalRefArg]
  cases storage : r.lookupStorageBase? name with
  | some base => simp only; exact ⟨.ok base.toRefValue,rfl⟩
  | none =>
    simp only
    cases memory : r.lookupMemoryRef? name with
    | some id => simp only; exact ⟨.ok (.memoryRef id),rfl⟩
    | none => simpa only [memory] using varFrozen c r name

theorem refVarsFrozen (fuel : Nat) (c : Context) (r : Runtime) (names : List String) :
    Frozen r (Expr.evalRefArgListFuel fuel c r (names.map Expr.var)) := by
  induction fuel generalizing names with
  | zero => exact ⟨.error (.revert .typeMismatch),rfl⟩
  | succ fuel ih =>
    cases names with
    | nil => exact ⟨.ok [],rfl⟩
    | cons name names =>
      rw [List.map_cons,Expr.evalRefArgListFuel]
      obtain ⟨first,hfirst⟩ := refVarFrozen c r name
      rw [hfirst]
      cases first with
      | error err => exact ⟨.error err,rfl⟩
      | ok value =>
        obtain ⟨rest,hrest⟩ := ih names
        change (Frozen r (Expr.evalRefArgListFuel fuel c r (names.map Expr.var) >>= _))
        rw [hrest]
        cases rest with
        | error err => exact ⟨.error err,rfl⟩
        | ok values => exact ⟨.ok (value::values),rfl⟩

theorem immutableFrozen (c : Context) (r : Runtime) (name : String) :
    Frozen r (Expr.eval c r (.immutable name)) := by
  unfold Expr.eval
  rw [Expr.evalFuel]
  cases loaded : r.loadImmutableField c name with
  | ok value => exact ⟨.ok value,rfl⟩
  | error err => exact ⟨.error (.revert err),rfl⟩

theorem cleanupVarFrozen (c : Context) (r : Runtime) (name : String) (bits : Nat) :
    Frozen r (Expr.eval c r (.castOp .uintCleanup bits (.var name))) := by
  unfold Expr.eval
  rw [Expr.evalFuel]
  change Frozen r (Expr.eval c r (.var name) >>= _)
  obtain ⟨first,hfirst⟩ := varFrozen c r name
  rw [hfirst]
  cases first with
  | error err => exact ⟨.error err,rfl⟩
  | ok value =>
    change Frozen r (do
      let casted ← uintCleanup? c.checked bits value
      pure (casted,r))
    cases cleaned : uintCleanup? c.checked bits value with
    | ok out => exact ⟨.ok out,rfl⟩
    | error err => exact ⟨.error (.revert err),rfl⟩

theorem declarationNormal (n : Nat) (t : FunctionTable) (c : Context)
    (r final : Runtime) (ty : Ty) (name : String) (expr : Expr)
    (frozen : Frozen r (Expr.eval c r expr)) (trace : Interaction.Transcript)
    (run : ExecutesOK
      (Stmt.eval (n+1) t c r (.varDecl ty name (some expr))) trace (.normal final)) :
    ∃ value, trace = [] ∧ final = r.declareLocal name value := by
  rw [Stmt.eval] at run
  obtain ⟨result,tree⟩ := frozen
  dsimp only at run
  rw [tree] at run
  cases result with
  | error err => cases err <;> cases run
  | ok value =>
    change ExecutesOK
      (match ty.coerceValue? value with
       | some coerced => (pure (Result.normal (r.declareLocal name coerced)) : SolI Result)
       | none => pure (Result.reverted r .typeMismatch)) trace (Result.normal final) at run
    split at run
    next coerced h =>
      have eq := pureResult _ _ _ run
      cases eq.2
      exact ⟨coerced,eq.1,rfl⟩
    next h => have eq := pureResult _ _ _ run; cases eq.2

private theorem pb {α β : Type} (a : α) (k : α → SolI β) : pure a >>= k = k a := rfl
private theorem cp {α : Type} (a : α) : (pure a : SolI α).caught = pure (.ok a) := rfl

theorem assignVar (n : Nat) (t : FunctionTable) (c : Context) (r final : Runtime)
    (name source : String) (old : Nat)
    (bound : r.lookupLocal? name = some (.word old)) (trace : Interaction.Transcript)
    (run : ExecutesOK (Stmt.eval (n+1) t c r (.assign (.var name) (.var source)))
      trace (.normal final)) :
    ∃ value, r.assignLocal? name value = some final := by
  have notMem : (LValue.var name).wantsMemoryRefRhs r = false := by
    simp [LValue.wantsMemoryRefRhs,Runtime.lookupMemoryRef?,bound]
  obtain ⟨value,eq⟩ := varFrozen c r source
  change Expr.eval c r (.var source) = _ at eq
  rw [Stmt.eval] at run
  dsimp only at run
  rw [notMem] at run
  simp only [Runtime.lookupMemoryRef?,bound,Bool.false_eq_true,ite_false] at run
  cases value with
  | error err => rw [eq] at run; cases err <;> cases run
  | ok value =>
    change Expr.eval c r (.var source) = pure (value,r) at eq
    rw [eq] at run
    simp only [cp,pb] at run
    rw [Inv32Writes.resolve c r name old bound] at run
    simp only [cp,pb,ResolvedLValue.write,ResolvedLValue.asStoragePath?,ite_self] at run
    split at run
    next updated write =>
      have h := pureResult _ _ _ run
      cases h.2
      cases assigned : r.assignLocal? name value with
      | none => simp only [assigned] at write; contradiction
      | some next =>
        simp only [assigned,Except.ok.injEq] at write
        cases write
        exact ⟨value,assigned⟩
    next bad => have h := pureResult _ _ _ run; cases h.2

/-- A scalar destination in the second scope changes only its own binding. -/
theorem assignSecond (r final : Runtime) (name : String) (old : Nat)
    (head : Frame) (tail : Frame) (rest : LocalEnv)
    (miss : head.lookup? name = none)
    (shape : r.locals = head::((name,.word old)::tail)::rest)
    (value : Value) (write : r.assignLocal? name value = some final) :
    ∃ updated, final.locals = head::((name,updated)::tail)::rest := by
  simp only [Runtime.assignLocal?,Runtime.lookupLocal?,shape,LocalEnv.lookup?,miss,
    Frame.lookup?,ite_true] at write
  split at write
  next coerced eq =>
    have absent : head.assign? name coerced = none := by
      clear shape write
      induction head with
      | nil => rfl
      | cons pair xs ih =>
        rcases pair with ⟨key,v⟩
        simp only [Frame.lookup?] at miss
        split at miss
        · contradiction
        next ne => simp only [Frame.assign?,ne,ite_false,ih miss]
    simp only [LocalEnv.assign?,absent,Frame.assign?,ite_true] at write
    cases write
    exact ⟨_,rfl⟩
  next bad => contradiction

theorem assignHead (r final : Runtime) (name : String) (f : Frame) (tail : LocalEnv)
    (shape : r.locals = ((name,.word 0)::f)::tail) (values : List Value)
    (trace : Interaction.Transcript)
    (run : ExecutesOK (internalCallAssign r [name] values) trace (.normal final)) :
    ∃ v, final.locals = ((name,v)::f)::tail := by
  unfold internalCallAssign at run
  simp only [List.isEmpty_cons, Bool.false_eq_true, ↓reduceIte] at run
  split at run
  · rename_i updated assigned
    have h := pureResult _ _ _ run
    cases h.2
    cases values with
    | nil => simp [Runtime.assignNamedValuesRef?] at assigned
    | cons v vs =>
      simp only [Runtime.assignNamedValuesRef?] at assigned
      cases v <;> simp only [Runtime.assignLocalRefAware?,Runtime.assignStorageRefValue?,
        Runtime.assignLocal?,Runtime.lookupLocal?,shape,LocalEnv.lookup?,Frame.lookup?,
        ↓reduceIte] at assigned
      all_goals try { contradiction }
      all_goals
        split at assigned
        · rename_i mid localAssigned
          split at localAssigned
          · simp only [LocalEnv.assign?,Frame.assign?,↓reduceIte] at localAssigned
            cases localAssigned
            cases vs <;> simp only [Runtime.assignNamedValuesRef?] at assigned
            all_goals cases assigned
            exact ⟨_,rfl⟩
          · contradiction
        · simp at assigned
  · have h := pureResult _ _ _ run; cases h.2

theorem enteredSaved (fn : InternalFunction) (values : List Value) (r entered : Runtime) (saved : LocalEnv)
    (entry : internalCallEnter? fn values r=some (entered,saved)) : saved=r.locals := by
  unfold internalCallEnter? at entry
  split at entry
  · contradiction
  · cases entry; rfl

/-- Callee state, allocations and replies are unrestricted. Its actual epilogue
restores saved caller locals before assigning the scalar return destination. -/
theorem capturedScalar (n : Nat) (t : FunctionTable) (c : Context)
    (r final : Runtime) (key name : String) (names : List String)
    (f : Frame) (tail : LocalEnv)
    (shape : r.locals=((name,.word 0)::f)::tail)
    (trace : Interaction.Transcript)
    (run : ExecutesOK (Stmt.eval (n+2) t c r
      (.captureReturn [name] (.internalCall [name] key (names.map Expr.var)))) trace (.normal final)) :
    ∃ value, final.locals=((name,value)::f)::tail := by
  have actual := captured_call_normal n t c r [name] key (names.map Expr.var) trace final run
  obtain ⟨fn,arguments,evaluated,entered,saved,result,a,b,d,found,entry,split,reads,body,finish⟩ :=
    internal_call_outcomes n t c r [name] key (names.map Expr.var) trace final actual
  obtain ⟨result,eq⟩ := refVarsFrozen (Expr.listEvalFuel (names.map Expr.var)) c r names
  change Expr.evalRefArgList c r (names.map Expr.var)=_ at eq
  cases result with
  | error err => rw [eq] at reads; cases err <;> cases reads
  | ok values =>
    obtain ⟨_,same,_⟩ := Inv48.RequestArguments.argument_readback c r evaluated
      (names.map Expr.var) arguments values a eq reads
    subst evaluated
    obtain ⟨callee,values,returned,empty,assigned⟩ := finish_normal_writeback _ _ _ _ _ _ rfl finish
    have savedEq := enteredSaved fn arguments r entered saved entry
    have assignRun : ExecutesOK (internalCallAssign {callee with locals:=r.locals} [name] values)
        [] (.normal final) := by
      simp only [internalCallAssign,List.isEmpty_cons,Bool.false_eq_true,ite_false,
        ← savedEq,assigned]
      exact .done _
    exact assignHead {callee with locals:=r.locals} final name f tail shape values [] assignRun

theorem castVarFrozen (c : Context) (r : Runtime) (name : String) :
    Frozen r (Expr.eval c r (.castOp .uintCast 248 (.var name))) := by
  unfold Expr.eval
  rw [Expr.evalFuel]
  change Frozen r (Expr.eval c r (.var name) >>= _)
  apply frozenBind r _ _ (varFrozen c r name)
  intro value
  exact frozenLift r (uintCast? 248 value) _ (fun v => ⟨.ok v,rfl⟩)

theorem foldedFrozen (c : Context) (r : Runtime) (e : Expr)
    (frozen : Frozen r (Expr.eval c r e)) :
    ∃ result : Except RevertData Value,
      e.evalWithRuntimeByContext c r = result.map (fun v => (v,r)) := by
  obtain ⟨result,eq⟩ := frozen
  unfold Expr.evalWithRuntimeByContext
  rw [eq]
  cases result with
  | ok v => exact ⟨.ok v,rfl⟩
  | error err => cases err <;> exact ⟨.error _,rfl⟩
theorem defaultNormal (n : Nat) (t : FunctionTable) (c : Context)
    (r final : Runtime) (ty : Ty) (name : String) (trace : Interaction.Transcript)
    (run : ExecutesOK (Stmt.eval (n+1) t c r (.varDecl ty name none)) trace (.normal final)) :
    final = r.declareLocal name ty.defaultValue := by
  rw [Stmt.eval] at run
  exact Result.normal.inj (pureResult _ _ _ run).2

theorem singleList (fuel : Nat) (t : FunctionTable) (c : Context) (r : Runtime) (stmt : Stmt) :
    Stmt.evalList fuel t c r [stmt] = Stmt.eval fuel t c r stmt := by
  rw [Stmt.evalList]
  change Interaction.bind _ _ = _
  have continuation : (fun result : Result => match result with
      | .normal mid => Stmt.evalList fuel t c mid []
      | out => pure out) = (fun out => pure out) := by
    funext out; cases out <;> simp only [Stmt.evalList]
  exact (congrArg (fun k : Result → SolI Result => Interaction.bind (Stmt.eval fuel t c r stmt) k) continuation).trans
    (Interaction.bind_pure _)

/-- The wrapper has one fresh return slot, one actual call, and a copy to
an existing hoist. Its scope exit restores the complete enclosing tail. -/
theorem scalarBlock (n : Nat) (t : FunctionTable) (c : Context) (r final : Runtime)
    (ty : Ty) (ret key : String) (names : List String) (tail : Frame) (rest : LocalEnv)
    (zero : ty.defaultValue=.word 0) (different : ret≠hoist)
    (shape : r.locals=((hoist,.word 0)::tail)::rest) (trace : Interaction.Transcript)
    (run : ExecutesOK (Stmt.eval (n+3) t c r (.block [
      .varDecl ty ret none,
      .captureReturn [ret] (.internalCall [ret] key (names.map Expr.var)),
      .assign (.var hoist) (.var ret)])) trace (.normal final)) :
    ∃ value, final.locals=((hoist,value)::tail)::rest := by
  obtain ⟨inner,body,pop⟩ := blockNormal (n+2) t c r final _ trace run
  obtain ⟨declared,bt,aft,_,decl,body⟩ := sequenceNormal (n+2) t c r.pushScope inner _ _ _ body
  have deq := defaultNormal (n+1) t c r.pushScope declared ty ret bt decl
  rw [zero] at deq
  subst declared
  obtain ⟨captured,bt,aft,_,call,assign⟩ := sequenceNormal (n+2) t c _ inner _ _ aft body
  have start : (r.pushScope.declareLocal ret (.word 0)).locals=
      [(ret,.word 0)]::((hoist,.word 0)::tail)::rest := by
    simp [Runtime.pushScope,Runtime.declareLocal,LocalEnv.declare,shape]
  obtain ⟨value,ceq⟩ := capturedScalar n t c _ captured key ret names [] _ start bt call
  rw [singleList] at assign
  obtain ⟨v,write⟩ := assignVar (n+1) t c captured inner hoist ret 0
    (by simp [Runtime.lookupLocal?,ceq,LocalEnv.lookup?,Frame.lookup?,different]) aft assign
  obtain ⟨out,ieq⟩ := assignSecond captured inner hoist 0 [(ret,value)] tail rest
    (by simp [Frame.lookup?,different]) ceq v write
  refine ⟨out,?_⟩
  rw [pop]
  simp only [Runtime.popScope,ieq,List.drop_succ_cons,List.drop_zero]

end Inv48.PrivateFrame

#print axioms Inv48.PrivateFrame.varFrozen
#print axioms Inv48.PrivateFrame.refVarFrozen
#print axioms Inv48.PrivateFrame.refVarsFrozen
#print axioms Inv48.PrivateFrame.immutableFrozen
#print axioms Inv48.PrivateFrame.cleanupVarFrozen
#print axioms Inv48.PrivateFrame.declarationNormal
#print axioms Inv48.PrivateFrame.assignVar
#print axioms Inv48.PrivateFrame.assignSecond
#print axioms Inv48.PrivateFrame.assignHead
#print axioms Inv48.PrivateFrame.enteredSaved
#print axioms Inv48.PrivateFrame.capturedScalar
#print axioms Inv48.PrivateFrame.castVarFrozen
#print axioms Inv48.PrivateFrame.foldedFrozen
#print axioms Inv48.PrivateFrame.defaultNormal

#print axioms Inv48.PrivateFrame.singleList
#print axioms Inv48.PrivateFrame.scalarBlock

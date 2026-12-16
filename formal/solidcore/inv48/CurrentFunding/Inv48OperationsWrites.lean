import Inv48OperationsSyntax
open SolidCore.Solidity.Source EvmCompiler.Simulation
namespace Inv48.OperationsPrefix
open Inv48.MainExecution
set_option maxRecDepth 262144
set_option maxHeartbeats 12000000

private theorem pb {α β : Type} (a : α) (k : α → SolI β) : pure a >>= k = k a := rfl
private theorem ipb {α β : Type} (a : α) (k : α → SolI β) : Interaction.bind (pure a) k = k a := rfl
private theorem liftOk {α : Type} (a : α) : (liftM (Except.ok a : Except RevertData α) : SolI α) = pure a := rfl
def Inputs (r : Runtime) (p a b : Nat) (batch : Value) : Prop :=
  r.lookupLocal? "proposedRepPerEthPrice" = some (.word p) ∧
  r.lookupLocal? "requestedInitialAttoWeth" = some (.word a) ∧
  r.lookupLocal? "bountyAttoEth" = some (.word b) ∧
  r.lookupLocal? "batch" = some batch

theorem frameLookup (f g : Frame) (name other : String) (v : Value)
    (different : other ≠ name) (write : f.assign? name v = some g) :
    g.lookup? other = f.lookup? other := by
  induction f generalizing g with
  | nil => simp [Frame.assign?] at write
  | cons pair tail ih =>
    rcases pair with ⟨key,old⟩
    simp only [Frame.assign?] at write
    split at write
    next eq =>
      cases write
      simp [Frame.lookup?,eq,Ne.symm different]
    next ne =>
      cases assigned : Frame.assign? tail name v with
      | none => simp [assigned] at write
      | some updated =>
        simp only [assigned,Option.some.injEq] at write
        cases write
        simp only [Frame.lookup?]
        split
        · rfl
        · exact ih updated assigned

theorem frameMissing (f : Frame) (name : String) (v : Value)
    (missing : f.assign? name v = none) : f.lookup? name = none := by
  induction f with
  | nil => rfl
  | cons pair tail ih =>
    rcases pair with ⟨key,old⟩
    simp only [Frame.assign?] at missing
    split at missing
    · contradiction
    next ne =>
      cases assigned : Frame.assign? tail name v with
      | some updated => simp [assigned] at missing
      | none => simp [Frame.lookup?,ne,ih assigned]

theorem envLookup (f g : LocalEnv) (name other : String) (v : Value)
    (different : other ≠ name) (write : f.assign? name v = some g) :
    g.lookup? other = f.lookup? other := by
  induction f generalizing g with
  | nil => simp [LocalEnv.assign?] at write
  | cons head tail ih =>
    simp only [LocalEnv.assign?] at write
    cases first : head.assign? name v with
    | some updated =>
      simp only [first,Option.some.injEq] at write
      cases write
      simp only [LocalEnv.lookup?,frameLookup head updated name other v different first]
    | none =>
      simp only [first] at write
      cases second : LocalEnv.assign? tail name v with
      | none => simp [second] at write
      | some updated =>
        simp only [second,Option.some.injEq] at write
        cases write
        simp only [LocalEnv.lookup?]
        cases head.lookup? other <;> simp [ih updated second]

theorem scalarWrite (r final : Runtime) (name other : String) (old : Nat)
    (value : Value) (bound : r.lookupLocal? name = some (.word old))
    (different : other ≠ name) (write : r.assignLocal? name value = some final) :
    final.lookupLocal? other = r.lookupLocal? other := by
  simp only [Runtime.assignLocal?,bound] at write
  cases coerced : (Value.word old).coerceLike? value with
  | none => simp [coerced] at write
  | some v =>
    simp only [coerced] at write
    cases assigned : r.locals.assign? name v with
    | none => simp [assigned] at write
    | some locals =>
      simp only [assigned,Option.some.injEq] at write
      cases write
      exact envLookup r.locals locals name other v different assigned

theorem writeInputs (r final : Runtime) (p a b old : Nat) (batch value : Value)
    (name : String) (allowed : name = "index" ∨ name = "requiredGas")
    (bound : r.lookupLocal? name = some (.word old))
    (write : r.assignLocal? name value = some final) (inputs : Inputs r p a b batch) :
    Inputs final p a b batch := by
  have keep (other : String) (different : other ≠ name) :=
    scalarWrite r final name other old value bound different write
  rcases allowed with rfl | rfl <;>
    simpa only [Inputs,keep "proposedRepPerEthPrice" (by decide),
      keep "requestedInitialAttoWeth" (by decide),keep "bountyAttoEth" (by decide),
      keep "batch" (by decide)] using inputs

/-- Empty lexical scopes preserve all four original bindings, including an
arbitrary batch reference. No materialization or batch decoding is assumed. -/
theorem pushInputs (r : Runtime) (p a b : Nat) (batch : Value) :
    Inputs r.pushScope p a b batch ↔ Inputs r p a b batch := by
  rfl

theorem scalarPushWrite (r final : Runtime) (name : String) (old : Nat) (value : Value)
    (bound : r.lookupLocal? name = some (.word old))
    (write : r.pushScope.assignLocal? name value = some final) :
    ∃ outer, r.assignLocal? name value = some outer ∧ final = outer.pushScope := by
  have pushed : r.pushScope.lookupLocal? name = some (.word old) := bound
  simp only [Runtime.assignLocal?,pushed] at write
  cases coerce : (Value.word old).coerceLike? value with
  | none => simp [coerce] at write
  | some v =>
    simp only [coerce,Runtime.pushScope,LocalEnv.assign?,Frame.assign?] at write
    cases assigned : LocalEnv.assign? r.locals name v with
    | none => simp [assigned] at write
    | some locals =>
      simp only [assigned,Option.some.injEq] at write
      cases write
      refine ⟨{r with locals := locals},?_,rfl⟩
      simp only [Runtime.assignLocal?,bound,coerce,assigned]

theorem cleanupWord (checked : Bool) (v out : Value)
    (h : ValueCleanup.apply checked (.uint 256) v = .ok out) :
    ∃ w, out = .word w := by
  simp only [ValueCleanup.apply,uintCleanup?] at h
  cases forced : v.forceAbiLazy with
  | error e => simp [forced,Bind.bind,Except.bind] at h
  | ok value =>
    simp only [forced,Bind.bind,Except.bind] at h
    simp only [show (0 < 256 && 256 <= 256) = true by decide, ite_true] at h
    cases storage : value.asStorageWord? with
    | none => simp [storage] at h
    | some w =>
      simp only [storage] at h
      split at h
      · contradiction
      · simp only [uintCast?] at h
        cases forced2 : value.forceAbiLazy with
        | error e => simp [forced2,Bind.bind,Except.bind] at h
        | ok value2 =>
          simp only [forced2,Bind.bind,Except.bind] at h
          cases storage2 : value2.asStorageWord? with
          | none => simp [storage2] at h
          | some w2 => simp [storage2] at h; exact ⟨_,h.symm⟩

theorem frameAssigned (f g : Frame) (name : String) (v : Value)
    (h : f.assign? name v = some g) : g.lookup? name = some v := by
  induction f generalizing g with
  | nil => simp [Frame.assign?] at h
  | cons pair tail ih =>
    rcases pair with ⟨key,old⟩
    simp only [Frame.assign?] at h
    split at h
    next eq => cases h; simp [Frame.lookup?,eq]
    next ne =>
      cases a : Frame.assign? tail name v with
      | none => simp [a] at h
      | some updated =>
        simp only [a,Option.some.injEq] at h
        cases h
        simp [Frame.lookup?,ne,ih updated a]

theorem envAssigned (f g : LocalEnv) (name : String) (v : Value)
    (h : f.assign? name v = some g) : g.lookup? name = some v := by
  induction f generalizing g with
  | nil => simp [LocalEnv.assign?] at h
  | cons head tail ih =>
    simp only [LocalEnv.assign?] at h
    cases a : head.assign? name v with
    | some updated =>
      simp only [a,Option.some.injEq] at h
      cases h
      simp [LocalEnv.lookup?,frameAssigned head updated name v a]
    | none =>
      cases b : LocalEnv.assign? tail name v with
      | none => simp [a,b] at h
      | some updated =>
        simp only [a,b,Option.some.injEq] at h
        cases h
        simp [LocalEnv.lookup?,frameMissing head name v a,ih updated b]

theorem wordAssigned (r final : Runtime) (name : String) (old w : Nat)
    (bound : r.lookupLocal? name = some (.word old))
    (write : r.assignLocal? name (.word w) = some final) :
    final.lookupLocal? name = some (.word w) := by
  simp only [Runtime.assignLocal?,bound,Value.coerceLike?] at write
  cases a : r.locals.assign? name (.word w) with
  | none => simp [a] at write
  | some locals =>
    simp only [a,Option.some.injEq] at write
    cases write
    exact envAssigned r.locals locals name (.word w) a
theorem gasWrite (c : Context) (r final : Runtime) (old : Nat) (rhs out : Value)
    (bound : r.lookupLocal? "requiredGas" = some (.word old))
    (success : gasUpdate c r rhs = .ok (out,final)) :
    ∃ w, r.assignLocal? "requiredGas" (.word w) = some final := by
  simp only [gasUpdate,ResolvedLValue.read,ResolvedLValue.readRaw,bound] at success
  change (do
    let next ← BinaryOp.apply c.checked .add (.word old) rhs
    let value ← ValueCleanup.apply c.checked (.uint 256) next
    let final ← ResolvedLValue.write c r (.local "requiredGas") value
    pure (value,final)) = .ok (out,final) at success
  cases add : BinaryOp.apply c.checked .add (.word old) rhs with
  | error err => simp [add,Bind.bind,Except.bind] at success
  | ok next =>
    simp only [add,Bind.bind,Except.bind] at success
    cases clean : ValueCleanup.apply c.checked (.uint 256) next with
    | error err => simp [clean] at success
    | ok value =>
      obtain ⟨w,rfl⟩ := cleanupWord c.checked next value clean
      simp only [clean,ResolvedLValue.write] at success
      cases assigned : r.assignLocal? "requiredGas" (.word w) with
      | none => simp [assigned] at success
      | some updated =>
        simp only [assigned] at success
        change Except.ok (.word w,updated) = Except.ok (out,final) at success
        cases success
        exact ⟨w,assigned⟩

theorem assignmentWrite (n : Nat) (c : Context) (r final : Runtime)
    (old : Nat) (trace : Interaction.Transcript)
    (bound : r.lookupLocal? "requiredGas" = some (.word old))
    (run : Interaction.Executes (Stmt.eval n t c r
      (.exprStmt (.assignment (some .add) (some (.uint 256)) (.var "requiredGas") bodyRhs)))
      trace (.ok (.normal final))) : ∃ w, r.assignLocal? "requiredGas" (.word w) = some final := by
  cases n with
  | zero => rw [Stmt.eval] at run; cases run
  | succ n =>
    have base : r.lookupStorageBase? "requiredGas" = none := by
      simp [Runtime.lookupStorageBase?,bound]
    have resolve : Expr.resolveLValue c r (.var "requiredGas") = pure (.local "requiredGas",r) := by
      simp [Expr.resolveLValue,Expr.resolveLValueFuel,base,bound]
    obtain ⟨rhs,eq⟩ := rhsFrozen c r
    cases rhs with
    | error err =>
      have expression : Expr.eval c r (.assignment (some .add) (some (.uint 256))
          (.var "requiredGas") bodyRhs) = throw err := by
        unfold Expr.eval
        rw [Expr.evalFuel]
        change (Expr.eval c r bodyRhs >>= _) = _
        rw [eq]
        rfl
      rw [Stmt.eval] at run
      dsimp only at run
      rw [expression] at run
      cases err <;> cases run
    | ok rhs =>
      change Expr.eval c r bodyRhs = pure (rhs,r) at eq
      have expression : Expr.eval c r (.assignment (some .add) (some (.uint 256))
          (.var "requiredGas") bodyRhs) =
          (liftM (gasUpdate c r rhs) : SolI (Value × Runtime)) := by
        unfold Expr.eval
        rw [Expr.evalFuel]
        change (Expr.eval c r bodyRhs >>= _) = _
        rw [eq,pb]
        change (Expr.resolveLValue c r (.var "requiredGas") >>= _) = _
        rw [resolve,pb]
        cases read : ResolvedLValue.read c r (.local "requiredGas") with
        | error err => simp [gasUpdate,read,Bind.bind,Except.bind]; rfl
        | ok lhs =>
          cases add : BinaryOp.apply c.checked .add lhs rhs with
          | error err => simp [liftOk,ipb,gasUpdate,read,add,Bind.bind,Except.bind]; rfl
          | ok next =>
            cases clean : ValueCleanup.apply c.checked (.uint 256) next with
            | error err => simp [liftOk,ipb,gasUpdate,read,add,clean,Bind.bind,Except.bind]; rfl
            | ok value =>
              cases write : ResolvedLValue.write c r (.local "requiredGas") value <;>
                simp [liftOk,ipb,gasUpdate,read,add,clean,write,Bind.bind,Except.bind] <;> rfl
      rw [Stmt.eval] at run
      dsimp only at run
      rw [expression] at run
      cases result : gasUpdate c r rhs with
      | error err => simp only [result] at run; cases run
      | ok pair =>
        rcases pair with ⟨value,updated⟩
        simp only [result] at run
        have eq := pureResult _ _ _ run
        cases eq.2
        exact gasWrite c r final old rhs value bound result
theorem incWrite (c : Context) (r final : Runtime) (old : Nat) (out : Value)
    (bound : r.lookupLocal? "index" = some (.word old))
    (success : ResolvedLValue.applyIncDecCleanup c r (.local "index") .add true
      (.uint 256) = .ok (out,final)) :
    ∃ w, r.assignLocal? "index" (.word w) = some final := by
  simp only [ResolvedLValue.applyIncDecCleanup,ResolvedLValue.read,ResolvedLValue.readRaw,bound] at success
  change (do
    let next ← BinaryOp.apply c.checked .add (.word old) (.word 1)
    let value ← ValueCleanup.apply c.checked (.uint 256) next
    let updated ← ResolvedLValue.write c r (.local "index") value
    pure (Value.word old,updated)) = .ok (out,final) at success
  cases add : BinaryOp.apply c.checked .add (.word old) (.word 1) with
  | error err => simp [add,Bind.bind,Except.bind] at success
  | ok next =>
    simp only [add,Bind.bind,Except.bind] at success
    cases clean : ValueCleanup.apply c.checked (.uint 256) next with
    | error err => simp [clean] at success
    | ok value =>
      obtain ⟨w,rfl⟩ := cleanupWord c.checked next value clean
      simp only [clean,ResolvedLValue.write] at success
      cases assigned : r.assignLocal? "index" (.word w) with
      | none => simp [assigned] at success
      | some updated =>
        simp only [assigned] at success
        change Except.ok (Value.word old,updated) = Except.ok (out,final) at success
        cases success
        exact ⟨w,assigned⟩

theorem postWrite (n : Nat) (c : Context) (r final : Runtime)
    (old : Nat) (trace : Interaction.Transcript)
    (bound : r.lookupLocal? "index" = some (.word old))
    (run : Interaction.Executes (Stmt.eval n t c r
      loopPost) trace (.ok (.normal final))) :
    ∃ w, r.assignLocal? "index" (.word w) = some final := by
  cases n with
  | zero => rw [Stmt.eval] at run; cases run
  | succ n =>
    have base : r.lookupStorageBase? "index" = none := by
      simp [Runtime.lookupStorageBase?,bound]
    have resolve : Expr.resolveLValue c r (.var "index") = pure (.local "index",r) := by
      simp [Expr.resolveLValue,Expr.resolveLValueFuel,base,bound]
    have expression : Expr.eval c r
        (.incDec .add true (some (.uint 256)) (.var "index")) =
        (liftM (ResolvedLValue.applyIncDecCleanup c r (.local "index") .add true
              (.uint 256)) : SolI (Value × Runtime)) := by
      unfold Expr.eval
      rw [Expr.evalFuel]
      change (Expr.resolveLValue c r (.var "index") >>= _) = _
      rw [resolve,pb]
    change Interaction.Executes (Stmt.eval (n+1) t c r
      (.exprStmt (.incDec .add true (some (.uint 256)) (.var "index")))) trace
      (.ok (.normal final)) at run
    rw [Stmt.eval] at run
    dsimp only at run
    rw [expression] at run
    cases result : ResolvedLValue.applyIncDecCleanup c r (.local "index") .add true
        (.uint 256) with
    | error err => simp only [result] at run; cases run
    | ok pair =>
      rcases pair with ⟨value,updated⟩
      simp only [result] at run
      have eq := pureResult _ _ _ run
      cases eq.2
      exact incWrite c r final old value bound result
theorem iterationWrite (n : Nat) (c : Context) (r final : Runtime)
    (old : Nat) (trace : Interaction.Transcript)
    (bound : r.lookupLocal? "requiredGas" = some (.word old))
    (run : Interaction.Executes (Stmt.eval n t c r
      loopIteration) trace (.ok (.normal final))) :
    ∃ w, r.assignLocal? "requiredGas" (.word w) = some final := by
  cases n with
  | zero => rw [Stmt.eval] at run; cases run
  | succ n =>
    rw [iterationShape] at run
    obtain ⟨inner,body,pop⟩ := blockNormal n _ c r final _ trace run
    obtain ⟨r1,t1,t2,_,first,rest⟩ := sequenceNormal n _ c r.pushScope inner _ _ trace body
    have eq1 := requireRuntime n _ c firstCondition _ firstRead _ _ _ first
    subst r1
    obtain ⟨r2,t3,t4,_,second,rest⟩ := sequenceNormal n _ c r.pushScope inner _ _ t2 rest
    have eq2 := requireRuntime n _ c secondCondition _ secondRead _ _ _ second
    subst r2
    obtain ⟨r3,t5,t6,_,assignment,last⟩ := sequenceNormal n _ c r.pushScope inner _ _ t4 rest
    rw [Stmt.evalList] at last
    have terminal := pureResult _ _ _ last
    cases terminal.2
    obtain ⟨value,write⟩ := assignmentWrite n c r.pushScope inner old t5 bound assignment
    obtain ⟨outer,write,shape⟩ := scalarPushWrite r inner "requiredGas" old (.word value) bound write
    rw [pop,shape]
    exact ⟨value,write⟩
end Inv48.OperationsPrefix

#print axioms Inv48.OperationsPrefix.frameLookup
#print axioms Inv48.OperationsPrefix.frameMissing
#print axioms Inv48.OperationsPrefix.envLookup
#print axioms Inv48.OperationsPrefix.scalarWrite
#print axioms Inv48.OperationsPrefix.writeInputs
#print axioms Inv48.OperationsPrefix.pushInputs
#print axioms Inv48.OperationsPrefix.scalarPushWrite
#print axioms Inv48.OperationsPrefix.cleanupWord
#print axioms Inv48.OperationsPrefix.frameAssigned
#print axioms Inv48.OperationsPrefix.envAssigned
#print axioms Inv48.OperationsPrefix.wordAssigned
#print axioms Inv48.OperationsPrefix.gasWrite
#print axioms Inv48.OperationsPrefix.assignmentWrite
#print axioms Inv48.OperationsPrefix.incWrite
#print axioms Inv48.OperationsPrefix.postWrite
#print axioms Inv48.OperationsPrefix.iterationWrite

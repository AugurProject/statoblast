import Inv48RequestTransport
open SolidCore.Solidity.Source EvmCompiler.Simulation
namespace Inv48.OperationsPrefix
open Inv48.MainExecution
set_option maxRecDepth 262144
set_option maxHeartbeats 12000000

/-- Pure expression evaluation, including failure, leaves the runtime intact. -/
def Frozen {α : Type} (r : Runtime) (tree : SolI (α × Runtime)) : Prop :=
  ∃ result : Except SolidityFailure α, tree = match result with
    | .ok value => pure (value,r)
    | .error err => throw err

theorem frozenLift {α β : Type} (r : Runtime) (e : Except RevertData α)
    (k : α → SolI (β × Runtime)) (safe : ∀ a, Frozen r (k a)) :
    Frozen r (do let a ← e; k a) := by
  cases e with
  | error err => exact ⟨.error (.revert err),rfl⟩
  | ok a => exact safe a

theorem frozenBind {α β : Type} (r : Runtime) (tree : SolI (α × Runtime))
    (k : α × Runtime → SolI (β × Runtime)) (first : Frozen r tree)
    (safe : ∀ a, Frozen r (k (a,r))) : Frozen r (tree >>= k) := by
  obtain ⟨result,eq⟩ := first
  rw [eq]
  cases result with
  | error err => exact ⟨.error err,rfl⟩
  | ok a => exact safe a

inductive Read : Expr → Prop
  | word (v) : Read (.word v)
  | var (name) : Read (.var name)
  | timestamp : Read (.env .blockTimestamp)
  | immutable (name) : Read (.immutable name)
  | boolAnd {a b} : Read a → Read b → Read (.binary .boolAnd a b)
  | cast {e} (kind bits) : Read e → Read (.castOp kind bits e)
  | binary {a b} (op) (na : op ≠ .boolAnd) (no : op ≠ .boolOr) : Read a → Read b → Read (.binary op a b)
  | indexVar {b} (name) : Read b → Read (.index (.var name) b)
  | indexIndex {a b d} : Read (.index a b) → Read d → Read (.index (.index a b) d)
  | lengthVar (name) : Read (.length (.var name))
  | lengthIndex {a b} : Read (.index a b) → Read (.length (.index a b))
  | ternary {a b d} : Read a → Read b → Read d → Read (.ternary a b d)

private theorem pureFrozen (r : Runtime) (v : α) : Frozen r (pure (v,r)) := ⟨.ok v,rfl⟩
private theorem throwFrozen (r : Runtime) (e : SolidityFailure) :
    Frozen (α := α) r (throw e) := ⟨.error e,rfl⟩

-- All three evaluators share fuel. Resolution and list evaluation are included
-- so reference-root reads are proved from their actual semantics.
theorem readFuel (n : Nat) (c : Context) :
    (∀ e, Read e → ∀ r, Frozen r (Expr.evalFuel n c r e)) ∧
    (∀ e, Read e → ∀ r, Frozen r (Expr.resolveLValueFuel n c r e)) ∧
    (∀ es, List.Forall Read es → ∀ r, Frozen r (Expr.evalListFuel n c r es)) := by
  induction n with
  | zero => exact ⟨fun _ _ _ => ⟨.error (.revert .typeMismatch),rfl⟩,
      fun _ _ _ => ⟨.error (.revert .typeMismatch),rfl⟩,
      fun _ _ _ => ⟨.error (.revert .typeMismatch),rfl⟩⟩
  | succ n ih =>
    have ev (e) (h : Read e) (r) := ih.1 e h r
    have res (e) (h : Read e) (r) := ih.2.1 e h r
    have ls (es) (h : List.Forall Read es) (r) := ih.2.2 es h r
    constructor
    · intro e h r
      cases h <;> rw [Expr.evalFuel]
      all_goals
        repeat' first
          | solve | simp
          | exact pureFrozen r _
          | exact throwFrozen r _
          | assumption
          | exact ev _ (by first | assumption | (constructor; assumption)) r
          | apply frozenBind r _ _ (ev _ (by first | assumption | constructor) r); intro v; dsimp only
          | apply frozenBind r _ _ (res _ (by first | assumption | constructor <;> assumption) r); intro v; dsimp only
          | apply frozenBind r _ _ (ls _ (by repeat' first | assumption | constructor) r); intro v; dsimp only
          | apply frozenLift r _ _; intro v; dsimp only
          | apply frozenLift r _ _; intro v
          | split <;> try dsimp only
    · constructor
      · intro e h r
        cases h <;> rw [Expr.resolveLValueFuel]
        all_goals
          repeat' first
            | solve | simp
            | exact pureFrozen r _
            | exact throwFrozen r _
            | exact res _ (by first | assumption | constructor; assumption) r
            | apply frozenBind r _ _ (ev _ (by assumption) r); intro v; dsimp only
            | apply frozenBind r _ _ (res _ (by first | assumption | constructor) r); intro v; dsimp only
            | apply frozenLift r _ _; intro v
            | split
      · intro es h r
        cases es with
        | nil => exact pureFrozen r _
        | cons e es =>
          rw [List.forall_cons] at h
          obtain ⟨head,tail⟩ := h
          rw [Expr.evalListFuel]
          apply frozenBind r _ _ (ev _ head r)
          intro v
          apply frozenBind r _ _ (ls _ tail r)
          intro vs
          exact pureFrozen r _

theorem frozen (c : Context) (r : Runtime) (e : Expr) (safe : Read e) :
    Frozen r (Expr.eval c r e) := (readFuel (Expr.orderFuel e + 1) c).1 e safe r

abbrev ExecutesOK {α : Type} (tree : SolI α) (trace : Interaction.Transcript) (out : α) :=
  Interaction.Executes tree trace (.ok out)

theorem pureResult {α : Type} (value out : α) (trace : Interaction.Transcript)
    (run : ExecutesOK (pure value) trace out) : trace = [] ∧ out = value := by
  cases run
  exact ⟨rfl,rfl⟩

/-- Invert bind without replacing an external request by a pure result. -/
theorem bindSuccessful {α β : Type} (first : SolI α) (next : α → SolI β)
    (trace : Interaction.Transcript) (out : β)
    (run : ExecutesOK (first >>= next) trace out) :
    ∃ value before after, trace = before ++ after ∧
      ExecutesOK first before value ∧ ExecutesOK (next value) after out := by
  rcases Interaction.Executes.bind_cases run with failure | success
  · rcases failure with ⟨err,h,_⟩
    cases h
  · exact success

theorem sequenceNormal (fuel : Nat) (t : FunctionTable) (c : Context)
    (r final : Runtime) (s : Stmt) (ss : List Stmt) (trace : Interaction.Transcript)
    (run : ExecutesOK (Stmt.evalList fuel t c r (s::ss)) trace (.normal final)) :
    ∃ middle before after, trace = before ++ after ∧
      ExecutesOK (Stmt.eval fuel t c r s) before (.normal middle) ∧
      ExecutesOK (Stmt.evalList fuel t c middle ss) after (.normal final) := by
  rw [Stmt.evalList] at run
  obtain ⟨out,before,after,joined,first,last⟩ := bindSuccessful _ _ _ _ run
  cases out with
  | normal middle => exact ⟨middle,before,after,joined,first,last⟩
  | returned r values | constructorReturned r bytes | rawReturned r bytes | selfdestructed r | reverted r err | broke r | continued r =>
    have h := pureResult _ _ _ last
    cases h.2

/-- A block's normal result is a scope-pop of its actual normal inner result. -/
theorem blockNormal (fuel : Nat) (t : FunctionTable) (c : Context)
    (r final : Runtime) (ss : List Stmt) (trace : Interaction.Transcript)
    (run : ExecutesOK (Stmt.eval (fuel+1) t c r (.block ss)) trace (.normal final)) :
    ∃ inner, ExecutesOK (Stmt.evalList fuel t c r.pushScope ss) trace (.normal inner) ∧
      final = inner.popScope := by
  rw [Stmt.eval] at run
  obtain ⟨out,before,after,joined,body,last⟩ := bindSuccessful _ _ _ _ run
  have h := pureResult _ _ _ last
  cases out <;> simp only [Result.mapRuntime] at h
  all_goals try { cases h.2 }
  case normal inner =>
    cases h.2
    have eq : trace = before := by simpa only [h.1,List.append_nil] using joined
    exact ⟨inner,eq.symm ▸ body,rfl⟩

abbrev bindSuccess := @Inv48.MainExecution.normal_bind
private theorem pb {α β : Type} (a : α) (k : α → SolI β) : pure a >>= k = k a := rfl

theorem requireRuntime (n : Nat) (t : FunctionTable) (c : Context)
    (e : Expr) (reason : Option String) (safe : Read e)
    (r final : Runtime) (trace : Interaction.Transcript)
    (run : Interaction.Executes (Stmt.eval n t c r (.requireStmt e reason))
      trace (.ok (.normal final))) : final = r := by
  cases n with
  | zero => rw [Stmt.eval] at run; cases run
  | succ n =>
    rw [Stmt.eval] at run
    dsimp only at run
    obtain ⟨result,eq⟩ := frozen c r e safe
    cases result with
    | error err => rw [eq] at run; cases err <;> cases run
    | ok v =>
      have caught : (Expr.eval c r e).caught = pure (.ok (v,r)) := by rw [eq]; rfl
      rw [caught,pb] at run
      dsimp only at run
      cases value : v.expectWord with
      | error e => rw [value] at run; have h := pureResult _ _ _ run; cases h.2
      | ok w =>
        rw [value] at run
        dsimp only at run
        split at run
        · have h := pureResult _ _ _ run; cases h.2; rfl
        · cases reason <;> (have h := pureResult _ _ _ run; cases h.2)

end Inv48.OperationsPrefix

#print axioms Inv48.OperationsPrefix.frozenLift
#print axioms Inv48.OperationsPrefix.frozenBind
#print axioms Inv48.OperationsPrefix.readFuel
#print axioms Inv48.OperationsPrefix.frozen
#print axioms Inv48.OperationsPrefix.pureResult
#print axioms Inv48.OperationsPrefix.bindSuccessful
#print axioms Inv48.OperationsPrefix.sequenceNormal
#print axioms Inv48.OperationsPrefix.blockNormal
#print axioms Inv48.OperationsPrefix.requireRuntime

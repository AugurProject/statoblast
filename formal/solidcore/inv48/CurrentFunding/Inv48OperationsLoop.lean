import Inv48OperationsWrites
open SolidCore.Solidity.Source EvmCompiler.Simulation
namespace Inv48.OperationsPrefix
open Inv48.MainExecution
set_option maxRecDepth 262144
set_option maxHeartbeats 12000000

private theorem pb {α β : Type} (a : α) (k : α → SolI β) : pure a >>= k = k a := rfl
def Falls : Result → Prop
  | .normal _ | .reverted .. => True
  | _ => False
def Falling (tree : SolI Result) := ∀ trace out,
  Interaction.Executes tree trace (.ok out) → Falls out

theorem pureFalls (out : Result) (h : Falls out) : Falling (pure out) := by
  intro trace result run; cases run; exact h

theorem bindFalls {α : Type} (tree : SolI α) (next : α → SolI Result)
    (h : ∀ x, Falling (next x)) : Falling (tree >>= next) := by
  intro trace out run
  obtain ⟨x,_,_,_,_,last⟩ := bindSuccess _ _ _ _ run
  exact h x _ _ last

theorem listFalls (n t c) (ss : List Stmt)
    (h : ∀ s ∈ ss, ∀ r, Falling (Stmt.eval n t c r s)) (r : Runtime) :
    Falling (Stmt.evalList n t c r ss) := by
  induction ss generalizing r with
  | nil => rw [Stmt.evalList]; exact pureFalls _ trivial
  | cons s ss ih =>
    intro trace out run
    rw [Stmt.evalList] at run
    obtain ⟨v,_,_,_,first,last⟩ := bindSuccess _ _ _ _ run
    have good := h s List.mem_cons_self r _ _ first
    cases v with
    | normal mid => exact ih (fun s mem => h s (List.mem_cons_of_mem _ mem)) mid _ _ last
    | reverted mid err => cases last; trivial
    | _ => contradiction

theorem scopeFalls (tree : SolI Result) (h : Falling tree) :
    Falling (tree >>= fun v => pure (v.mapRuntime Runtime.popScope)) := by
  intro trace out run
  obtain ⟨v,_,_,_,first,last⟩ := bindSuccess _ _ _ _ run
  have good := h _ _ first
  cases v <;> cases last <;> exact good

theorem leafFalls (n : Nat) (t : FunctionTable) (c : Context) (r : Runtime)
    (e : Expr) (reason : Option String) :
    Falling (Stmt.eval n t c r (.requireStmt e reason)) ∧
    Falling (Stmt.eval n t c r (.exprStmt e)) := by
  cases n with
  | zero => constructor <;> (intro tr out run; rw [Stmt.eval] at run; cases run)
  | succ n =>
    constructor <;> rw [Stmt.eval] <;> apply bindFalls <;> rintro (err|⟨value,mid⟩)
    all_goals
      repeat' first
        | exact pureFalls _ trivial
        | split

theorem iterationFalls (n : Nat) (c : Context) (r : Runtime) :
    Falling (Stmt.eval n t c r loopIteration) := by
  cases n with
  | zero => intro tr out run; rw [Stmt.eval] at run; cases run
  | succ n =>
    rw [iterationShape,Stmt.eval]
    apply scopeFalls
    apply listFalls
    intro stmt mem rt
    simp only [List.mem_cons,List.not_mem_nil,or_false] at mem
    rcases mem with rfl | rfl | rfl
    · exact (leafFalls n t c rt _ _).1
    · exact (leafFalls n t c rt _ _).1
    · exact (leafFalls n t c rt _ none).2

theorem postFalls (n : Nat) (c : Context) (r : Runtime) :
    Falling (Stmt.eval n t c r loopPost) :=
  (leafFalls n t c r _ none).2

theorem envDropLookup (f g : LocalEnv) (name other : String) (v : Value)
    (different : other ≠ name) (h : f.assign? name v = some g) (k : Nat) :
    LocalEnv.lookup? (g.drop k) other = LocalEnv.lookup? (f.drop k) other := by
  induction f generalizing g k with
  | nil => simp [LocalEnv.assign?] at h
  | cons head tail ih =>
    cases k with
    | zero => exact envLookup _ _ _ _ _ different h
    | succ k =>
      simp only [LocalEnv.assign?] at h
      cases a : head.assign? name v with
      | some updated => simp only [a,Option.some.injEq] at h; cases h; rfl
      | none =>
        cases b : LocalEnv.assign? tail name v with
        | none => simp [a,b] at h
        | some updated =>
          simp only [a,b,Option.some.injEq] at h
          cases h
          exact ih updated b k

def DeepInputs (r : Runtime) (p a b : Nat) (batch : Value) : Prop :=
  ∀ k, k ≤ 2 → Inputs {r with locals := r.locals.drop k} p a b batch

theorem writeDeep (r final : Runtime) (p a b old : Nat) (batch value : Value)
    (name : String) (allowed : name = "index" ∨ name = "requiredGas")
    (bound : r.lookupLocal? name = some (.word old))
    (write : r.assignLocal? name value = some final) (inputs : DeepInputs r p a b batch) :
    DeepInputs final p a b batch := by
  simp only [Runtime.assignLocal?,bound] at write
  cases coerce : (Value.word old).coerceLike? value with
  | none => simp [coerce] at write
  | some v =>
    simp only [coerce] at write
    cases assigned : r.locals.assign? name v with
    | none => simp [assigned] at write
    | some locals =>
      simp only [assigned,Option.some.injEq] at write
      cases write
      intro k hk
      have keep (other : String) (different : other ≠ name) :=
        envDropLookup r.locals locals name other v different assigned k
      have start := inputs k hk
      rcases allowed with rfl | rfl <;>
        simpa only [Inputs,Runtime.lookupLocal?,keep "proposedRepPerEthPrice" (by decide),
          keep "requestedInitialAttoWeth" (by decide),keep "bountyAttoEth" (by decide),
          keep "batch" (by decide)] using start

def Invariant (r : Runtime) (p a b : Nat) (batch : Value) : Prop :=
  DeepInputs r p a b batch ∧
  (∃ i, r.lookupLocal? "index" = some (.word i)) ∧
  (∃ g, r.lookupLocal? "requiredGas" = some (.word g))

theorem iterationInvariant (n : Nat) (c : Context) (r final : Runtime)
    (p a b : Nat) (batch : Value) (trace : Interaction.Transcript)
    (start : Invariant r p a b batch)
    (run : Interaction.Executes (Stmt.eval n t c r
      loopIteration) trace (.ok (.normal final))) :
    Invariant final p a b batch := by
  rcases start with ⟨inputs,⟨i,hi⟩,⟨g,hg⟩⟩
  obtain ⟨w,write⟩ := iterationWrite n c r final g trace hg run
  exact ⟨writeDeep r final p a b g batch (.word w) "requiredGas" (Or.inr rfl) hg write inputs,
    ⟨i,(scalarWrite r final "requiredGas" "index" g (.word w) hg (by decide) write).trans hi⟩,
    ⟨w,wordAssigned r final "requiredGas" g w hg write⟩⟩

theorem postInvariant (n : Nat) (c : Context) (r final : Runtime)
    (p a b : Nat) (batch : Value) (trace : Interaction.Transcript)
    (start : Invariant r p a b batch)
    (run : Interaction.Executes (Stmt.eval n t c r
      loopPost) trace (.ok (.normal final))) :
    Invariant final p a b batch := by
  rcases start with ⟨inputs,⟨i,hi⟩,⟨g,hg⟩⟩
  obtain ⟨w,write⟩ := postWrite n c r final i trace hi run
  exact ⟨writeDeep r final p a b i batch (.word w) "index" (Or.inl rfl) hi write inputs,
    ⟨w,wordAssigned r final "index" i w hi write⟩,
    ⟨g,(scalarWrite r final "index" "requiredGas" i (.word w) hi (by decide) write).trans hg⟩⟩

/-- Induction follows actual interpreter fuel. Error guards are allowed; the
successful transcript rules them out. No per-iteration semantic premises. -/
theorem forSuccessful (n : Nat) (c : Context) (r final : Runtime)
    (p a b : Nat) (batch : Value) (trace : Interaction.Transcript)
    (start : Invariant r p a b batch)
    (run : Interaction.Executes (Stmt.evalFor n t c r
      loopCondition loopPost
      loopIteration) trace (.ok (.normal final))) :
    Invariant final p a b batch := by
  induction n generalizing r trace with
  | zero => rw [Stmt.evalFor] at run; cases run
  | succ n ih =>
    obtain ⟨result,eq⟩ := conditionFrozen c r
    cases result with
    | error err =>
      rw [Stmt.evalFor,eq] at run
      cases err <;> cases run
    | ok value =>
      change Expr.eval c r loopCondition = pure (value,r) at eq
      rw [Stmt.evalFor,eq] at run
      have caught : (pure (value,r) : SolI (Value × Runtime)).caught = pure (.ok (value,r)) := rfl
      rw [caught,pb] at run
      dsimp only at run
      cases word : value.expectWord with
      | error err => simp only [word] at run; cases run
      | ok w =>
        simp only [word] at run
        split at run
        · obtain ⟨result,bt,rest,_,first,last⟩ := bindSuccess _ _ _ _ run
          have falls := iterationFalls n c r bt result first
          cases result with
          | normal q =>
            have pq := iterationInvariant n c r q p a b batch bt start first
            obtain ⟨result,pt,rest,_,posted,last⟩ := bindSuccess _ _ _ _ last
            have falls := postFalls n c q pt result posted
            cases result with
            | normal next => exact ih next rest (postInvariant n c q next p a b batch pt pq posted) last
            | reverted q err => cases last
            | _ => contradiction
          | reverted q err => cases last
          | _ => contradiction
        · cases run; exact start
def initialized (r : Runtime) : Runtime :=
  r.pushScope.declareLocal "index" (.word 0)

theorem initializedInvariant (r : Runtime) (p a b g : Nat) (batch : Value)
    (inputs : Inputs r p a b batch)
    (gas : r.lookupLocal? "requiredGas" = some (.word g)) :
    Invariant (initialized r).pushScope p a b batch := by
  refine ⟨?_,⟨0,by change (r.pushScope.declareLocal "index" (.word 0)).lookupLocal? "index"=_; exact lookup_declare_self _ _ _⟩,⟨g,by change (r.pushScope.declareLocal "index" (.word 0)).lookupLocal? "requiredGas"=_; exact (lookup_declare_other _ _ _ _ (by decide)).trans gas⟩⟩
  intro k hk
  have casesK : k = 0 ∨ k = 1 ∨ k = 2 := by omega
  rcases casesK with rfl | rfl | rfl <;> simpa [initialized,Inputs,Runtime.pushScope,Runtime.declareLocal,
    Runtime.lookupLocal?,LocalEnv.declare,LocalEnv.lookup?,Frame.lookup?] using inputs

theorem scopedFor (n : Nat) (c : Context) (r final : Runtime)
    (p a b : Nat) (batch : Value) (trace : Interaction.Transcript)
    (start : Invariant r.pushScope p a b batch)
    (run : Interaction.Executes (Stmt.eval n t c r
      (.forLoop .skip loopCondition
        loopPost loopIteration))
      trace (.ok (.normal final))) :
    ∃ inner, Invariant inner p a b batch ∧ final = inner.popScope := by
  cases n with
  | zero => rw [Stmt.eval] at run; cases run
  | succ n =>
    rw [Stmt.eval] at run
    dsimp only at run
    cases n with
    | zero => rw [Stmt.eval] at run; cases run
    | succ n =>
      rw [Stmt.eval] at run
      dsimp only at run
      rw [pb] at run
      obtain ⟨result,bt,ft,_,loop,last⟩ := bindSuccess _ _ _ _ run
      have terminal := pureResult _ _ _ last
      cases result <;> simp only [Result.mapRuntime] at terminal
      all_goals try {cases terminal.2}
      exact ⟨_,forSuccessful (n+1) c _ _ p a b batch bt start loop,
        Result.normal.inj terminal.2⟩

/-- The complete generated validation block, including the actual index
initializer, for-loop scope, iteration scopes, increment, and both final pops. -/
theorem validationInputs (n : Nat) (c : Context) (r final : Runtime)
    (p a b g : Nat) (batch : Value) (trace : Interaction.Transcript)
    (inputs : Inputs r p a b batch)
    (gas : r.lookupLocal? "requiredGas" = some (.word g))
    (run : Interaction.Executes (Stmt.eval n t c r
      loop) trace (.ok (.normal final))) :
    Inputs final p a b batch := by
  cases n with
  | zero => rw [Stmt.eval] at run; cases run
  | succ n =>
    rw [actualLoopShape] at run
    obtain ⟨inner,body,pop⟩ := blockNormal n _ c r final _ trace run
    obtain ⟨mid,t1,t2,_,decl,rest⟩ := sequenceNormal n _ c r.pushScope inner _ _ trace body
    cases n with
    | zero => rw [Stmt.eval] at decl; cases decl
    | succ n =>
      have init := Inv32Hoist.declEval n t c r.pushScope
        "index" .uint256 (.word 0) 0 (by rfl) (by rfl)
      rw [init] at decl
      have d := pureResult _ _ _ decl
      cases d.2
      obtain ⟨last,t3,t4,_,loop,empty⟩ := sequenceNormal (n+1) _ c (initialized r) inner _ _ t2 rest
      rw [Stmt.evalList] at empty
      have e := pureResult _ _ _ empty
      cases e.2
      obtain ⟨endRuntime,inv,shape⟩ := scopedFor (n+1) c (initialized r) inner p a b batch t3
        (initializedInvariant r p a b g batch inputs gas) loop
      rw [pop,shape]
      simpa [Runtime.popScope,List.drop_drop] using inv.1 2 (by decide)
end Inv48.OperationsPrefix

#print axioms Inv48.OperationsPrefix.pureFalls
#print axioms Inv48.OperationsPrefix.bindFalls
#print axioms Inv48.OperationsPrefix.listFalls
#print axioms Inv48.OperationsPrefix.scopeFalls
#print axioms Inv48.OperationsPrefix.leafFalls
#print axioms Inv48.OperationsPrefix.iterationFalls
#print axioms Inv48.OperationsPrefix.postFalls
#print axioms Inv48.OperationsPrefix.envDropLookup
#print axioms Inv48.OperationsPrefix.writeDeep
#print axioms Inv48.OperationsPrefix.iterationInvariant
#print axioms Inv48.OperationsPrefix.postInvariant
#print axioms Inv48.OperationsPrefix.forSuccessful
#print axioms Inv48.OperationsPrefix.initializedInvariant
#print axioms Inv48.OperationsPrefix.scopedFor
#print axioms Inv48.OperationsPrefix.validationInputs

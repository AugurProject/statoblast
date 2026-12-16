import Uni01ConstructorSource
import Uni02ForkBody
open SolidCore.Solidity.Source Inv32Division Inv32FloorStart Inv32FloorFastPath
namespace Uni01.Genesis

private theorem comparison (checked : Bool) (a b : Nat) (A : a<R) (B : b<R) :
    BinaryOp.apply checked .gt (.word a) (.word b)=.ok (.word (if b<a then 1 else 0)) := by
  change BinaryOp.apply false .gt (.word a) (.word b)=_
  exact Inv32WideGuards.gtWord a b A B

private theorem comparisonGe (checked : Bool) (a b : Nat) (A : a<R) (B : b<R) :
    BinaryOp.apply checked .ge (.word a) (.word b)=.ok (.word (if b≤a then 1 else 0)) := by
  change BinaryOp.apply false .le (.word b) (.word a)=_
  exact Inv32WideGuards.leWord b a B A

theorem thresholdGuardExecution (n : Nat) (table : FunctionTable) (c : Context) (r : Runtime)
    (value : Nat) (fit : value<R)
    (read : r.lookupLocal? "_forkThresholdDivisor"=some (.word value)) :
    Stmt.eval (n+1) table c r thresholdGuard=
      pure (if 1<value then .normal r else
        .reverted r (.error "Zoltar fork threshold divisor must be greater than one")) := by
  have evaluation : Expr.eval c r (.binary .gt (clean "_forkThresholdDivisor") (.word 1))=
      pure (.word (if 1<value then 1 else 0),r) := by
    apply Inv32Eval.binary 4 c r .gt (by intro h;cases h) (by intro h;cases h) _ _ (.word value) (.word 1)
    · exact Inv32Guards.clean 3 c r _ value fit (Inv32Guards.readWord 2 c r _ value read)
    · rw [Expr.evalFuel];rfl
    · exact comparison c.checked value 1 fit (by decide)
  unfold thresholdGuard
  rw [Stmt.eval]
  dsimp only
  rw [evaluation]
  by_cases good : 1<value <;> simp only [good,ite_true,ite_false] <;> rfl

theorem burnGuardExecution (n : Nat) (table : FunctionTable) (c : Context) (r : Runtime)
    (value : Nat) (fit : value<R)
    (read : r.lookupLocal? "_forkBurnDivisor"=some (.word value)) :
    Stmt.eval (n+1) table c r burnGuard=
      pure (if 5≤value then .normal r else
        .reverted r (.error "Zoltar fork burn divisor must be at least five")) := by
  have five : Expr.evalFuel 7 c r (.ternary (.word 1) (.word 5) (.word 5))=pure (.word 5,r) := by
    rw [Expr.evalFuel]
    rfl
  have evaluation : Expr.eval c r (.binary .ge (clean "_forkBurnDivisor")
      (.ternary (.word 1) (.word 5) (.word 5)))=
      pure (.word (if 5≤value then 1 else 0),r) := by
    apply Inv32Eval.binary 7 c r .ge (by intro h;cases h) (by intro h;cases h) _ _ (.word value) (.word 5)
    · exact Inv32Guards.clean 6 c r _ value fit (Inv32Guards.readWord 5 c r _ value read)
    · exact five
    · exact comparisonGe c.checked value 5 fit (by decide)
  unfold burnGuard
  rw [Stmt.eval]
  dsimp only
  rw [evaluation]
  by_cases good : 5≤value <;> simp only [good,ite_true,ite_false] <;> rfl

/-- The real constructor bounds are derived from normal execution of its two
    source-linked guards, rather than supplied as deployment assumptions. -/
theorem successfulConstructorGuards (n : Nat) (table : FunctionTable) (c : Context)
    (r thresholdPost burnPost : Runtime) (threshold burn : Nat)
    (T : threshold<R) (B : burn<R)
    (thresholdRead : r.lookupLocal? "_forkThresholdDivisor"=some (.word threshold))
    (burnRead : r.lookupLocal? "_forkBurnDivisor"=some (.word burn))
    (thresholdSuccess : Stmt.eval (n+1) table c r thresholdGuard=pure (.normal thresholdPost))
    (burnSuccess : Stmt.eval (n+1) table c thresholdPost burnGuard=pure (.normal burnPost)) :
    1<threshold ∧ 5≤burn ∧ thresholdPost=r ∧ burnPost=r := by
  rw [thresholdGuardExecution n table c r threshold T thresholdRead] at thresholdSuccess
  by_cases validThreshold : 1<threshold
  · simp only [validThreshold,ite_true] at thresholdSuccess
    have same : thresholdPost=r := by injection thresholdSuccess with h;injection h with h;exact (Result.normal.inj h).symm
    subst thresholdPost
    rw [burnGuardExecution n table c r burn B burnRead] at burnSuccess
    by_cases validBurn : 5≤burn
    · simp only [validBurn,ite_true] at burnSuccess
      have same : burnPost=r := by injection burnSuccess with h;injection h with h;exact (Result.normal.inj h).symm
      exact ⟨validThreshold,validBurn,rfl,same⟩
    · simp only [validBurn,ite_false] at burnSuccess
      cases burnSuccess
  · simp only [validThreshold,ite_false] at thresholdSuccess
    cases thresholdSuccess

def constructorFrame (question token threshold burn : Nat) : Frame := [
  ("_zoltarQuestionData",.word question),("_genesisReputationToken",.word token),
  ("_forkThresholdDivisor",.word threshold),("_forkBurnDivisor",.word burn)]
def constructorEntry (r : Runtime) (question token threshold burn : Nat) :=
  r.withFrame (constructorFrame question token threshold burn)

private theorem skipPrefix (n : Nat) (table : FunctionTable) (c : Context) (r : Runtime)
    (count : Nat) (rest : List Stmt) :
    Stmt.evalList (n+1) table c r (List.replicate count .skip ++ rest)=
      Stmt.evalList (n+1) table c r rest := by
  induction count with
  | zero => rfl
  | succ count ih =>
    rw [List.replicate_succ,List.cons_append,Stmt.evalList,Stmt.eval]
    exact ih

macro "genesis_lookup" : tactic => `(tactic|
  simp [constructorEntry,constructorFrame,Runtime.withFrame,Runtime.pushScope,
    Runtime.lookupLocal?,LocalEnv.lookup?,Frame.lookup?])
macro "genesis_write" : tactic => `(tactic|
  simp [constructorEntry,constructorFrame,Runtime.withFrame,Runtime.pushScope,
    Runtime.assignLocal?,Runtime.lookupLocal?,LocalEnv.lookup?,LocalEnv.assign?,
    Frame.lookup?,Frame.assign?,Value.coerceLike?])

/-- Invalid divisor inputs fail in the complete generated constructor body before
    any code query, immutable write, genesis write, or external interaction.
    The remaining constructor is the actual production suffix, not a fixture. -/
theorem constructorBodyRejectsInvalidBounds (n : Nat) (c : Context) (r : Runtime)
    (question token threshold burn : Nat) (T : threshold<R) (B : burn<R)
    (invalid : threshold≤1 ∨ burn<5) :
    ∃ post err,Stmt.eval (n+4) Uni04.model.core.table c
      (constructorEntry r question token threshold burn) constructor.body=
      pure (.reverted post err) := by
  let table := Uni04.model.core.table
  let start := constructorEntry r question token threshold burn
  let outer := start.pushScope
  let inner := outer.pushScope
  let rest := [codeGuard "_genesisReputationToken" "Genesis REP token address must contain code",
    codeGuard "_zoltarQuestionData" "Question data address must contain code"] ++ initialization ++ suffix
  have thresholdRead : inner.lookupLocal? "_forkThresholdDivisor"=some (.word threshold) := by
    dsimp only [inner,outer,start];genesis_lookup
  have burnRead : inner.lookupLocal? "_forkBurnDivisor"=some (.word burn) := by
    dsimp only [inner,outer,start];genesis_lookup
  have first := cleanParamExec (n+2) table c outer "_forkThresholdDivisor" threshold T
    (by dsimp only [outer,start];genesis_lookup) (by dsimp only [outer,start];genesis_write)
  have second := cleanParamExec (n+2) table c outer "_forkBurnDivisor" burn B
    (by dsimp only [outer,start];genesis_lookup) (by dsimp only [outer,start];genesis_write)
  obtain ⟨err,failed⟩ : ∃ err,Stmt.evalList (n+2) table c inner
      (thresholdGuard::burnGuard::rest)=pure (.reverted inner err) := by
    by_cases validThreshold : 1<threshold
    · have invalidBurn : ¬5≤burn := by omega
      have passed := thresholdGuardExecution (n+1) table c inner threshold T thresholdRead
      rw [ite_eq_left validThreshold] at passed
      have rejected := burnGuardExecution (n+1) table c inner burn B burnRead
      rw [ite_eq_right invalidBurn] at rejected
      exact ⟨_,(seqStep _ _ _ _ _ _ _ passed).trans
        (Inv32Revert.stop _ _ _ _ _ _ rest _ rejected)⟩
    · have rejected := thresholdGuardExecution (n+1) table c inner threshold T thresholdRead
      rw [ite_eq_right validThreshold] at rejected
      exact ⟨_,Inv32Revert.stop _ _ _ _ _ _ (burnGuard::rest) _ rejected⟩
  have inside := Inv32Revert.blockRevert (n+2) table c outer inner _ err failed
  have remaining := (seqStep _ _ _ _ _ _ _ first).trans
    ((seqStep _ _ _ _ _ _ _ second).trans (Inv32Revert.stop _ _ _ _ _ _ [] _ inside))
  refine ⟨inner.popScope.popScope,err,?_⟩
  rw [constructorProgram]
  apply Inv32Revert.blockRevert (n+3) table c start inner.popScope _ err
  rw [skipPrefix]
  exact remaining

end Uni01.Genesis

open Lean in
run_cmd
  for name in #[``Uni01.Genesis.thresholdGuardExecution,``Uni01.Genesis.burnGuardExecution,
      ``Uni01.Genesis.successfulConstructorGuards,``Uni01.Genesis.constructorBodyRejectsInvalidBounds] do
    for dep in ← collectAxioms name do
      unless #[``propext,``Classical.choice,``Quot.sound].contains dep ||
          (dep.components.contains `_native && dep.components.contains `native_decide &&
            match (← getEnv).find? dep with
            | some (.axiomInfo info) => info.type.isAppOfArity ``Eq 3 &&
                info.type.getArg! 0 == .const ``Bool [] && info.type.getArg! 2 == .const ``Bool.true []
            | _ => false) do
        throwError "Unexpected constructor-guard axiom {dep}"
#print axioms Uni01.Genesis.constructorBodyRejectsInvalidBounds

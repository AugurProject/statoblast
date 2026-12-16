import Uni01ConstructorGuards
import CheckedWordCall
open SolidCore.Solidity.Source Inv32Division
namespace Uni01.Genesis

private theorem noReturns : constructor.returns=[] := by
  have h : (match constructor.returns with | []=>true | _=>false)=true := by native_decide
  cases found : constructor.returns with
  | nil => rfl
  | cons _ _ => simp [found] at h

theorem constructorInitialFrame (question token threshold burn : Nat) :
    constructor.initialFrame? [.word question,.word token,.word threshold,.word burn]=
      some (constructorFrame question token threshold burn) := by
  unfold FunctionDef.initialFrame? FunctionDef.returnDefaultBindings
  rw [constructorParameters,noReturns]
  simp [BindingDecl.bindArgs?,BindingDecl.bindArg?,Ty.coerceValue?,constructorFrame,
    Option.bind]

/-- The actual generated constructor entrypoint rejects invalid divisors with
    transaction rollback under every external responder, since the rejection is
    query-free. No address or external-world premises are needed for rejection. -/
theorem constructorRejectedTree (c : Context) (s : State)
    (sender value question token threshold burn : Nat)
    (T : threshold<Inv32Division.R) (B : burn<Inv32Division.R)
    (invalid : threshold≤1 ∨ burn<5) :
    ∃ err,Uni04.model.constructWithContextTree 5000 c s sender value
      [.word question,.word token,.word threshold,.word burn]=some (pure (.reverted s err)) := by
  let context := {c with sender:=sender,value:=value,construction:=true}
  let r := CheckedWordCall.initial context s
  obtain ⟨post,err,rejected⟩ := constructorBodyRejectsInvalidBounds 4996 context r question token threshold burn T B invalid
  unfold SolidCore.Solidity.TypeCheck.CheckedContract.constructWithContextTree
  have found : Uni04.model.program.constructorFunctionFor? Uni04.model.decl=some constructor := constructorFound
  rw [found]
  change ∃ err,constructor.call 5000 Uni04.model.core.table context s
    [.word question,.word token,.word threshold,.word burn]=some (pure (.reverted s err))
  unfold FunctionDef.call FunctionDef.evalBodyEntry
  cases accepts : constructor.acceptsValue context.value with
  | false => exact ⟨.empty,rfl⟩
  | true =>
    rw [constructorInitialFrame question token threshold burn]
    change ∃ err,(some (Functor.map (constructor.callBodyResult s)
      (Stmt.eval 5000 Uni04.model.core.table context (constructorEntry r question token threshold burn) constructor.body)))=
      some (pure (.reverted s err))
    rw [rejected]
    exact ⟨err.untagFixedBytes,rfl⟩

def observeConstruction (c : Context) (s : State) (sender value question token threshold burn : Nat)
    (responder : ScriptedResponder) : Option CallResult := do
  let tree ← Uni04.model.constructWithContextTree 5000 c s sender value
    [.word question,.word token,.word threshold,.word burn]
  (SolI.runWith responder tree).toOption

/-- Necessary immutable divisor bounds derived from successful complete
    construction, without assuming either bound or any external observations. -/
theorem successfulConstructionBounds (c : Context) (before after : State)
    (sender value question token threshold burn : Nat) (values : List Value) (responder : ScriptedResponder)
    (T : threshold<Inv32Division.R) (B : burn<Inv32Division.R)
    (success : observeConstruction c before sender value question token threshold burn responder=
      some (.returned after values)) : 1<threshold ∧ 5≤burn := by
  by_contra invalid
  have bad : threshold≤1 ∨ burn<5 := by omega
  obtain ⟨err,rejected⟩ := constructorRejectedTree c before sender value question token threshold burn T B bad
  have observed : observeConstruction c before sender value question token threshold burn responder=
      some (.reverted before err) := by
    unfold observeConstruction
    rw [rejected]
    rfl
  rw [success] at observed
  cases observed

end Uni01.Genesis

open Lean in
run_cmd
  for name in #[``Uni01.Genesis.constructorInitialFrame,``Uni01.Genesis.constructorRejectedTree,
      ``Uni01.Genesis.successfulConstructionBounds] do
    for dep in ← collectAxioms name do
      unless #[``propext,``Classical.choice,``Quot.sound].contains dep ||
          (dep.components.contains `_native && dep.components.contains `native_decide &&
            match (← getEnv).find? dep with
            | some (.axiomInfo info) => info.type.isAppOfArity ``Eq 3 &&
                info.type.getArg! 0 == .const ``Bool [] && info.type.getArg! 2 == .const ``Bool.true []
            | _ => false) do
        throwError "Unexpected public-constructor axiom {dep}"
#print axioms Uni01.Genesis.successfulConstructionBounds

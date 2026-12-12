import Rep039SignedEntryWf
open SolidCore.Solidity SolidCore.Solidity.Source Inv32Division
namespace Rep039.SignedSelector
open Rep039.Auth Inv39.Auth
open Inv39
def selector (receive_ : Bool) : Nat := if receive_ then 4015374022 else 3824031246

set_option maxHeartbeats 0 in
theorem selectorFound (receive_ : Bool) : model.core.findFunctionBySelector? (selector receive_)=model.core.findFunctionByName? (publicName receive_) := by
  let p := fun (f : FunctionDef) => match f.selector? with | some value=>wordEq value (selector receive_) | none=>false
  let q := fun (f : FunctionDef) => f.name==(publicName receive_)
  have checked : model.core.functions.all (fun f=>p f==q f)=true := by cases receive_ <;> native_decide
  have same : ∀ f∈model.core.functions,p f=q f := by simpa only [beq_iff_eq] using List.all_eq_true.mp checked
  have congruent (xs : List FunctionDef) (h : ∀ f∈xs,p f=q f) : xs.find? p=xs.find? q := by
    induction xs with
    | nil => rfl
    | cons f rest ih =>
      simp only [List.find?_cons]
      rw [h f (by simp)]
      split
      · rfl
      · exact ih (fun x hx=>h x (by simp [hx]))
  exact congruent _ same

set_option maxHeartbeats 0 in
theorem selectorEqualsName (receive_ : Bool) (fuel : Nat) (c : Context) (s : State) (p : Payment) :
    TypeCheck.CheckedContract.callTargetWithContext? fuel model (.selector (selector receive_)) c s (signedArgs p)=
      TypeCheck.CheckedContract.callTargetWithContext? fuel model (.name (publicName receive_)) c s (signedArgs p) := by
  obtain ⟨f,found,params,returns,_⟩ := wrapperLinked receive_
  have frame : f.initialFrame? (signedArgs p)=some (signedFrame p) := by
    unfold FunctionDef.initialFrame? FunctionDef.returnDefaultBindings
    rw [params,returns]
    simp [BindingDecl.bindArgs?,BindingDecl.bindArg?,Ty.coerceValue?,signedArgs,signedFrame,signedParams]
  have byName := Rep039.Burn.resolve model f (publicName receive_) (signedArgs p) _ found frame
  have bySelector : model.core.resolveCallFunction? (.selector (selector receive_)) (signedArgs p)=some f := (selectorFound receive_).trans found
  unfold TypeCheck.CheckedContract.callTargetWithContext?
  rw [byName,bySelector]
end Rep039.SignedSelector

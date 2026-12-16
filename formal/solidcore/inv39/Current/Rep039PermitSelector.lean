import Rep039PermitBooks
open SolidCore.Solidity SolidCore.Solidity.Source Inv32Division
namespace Rep039.PermitSelector
open Rep039.Auth Inv39.Auth
open Inv39
abbrev selector : Nat := 3573918927

theorem selectorFound : model.core.findFunctionBySelector? selector=model.core.findFunctionByName? "permit" := by
  let p := fun (f : FunctionDef) => match f.selector? with | some value=>wordEq value selector | none=>false
  let q := fun (f : FunctionDef) => f.name=="permit"
  have checked : model.core.functions.all (fun f=>p f==q f)=true := by native_decide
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

theorem selectorEqualsName (fuel : Nat) (c : Context) (s : State) (owner spender amount deadline vv rr ss : Nat) :
    TypeCheck.CheckedContract.callTargetWithContext? fuel model (.selector selector) c s (permitArgs owner spender amount deadline vv rr ss)=
      TypeCheck.CheckedContract.callTargetWithContext? fuel model (.name "permit") c s (permitArgs owner spender amount deadline vv rr ss) := by
  obtain ⟨f,found,params,returns,_⟩ := permitLinked
  have frame : f.initialFrame? (permitArgs owner spender amount deadline vv rr ss)=
      some (permitFrame owner spender amount deadline vv rr ss) := by
    unfold FunctionDef.initialFrame? FunctionDef.returnDefaultBindings
    rw [params,returns]
    simp [BindingDecl.bindArgs?,BindingDecl.bindArg?,Ty.coerceValue?,permitArgs,permitFrame,permitParams]
  have byName := Rep039.Burn.resolve model f "permit" (permitArgs owner spender amount deadline vv rr ss) _ found frame
  have bySelector : model.core.resolveCallFunction? (.selector selector) (permitArgs owner spender amount deadline vv rr ss)=some f := selectorFound.trans found
  unfold TypeCheck.CheckedContract.callTargetWithContext?
  rw [byName,bySelector]
end Rep039.PermitSelector

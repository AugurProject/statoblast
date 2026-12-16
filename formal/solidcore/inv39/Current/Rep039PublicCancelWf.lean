import Rep039CancelBodyWf
import Rep039CancelShape
import Rep039PublicCancel
import Rep039WfEntry
open SolidCore.Solidity SolidCore.Solidity.Source
namespace Rep039.Auth
open Inv39 Inv39.Auth
theorem actualCancellationWf (c : Context) (s after : State) (o nonce v rr ss : Nat) (out : List Source.Value)
    (wf : StorageMap.WF s.storage) (tf : StorageMap.WF s.transient) (noValue : c.value=0)
    (run : TypeCheck.CheckedContract.callTargetWithContext? 50000 model (.name "cancelAuthorization") c s
      (cancelArgs o nonce v rr ss)=some (.returned after out)) :
    TwinWf after := by
  obtain ⟨f,found,ps,rs,hash,sig,body,hashOK,sigOK⟩ := cancelLinked
  let fr := cancelFrame o nonce v rr ss
  let first := (CheckedWordCall.initial c s).withFrame fr
  have frame : f.initialFrame? (cancelArgs o nonce v rr ss)=some fr := by
    unfold FunctionDef.initialFrame? FunctionDef.returnDefaultBindings
    rw [ps,rs]; simp [fr,cancelFrame,cancelParams,cancelArgs,BindingDecl.bindArgs?,BindingDecl.bindArg?,Ty.coerceValue?]
  have safe : safeEnv first.locals := by
    intro frame h; change frame∈[fr] at h; obtain rfl := List.mem_singleton.mp h
    intro p mem; rcases p with ⟨k,x⟩; apply Or.inr
    simp [fr,cancelFrame] at mem; rcases mem with ⟨rfl,rfl⟩|⟨rfl,rfl⟩|⟨rfl,rfl⟩|⟨rfl,rfl⟩|⟨rfl,rfl⟩ <;> trivial
  apply entryWf s after c f _ _ out fr 50000 found frame (by simp [FunctionDef.acceptsValue,noValue,wordEq]) _ run
  rw [body]; exact cancelExecutionWf 49993 o nonce c first hash sig wf tf (.inr rfl) safe rfl rfl hashOK sigOK
end Rep039.Auth

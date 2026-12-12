import Rep039PublicPermit
import Rep039PermitExactPublic
import Rep039PermitExecutionWf
import Rep039PermitLink
import Rep039WfEntry
open SolidCore.Solidity SolidCore.Solidity.Source Inv32Division
namespace Rep039.Auth
open Inv39 Inv39.Auth
theorem actualPermitWf (c : Context) (s after : State) (o sp v deadline vv rr ss : Nat) (out : List Source.Value)
    (ow : o<2^160) (sw : sp<2^160) (vf : v<R) (df : deadline<R) (byte : vv<256)
    (wf : StorageMap.WF s.storage) (tf : StorageMap.WF s.transient) (noValue : c.value=0)
    (fields : c.storageFields=model.core.context.storageFields) (events : c.eventDecls=model.core.context.eventDecls)
    (run : TypeCheck.CheckedContract.callTargetWithContext? 50000 model (.name "permit") c s
      (permitArgs o sp v deadline vv rr ss)=some (.returned after out)) :
    TwinWf after := by
  obtain ⟨f,found,ps,rs,cond,hash,sig,body,condOK,hashOK,sigOK⟩ := permitLinked
  let fr := permitFrame o sp v deadline vv rr ss
  let first := (CheckedWordCall.initial c s).withFrame fr
  have frame : f.initialFrame? (permitArgs o sp v deadline vv rr ss)=some fr := by
    unfold FunctionDef.initialFrame? FunctionDef.returnDefaultBindings
    rw [ps,rs]; simp [fr,permitFrame,permitParams,permitArgs,BindingDecl.bindArgs?,BindingDecl.bindArg?,Ty.coerceValue?]
  have safe : safeEnv first.locals := by
    intro frame h; change frame∈[fr] at h; obtain rfl := List.mem_singleton.mp h
    intro p mem; rcases p with ⟨k,x⟩; apply Or.inr
    simp [fr,permitFrame] at mem; rcases mem with ⟨rfl,rfl⟩|⟨rfl,rfl⟩|⟨rfl,rfl⟩|⟨rfl,rfl⟩|⟨rfl,rfl⟩|⟨rfl,rfl⟩|⟨rfl,rfl⟩ <;> trivial
  apply entryWf s after c f _ _ out fr 50000 found frame (by simp [FunctionDef.acceptsValue,noValue,wordEq]) _ run
  rw [body]
  apply Fold.weaken (permitExecutionWf 49985 o sp v deadline vv c first cond hash sig ow sw vf df byte wf tf safe rfl rfl rfl rfl rfl condOK hashOK sigOK fields events)
  intro result kept
  cases result <;> first | exact kept.2 | exact kept
theorem actualPermitExactWf (c : Context) (s after : State) (o sp v deadline vv rr ss : Nat) (out : List Source.Value)
    (ow : o<2^160) (sw : sp<2^160) (vf : v<R) (df : deadline<R) (byte : vv<256)
    (wf : StorageMap.WF s.storage) (tf : StorageMap.WF s.transient) (noValue : c.value=0)
    (fields : c.storageFields=model.core.context.storageFields) (events : c.eventDecls=model.core.context.eventDecls)
    (run : TypeCheck.CheckedContract.callTargetWithContext? 50000 model (.name "permit") c s
      (permitArgs o sp v deadline vv rr ss)=some (.returned after out)) :
    permittedExactSlots c s o sp v after ∧ TwinWf after :=
  ⟨actualPermitExact c s after o sp v deadline vv rr ss out ow sw vf df byte wf tf noValue fields events run,actualPermitWf c s after o sp v deadline vv rr ss out ow sw vf df byte wf tf noValue fields events run⟩

theorem twinReadBound (s : State) (wf : TwinWf s) (key : Nat) :
    s.loadSlot key<R ∧ s.loadTransientSlot key<R := by
  refine ⟨Rep039.StorageWords.readBound s wf.1 key,?_⟩
  have bounded := Rep039.StorageWords.readBound {s with storage:=s.transient} wf.2 key
  exact bounded
end Rep039.Auth

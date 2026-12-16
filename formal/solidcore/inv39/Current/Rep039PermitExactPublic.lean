import Rep039PermitExactBody
import Rep039PublicPermit
import Rep039PermitLink
import Rep039ObservedEntry
open SolidCore.Solidity SolidCore.Solidity.Source Inv32Division
namespace Rep039.Auth
open Inv39 Inv39.Auth
theorem actualPermitExact (c : Context) (s after : State) (o sp v deadline vv rr ss : Nat) (out : List Source.Value)
    (ow : o<2^160) (sw : sp<2^160) (vf : v<R) (df : deadline<R) (byte : vv<256)
    (wf : StorageMap.WF s.storage) (tf : StorageMap.WF s.transient) (noValue : c.value=0)
    (fields : c.storageFields=model.core.context.storageFields) (events : c.eventDecls=model.core.context.eventDecls)
    (run : TypeCheck.CheckedContract.callTargetWithContext? 50000 model (.name "permit") c s
      (permitArgs o sp v deadline vv rr ss)=some (.returned after out)) :
    permittedExactSlots c s o sp v after := by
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
  let P := fun physical : StorageMap=>permittedExactSlots c s o sp v {s with storage:=physical}
  apply entryStorage P s after c f _ _ out fr 50000 found frame (by simp [FunctionDef.acceptsValue,noValue,wordEq]) _ run
  rw [body]; exact permitExecutionExact 49985 o sp v deadline vv c first cond hash sig ow sw vf df byte wf tf safe rfl rfl rfl rfl rfl condOK hashOK sigOK fields events

theorem exactToCoarse (c : Context) (base post : State) (owner spender value : Nat)
    (effects : permittedExactSlots c base owner spender value post) : permittedSlots base owner spender value post :=
  ⟨base.loadSlot (nonceSlot owner)+1,effects.1⟩
theorem nonceReadExact (c : Context) (base post : State) (owner spender value : Nat)
    (distinct : Shared.norm (Rep039.Allowance.slot owner spender)≠Shared.norm (nonceSlot owner))
    (effects : permittedExactSlots c base owner spender value post) :
    post.loadSlot (nonceSlot owner)=Shared.norm (base.loadSlot (nonceSlot owner)+1) ∧
      (c.checked=true → base.loadSlot (nonceSlot owner)+1<R) := by
  have changed := loadChanged base (nonceSlot owner) ((base.loadSlot (nonceSlot owner)+1)%R) (Nat.mod_lt _ (by decide))
  rw [storeNorm] at changed
  have kept := loadUnchanged (base.storeSlot (nonceSlot owner) (base.loadSlot (nonceSlot owner)+1))
    (Rep039.Allowance.slot owner spender) value (nonceSlot owner) distinct
  exact ⟨(effects.1 (nonceSlot owner)).trans (kept.trans changed),effects.2⟩

theorem checkedNonceRead (c : Context) (base post : State) (owner spender value : Nat)
    (checked : c.checked=true)
    (distinct : Shared.norm (Rep039.Allowance.slot owner spender)≠Shared.norm (nonceSlot owner))
    (effects : permittedExactSlots c base owner spender value post) :
    post.loadSlot (nonceSlot owner)=base.loadSlot (nonceSlot owner)+1 ∧ base.loadSlot (nonceSlot owner)+1<R := by
  obtain ⟨read,bounded⟩ := nonceReadExact c base post owner spender value distinct effects
  have fits := bounded checked
  exact ⟨read.trans (Nat.mod_eq_of_lt fits),fits⟩
end Rep039.Auth

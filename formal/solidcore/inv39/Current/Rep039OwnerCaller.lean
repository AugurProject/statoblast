import Rep039OwnerWrapper
import Rep039DenyEntry
open SolidCore.Solidity SolidCore.Solidity.Source Inv32Division
namespace Rep039.Ownership
open Inv39

def method (mint_ : Bool) := if mint_ then "mint" else "burn"
def effect (mint_ : Bool) := if mint_ then Rep039.Mint.effects.value else Rep039.Burn.effects.value

theorem methodLinked (mint_ : Bool) : ∃ f,model.core.findFunctionByName? (method mint_)=some f ∧
    f.params=[⟨"account",.address,false⟩,⟨"valueAttoRep",.uint256,false⟩] ∧ f.returns=[] ∧ f.body=guarded (effect mint_) := by
  cases mint_ with
  | false=>
    obtain ⟨f,found,params,returns,body⟩ := Rep039.Burn.linked
    exact ⟨f,found,params,returns,body.trans (by rfl)⟩
  | true=>
    obtain ⟨f,found,params,returns,body⟩ := Rep039.Mint.linked
    exact ⟨f,found,params,returns,body.trans (by rfl)⟩

theorem publicWrongCaller (mint_ : Bool) (s : State) (sender self addr val owner : Nat)
    (fit : val<R) (senderFit : sender<R) (ownerFit : owner<R) (neq : sender≠owner)
    (stored : s.immutable? "zoltar"=some (.word owner)) :
    TypeCheck.CheckedContract.callTargetWithContext? 50000 model (.name (method mint_)) (Rep039.Burn.callContext sender self) s [.word addr,.word val]=
      some (.reverted s (.error "ReputationToken caller must be the Zoltar contract")) := by
  obtain ⟨f,found,params,returns,body⟩ := methodLinked mint_
  let c := Rep039.Burn.callContext sender self
  let r := CheckedWordCall.initial c s
  let frame := [("account",Source.Value.word addr),("valueAttoRep",.word val)]
  have args : f.initialFrame? [.word addr,.word val]=some frame := by
    unfold FunctionDef.initialFrame? FunctionDef.returnDefaultBindings
    rw [params,returns]
    simp [frame,BindingDecl.bindArgs?,BindingDecl.bindArg?,Ty.coerceValue?]
  have ok : f.acceptsValue c.value := by simp [c,Rep039.Burn.callContext,FunctionDef.acceptsValue,Contract.context,wordEq]
  apply Rep039.Entry.denied s c f (method mint_) _ frame 50000 found args ok (entry r addr val) (.error "ReputationToken caller must be the Zoltar contract")
  rw [body]
  exact wrapperDenied 49995 c r addr val owner (effect mint_) fit senderFit rfl ownerFit neq stored

theorem callerFromSuccess (mint_ : Bool) (s post : State) (sender self addr val owner : Nat) (out : List Source.Value)
    (fit : val<R) (senderFit : sender<R) (ownerFit : owner<R)
    (stored : s.immutable? "zoltar"=some (.word owner))
    (actual : TypeCheck.CheckedContract.callTargetWithContext? 50000 model (.name (method mint_)) (Rep039.Burn.callContext sender self) s [.word addr,.word val]=some (.returned post out)) :
    sender=owner := by
  by_contra neq
  have denied := publicWrongCaller mint_ s sender self addr val owner fit senderFit ownerFit neq stored
  rw [actual] at denied
  cases denied

theorem authorizationFromSuccess (mint_ : Bool) (s post : State) (sender self addr val owner : Nat) (out : List Source.Value)
    (fit : val<R) (senderFit : sender<R) (ownerFit : owner<R)
    (stored : s.immutable? "zoltar"=some (.word owner))
    (actual : TypeCheck.CheckedContract.callTargetWithContext? 50000 model (.name (method mint_)) (Rep039.Burn.callContext sender self) s [.word addr,.word val]=some (.returned post out)) :
    s.immutable? "zoltar"=some (.word sender) := by
  rw [callerFromSuccess mint_ s post sender self addr val owner out fit senderFit ownerFit stored actual]
  exact stored
end Rep039.Ownership

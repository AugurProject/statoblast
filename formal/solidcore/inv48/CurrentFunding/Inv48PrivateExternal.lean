import Inv48PrivateSyntax
open SolidCore.Solidity.Source EvmCompiler.Simulation
namespace Inv48.PrivateFrame
open Inv48.MainExecution Inv48.OperationsPrefix
set_option maxRecDepth 262144
set_option maxHeartbeats 12000000

def externalReply (ty : Ty) (fuel : Nat) (t : FunctionTable) (c : Context) (r : Runtime)
    (response : LowLevelCallResult × State) : SolI Result :=
  let rr := ({r with state := response.2}).recordExternalInteraction (.lowLevelCall response.1)
  if response.1.success then
    match abiDecodeValuesExcept? [ty] (response.1.output.map normByte) with
    | .ok decoded =>
      if AbiCleanups.acceptOrUnspecified [.none] decoded then
        match BindingDecl.bindArgs? [⟨"__ext0",ty,false⟩] decoded with
        | some frame => do
          let result ← Stmt.eval fuel t c (rr.withFrame frame)
            (.assign (.var "_sol_hoist_0") (.var "__ext0"))
          pure (result.mapRuntime Runtime.popScope)
        | none => pure (.reverted rr RevertData.typeMismatch)
      else pure (.reverted rr RevertData.empty)
    | .error err => pure (.reverted rr err)
  else pure (.reverted rr (.fromRawBytes (response.1.output.map normByte)))

def externalStmt (ty : Ty) (target data : Expr) : Stmt :=
  .tryExternalCall .staticcall target data (.word 0) none false false
    [⟨"__ext0",ty,false⟩] [.none] (.assign (.var hoist) (.var "__ext0")) []

theorem singleBinding (ty : Ty) (values : List Value) (frame : Frame)
    (bound : BindingDecl.bindArgs? [⟨"__ext0",ty,false⟩] values = some frame) :
    ∃ value, frame = [("__ext0",value)] := by
  cases values with
  | nil => contradiction
  | cons v vs =>
    simp only [BindingDecl.bindArgs?,BindingDecl.bindArg?] at bound
    cases coerced : ty.coerceValue? v with
    | none => simp [coerced] at bound
    | some value =>
      cases vs <;> simp only [coerced,BindingDecl.bindArgs?,Bind.bind,Option.bind] at bound
      · cases bound; exact ⟨value,rfl⟩
      · contradiction

theorem replyLocals (ty : Ty) (n : Nat) (t : FunctionTable) (c : Context)
    (r final : Runtime) (tail : Frame) (rest : LocalEnv)
    (shape : r.locals = ((hoist,.word 0)::tail)::rest)
    (response : LowLevelCallResult × State) (trace : Interaction.Transcript)
    (run : ExecutesOK (externalReply ty (n+1) t c r response)
      trace (.normal final)) :
    ∃ value, final.locals = ((hoist,value)::tail)::rest := by
  unfold externalReply at run
  split at run
  next success =>
    split at run
    next decoded decode =>
      split at run
      next accepted =>
        split at run
        next frame bound =>
          obtain ⟨value,rfl⟩ := singleBinding ty decoded frame bound
          obtain ⟨out,before,after,joined,assigned,last⟩ := bindSuccessful _ _ _ _ run
          have h := pureResult _ _ _ last
          cases out <;> simp only [Result.mapRuntime] at h
          all_goals try { cases h.2 }
          case normal inner =>
            cases h.2
            obtain ⟨v,write⟩ := assignVar n t c _ inner hoist "__ext0" 0
              (by simp [Runtime.withFrame,Runtime.recordExternalInteraction,
                Runtime.lookupLocal?,shape,hoist,LocalEnv.lookup?,Frame.lookup?]) before assigned
            obtain ⟨out,eq⟩ := assignSecond _ inner hoist 0 [("__ext0",value)] tail rest
              (by simp [Frame.lookup?,hoist])
              (by simp [Runtime.withFrame,Runtime.recordExternalInteraction,shape]) v write
            exact ⟨out,by simp [Runtime.popScope,eq]⟩
        next bad => have h := pureResult _ _ _ run; cases h.2
      next bad => have h := pureResult _ _ _ run; cases h.2
    next err decode => have h := pureResult _ _ _ run; cases h.2
  next failed => have h := pureResult _ _ _ run; cases h.2

theorem externalLocals (ty : Ty) (target data : Expr) (n : Nat) (t : FunctionTable) (c : Context)
    (r final : Runtime) (tail : Frame) (rest : LocalEnv)
    (shape : r.locals = ((hoist,.word 0)::tail)::rest) (trace : Interaction.Transcript)
    (targetSafe : Frozen r (Expr.eval c r target))
    (dataSafe : Frozen r (Expr.eval c r data))
    (run : ExecutesOK (Stmt.eval (n+2) t c r (externalStmt ty target data)) trace (.normal final)) :
    ∃ value, final.locals = ((hoist,value)::tail)::rest := by
  obtain ⟨targetValue,targetEq⟩ := foldedFrozen c r target targetSafe
  obtain ⟨payload,payloadEq⟩ := foldedFrozen c r data dataSafe
  change ExecutesOK (Stmt.eval (n+2) t c r (.tryExternalCall .staticcall
    target data (.word 0) none false false
    [⟨"__ext0",ty,false⟩] [.none] (.assign (.var hoist) (.var "__ext0")) []))
    trace (.normal final) at run
  rw [Stmt.eval] at run
  dsimp only at run
  rw [targetEq] at run
  cases targetValue with
  | error err => have h := pureResult _ _ _ run; cases h.2
  | ok target =>
    simp only [Except.map] at run
    cases word : target.expectWord with
    | error err => rw [word] at run; have h := pureResult _ _ _ run; cases h.2
    | ok target =>
      rw [word] at run
      have zero : (.word 0 : Expr).evalWithRuntimeByContext c r = .ok (.word 0,r) := rfl
      simp only [zero,Value.expectWord] at run
      rw [payloadEq] at run
      cases payload with
      | error err => have h := pureResult _ _ _ run; cases h.2
      | ok payload =>
        simp only [Except.map] at run
        cases bytes : payload.asBytes? with
        | none => simp only [bytes] at run; have h := pureResult _ _ _ run; cases h.2
        | some bytes =>
          simp only [bytes] at run
          split at run
          next rejected => have h := pureResult _ _ _ run; cases h.2
          next allowed =>
            obtain ⟨response,before,after,_,_,reply⟩ := bindSuccessful _ _ _ _ run
            have noCatch (raw : List Byte) : TryCatchClause.findMatch? raw [] = none := by
              unfold TryCatchClause.findMatch?
              cases revertClassify raw <;> rfl
            simp only [noCatch,List.map_cons,List.map_nil] at reply
            exact replyLocals ty n t c r final tail rest shape response after reply
end Inv48.PrivateFrame

#print axioms Inv48.PrivateFrame.singleBinding
#print axioms Inv48.PrivateFrame.replyLocals
#print axioms Inv48.PrivateFrame.externalLocals

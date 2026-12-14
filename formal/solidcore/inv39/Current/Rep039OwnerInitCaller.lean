import Rep039OwnerInitShape
open SolidCore.Solidity SolidCore.Solidity.Source Inv32Division Inv32FloorStart
namespace Rep039.Ownership
open Inv39

private theorem keyCleanup (checked : Bool) (key : Nat) (fit : key<2^248) :
    uintCleanup? checked 248 (.word key)=.ok (.word key) := by
  have norm : Shared.norm key=key := Nat.mod_eq_of_lt (lt_trans fit (by decide : 2^248<R))
  norm_num at fit
  simp [uintCleanup?,uintCast?,Value.forceAbiLazy,Value.asStorageWord?,norm,
    Nat.not_le_of_gt fit,Nat.mod_eq_of_lt fit,Bind.bind,Except.bind]
private theorem cleanupWord (checked : Bool) (v : Nat) :
    uintCleanup? checked 256 (.word v)=.ok (.word (Shared.norm v)) := by
  have fit : Shared.norm v<2^256 := Nat.mod_lt _ (by decide)
  norm_num at fit
  have idem : Shared.norm (Shared.norm v)=Shared.norm v := Nat.mod_mod _ _
  simp [uintCleanup?,uintCast?,Value.forceAbiLazy,Value.asStorageWord?,Nat.not_le_of_gt fit,
    Nat.mod_eq_of_lt fit,idem,Bind.bind,Except.bind]
private theorem castRead (c : Context) (r : Runtime) (bits v out : Nat) (label : String)
    (read : r.lookupLocal? label=some (.word v)) (conv : uintCleanup? c.checked bits (.word v)=.ok (.word out)) :
    (Source.Expr.castOp .uintCleanup bits (.var label)).eval c r=pure (.word out,r) := by
  change Expr.evalFuel 3 c r _=_
  rw [Expr.evalFuel,Inv32Guards.readWord _ _ _ _ _ read]
  change ((liftM (uintCleanup? c.checked bits (.word v)) : SolI Source.Value) >>= fun x=>pure (x,r))=_
  rw [conv]
  rfl

theorem initializerWrongCaller (s : State) (sender self key cap number owner : Nat)
    (keyFit : key<2^248) (senderFit : sender<R) (ownerFit : owner<R) (neq : sender≠owner)
    (stored : s.immutable? "zoltar"=some (.word owner)) :
    TypeCheck.CheckedContract.callTargetWithContext? 50000 model (.name "initialize") (Rep039.Burn.callContext sender self) s [.word key,.word cap,.word number]=
      some (.reverted s (.error "ReputationToken caller must be the Zoltar contract")) := by
  obtain ⟨f,found,params,returns,tail,body⟩ := initLinked
  let c := Rep039.Burn.callContext sender self
  let base := CheckedWordCall.initial c s
  let raw := (base.withFrame (initFrame key cap number)).pushScope
  let one := (base.withFrame (initFrame key (Shared.norm cap) number)).pushScope
  let clean := (base.withFrame (initFrame key (Shared.norm cap) (Shared.norm number))).pushScope
  have keyStep := Inv32Assign.scalarCast 49998 model.core.table c raw raw "universeId_" key key _ _ _ rfl
    (castRead c raw 248 key key "universeId_" rfl (keyCleanup _ _ keyFit)) (Rep039.Auth.sameParam raw "universeId_" key rfl)
  have capStep := Inv32Assign.scalarCast 49998 model.core.table c raw one "totalTheoreticalSupplyAttoRep_" cap (Shared.norm cap) _ _ _ rfl
    (castRead c raw 256 cap (Shared.norm cap) "totalTheoreticalSupplyAttoRep_" rfl (cleanupWord _ _)) (by
      simp [raw,one,initFrame,Runtime.assignLocal?,Runtime.lookupLocal?,Runtime.withFrame,Runtime.pushScope,
        LocalEnv.lookup?,Source.Frame.lookup?,LocalEnv.assign?,Source.Frame.assign?,Value.coerceLike?])
  have repStep := Inv32Assign.scalarCast 49998 model.core.table c one clean "repNumber_" number (Shared.norm number) _ _ _ rfl
    (castRead c one 256 number (Shared.norm number) "repNumber_" rfl (cleanupWord _ _)) (by
      simp [one,clean,initFrame,Runtime.assignLocal?,Runtime.lookupLocal?,Runtime.withFrame,Runtime.pushScope,
        LocalEnv.lookup?,Source.Frame.lookup?,LocalEnv.assign?,Source.Frame.assign?,Value.coerceLike?])
  let err := RevertData.error "ReputationToken caller must be the Zoltar contract"
  let inner := clean.pushScope.pushScope
  have guard := notAuthorized c model.core.table inner 49996 rfl senderFit owner ownerFit neq stored
  have modifier := Inv32Revert.blockRevert 49997 model.core.table c clean.pushScope inner _ err
    (Inv32Revert.stop _ _ _ _ _ _ [.captureReturn [] tail] _ guard)
  have group := Inv32Revert.blockRevert 49998 model.core.table c clean inner.popScope _ err
    (Inv32Revert.stop _ _ _ _ _ _ [] _ modifier)
  have evaluated := Inv32Revert.blockRevert 49999 model.core.table c (base.withFrame (initFrame key cap number)) inner.popScope.popScope _ err
    ((seqStep _ _ _ _ _ _ _ keyStep).trans ((seqStep _ _ _ _ _ _ _ capStep).trans ((seqStep _ _ _ _ _ _ _ repStep).trans (Inv32Revert.stop _ _ _ _ _ _ [] _ group))))
  have frame : f.initialFrame? [.word key,.word cap,.word number]=some (initFrame key cap number) := by
    unfold FunctionDef.initialFrame? FunctionDef.returnDefaultBindings
    rw [params,returns]
    simp [initParams,initFrame,BindingDecl.bindArgs?,BindingDecl.bindArg?,Ty.coerceValue?]
  apply Rep039.Entry.denied s c f "initialize" _ _ 50000 found frame (by simp [c,Rep039.Burn.callContext,FunctionDef.acceptsValue,Contract.context,wordEq]) _ (.error "ReputationToken caller must be the Zoltar contract")
  rw [body]
  exact evaluated

theorem initializerCallerFromSuccess (s post : State) (sender self key cap number owner : Nat) (out : List Source.Value)
    (keyFit : key<2^248) (senderFit : sender<R) (ownerFit : owner<R)
    (stored : s.immutable? "zoltar"=some (.word owner))
    (actual : TypeCheck.CheckedContract.callTargetWithContext? 50000 model (.name "initialize") (Rep039.Burn.callContext sender self) s [.word key,.word cap,.word number]=some (.returned post out)) : sender=owner := by
  by_contra neq
  have denied := initializerWrongCaller s sender self key cap number owner keyFit senderFit ownerFit neq stored
  rw [actual] at denied
  cases denied
end Rep039.Ownership

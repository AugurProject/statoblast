import Rep039PublicCancelWf
import Rep039CancelBooks
import Inv32Revert
import Inv32QuoteGuard
open SolidCore.Solidity SolidCore.Solidity.Source Inv32Division
namespace Rep039.Auth
open Inv39 Inv39.Auth
private theorem cancelPureBind {α β : Type} (x : α) (k : α → SolI β) : (pure x >>= k)=k x := rfl

theorem flagValueOne (n o nonce : Nat) (c : Context) (r : Runtime) (owner : String)
    (pointer : r.lookupLocal? target=some ptr) (O : r.lookupLocal? owner=some (.word o))
    (N : r.lookupLocal? "nonce"=some (.fixedBytes 32 nonce)) (used : r.state.loadSlot (flagSlot o nonce)=1) :
    (flagExpr owner).evalFuel (n+5) c r=pure (.word 1,r) := by
  have read : (flagL o nonce).read c r=.ok (.word 1) := by
    simp only [flagL,ResolvedLValue.read,ResolvedLValue.readRaw,Runtime.loadStorageBasePath]
    rw [flagPath]
    dsimp only [Bind.bind,Except.bind]
    have value : r.state.loadStorageLayoutAt (flagSlot o nonce) (.scalar .bool)=.ok (.word 1) := by
      rw [State.loadStorageLayoutAt,StorageLayout.depth,State.loadStorageLayoutAtFuel]
      have one : Shared.norm 1=1 := by decide
      simp only [loadStorageWordAs,Ty.storageValueFromWord?,used,one]
      rfl
    rw [value]
    rfl
  unfold flagExpr
  rw [Expr.evalFuel]
  · have staticRoot : (mapExpr 1 owner).hasStorageRoot=false := rfl
    have known : (mapExpr 1 owner).hasStorageRefRoot r=true := by
      simp [mapExpr,fieldExpr,Expr.hasStorageRefRoot,ptrBase r pointer]
    simp only [staticRoot,Bool.false_eq_true,ite_false,known,ite_true]
    change (do let (loc,mid) ← Expr.resolveLValueFuel (n+4) c r (flagExpr owner); let v ← liftM (loc.read c mid); pure (v,mid))=_
    rw [flagPlaceResolved n o nonce c r owner pointer O N]
    simp only [cancelPureBind]
    change ((liftM ((flagL o nonce).read c r) : SolI Source.Value) >>= fun v=>pure (v,r))=_
    rw [read]
    rfl
  · intro name eq
    cases eq

theorem unusedReject (n o nonce : Nat) (c : Context) (t : FunctionTable) (r : Runtime) (owner : String)
    (pointer : r.lookupLocal? target=some ptr) (O : r.lookupLocal? owner=some (.word o))
    (N : r.lookupLocal? "nonce"=some (.fixedBytes 32 nonce)) (used : r.state.loadSlot (flagSlot o nonce)=1) :
    Stmt.eval (n+1) t c r (unusedFlag owner)=pure (.reverted r (.error "ERC3009 authorization already used")) := by
  have cond : (.unary .logicalNot (flagExpr owner) : Source.Expr).eval c r=pure (.word (boolWord false),r) := by
    change Expr.evalFuel (8+1) c r (.unary .logicalNot (flagExpr owner))=_
    rw [Expr.evalFuel,flagValueOne 3 o nonce c r owner pointer O N used]
    rfl
  exact Inv32QuoteGuard.requireEval n t c r _ false _ cond

theorem cancelExecutionUsed (n o nonce : Nat) (c : Context) (r : Runtime) (hash sig : Source.Stmt)
    (wf : StorageMap.WF r.state.storage) (tf : StorageMap.WF r.state.transient)
    (fresh : r.state.envWorld?=none ∨ r.state.worldMutatedSinceAdoption=true)
    (safe : safeEnv r.locals) (O : r.lookupLocal? "authorizer"=some (.word o))
    (N : r.lookupLocal? "nonce"=some (.fixedBytes 32 nonce)) (used : r.state.loadSlot (flagSlot o nonce)=1) :
    Fold.Ensures (Stmt.eval (n+7) model.core.table c r (cancelBody hash sig)) (normal (fun _=>False)) := by
  let w := watchFlag "authorizer"
  let P := fun _ : Runtime=>False
  have pro : ∀ s∈cancelPrologue,guards false w model.core.table c s := by
    intro s mem
    apply sigGuard
    apply List.all_eq_true.mp (show cancelPrologue.all (sigTerms w) by decide) s mem
  have inner : ∀ md,Relative w c r.pushScope md → Fold.Ensures
      (Stmt.eval (n+6) model.core.table c md (.block (binds++[unusedFlag "authorizer",hash,sig,declFlag "authorizer",logFlag "authorizer" "AuthorizationCanceled"]))) (normal P) := by
    intro mid prior
    apply inBlock (P:=P)
    · rw [bindThen n c mid.pushScope]
      let initial := boundRoot mid.pushScope
      have orig (k : String) (wk : w k=true) (dn : target≠k) (sn : result≠k) : initial.lookupLocal? k=r.lookupLocal? k := by
        simp only [initial,boundRoot,otherDeclared _ _ _ _ dn,otherDeclared _ _ _ _ sn,pushed]
        exact keepLocal prior k wk
      have atFlag : initial.state.loadSlot (flagSlot o nonce)=1 :=
        (echoSlots prior.world fresh wf tf _).trans used
      have reject := unusedReject (n+4) o nonce c model.core.table initial "authorizer" (justDeclared _ _ _)
        ((orig "authorizer" (by decide) (by decide) (by decide)).trans O)
        ((orig "nonce" (by decide) (by decide) (by decide)).trans N) atFlag
      rw [Inv32Revert.stop _ _ _ _ _ _ [hash,sig,declFlag "authorizer",logFlag "authorizer" "AuthorizationCanceled"] _ reject]
      exact Fold.pureValue _ _ trivial
    · exact fun _ h=>h
  unfold cancelBody
  apply inBlock (P:=P)
  · apply prefixSeq (w:=w) (n+6) r.pushScope (safeCons _ _ safe (by simp)) (by simp [Runtime.pushScope]) pro
    intro mid prior
    exact endWith _ _ _ _ _ (inner mid prior)
  · exact fun _ h=>h

theorem actualCancelUsedNoNormal (c : Context) (s post : State) (o nonce v rr ss : Nat) (out : List Source.Value)
    (wf : StorageMap.WF s.storage) (tf : StorageMap.WF s.transient) (noValue : c.value=0)
    (used : s.loadSlot (flagSlot o nonce)=1)
    (actual : TypeCheck.CheckedContract.callTargetWithContext? 50000 model (.name "cancelAuthorization") c s
      (cancelArgs o nonce v rr ss)=some (.returned post out)) : False := by
  obtain ⟨f,found,ps,rs,hash,sig,body,_,_⟩ := cancelLinked
  let fr := cancelFrame o nonce v rr ss
  let first := (CheckedWordCall.initial c s).withFrame fr
  have frame : f.initialFrame? (cancelArgs o nonce v rr ss)=some fr := by
    unfold FunctionDef.initialFrame? FunctionDef.returnDefaultBindings
    rw [ps,rs]
    simp [fr,cancelFrame,cancelParams,cancelArgs,BindingDecl.bindArgs?,BindingDecl.bindArg?,Ty.coerceValue?]
  have safe : safeEnv first.locals := by
    intro frame h
    change frame∈[fr] at h
    obtain rfl := List.mem_singleton.mp h
    intro p mem
    rcases p with ⟨k,x⟩
    apply Or.inr
    simp [fr,cancelFrame] at mem
    rcases mem with ⟨rfl,rfl⟩|⟨rfl,rfl⟩|⟨rfl,rfl⟩|⟨rfl,rfl⟩|⟨rfl,rfl⟩ <;> trivial
  apply entryStorage (fun _=>False) s post c f _ _ out fr 50000 found frame (by simp [FunctionDef.acceptsValue,noValue,wordEq]) _ actual
  rw [body]
  exact cancelExecutionUsed 49993 o nonce c first hash sig wf tf (.inr rfl) safe rfl rfl used

theorem cancellationCannotRepeat (firstContext nextContext : Context) (s mid post : State)
    (owner nonce v rr ss nextV nextR nextS : Nat) (firstOut nextOut : List Source.Value)
    (wf : StorageMap.WF s.storage) (tf : StorageMap.WF s.transient)
    (firstValue : firstContext.value=0) (nextValue : nextContext.value=0)
    (first : TypeCheck.CheckedContract.callTargetWithContext? 50000 model (.name "cancelAuthorization") firstContext s
      (cancelArgs owner nonce v rr ss)=some (.returned mid firstOut))
    (second : TypeCheck.CheckedContract.callTargetWithContext? 50000 model (.name "cancelAuthorization") nextContext mid
      (cancelArgs owner nonce nextV nextR nextS)=some (.returned post nextOut)) : False := by
  have used := (cancellationReadback firstContext s mid owner nonce v rr ss firstOut wf tf firstValue first).1
  have midWf := actualCancellationWf firstContext s mid owner nonce v rr ss firstOut wf tf firstValue first
  exact actualCancelUsedNoNormal nextContext mid post owner nonce nextV nextR nextS nextOut midWf.1 midWf.2 nextValue used second
end Rep039.Auth

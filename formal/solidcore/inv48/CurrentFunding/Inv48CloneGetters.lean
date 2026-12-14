import Inv48CloneBound
open SolidCore.Solidity SolidCore.Solidity.Source Inv32Division Inv32Shapes Inv03.Bodies
namespace Inv48.CurrentGetters
open Inv08 Inv08.MainClone CurrentClone
abbrev a0 := "_ic_arg_0"
abbrev a1 := "_ic_arg_1"
abbrev tmp := "_sol_hoist_0"
def universeKey := "__internal_universeId()#[]"
def poolKey := "__internal_securityPool()#[]"
def wordRet := "_ret___library_SecurityPoolBoundClones_word_0"
def poolRet := "_ret___library_SecurityPoolBoundClones_boundAddress_0"
def universeView := "#view42351"
def poolView := "#view42336"
def three := Expr_ternary (num 1) (num 3) (num 3)
def steps (ty : Pattern Source.Ty) (slot : Nat) (key wr : String) :=
  [decl a0 (Option_some (num slot)),decl a1 (Option_some three),Stmt_varDecl ty (lit wr) Option_none,
   Stmt_captureReturn (seq [lit wr]) (Stmt_internalCall (seq [lit wr]) (lit key) (seq [varP a0,varP a1])),
   assign tmp (varP wr)]
def getter (ty : Pattern Source.Ty) (slot : Nat) (key wr view : String) (viewExpr retExpr : Pattern Source.Expr) :=
  block [Stmt_skip,block [block [Stmt_varDecl ty (lit tmp) Option_none,
    block (steps ty slot key wr),Stmt_varDecl ty (lit view) (Option_some viewExpr),ret retExpr]]]
def universeBody := getter Ty_uint256 1 wordKey wordRet universeView
  (clean (convert 256 (varP tmp))) (convert 248 (wvar universeView))
def poolBody := getter addressTy 0 CurrentBound.key poolRet poolView (varP tmp) (varP poolView)
def entry (r : Runtime) := r.withFrame [("_ret0",.word 0)]
def root (r : Runtime) := (entry r).pushScope.pushScope.pushScope
def named (r : Runtime) (v : Nat) := (root r).declareLocal tmp (.word v)
def arg0 (r : Runtime) (slot : Nat) := (named r 0).pushScope.declareLocal a0 (.word slot)
def args (r : Runtime) (slot : Nat) := (arg0 r slot).declareLocal a1 (.word 3)
def result (r : Runtime) (slot : Nat) (wr : String) (v w : Nat) :=
  ((named r v).pushScope.declareLocal a0 (.word slot)).declareLocal a1 (.word 3) |>.declareLocal wr (.word w)
def returned (r : Runtime) (view : String) (v : Nat) := (named r v).declareLocal view (.word v)
macro "current_getter_write" : tactic => `(tactic|
  simp [returned,result,args,arg0,named,root,entry,a0,a1,wordRet,poolRet,universeView,poolView,tmp,
    internalCallAssign,Runtime.assignNamedValuesRef?,Runtime.assignLocalRefAware?,
    Runtime.assignLocal?,Runtime.lookupLocal?,Runtime.declareLocal,Runtime.withFrame,Runtime.pushScope,
    LocalEnv.declare,LocalEnv.lookup?,LocalEnv.assign?,Frame.lookup?,Frame.assign?,Value.coerceLike?,
    post,bytes,Runtime.allocMemory])

/-- The wrapper executes its literal arguments and propagates the callee's fresh allocation.
The generic callee premise is discharged by `word` or `boundAddress` below. -/
theorem wrapper (ty : Pattern Source.Ty) (slot : Nat) (key wr view : String) (ve re : Pattern Source.Expr)
    (n : Nat) (t : FunctionTable) (c : Context) (r : Runtime) (v out : Nat)
    (distinct : wr ≠ tmp) (slotFit : slot<R) (zero : ty.value.defaultValue=.word 0)
    (coerce : ty.value.coerceValue? (.word v)=some (.word v))
    (callee : Stmt.eval (n+49) t c (result r slot wr 0 0)
      (.internalCall [wr] key [.var a0,.var a1]) =
      internalCallAssign (post c (result r slot wr 0 0)) [wr] [.word v])
    (store : internalCallAssign (post c (result r slot wr 0 0)) [wr] [.word v]=
      pure (.normal (result (post c r) slot wr 0 v)))
    (copy : (result (post c r) slot wr 0 v).assignLocal? tmp (.word v)=
      some (result (post c r) slot wr v v))
    (viewRead : ve.value.eval c (named (post c r) v)=pure (.word v,named (post c r) v))
    (retRead : Source.Expr.evalReturnValue c (returned (post c r) view v) re.value=
      pure (.word out,returned (post c r) view v)) :
    Stmt.eval (n+54) t c (entry r) (getter ty slot key wr view ve re).value =
      pure (.returned (entry (post c r)) [.word out]) := by
  let pre := result r slot wr 0 0
  let quoted := result (post c r) slot wr 0 v
  let finish := result (post c r) slot wr v v
  have A := Inv32Hoist.declEval (n+49) t c (named r 0).pushScope a0 .uint256 (.word slot) slot
    (literal _ _ _ slotFit _ (Nat.le_succ _)) rfl
  have B := Inv32Hoist.declEval (n+49) t c (arg0 r slot) a1 .uint256 three.value 3
    (yes (other:=Source.Expr.word 3) (literal c _ 1 (by decide)) (literal c _ 3 (by decide)) _ (Nat.le_succ _)) rfl
  have Z : Stmt.eval (n+50) t c (args r slot) (.varDecl ty.value wr none)=pure (.normal pre) := by
    rw [Stmt.eval];dsimp only;rw [zero];rfl
  have C := Inv32Internal.capture _ _ _ _ _ [wr] _ (callee.trans store)
  have P := Inv32Temps.copy (n+49) t c quoted finish tmp wr 0 v
    (by simp [quoted,result,named,root,entry,Runtime.lookupLocal?,Runtime.declareLocal,Runtime.pushScope,LocalEnv.declare,LocalEnv.lookup?,Frame.lookup?,distinct,a0,a1,tmp]) (by simp [quoted,result,named,root,entry,Runtime.withFrame,Runtime.pushScope,Runtime.lookupLocal?,Runtime.declareLocal,LocalEnv.declare,LocalEnv.lookup?,Frame.lookup?]) copy
  have W : Stmt.eval (n+51) t c (named r 0) (block (steps ty slot key wr)).value =
      pure (.normal (named (post c r) v)) := by
    exact Inv32Hoist.block _ _ _ _ finish _ ((Inv32FloorStart.seqStep _ _ _ _ _ _ _ A).trans
      ((Inv32FloorStart.seqStep _ _ _ _ _ _ _ B).trans ((Inv32FloorStart.seqStep _ _ _ _ _ _ _ Z).trans
      ((Inv32FloorStart.seqStep _ _ _ _ _ _ _ C).trans ((Inv32FloorStart.seqStep _ _ _ _ _ _ [] P).trans
      (by rw [Stmt.evalList]))))))
  have D : Stmt.eval (n+51) t c (root r) (.varDecl ty.value tmp none)=pure (.normal (named r 0)) := by
    rw [Stmt.eval];dsimp only;rw [zero];rfl
  have V := Inv32Hoist.declEval (n+50) t c (named (post c r) v) view ty.value ve.value v viewRead coerce
  have R := Inv32CompareValues.retOne (n+50) t c (returned (post c r) view v) re.value out retRead
  have inner := Inv32FloorFastPath.blockReturned (n+51) t c (entry r).pushScope.pushScope
    (returned (post c r) view v) _ _
    ((Inv32FloorStart.seqStep _ _ _ _ _ _ _ D).trans ((Inv32FloorStart.seqStep _ _ _ _ _ _ _ W).trans
    ((Inv32FloorStart.seqStep _ _ _ _ _ _ _ V).trans (Inv32FloorFastPath.stop _ _ _ _ _ _ [] _ R))))
  have middle := Inv32FloorFastPath.blockReturned (n+52) t c (entry r).pushScope
    (returned (post c r) view v).popScope _ _ (Inv32FloorFastPath.stop _ _ _ _ _ _ [] _ inner)
  have S : Stmt.eval (n+53) t c (entry r).pushScope .skip=pure (.normal (entry r).pushScope) := by rw [Stmt.eval]
  exact Inv32FloorFastPath.blockReturned _ _ _ _ (returned (post c r) view v).popScope.popScope _ _
    ((Inv32FloorStart.seqStep _ _ _ _ _ _ _ S).trans (Inv32FloorFastPath.stop _ _ _ _ _ _ [] _ middle))

abbrev WordLinked (t : FunctionTable) := Inv32Library.LinkAt t wordKey
  [.word "index",.word "count"] [.word "value"] Inv08.MainClone.body.value
def BoundLinked (t : FunctionTable) := ∃ fn, t.lookup? CurrentBound.key=some fn ∧
  fn.params=[⟨"index",.uint256,false⟩,⟨"count",.uint256,false⟩] ∧
  fn.returns=[⟨"_ret0",.address,false⟩] ∧ fn.body=CurrentBound.body.value

theorem universeRun (t : FunctionTable) (linked : WordLinked t) (n : Nat) (c : Context) (r : Runtime)
    (size : (bytes c r).length=141) :
    Stmt.eval (n+54) t c (entry r) universeBody.value=
      pure (.returned (entry (post c r)) [.word (prefixWord (bytes c r) 77 32 % 2^248)]) := by
  let v := prefixWord (bytes c r) 77 32
  have fit : v<R := prefixWordBound _ _ _ (by decide)
  obtain ⟨fn,found,ps,rs,source⟩ := linked
  have C := CurrentClone.call 1 (by decide) t fn found ps rs source (n+6) c (result r 1 wordRet 0 0) a0 a1 [wordRet] rfl rfl size
  have read := ReleaseQuote.readClean (castBits (localReads c (named (post c r) v) tmp v rfl)
    256 (by decide) (by decide) fit) fit
  have clean := ReleaseQuote.readClean (localReads c (returned (post c r) universeView v) universeView v rfl) fit
  have casted : uintCast? 248 (.word v)=.ok (.word (v%2^248)) := by
    simp [uintCast?,Value.forceAbiLazy,Value.asStorageWord?,show Shared.norm v=v from Nat.mod_eq_of_lt fit,
      Bind.bind,Except.bind]
  have R : Source.Expr.evalReturnValue c (returned (post c r) universeView v)
      (convert 248 (wvar universeView)).value=pure (.word (v%2^248),returned (post c r) universeView v) := by
    change Source.Expr.evalFuel (_+1) _ _ (.castOp .uintCast 248 _) = _
    rw [Source.Expr.evalFuel]
    rw [show (wvar universeView).value = Source.Expr.castOp .uintCleanup 256 (.var universeView) from rfl,clean 3 (by decide)]
    change ((do let w ← liftM (uintCast? 248 (.word v));pure (w,returned (post c r) universeView v)) : SolI (Value × Runtime))=_
    rw [casted];rfl
  apply wrapper Ty_uint256 1 wordKey wordRet universeView _ _ n t c r v (v%2^248)
    (by decide) (by decide) (by change Source.Ty.defaultValue .uint256 = _; rw [Source.Ty.defaultValue]) rfl C
  · current_getter_write;rfl
  · current_getter_write
  · exact read _ (Nat.le_succ _)
  · exact R

theorem poolRun (t : FunctionTable) (wordLinked : WordLinked t) (linked : BoundLinked t)
    (n : Nat) (c : Context) (r : Runtime) (size : (bytes c r).length=141) :
    Stmt.eval (n+54) t c (entry r) poolBody.value=
      pure (.returned (entry (post c r)) [.word (prefixWord (bytes c r) 45 32 % 2^160)]) := by
  let v := prefixWord (bytes c r) 45 32 % 2^160
  obtain ⟨fn,found,ps,rs,source⟩ := linked
  have C := CurrentBound.call t wordLinked fn found ps rs source n c (result r 0 poolRet 0 0) a0 a1 [poolRet] rfl rfl size
  have coerce : Source.Ty.address.coerceValue? (.word v)=some (.word v) := by
    simp [Source.Ty.coerceValue?]
  have read := localReads c (named (post c r) v) tmp v rfl
  have ret : Source.Expr.evalReturnValue c (returned (post c r) poolView v) (.var poolView)=
      pure (.word v,returned (post c r) poolView v) := by
    rw [Source.Expr.evalReturnValue]
    have noRef : (returned (post c r) poolView v).lookupMemoryRef? poolView=none := rfl
    rw [noRef];exact localReads c _ poolView v rfl _ (Nat.le_succ _)
  apply wrapper addressTy 0 CurrentBound.key poolRet poolView _ _ n t c r v v
    (by decide) (by decide) (by change Source.Ty.defaultValue .address = _; rw [Source.Ty.defaultValue]) coerce C
  · current_getter_write;rfl
  · current_getter_write
  · exact read _ (Nat.le_succ _)
  · exact ret

/-- Call entry and return coercion restore the caller frame around a proved getter body. -/
theorem getterCall (t : FunctionTable) (fn : InternalFunction) (key : String) (ty : Source.Ty)
    (body : Source.Stmt) (value : Nat) (n : Nat) (c : Context) (r : Runtime) (targets : List String)
    (found : t.lookup? key=some fn) (ps : fn.params=[])
    (rs : fn.returns=[⟨"_ret0",ty,false⟩]) (source : fn.body=body)
    (zero : ty.defaultValue=.word 0) (coerce : ty.coerceValue? (.word value)=some (.word value))
    (run : Stmt.eval (n+54) t {c with checked:=true} (entry {r with locals:=[]}) body=
      pure (.returned (entry (post c {r with locals:=[]})) [.word value])) :
    Stmt.eval (n+55) t c r (.internalCall targets key [])=
      internalCallAssign (post c r) targets [.word value] := by
  let empty := {r with locals:=[]}
  let src := entry empty
  let dst := entry (post c empty)
  have args : Source.Expr.evalRefArgList c r []=pure ([],r) := rfl
  have enter : internalCallEnter? fn [] r=some (src,r.locals) := by
    unfold internalCallEnter? InternalFunction.initialFrame? InternalFunction.returnDefaultBindings
    rw [ps,rs]
    simp [BindingDecl.bindArgsRef?,BindingDecl.defaultBinding,zero,src,entry,empty,Runtime.withFrame]
  rw [←source] at run
  rw [Inv32Internal.call _ _ _ _ _ _ _ _ _ _ _ _ _ args found enter run]
  simp [internalCallFinish,rs,coerceReturnBindingsRef,coerceReturnBindingsRef.coerce,
    Runtime.derefMemoryValueDeep,Runtime.derefMemoryValueWithFuel,coerce,Bind.bind,Except.bind]
  rfl

theorem universeCall (t : FunctionTable) (linked : WordLinked t) (fn : InternalFunction)
    (found : t.lookup? universeKey=some fn) (ps : fn.params=[])
    (rs : fn.returns=[⟨"_ret0",.uint256,false⟩]) (source : fn.body=universeBody.value)
    (n : Nat) (c : Context) (r : Runtime) (targets : List String) (size : (bytes c r).length=141) :
    Stmt.eval (n+55) t c r (.internalCall targets universeKey [])=
      internalCallAssign (post c r) targets [.word (prefixWord (bytes c r) 77 32 % 2^248)] :=
  getterCall t fn universeKey .uint256 universeBody.value _ n c r targets found ps rs source
    (by rw [Source.Ty.defaultValue]) rfl (universeRun t linked n _ _ size)

theorem poolCall (t : FunctionTable) (wordLinked : WordLinked t) (linked : BoundLinked t)
    (fn : InternalFunction) (found : t.lookup? poolKey=some fn) (ps : fn.params=[])
    (rs : fn.returns=[⟨"_ret0",.address,false⟩]) (source : fn.body=poolBody.value)
    (n : Nat) (c : Context) (r : Runtime) (targets : List String) (size : (bytes c r).length=141) :
    Stmt.eval (n+55) t c r (.internalCall targets poolKey [])=
      internalCallAssign (post c r) targets [.word (prefixWord (bytes c r) 45 32 % 2^160)] :=
  getterCall t fn poolKey .address poolBody.value _ n c r targets found ps rs source
    (by rw [Source.Ty.defaultValue]) rfl (poolRun t wordLinked linked n _ _ size)
end Inv48.CurrentGetters

#print axioms Inv48.CurrentGetters.wrapper

#print axioms Inv48.CurrentGetters.universeRun

#print axioms Inv48.CurrentGetters.poolRun

#print axioms Inv48.CurrentGetters.getterCall

#print axioms Inv48.CurrentGetters.universeCall

#print axioms Inv48.CurrentGetters.poolCall

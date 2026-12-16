import Inv48CloneCall
open SolidCore.Solidity SolidCore.Solidity.Source Inv32Division Inv32Shapes Inv03.Bodies
namespace Inv48.CurrentBound
open Inv08 Inv08.MainClone
open CurrentClone

abbrev key := "__internal___library_SecurityPoolBoundClones_boundAddress(uint256,uint256)#[SolidCore.Solidity.Ty.uint 256, SolidCore.Solidity.Ty.uint 256]"
abbrev a0 := "_ic_arg_0"
abbrev a1 := "_ic_arg_1"
abbrev wr := "_ret___library_SecurityPoolBoundClones_word_0"
abbrev view := "#view4388"
def captured := Stmt_captureReturn (seq [lit wr])
  (Stmt_internalCall (seq [lit wr]) (lit wordKey) (seq [varP a0,varP a1]))
def wordSteps := [decl a0 (Option_some (wvar "index")),decl a1 (Option_some (wvar "count")),
  decl wr Option_none,captured,assign tmp (varP wr)]
def steps := [decl tmp Option_none,block wordSteps,decl view (Option_some (wvar tmp)),
  ret (convert 160 (varP view))]
def body := block [assign "index" (wvar "index"),assign "count" (wvar "count"),Stmt_skip,block [block steps]]
def value (c : Context) (r : Runtime) := prefixWord (bytes c r) 45 32
def address (c : Context) (r : Runtime) := value c r % 2^160

def frame : Frame := [("index",.word 0),("count",.word 3),("_ret0",.word 0)]
def entry (r : Runtime) := r.withFrame frame
def root (r : Runtime) := (entry r).pushScope.pushScope.pushScope
def named (r : Runtime) (v : Nat) := (root r).declareLocal tmp (.word v)
def arg0 (r : Runtime) (v : Nat) := (named r v).pushScope.declareLocal a0 (.word 0)
def args (r : Runtime) (v : Nat) := (arg0 r v).declareLocal a1 (.word 3)
def result (r : Runtime) (v w : Nat) := (args r v).declareLocal wr (.word w)
def returned (r : Runtime) (v : Nat) := (named r v).declareLocal view (.word v)
macro "current_bound_write" : tactic => `(tactic|
  simp [returned,result,args,arg0,named,root,entry,frame,a0,a1,wr,view,tmp,Inv32CeilFlags.h0,
    internalCallAssign,Runtime.assignNamedValuesRef?,Runtime.assignLocalRefAware?,
    Runtime.assignLocal?,Runtime.lookupLocal?,Runtime.declareLocal,Runtime.withFrame,Runtime.pushScope,
    LocalEnv.declare,LocalEnv.lookup?,LocalEnv.assign?,Frame.lookup?,Frame.assign?,Value.coerceLike?,
    post,bytes,Runtime.allocMemory])

theorem addressRead (c : Context) (r : Runtime) (e : Source.Expr) (v : Nat)
    (read : Inv40.Reads c r e v) (fit : v<R) :
    Inv40.Reads c r (.castOp .uintCast 160 e) (v%2^160) := by
  have casted : uintCast? 160 (.word v)=.ok (.word (v%2^160)) := by
    simp [uintCast?,Value.forceAbiLazy,Value.asStorageWord?,show Shared.norm v=v from Nat.mod_eq_of_lt fit,
      Bind.bind,Except.bind]
  intro n enough
  change e.orderFuel+1≤n at enough
  cases n with
  | zero => omega
  | succ n =>
    rw [Expr.evalFuel,read n (by omega)]
    simp only [bindPure]
    change (do let w ← liftM (uintCast? 160 (.word v));pure (w,r))=_
    rw [casted];rfl

set_option maxHeartbeats 1200000 in
theorem wordBlock (t : FunctionTable) (linked : Inv32Library.LinkAt t wordKey [.word "index",.word "count"] [.word "value"] Inv08.MainClone.body.value) (n : Nat) (c : Context) (r : Runtime) (size : (bytes c r).length=141) :
    Stmt.eval (n+45) t c (named r 0) (block wordSteps).value=
      pure (.normal (named (post c r) (value c r))) := by
  let v := value c r
  let pre := result r 0 0
  let quoted := result (post c r) 0 v
  let finish := result (post c r) v v
  have A := Inv32Temps.temp (n+43) t c (named r 0).pushScope a0 "index" 0 (by decide) rfl
  have B := Inv32Temps.temp (n+43) t c (arg0 r 0) a1 "count" 3 (by decide) rfl
  have Z := Inv32FloorStart.zero (n+43) t c (args r 0) wr
  obtain ⟨fn,found,ps,rs,source⟩ := linked
  have C := CurrentClone.call 0 (by decide) t fn found ps rs source n c pre a0 a1 [wr] rfl rfl size
  have store : internalCallAssign (post c pre) [wr] [.word (prefixWord (bytes c pre) 45 32)]=pure (.normal quoted) := by
    dsimp [pre,quoted,v,value]
    current_bound_write
    rfl
  have cap := Inv32Internal.capture _ _ _ _ _ [wr] _ (C.trans store)
  have P := Inv32Temps.copy (n+43) t c quoted finish tmp wr 0 v rfl rfl
    (by dsimp [quoted,finish];current_bound_write)
  exact Inv32Hoist.block _ _ _ _ finish _ ((Inv32FloorStart.seqStep _ _ _ _ _ _ _ A).trans
    ((Inv32FloorStart.seqStep _ _ _ _ _ _ _ B).trans ((Inv32FloorStart.seqStep _ _ _ _ _ _ _ Z).trans
    ((Inv32FloorStart.seqStep _ _ _ _ _ _ _ cap).trans ((Inv32FloorStart.seqStep _ _ _ _ _ _ [] P).trans
    (by rw [Stmt.evalList]))))))

set_option maxHeartbeats 1200000 in
theorem execute (t : FunctionTable) (linked : Inv32Library.LinkAt t wordKey [.word "index",.word "count"] [.word "value"] Inv08.MainClone.body.value) (n : Nat) (c : Context) (r : Runtime) (size : (bytes c r).length=141) :
    Stmt.eval (n+48) t c (entry r) body.value=
      pure (.returned (entry (post c r)) [.word (address c r)]) := by
  let src := entry r
  let v := value c r
  let finish := returned (post c r) v
  have fit : v<R := prefixWordBound (bytes c r) 45 32 (by decide)
  have Z := Inv32FloorStart.zero (n+44) t c (root r) tmp
  have W := wordBlock t linked n c r size
  have V := Inv32Temps.temp (n+44) t c (named (post c r) v) view tmp v fit rfl
  have cast := addressRead c finish (.var view) v (localReads c finish view v rfl) fit
  have ret := Inv32CompareValues.retOne (n+44) t c finish (.castOp .uintCast 160 (.var view)) (address c r)
    (cast _ (Nat.le_succ _))
  have inside := Inv32FloorFastPath.blockReturned (n+45) t c src.pushScope.pushScope finish _ _
    ((Inv32FloorStart.seqStep _ _ _ _ _ _ _ Z).trans ((Inv32FloorStart.seqStep _ _ _ _ _ _ _ W).trans
    ((Inv32FloorStart.seqStep _ _ _ _ _ _ _ V).trans (Inv32FloorFastPath.stop _ _ _ _ _ _ [] _ ret))))
  have middle := Inv32FloorFastPath.blockReturned (n+46) t c src.pushScope finish.popScope _ _
    (Inv32FloorFastPath.stop _ _ _ _ _ _ [] _ inside)
  have I := Inv32Assign.scalarCast (n+46) t c src.pushScope src.pushScope "index" 0 0 .uintCleanup 256 _ rfl
    (ReleaseQuote.readClean (localReads c _ "index" 0 rfl) (by decide) _ (Nat.le_succ _))
    (by dsimp [src];current_bound_write)
  have C := Inv32Assign.scalarCast (n+46) t c src.pushScope src.pushScope "count" 3 3 .uintCleanup 256 _ rfl
    (ReleaseQuote.readClean (localReads c _ "count" 3 rfl) (by decide) _ (Nat.le_succ _))
    (by dsimp [src];current_bound_write)
  have S : Stmt.eval (n+47) t c src.pushScope .skip=pure (.normal src.pushScope) := by rw [Stmt.eval]
  exact Inv32FloorFastPath.blockReturned _ _ _ _ finish.popScope.popScope _ _
    ((Inv32FloorStart.seqStep _ _ _ _ _ _ _ I).trans ((Inv32FloorStart.seqStep _ _ _ _ _ _ _ C).trans
    ((Inv32FloorStart.seqStep _ _ _ _ _ _ _ S).trans (Inv32FloorFastPath.stop _ _ _ _ _ _ [] _ middle))))

private theorem pb {α β : Type} (value : α) (next : α → SolI β) : pure value >>= next=next value := rfl

theorem call (t : FunctionTable) (wordLinked : Inv32Library.LinkAt t wordKey [.word "index",.word "count"] [.word "value"] Inv08.MainClone.body.value)
    (fn : InternalFunction) (found : t.lookup? key=some fn)
    (ps : fn.params=[⟨"index",.uint256,false⟩,⟨"count",.uint256,false⟩])
    (rs : fn.returns=[⟨"_ret0",.address,false⟩]) (source : fn.body=body.value) (n : Nat) (c : Context) (r : Runtime) (indexArg countArg : String) (targets : List String)
    (ix : r.lookupLocal? indexArg=some (.word 0)) (count : r.lookupLocal? countArg=some (.word 3))
    (size : (bytes c r).length=141) :
    Stmt.eval (n+49) t c r (.internalCall targets key [.var indexArg,.var countArg])=
      internalCallAssign (post c r) targets [.word (address c r)] := by
  let empty := {r with locals:=[]}
  let src := entry empty
  let value := address c r
  let dst := entry (post c empty)
  have args : Expr.evalRefArgList c r [.var indexArg,.var countArg]=pure ([.word 0,.word 3],r) := by
    change Expr.evalRefArgListFuel (_+1) c r [.var indexArg,.var countArg]=_
    simp only [Expr.orderFuel,Expr.listEvalFuel,Nat.reduceAdd,Expr.evalRefArgListFuel,
      Inv32ProductCall.wordArg _ _ _ _ ix,Inv32ProductCall.wordArg _ _ _ _ count,pb]
  have enter : internalCallEnter? fn [.word 0,.word 3] r=some (src,r.locals) := by
    unfold internalCallEnter? InternalFunction.initialFrame? InternalFunction.returnDefaultBindings
    rw [ps,rs]
    simp [BindingDecl.bindArgsRef?,BindingDecl.bindArgRef?,BindingDecl.bindArg?,BindingDecl.defaultBinding,
      Ty.coerceValue?,Ty.defaultValue,src,entry,frame,empty,Runtime.withFrame]
  have execution := execute t wordLinked n {c with checked:=true} empty size
  change Stmt.eval _ _ _ src body.value=pure (.returned dst [.word value]) at execution
  rw [←source] at execution
  rw [Inv32Internal.call _ _ _ _ _ _ _ _ _ _ _ _ _ args found enter execution]
  simp [internalCallFinish,rs,coerceReturnBindingsRef,coerceReturnBindingsRef.coerce,
    Runtime.derefMemoryValueDeep,Runtime.derefMemoryValueWithFuel,Ty.coerceValue?,Bind.bind,Except.bind,
    post,bytes,Runtime.allocMemory]
  rfl

end Inv48.CurrentBound

#print axioms Inv48.CurrentBound.addressRead

#print axioms Inv48.CurrentBound.wordBlock

#print axioms Inv48.CurrentBound.execute

#print axioms Inv48.CurrentBound.call

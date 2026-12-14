import Inv48CloneExecution
import Inv48MemoryExecution
open SolidCore.Solidity SolidCore.Solidity.Source Inv32Division
namespace Inv48.CurrentClone
open Inv08 Inv08.MainClone
private theorem pb {α β : Type} (value : α) (next : α → SolI β) : pure value >>= next=next value := rfl

theorem call (slot : Nat) (hs : slot<3) (t : FunctionTable) (fn : InternalFunction)
    (found : t.lookup? wordKey=some fn)
    (ps : fn.params=[⟨"index",.uint256,false⟩,⟨"count",.uint256,false⟩])
    (rs : fn.returns=[⟨"value",.uint256,false⟩]) (source : fn.body=body.value) (n : Nat) (c : Context) (r : Runtime) (indexArg countArg : String) (targets : List String)
    (ix : r.lookupLocal? indexArg=some (.word slot)) (count : r.lookupLocal? countArg=some (.word 3))
    (size : (bytes c r).length=141) :
    Stmt.eval (n+43) t c r (.internalCall targets wordKey [.var indexArg,.var countArg])=
      internalCallAssign (post c r) targets [.word (prefixWord (bytes c r) (45+slot*32) 32)] := by
  let empty := {r with locals:=[]}
  let src := boundEntry slot empty 0
  let value := prefixWord (bytes c r) (45+slot*32) 32
  let dst := boundEntry slot (post c empty) value
  have args : Expr.evalRefArgList c r [.var indexArg,.var countArg]=pure ([.word slot,.word 3],r) := by
    change Expr.evalRefArgListFuel (_+1) c r [.var indexArg,.var countArg]=_
    simp only [Expr.orderFuel,Expr.listEvalFuel,Nat.reduceAdd,Expr.evalRefArgListFuel,
      Inv32ProductCall.wordArg _ _ _ _ ix,Inv32ProductCall.wordArg _ _ _ _ count,pb]
  have enter : internalCallEnter? fn [.word slot,.word 3] r=some (src,r.locals) := by
    unfold internalCallEnter? InternalFunction.initialFrame? InternalFunction.returnDefaultBindings
    rw [ps,rs]
    simp [BindingDecl.bindArgsRef?,BindingDecl.bindArgRef?,BindingDecl.bindArg?,BindingDecl.defaultBinding,
      Ty.coerceValue?,Ty.defaultValue,src,boundEntry,empty,Runtime.withFrame]
  have execution := decode slot hs n t {c with checked:=true} empty size
  change Stmt.eval _ _ _ src body.value=pure (.normal dst) at execution
  rw [←source] at execution
  rw [Inv32Internal.call _ _ _ _ _ _ _ _ _ _ _ _ _ args found enter execution]
  have ret : collectReturnBindingsRef fn.returns dst=.ok [.word value] := by
    rw [rs]
    simp [collectReturnBindingsRef,collectReturnBindingsRef.collect,dst,Runtime.lookupLocal?,Runtime.withFrame,
      boundEntry,LocalEnv.lookup?,Frame.lookup?,Runtime.derefMemoryValueDeep,Runtime.derefMemoryValueWithFuel,
      Ty.coerceValue?,Bind.bind,Except.bind]
  simp only [internalCallFinish,ret]
  rfl

/-- The actual code-byte allocation preserves each cell below the frontier. -/
theorem post_cell (c : Context) (r : Runtime) (id : Nat) (old : id<r.nextMemory) :
    (post c r).loadMemory? id = r.loadMemory? id :=
  Inv48.MainExecution.allocation_preserves_earlier r _ id old

theorem post_frame (c : Context) (r : Runtime) :
    (post c r).state=r.state ∧ (post c r).locals=r.locals ∧
    (post c r).nextMemory=r.nextMemory+1 := ⟨rfl,rfl,rfl⟩

end Inv48.CurrentClone

#print axioms Inv48.CurrentClone.call

#print axioms Inv48.CurrentClone.post_cell

#print axioms Inv48.CurrentClone.post_frame

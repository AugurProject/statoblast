import Inv48PrivateRoute
open SolidCore.Solidity.Source EvmCompiler.Simulation Inv32Division
namespace Inv48.PrivatePrefix
open Inv48.MainExecution Inv48.PrivateFrame Inv48.OperationsPrefix
open Inv48.RequestTransport Inv48.RequestFields Inv48.RequestNumeric Inv48.RequestExecution
set_option maxRecDepth 262144
set_option maxHeartbeats 12000000

def returnName := "_ret__quoteReportFunding_0"
def quoteCopy : Stmt := .assign (.var hoist) (.var returnName)
def quoteFrame (p supplied bounty id : Nat) : Frame :=
  [(returnName,.memoryRef id),("_ic_arg_2",.word bounty),
    ("_ic_arg_1",.word supplied),("_ic_arg_0",.word p)]
def callRuntime (r : Runtime) (p supplied bounty : Nat) :=
  quoteAllocated (quoteCaller r.pushScope p supplied bounty)

theorem quoteAllocation (n t c r) :
    Stmt.eval (n+1) t c r (.memoryVarDecl quoteType returnName none)=
      pure (.normal (quoteAllocated r)) := by
  simp [Stmt.eval,Runtime.declareMemoryLocal,quoteType,Ty.defaultValue,Ty.coerceValue?,
    quoteTuple,quoteAllocated,returnName]
  rfl

theorem callRuntimeLocals (r : Runtime) (p supplied bounty : Nat) :
    (callRuntime r p supplied bounty).locals=quoteFrame p supplied bounty r.nextMemory::r.locals := by
  simp [callRuntime,quoteAllocated,quoteCaller,quoteFrame,returnName,Runtime.declareLocal,
    Runtime.pushScope,LocalEnv.declare,Runtime.allocMemory]

theorem callRuntimeRead (r : Runtime) (p supplied bounty : Nat) (other : String)
    (n0 : other≠returnName) (n1 : other≠"_ic_arg_0")
    (n2 : other≠"_ic_arg_1") (n3 : other≠"_ic_arg_2") :
    (callRuntime r p supplied bounty).lookupLocal? other=r.lookupLocal? other := by
  simp only [Runtime.lookupLocal?,callRuntimeLocals,LocalEnv.lookup?,quoteFrame,Frame.lookup?,
    Ne.symm n0,Ne.symm n1,Ne.symm n2,Ne.symm n3,ite_false]

/-- The body, finish and copy witnesses are taken from one actual quote block.
The caller and its saved locals are fixed by the executed declarations. -/
theorem quote_invocation (n t c r trace after p supplied bounty)
    (hp : p<R) (hs : supplied<R) (hb : bounty<R)
    (P : r.lookupLocal? "proposedRepPerEthPrice"=some (.word p))
    (S : r.lookupLocal? "requestedInitialAttoWeth"=some (.word supplied))
    (B : r.lookupLocal? "bountyAttoEth"=some (.word bounty))
    (run : ExecutesOK (Stmt.eval (n+3) t c r (quoteBlock [quoteCopy])) trace (.normal after)) :
    ∃ (fn : InternalFunction) (entered : Runtime) (result : Result) (returned inner : Runtime)
      (bodyTrace finishTrace copyTrace : Interaction.Transcript),
      t.lookup? quoteKey=some fn ∧
      internalCallEnter? fn [.word p,.word supplied,.word bounty] (callRuntime r p supplied bounty)=
        some (entered,(callRuntime r p supplied bounty).locals) ∧
      ExecutesOK (Stmt.eval n t {c with checked:=true} entered fn.body) bodyTrace result ∧
      ExecutesOK (internalCallFinish fn [returnName] (callRuntime r p supplied bounty).locals result)
        finishTrace (.normal returned) ∧
      ExecutesOK (Stmt.eval (n+2) t c returned quoteCopy) copyTrace (.normal inner) ∧
      after=inner.popScope := by
  obtain ⟨inner,pop,ordered⟩ := block_ordered _ _ _ _ _ _ _ run
  change Ordered (n+2) t c r.pushScope (quoteDeclarations ++ [
    .memoryVarDecl quoteType returnName none,
    .captureReturn [returnName] (.internalCall [returnName] quoteKey Inv48.RequestArguments.args3.value),
    quoteCopy]) trace inner at ordered
  obtain ⟨declared,_,_,_,declarations,tail⟩ := ordered_split _ _ _ _ _ _ _ _ ordered
  obtain ⟨same,_⟩ := quote_declarations (n+1) t c r.pushScope _ declared p supplied bounty hp hs hb
    ((lookup_push_scope _ _).trans P) ((lookup_push_scope _ _).trans S)
    ((lookup_push_scope _ _).trans B) declarations
  subst declared
  obtain ⟨caller,_,_,_,allocation,tail⟩ := ordered_head _ _ _ _ _ _ _ _ tail
  rw [quoteAllocation (n+1)] at allocation
  cases allocation
  obtain ⟨returned,_,_,_,capture,tail⟩ := ordered_head _ _ _ _ _ _ _ _ tail
  have actual := captured_call_normal n t c _ _ _ _ _ _ capture
  obtain ⟨fn,arguments,evaluated,entered,saved,result,a,b,d,found,entry,_,reads,body,finish⟩ :=
    internal_call_outcomes n t c _ _ _ _ _ _ actual
  have expected : Expr.evalRefArgList c (callRuntime r p supplied bounty) Inv48.RequestArguments.args3.value=
      pure ([.word p,.word supplied,.word bounty],callRuntime r p supplied bounty) := by
    apply Inv48.RequestArguments.words3 <;>
      simp [Runtime.lookupLocal?,callRuntimeLocals,quoteFrame,LocalEnv.lookup?,Frame.lookup?,returnName]
  obtain ⟨args,runtime,_⟩ := Inv48.RequestArguments.argument_readback c _ _ _ _ _ _ expected reads
  subst arguments
  subst evaluated
  have savedEq := enteredSaved fn [.word p,.word supplied,.word bounty] _ entered saved entry
  subst saved
  obtain ⟨last,_,_,_,copy,done⟩ := ordered_head _ _ _ _ _ _ _ _ tail
  cases done
  exact ⟨fn,entered,result,returned,inner,b,d,_,found,entry,body,finish,copy,pop⟩

/-- Reference capture updates only the fresh destination in the top frame. -/
theorem assign_reference_head (r after : Runtime) (name : String) (old id : Nat)
    (frame : Frame) (rest : LocalEnv)
    (shape : r.locals=((name,.memoryRef old)::frame)::rest)
    (assigned : r.assignNamedValuesRef? [name] [.memoryRef id]=some after) :
    after.locals=((name,.memoryRef id)::frame)::rest := by
  simp only [Runtime.assignNamedValuesRef?,Runtime.assignLocalRefAware?,Runtime.assignLocal?,
    Runtime.lookupLocal?,shape,LocalEnv.lookup?,Frame.lookup?,ite_true,Runtime.assignLocalRaw?,
    LocalEnv.assign?,Frame.assign?] at assigned
  cases assigned
  rfl

/-- The same actual named quote result is captured into its caller. The saved
frame is restored; only the returned reference slot changes. -/
theorem quote_finish_locals (fn : InternalFunction) (r callee after : Runtime)
    (p supplied bounty id : Nat) (trace : Interaction.Transcript)
    (returns : fn.returns=[⟨"quote",quoteType,false⟩])
    (named : callee.lookupLocal? "quote"=some (.memoryRef id))
    (run : ExecutesOK (internalCallFinish fn [returnName] (callRuntime r p supplied bounty).locals
      (.normal callee)) trace (.normal after)) :
    after.locals=quoteFrame p supplied bounty id::r.locals := by
  have collected : collectReturnBindingsRef fn.returns callee=.ok [.memoryRef id] := by
    simp [returns,collectReturnBindingsRef,collectReturnBindingsRef.collect,named,Bind.bind,Except.bind]
  simp only [internalCallFinish,collected] at run
  obtain ⟨_,assigned⟩ := assign_normal_writeback _ _ _ _ _ rfl run
  apply assign_reference_head {callee with locals:=(callRuntime r p supplied bounty).locals}
    after returnName r.nextMemory id
    [("_ic_arg_2",.word bounty),("_ic_arg_1",.word supplied),("_ic_arg_0",.word p)] r.locals
    (callRuntimeLocals r p supplied bounty) assigned

end Inv48.PrivatePrefix
#print axioms Inv48.PrivatePrefix.quoteAllocation
#print axioms Inv48.PrivatePrefix.callRuntimeLocals
#print axioms Inv48.PrivatePrefix.callRuntimeRead
#print axioms Inv48.PrivatePrefix.quote_invocation
#print axioms Inv48.PrivatePrefix.assign_reference_head
#print axioms Inv48.PrivatePrefix.quote_finish_locals

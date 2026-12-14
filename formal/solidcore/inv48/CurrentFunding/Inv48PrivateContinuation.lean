import Inv48PrivateQuote
open SolidCore.Solidity.Source EvmCompiler.Simulation Inv32Division
namespace Inv48.PrivatePrefix
open Inv48.MainExecution Inv48.PrivateFrame Inv48.OperationsPrefix
open Inv48.RequestTransport Inv48.RequestFields Inv48.RequestNumeric Inv48.RequestExecution
set_option maxRecDepth 262144
set_option maxHeartbeats 12000000

theorem guards_hoist (n t c r trace after)
    (run : Ordered (n+1) t c r prefixRows trace after) :
    ∃ (old : Nat) (frame : Frame) (rest : LocalEnv),
      after.locals=((hoist,.memoryRef old)::frame)::rest := by
  rw [← List.take_append_drop 3 prefixRows] at run
  obtain ⟨mid,_,_,_,_,last⟩ := ordered_split _ _ _ _ _ _ _ _ run
  have lastRow : prefixRows.drop 3=[.memoryVarDecl quoteType hoist none] := rfl
  rw [lastRow] at last
  obtain ⟨allocated,_,_,_,allocation,done⟩ := ordered_head _ _ _ _ _ _ _ _ last
  rw [hoist_allocation] at allocation
  cases allocation
  cases done
  cases shape : mid.locals with
  | nil => exact ⟨mid.nextMemory,[],[],by simp [hoistAllocated,Runtime.declareLocal,
      Runtime.allocMemory,LocalEnv.declare,shape]⟩
  | cons frame rest => exact ⟨mid.nextMemory,frame,rest,by simp [hoistAllocated,Runtime.declareLocal,
      Runtime.allocMemory,LocalEnv.declare,shape]⟩

/-- The suffix and its allocated hoist are recovered together after the exact
private prefix. Later quote and escrow observations must use this ordered run. -/
theorem request_suffix (n t c r body trace after p supplied bounty gas)
    (hp : p<R) (hs : supplied<R) (hb : bounty<R) (hg : gas<2^32)
    (inputs : Inputs r p supplied bounty gas) (valid : prefixSite body=true)
    (run : ExecutesOK (Stmt.eval (n+8) t c r body) trace (.normal after)) :
    ∃ (before inside : Runtime) (suffix tail : List Stmt) (later : Interaction.Transcript)
      (old : Nat) (frame : Frame) (rest : LocalEnv),
      body=.block (entryRows ++ [.block (prefixRows ++ suffix)] ++ tail) ∧
      Inputs before p supplied bounty gas ∧
      before.locals=((hoist,.memoryRef old)::frame)::rest ∧
      Ordered (n+6) t c before suffix later inside := by
  obtain ⟨suffix,tail,shape⟩ := prefix_source body valid
  rw [shape] at run
  obtain ⟨inner,_,ordered⟩ := block_ordered _ _ _ _ _ _ _ run
  rw [List.append_assoc] at ordered
  obtain ⟨cleaned,_,_,_,clean,remaining⟩ := ordered_split _ _ _ _ _ _ _ _ ordered
  have same := entry_prefix (n+6) t c r.pushScope _ cleaned p supplied bounty gas hp hs hb hg
    (by simpa only [Inputs,lookup_push_scope] using inputs) clean
  subst cleaned
  obtain ⟨nestedAfter,_,_,_,nested,_⟩ := ordered_head _ _ _ _ _ _ _ _ remaining
  obtain ⟨inside,_,ordered⟩ := block_ordered _ _ _ _ _ _ _ nested
  obtain ⟨before,_,_,_,guards,remaining⟩ := ordered_split _ _ _ _ _ _ _ _ ordered
  have retained := guards_inputs (n+1) t c r.pushScope.pushScope _ before p supplied bounty gas
    (by simpa only [Inputs,lookup_push_scope] using inputs) guards
  obtain ⟨old,frame,rest,allocated⟩ := guards_hoist (n+5) t c _ _ before guards
  exact ⟨before,inside,suffix,tail,_,old,frame,rest,shape,retained,allocated,remaining⟩

/-- Copying the returned quote pointer changes the enclosing hoist only.
This includes bounty and callback reads after popping the temporary frame. -/
theorem quote_copy_end (n t c r after p supplied bounty old id frame rest trace)
    (shape : r.locals=quoteFrame p supplied bounty id::((hoist,.memoryRef old)::frame)::rest)
    (run : ExecutesOK (Stmt.eval (n+1) t c r quoteCopy) trace (.normal after)) :
    after.popScope.locals=((hoist,.memoryRef id)::frame)::rest ∧ after.memory=r.memory := by
  have target : r.lookupLocal? hoist=some (.memoryRef old) := by
    simp [Runtime.lookupLocal?,shape,quoteFrame,hoist,returnName,LocalEnv.lookup?,Frame.lookup?]
  have source : r.lookupLocal? returnName=some (.memoryRef id) := by
    simp [Runtime.lookupLocal?,shape,quoteFrame,returnName,LocalEnv.lookup?,Frame.lookup?]
  have actual : Stmt.eval (n+1) t c r quoteCopy=
      pure (.normal {r with locals:=quoteFrame p supplied bounty id::((hoist,.memoryRef id)::frame)::rest}) := by
    simp only [quoteCopy,Stmt.eval,Runtime.lookupMemoryRef?,target,source]
    simp [Runtime.assignLocalRaw?,shape,quoteFrame,LocalEnv.assign?,Frame.assign?,hoist,returnName]
  rw [actual] at run
  cases run
  exact ⟨rfl,rfl⟩

end Inv48.PrivatePrefix
#print axioms Inv48.PrivatePrefix.guards_hoist
#print axioms Inv48.PrivatePrefix.request_suffix
#print axioms Inv48.PrivatePrefix.quote_copy_end

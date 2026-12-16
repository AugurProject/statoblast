import Inv48CloneGetters
import Inv48AggregateExecution
open SolidCore.Solidity.Source EvmCompiler.Simulation
namespace Inv48.CurrentCloneFrames
open Inv48.CurrentClone Inv48.MainExecution

/-- Scalar call destinations cannot overwrite an older quote cell. -/
theorem assigned_frame (c : Context) (r after : Runtime) (target : String)
    (old value id : Nat) (trace : Interaction.Transcript)
    (destination : r.lookupLocal? target=some (.word old))
    (earlier : id<r.nextMemory)
    (run : Interaction.Executes (internalCallAssign (post c r) [target] [.word value])
      trace (.ok (.normal after))) :
    trace=[] ∧ after.loadMemory? id=r.loadMemory? id ∧
      ∀ other, other≠target → after.lookupLocal? other=r.lookupLocal? other := by
  obtain ⟨empty,assigned⟩ := assign_normal_writeback _ _ _ _ _ rfl run
  obtain ⟨memory,locals⟩ := single_word_return_frame (post c r) target old value after destination assigned
  refine ⟨empty,?_,locals⟩
  unfold Runtime.loadMemory?
  rw [memory]
  exact post_cell c r id earlier

/-- Both current getter allocations retain the pre-existing quote cell. -/
theorem two_allocations (c : Context) (r : Runtime) (id : Nat) (earlier : id<r.nextMemory) :
    (post c (post c r)).loadMemory? id=r.loadMemory? id := by
  rw [post_cell c (post c r) id (by change id<r.nextMemory+1;omega),post_cell c r id earlier]

/-- Compose the two getter allocations, adopted oracle world, and scalar caller
return. The quote-cell premise belongs to the original caller, before allocation. -/
theorem oracle_return_guard (fn : InternalFunction) (c : Context) (caller after : Runtime)
    (target : String) (old value root id a rep b d : Nat) (bytes : List Byte)
    (out : CallResponse) (trace : Interaction.Transcript)
    (returns : fn.returns=[⟨"_ret0",.uint256,false⟩])
    (destination : caller.lookupLocal? target=some (.word old))
    (different : "quote"≠target)
    (binding : caller.lookupLocal? "quote"=some (.memoryRef id))
    (cell : caller.loadMemory? id=some (quoteTuple a rep b d))
    (earlier : id<caller.nextMemory) (repFit : rep<Inv32Division.R)
    (run : Interaction.Executes (internalCallFinish fn [target] caller.locals
      (.returned (Inv48.CurrentAggregate.wordReply c (post c (post c caller)) root bytes out)
        [.word value])) trace (.ok (.normal after))) :
    after.lookupLocal? target=some (.word value) ∧
      AuthenticatesBound c after pinnedRepCond rep (2^128-1) := by
  apply Inv48.CurrentAggregate.returned_rep_guard fn c caller _ after target old value id a rep b d trace
    returns destination different binding _ repFit run
  change (post c (post c caller)).loadMemory? id=some (quoteTuple a rep b d)
  rw [two_allocations c caller id earlier,cell]
end Inv48.CurrentCloneFrames

#print axioms Inv48.CurrentCloneFrames.assigned_frame

#print axioms Inv48.CurrentCloneFrames.two_allocations

#print axioms Inv48.CurrentCloneFrames.oracle_return_guard

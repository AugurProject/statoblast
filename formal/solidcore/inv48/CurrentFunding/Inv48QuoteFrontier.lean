import Inv48OracleInputs
open SolidCore.Solidity.Source EvmCompiler.Simulation
namespace Inv48.QuoteFrontier
open Inv48.MainExecution

/-- The allocated prefix is stable, while later helper allocations may advance
its frontier. This deliberately does not equate complete memory maps. -/
structure Preserves (before after : Runtime) : Prop where
  frontier : before.nextMemory ≤ after.nextMemory
  byteFrontier : before.nextMemoryByte ≤ after.nextMemoryByte
  cells : ∀ id, id < before.nextMemory → after.loadMemory? id = before.loadMemory? id

theorem refl (r : Runtime) : Preserves r r := ⟨Nat.le_refl _,Nat.le_refl _,fun _ _ => rfl⟩

theorem trans (a b c : Runtime) (ab : Preserves a b) (bc : Preserves b c) :
    Preserves a c := by
  refine ⟨ab.frontier.trans bc.frontier,ab.byteFrontier.trans bc.byteFrontier,fun id earlier => ?_⟩
  exact (bc.cells id (lt_of_lt_of_le earlier ab.frontier)).trans (ab.cells id earlier)

theorem of_memory (a b : Runtime) (memory : b.memory=a.memory)
    (frontier : a.nextMemory≤b.nextMemory)
    (byteFrontier : a.nextMemoryByte≤b.nextMemoryByte) : Preserves a b := by
  refine ⟨frontier,byteFrontier,fun _ _ => ?_⟩
  unfold Runtime.loadMemory?
  rw [memory]

/-- Actual aggregate return writeback preserves every previously allocated cell
and advances the frontier by the two clone getter allocations. The adopted
external world is retained; no equality with the caller world is assumed. -/
theorem aggregate_return (c : Context) (caller after : Runtime) (rows : ScriptedResponder)
    (target : String) (old value root : Nat) (data : List Byte) (out : CallResponse)
    (destination : caller.lookupLocal? target=some (.word old))
    (run : (internalCallAssign (Inv48.CurrentAggregate.wordReply c
      (Inv48.CurrentClone.post c (Inv48.CurrentClone.post c caller)) root data out)
      [target] [.word value]).runWith rows=.ok (.normal after)) :
    Preserves caller after ∧ after.nextMemory=caller.nextMemory+2 := by
  let base := Inv48.CurrentAggregate.wordReply c
    (Inv48.CurrentClone.post c (Inv48.CurrentClone.post c caller)) root data out
  have prior : base.lookupLocal? target=some (.word old) := destination
  change (match base.assignNamedValuesRef? [target] [.word value] with
    | some updated => (pure (.normal updated) : SolI Result)
    | none => pure (.reverted base .typeMismatch)).runWith rows=.ok (.normal after) at run
  cases assigned : base.assignNamedValuesRef? [target] [.word value] with
  | none => rw [assigned] at run; cases run
  | some next =>
    rw [assigned] at run
    change (Except.ok (Result.normal next) : Except ResponderFailure Result)=Except.ok (.normal after) at run
    have same := Result.normal.inj (Except.ok.inj run)
    subst next
    obtain ⟨memory,_⟩ := single_word_return_frame base target old value after prior assigned
    have write : base.assignLocal? target (.word value)=some after := by
      simp only [Runtime.assignNamedValuesRef?,Runtime.assignLocalRefAware?] at assigned
      change (match base.assignLocal? target (.word value) with
        | some updated => some updated | none => none)=some after at assigned
      cases found : base.assignLocal? target (.word value) <;> simp_all
    have allocation := (assign_word_allocation _ _ _ _ _ prior write).1
    have frontier : after.nextMemory=caller.nextMemory+2 := by
      rw [allocation]
      change caller.nextMemory+1+1=caller.nextMemory+2
      omega
    have byteFrontier : caller.nextMemoryByte≤after.nextMemoryByte := by
      rw [(assign_word_allocation _ _ _ _ _ prior write).2]
      change caller.nextMemoryByte≤(Inv48.CurrentClone.post c (Inv48.CurrentClone.post c caller)).nextMemoryByte
      simp only [Inv48.CurrentClone.post,Runtime.allocMemory]
      omega
    refine ⟨⟨by omega,byteFrontier,fun id earlier => ?_⟩,frontier⟩
    unfold Runtime.loadMemory?
    rw [memory]
    exact Inv48.CurrentCloneFrames.two_allocations c caller id earlier
/-- Return coercion restores the actual saved caller locals, retains the
callee's allocated prefix, and only writes the scalar destination. -/
theorem restored_return (fn : InternalFunction) (caller callee after : Runtime)
    (target : String) (old value : Nat) (trace : Interaction.Transcript)
    (returns : fn.returns=[⟨"_ret0",.uint256,false⟩])
    (destination : caller.lookupLocal? target=some (.word old))
    (frame : Preserves caller callee)
    (run : Interaction.Executes (internalCallFinish fn [target] caller.locals
      (.returned callee [.word value])) trace (.ok (.normal after))) :
    Preserves caller after ∧ after.lookupLocal? target=some (.word value) ∧
      ∀ other, other≠target → after.lookupLocal? other=caller.lookupLocal? other := by
  obtain ⟨_,memory,output,locals⟩ := Inv48.CurrentAggregate.returned_frame
    fn caller callee after target old value trace returns destination run
  have coerce : coerceReturnBindingsRef fn.returns callee [.word value]=.ok [.word value] := by
    rw [returns]
    simp [coerceReturnBindingsRef,coerceReturnBindingsRef.coerce,
      Runtime.derefMemoryValueDeep,Runtime.derefMemoryValueWithFuel,Ty.coerceValue?,Bind.bind,Except.bind]
  simp only [internalCallFinish,List.isEmpty_cons,Bool.false_eq_true,ite_false,coerce] at run
  obtain ⟨_,assigned⟩ := assign_normal_writeback _ _ _ _ _ rfl run
  let restored := {callee with locals:=caller.locals}
  have prior : restored.lookupLocal? target=some (.word old) := destination
  have write : restored.assignLocal? target (.word value)=some after := by
    simp only [Runtime.assignNamedValuesRef?,Runtime.assignLocalRefAware?] at assigned
    change (match restored.assignLocal? target (.word value) with
      | some updated => some updated | none => none)=some after at assigned
    cases found : restored.assignLocal? target (.word value) <;> simp_all
  have allocation := (assign_word_allocation _ _ _ _ _ prior write).1
  refine ⟨⟨?_,?_,fun id earlier => ?_⟩,output,locals⟩
  · rw [allocation]
    exact frame.frontier
  · rw [(assign_word_allocation _ _ _ _ _ prior write).2]
    exact frame.byteFrontier
  · unfold Runtime.loadMemory?
    rw [memory]
    exact frame.cells id earlier

/-- The REP guard remains authenticated after a helper's normal scalar return,
using the original quote cell and the proved monotone callee frame. -/
theorem restored_guard (fn : InternalFunction) (context : Context)
    (caller callee after : Runtime) (target : String) (old value id a rep b d : Nat)
    (trace : Interaction.Transcript)
    (returns : fn.returns=[⟨"_ret0",.uint256,false⟩])
    (destination : caller.lookupLocal? target=some (.word old))
    (different : "quote"≠target)
    (binding : caller.lookupLocal? "quote"=some (.memoryRef id))
    (cell : caller.loadMemory? id=some (quoteTuple a rep b d))
    (earlier : id<caller.nextMemory) (fit : rep<Inv32Division.R)
    (frame : Preserves caller callee)
    (run : Interaction.Executes (internalCallFinish fn [target] caller.locals
      (.returned callee [.word value])) trace (.ok (.normal after))) :
    AuthenticatesBound context after pinnedRepCond rep (2^128-1) := by
  obtain ⟨saved,_,locals⟩ := restored_return fn caller callee after target old value trace
    returns destination frame run
  exact rep_guard_from_cell context after id a rep b d
    ((locals "quote" different).trans binding) ((saved.cells id earlier).trans cell) fit

end Inv48.QuoteFrontier
#print axioms Inv48.QuoteFrontier.refl
#print axioms Inv48.QuoteFrontier.trans
#print axioms Inv48.QuoteFrontier.of_memory
#print axioms Inv48.QuoteFrontier.aggregate_return
#print axioms Inv48.QuoteFrontier.restored_return
#print axioms Inv48.QuoteFrontier.restored_guard

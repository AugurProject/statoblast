import Rep039UseFlag
import Rep039FlagEvent
import Rep039PermitExecutionWf
open SolidCore.Solidity.Source
namespace Rep039.Auth
open Inv39 Inv39.Auth
structure FlaggedWf (w : Watch) (r q : Runtime) (base : State) (o nonce : Nat) : Prop where
  word : ∀ k,q.state.loadSlot k=(base.storeSlot (flagSlot o nonce) 1).loadSlot k
  vars : visible w q.locals=visible w r.locals
  maps : TwinWf q.state
theorem usedFlagWf {P : Runtime→Prop} (n o nonce : Nat) (c : Context) (r : Runtime) (base : State)
    (w : Watch) (owner label : String) (checks tail : List Stmt) (look : w owner=true) (seeNonce : w "nonce"=true) (seePtr : w target=true)
    (checked : ∀ stmt∈checks,guards false w model.core.table c stmt) (safe : safeEnv r.locals) (live : r.locals≠[])
    (pointer : r.lookupLocal? target=some ptr) (O : r.lookupLocal? owner=some (.word o)) (N : r.lookupLocal? "nonce"=some (.fixedBytes 32 nonce))
    (previous : Fold.echo c base r.state) (fresh : base.envWorld?=none ∨ base.worldMutatedSinceAdoption=true)
    (wf : StorageMap.WF base.storage) (tf : StorageMap.WF base.transient)
    (next : ∀ q,FlaggedWf w r q base o nonce → Fold.Ensures (Stmt.evalList (n+1) model.core.table c q tail) (normal P)) :
    Fold.Ensures (Stmt.evalList (n+1) model.core.table c r
      (unusedFlag owner :: (checks ++ [declFlag owner,logFlag owner label] ++ tail))) (normal P) := by
  apply pass (unused n o nonce c _ r owner pointer O N)
  intro first eq; subst first
  rw [List.append_assoc]; apply prefixSeq (n+1) r safe live checked
  intro mid prefixOk
  let loc := mid.state.storeSlot (flagSlot o nonce) 1
  let written := {mid with state:=loc}
  have set := flagSet n o nonce c model.core.table mid owner ((keepLocal prefixOk _ seePtr).trans pointer)
    ((keepLocal prefixOk _ look).trans O) ((keepLocal prefixOk _ seeNonce).trans N)
  rw [show [declFlag owner,logFlag owner label]++tail=declFlag owner::logFlag owner label::tail from rfl]
  unfold declFlag; rw [Inv32FloorStart.seqStep _ _ _ _ _ _ _ set]
  apply pass (emitFramed (n+1) model.core.table c written label [.var owner,.var "nonce"]
    (fun e he=>by rcases List.mem_cons.mp he with rfl|h; exact Frame.localRead _; obtain rfl := List.mem_singleton.mp h; exact Frame.localRead _))
  intro q postLog
  apply next q
  have midWf := echoWf (Fold.trans previous prefixOk.world) wf tf
  refine ⟨?_,(congrArg (visible w) postLog.2.1).trans prefixOk.scope,?_,?_⟩
  · intro k
    have same : q.state.loadSlot k=loc.loadSlot k := by simp only [State.loadSlot,postLog.1,written]
    rw [same]; unfold loc; rw [loadAfterWrite,loadAfterWrite]
    split
    · rfl
    · exact echoSlots (Fold.trans previous prefixOk.world) fresh wf tf k
  · rw [postLog.1]
    exact wfStore mid.state _ _ midWf.1
  · rw [postLog.2.2]
    exact midWf.2
end Rep039.Auth

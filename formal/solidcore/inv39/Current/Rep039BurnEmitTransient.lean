import Rep039BurnEmit
import Rep039TransientEvent
open SolidCore.Solidity.Source
namespace Rep039.Burn
open Inv39

theorem emitRunTransient (fuel : Nat) (c : Context) (r : Runtime) (addr val : Nat)
    (account : r.lookupLocal? "account"=some (.word addr)) (qty : r.lookupLocal? "valueAttoRep"=some (.word val))
    (fit : abiAddressFits addr) (fields : c.storageFields=model.core.context.storageFields)
    (events : c.eventDecls=model.core.context.eventDecls) :
    ∃ post,Stmt.eval (fuel+1) model.core.table c r logged.value=pure (.normal post) ∧
      post.locals=r.locals ∧ post.state.storage=r.state.storage ∧ post.state.transient=r.state.transient := by
  obtain ⟨post,emitted⟩ := logSuccess c r addr val fit events
  obtain ⟨storage,locals⟩ := Inv39.logPreservesStorage c r post "Burn" (eventValues r.state addr val) emitted
  refine ⟨post,?_,locals,storage,Rep039.Auth.logPreservesTransient c r post "Burn" _ emitted⟩
  rw [emitResult fuel c r addr val account qty fields events,emitted]
end Rep039.Burn

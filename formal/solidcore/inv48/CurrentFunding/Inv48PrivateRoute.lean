import Inv48PrivatePrefix
open SolidCore.Solidity.Source EvmCompiler.Simulation Inv32Division
namespace Inv48.PrivatePrefix
open Inv48.MainExecution Inv48.PrivateFrame Inv48.OperationsPrefix
open Inv48.RequestTransport Inv48.RequestFields Inv48.RequestNumeric Inv48.RequestExecution
set_option maxRecDepth 262144
set_option maxHeartbeats 12000000

/-- The selected quote checkpoint is reached from this request's entry through
its exact cleanup and guard prefix, including all actual nested calls. -/
theorem request_quote_checkpoint (n t c r body trace after p supplied bounty gas)
    (hp : p<R) (hs : supplied<R) (hb : bounty<R) (hg : gas<2^32)
    (inputs : Inputs r p supplied bounty gas)
    (valid : prefixSite body=true) (quoteSite : quoteBlockSite body=true)
    (run : ExecutesOK (Stmt.eval (n+8) t c r body) trace (.normal after)) :
    ∃ (before finished : Runtime) (suffix : List Stmt) (checkpoint : Interaction.Transcript),
      Inputs before p supplied bounty gas ∧
      ExecutesOK (Stmt.eval (n+6) t c before (quoteBlock suffix)) checkpoint (.normal finished) := by
  obtain ⟨suffix,tail,shape⟩ := prefix_source body valid
  obtain ⟨qs,source⟩ := quote_block_source body quoteSite
  rw [shape] at source
  have selected : atPath (.block (entryRows ++ [.block (prefixRows ++ suffix)] ++ tail)) [5,4]=suffix[0]? := by
    change ((entryRows ++ [.block (prefixRows ++ suffix)] ++ tail)[5]?).bind (fun s => atPath s [4])=_
    rw [List.append_assoc,List.getElem?_append_right (by decide : entryRows.length≤5)]
    change atPath (.block (prefixRows ++ suffix)) [4]=_
    change ((prefixRows ++ suffix)[4]?).bind (fun s => atPath s [])=_
    rw [List.getElem?_append_right (by decide : prefixRows.length≤4)]
    change (suffix[0]?).bind some=_
    simp
  rw [selected] at source
  have suffixEq : suffix=quoteBlock qs::suffix.drop 1 := by
    have decomp := List.drop_eq_getElem?_toList_append (l:=suffix) (i:=0)
    simpa only [List.drop_zero,source,Option.toList_some,List.singleton_append,Nat.zero_add] using decomp
  rw [shape] at run
  obtain ⟨inner,_,ordered⟩ := block_ordered _ _ _ _ _ _ _ run
  rw [List.append_assoc] at ordered
  obtain ⟨cleaned,_,_,_,clean,rest⟩ := ordered_split _ _ _ _ _ _ _ _ ordered
  have pushed : Inputs r.pushScope p supplied bounty gas := by
    simpa only [Inputs,lookup_push_scope] using inputs
  have same := entry_prefix (n+6) t c r.pushScope _ cleaned p supplied bounty gas hp hs hb hg pushed clean
  subst cleaned
  obtain ⟨nestedAfter,_,_,_,nested,_⟩ := ordered_head _ _ _ _ _ _ _ _ rest
  obtain ⟨inside,_,ordered⟩ := block_ordered _ _ _ _ _ _ _ nested
  obtain ⟨before,_,_,_,guards,rest⟩ := ordered_split _ _ _ _ _ _ _ _ ordered
  have retained := guards_inputs (n+1) t c r.pushScope.pushScope _ before p supplied bounty gas
    (by simpa only [Inputs,lookup_push_scope] using inputs) guards
  rw [suffixEq] at rest
  obtain ⟨finished,_,checkpoint,_,actual,_⟩ := ordered_head _ _ _ _ _ _ _ _ rest
  exact ⟨before,finished,qs,_,retained,actual⟩

/-- The numeric quote receives the original three scalars. Its actual entry
binds the source names; no downstream checkpoint-local input premise remains. -/
theorem request_original_quote (n t c r body trace after p supplied bounty gas)
    (hp : p<R) (hs : supplied<R) (hb : bounty<R) (hg : gas<2^32)
    (inputs : Inputs r p supplied bounty gas)
    (valid : prefixSite body=true) (quoteSite : quoteBlockSite body=true)
    (params : ∀ fn, t.lookup? quoteKey=some fn → fn.params=requestParams.take 3)
    (run : ExecutesOK (Stmt.eval (n+8) t c r body) trace (.normal after)) :
    ∃ (fn : InternalFunction) (caller entered : Runtime) (saved : LocalEnv) (result : Result)
      (bodyTrace : Interaction.Transcript),
      t.lookup? quoteKey=some fn ∧
      internalCallEnter? fn [.word p,.word supplied,.word bounty] caller=some (entered,saved) ∧
      entered.lookupLocal? "proposedRepPerEthPrice"=some (.word p) ∧
      entered.lookupLocal? "requestedInitialAttoWeth"=some (.word supplied) ∧
      entered.lookupLocal? "bountyAttoEth"=some (.word bounty) ∧
      ExecutesOK (Stmt.eval (n+3) t {c with checked:=true} entered fn.body) bodyTrace result := by
  obtain ⟨before,finished,suffix,checkpoint,retained,actual⟩ := request_quote_checkpoint n t c r body trace after
    p supplied bounty gas hp hs hb hg inputs valid quoteSite run
  obtain ⟨fn,caller,entered,saved,result,bodyTrace,found,entry,bodyRun⟩ :=
    quote_block_arguments (n+3) t c before suffix checkpoint finished p supplied bounty hp hs hb
      retained.1 retained.2.1 retained.2.2.1 actual
  obtain ⟨P,S,B,_,_⟩ := quote_entry fn caller entered saved p supplied bounty (params fn found) entry
  exact ⟨fn,caller,entered,saved,result,bodyTrace,found,entry,P,S,B,bodyRun⟩

end Inv48.PrivatePrefix
#print axioms Inv48.PrivatePrefix.request_quote_checkpoint
#print axioms Inv48.PrivatePrefix.request_original_quote

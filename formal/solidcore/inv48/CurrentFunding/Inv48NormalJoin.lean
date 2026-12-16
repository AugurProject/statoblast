import Inv48NormalCapture
open SolidCore.Solidity.Source EvmCompiler.Simulation Inv32Division
namespace Inv48.NormalCapture
open Inv48.MainExecution Inv48.PrivateFrame Inv48.OperationsPrefix Inv48.PrivatePrefix
open Inv48.RequestTransport Inv48.RequestFields Inv48.RequestNumeric Inv48.RequestExecution
set_option maxRecDepth 262144
set_option maxHeartbeats 12000000

/-- Funding cell facts concern the actual normal quote body.
Normality, finish, copy, scope exit and restored source scalars are derived. -/
theorem quote_join_normal (n t c r trace after p supplied bounty gas old frame rest)
    (hp : p<R) (hs : supplied<R) (hb : bounty<R)
    (inputs : Inv48.PrivatePrefix.Inputs r p supplied bounty gas)
    (shape : r.locals=((hoist,.memoryRef old)::frame)::rest)
    (source : ∀ fn, t.lookup? quoteKey=some fn → noReturn fn.body=true)
    (run : ExecutesOK (Stmt.eval (n+3) t c r (quoteBlock [quoteCopy])) trace (.normal after)) :
    ∃ (fn : InternalFunction) (entered : Runtime) (callee : Runtime) (bodyTrace : Interaction.Transcript),
      t.lookup? quoteKey=some fn ∧
      internalCallEnter? fn [.word p,.word supplied,.word bounty] (callRuntime r p supplied bounty)=
        some (entered,(callRuntime r p supplied bounty).locals) ∧
      ExecutesOK (Stmt.eval n t {c with checked:=true} entered fn.body) bodyTrace (.normal callee) ∧
      ∀ id a rep halt fee,
        fn.returns=[⟨"quote",quoteType,false⟩] →
        callee.lookupLocal? "quote"=some (.memoryRef id) →
        callee.loadMemory? id=some (quoteTuple a rep halt fee) →
        after.lookupLocal? hoist=some (.memoryRef id) ∧
        after.loadMemory? id=some (quoteTuple a rep halt fee) ∧ Inv48.PrivatePrefix.Inputs after p supplied bounty gas := by
  obtain ⟨fn,entered,callee,returned,inner,bodyTrace,finishTrace,copyTrace,
    found,entry,body,finish,copy,pop⟩ := quote_invocation_normal n t c r trace after p supplied bounty
      hp hs hb inputs.1 inputs.2.1 inputs.2.2.1 source run
  refine ⟨fn,entered,callee,bodyTrace,found,entry,body,?_⟩
  intro id a rep halt fee returns named cell
  have callerRead : (callRuntime r p supplied bounty).lookupLocal? returnName=
      some (.memoryRef r.nextMemory) := by
    simp [Runtime.lookupLocal?,callRuntimeLocals,quoteFrame,LocalEnv.lookup?,Frame.lookup?]
  obtain ⟨_,returnedCell,_,_,_⟩ := quote_return fn (callRuntime r p supplied bounty) callee returned
    r.nextMemory id a rep halt fee finishTrace returns callerRead named cell finish
  have localShape := quote_finish_locals fn r callee returned p supplied bounty id finishTrace returns named finish
  rw [shape] at localShape
  obtain ⟨copied,memory⟩ := quote_copy_end (n+1) t c returned inner p supplied bounty old id frame rest
    copyTrace localShape copy
  have finalShape : after.locals=((hoist,.memoryRef id)::frame)::rest := by rw [pop];exact copied
  refine ⟨?_,?_,?_⟩
  · simp [Runtime.lookupLocal?,finalShape,LocalEnv.lookup?,Frame.lookup?]
  · change after.memory.lookup? id=some (quoteTuple a rep halt fee)
    rw [pop]
    change inner.memory.lookup? id=_
    rw [memory]
    exact returnedCell
  · simpa only [Inv48.PrivatePrefix.Inputs,Runtime.lookupLocal?,finalShape,shape,LocalEnv.lookup?,Frame.lookup?,hoist,
      String.reduceEq,ite_false] using inputs

/-- One contiguous execution joins the original request's quote invocation to
escrow with the actual sender, bounty, callback gas and returned funding fields. -/
theorem quote_then_escrow_normal (n t c r suffix trace after p supplied bounty gas old frame rest)
    (hp : p<R) (hs : supplied<R) (hb : bounty<R) (hg : gas<2^32)
    (inputs : Inv48.PrivatePrefix.Inputs r p supplied bounty gas)
    (shape : r.locals=((hoist,.memoryRef old)::frame)::rest)
    (source : ∀ fn, t.lookup? quoteKey=some fn → noReturn fn.body=true)
    (run : Ordered (n+3) t c r [quoteBlock [quoteCopy],
      .memoryVarDecl quoteType "quote" (some (.var hoist)),
      .varDecl .address "escrow" none,escrowBlock suffix] trace after) :
    ∃ (fn : InternalFunction) (entered : Runtime) (callee : Runtime) (bodyTrace : Interaction.Transcript),
      t.lookup? quoteKey=some fn ∧
      internalCallEnter? fn [.word p,.word supplied,.word bounty] (callRuntime r p supplied bounty)=
        some (entered,(callRuntime r p supplied bounty).locals) ∧
      ExecutesOK (Stmt.eval n t {c with checked:=true} entered fn.body) bodyTrace (.normal callee) ∧
      ∀ id a rep halt fee,
        fn.returns=[⟨"quote",quoteType,false⟩] →
        callee.lookupLocal? "quote"=some (.memoryRef id) →
        callee.loadMemory? id=some (quoteTuple a rep halt fee) →
        a<R → rep<R → halt<R →
        NumericCallee n t c escrowKey [.word c.sender,.word a,.word rep,.word halt,.word bounty,.word gas] := by
  obtain ⟨quoted,_,_,_,quote,remaining⟩ := ordered_head _ _ _ _ _ _ _ _ run
  obtain ⟨fn,entered,callee,bodyTrace,found,entry,body,joined⟩ := quote_join_normal n t c r _ quoted p supplied bounty gas
    old frame rest hp hs hb inputs shape source quote
  refine ⟨fn,entered,callee,bodyTrace,found,entry,body,?_⟩
  intro id a rep halt fee returns named cell ha hr hh
  obtain ⟨binding,allocated,retained⟩ := joined id a rep halt fee returns named cell
  exact quote_to_escrow n t c quoted suffix _ after id a rep halt fee bounty gas
    ha hr hh hb hg binding allocated retained.2.2.1 retained.2.2.2 remaining

/-- The original private scalar entry reaches escrow through the actual
normal quote result. Only the named funding-cell and width obligations remain. -/
theorem request_quote_escrow_normal (n t c r body trace after p supplied bounty gas)
    (hp : p<R) (hs : supplied<R) (hb : bounty<R) (hg : gas<2^32)
    (inputs : Inv48.PrivatePrefix.Inputs r p supplied bounty gas) (valid : prefixSite body=true)
    (quoteSite : quoteCopySite body=true) (transport : transportSite body=true)
    (escrow : escrowSite body=true)
    (source : ∀ fn, t.lookup? quoteKey=some fn → noReturn fn.body=true)
    (params : ∀ fn, t.lookup? quoteKey=some fn → fn.params=requestParams.take 3)
    (run : ExecutesOK (Stmt.eval (n+8) t c r body) trace (.normal after)) :
    ∃ (fn : InternalFunction) (caller entered : Runtime) (saved : LocalEnv) (callee : Runtime)
      (bodyTrace : Interaction.Transcript),
      t.lookup? quoteKey=some fn ∧
      internalCallEnter? fn [.word p,.word supplied,.word bounty] caller=some (entered,saved) ∧
      entered.lookupLocal? "proposedRepPerEthPrice"=some (.word p) ∧
      entered.lookupLocal? "requestedInitialAttoWeth"=some (.word supplied) ∧
      entered.lookupLocal? "bountyAttoEth"=some (.word bounty) ∧
      ExecutesOK (Stmt.eval (n+3) t {c with checked:=true} entered fn.body) bodyTrace (.normal callee) ∧
      ∀ id a rep halt fee,
        fn.returns=[⟨"quote",quoteType,false⟩] →
        callee.lookupLocal? "quote"=some (.memoryRef id) →
        callee.loadMemory? id=some (quoteTuple a rep halt fee) → a<R → rep<R → halt<R →
        NumericCallee (n+3) t c escrowKey
          [.word c.sender,.word a,.word rep,.word halt,.word bounty,.word gas] := by
  obtain ⟨before,inside,suffix,tail,later,old,frame,rest,shape,retained,allocated,ordered⟩ :=
    request_suffix n t c r body trace after p supplied bounty gas hp hs hb hg inputs valid run
  obtain ⟨es,endRows,suffixEq⟩ := flow_source body suffix tail shape quoteSite transport escrow
  rw [suffixEq] at ordered
  obtain ⟨escrowAfter,_,_,_,flow,_⟩ := ordered_split _ _ _ _ _ _ _ _ ordered
  obtain ⟨fn,entered,callee,bodyTrace,found,entry,actual,joined⟩ :=
    quote_then_escrow_normal (n+3) t c before es _ escrowAfter p supplied bounty gas old frame rest
      hp hs hb hg retained allocated source flow
  obtain ⟨P,S,B,_,_⟩ := quote_entry fn _ entered _ p supplied bounty (params fn found) entry
  exact ⟨fn,_,entered,_,callee,bodyTrace,found,entry,P,S,B,actual,joined⟩

end Inv48.NormalCapture
#print axioms Inv48.NormalCapture.quote_join_normal
#print axioms Inv48.NormalCapture.quote_then_escrow_normal

#print axioms Inv48.NormalCapture.request_quote_escrow_normal

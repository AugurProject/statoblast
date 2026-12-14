import Inv48PrivateContinuation
open SolidCore.Solidity.Source EvmCompiler.Simulation Inv32Division
namespace Inv48.PrivatePrefix
open Inv48.MainExecution Inv48.PrivateFrame Inv48.OperationsPrefix
open Inv48.RequestTransport Inv48.RequestFields Inv48.RequestNumeric Inv48.RequestExecution
set_option maxRecDepth 262144
set_option maxHeartbeats 12000000

/-- Funding cell facts are required about the result of this actual quote body.
The finish, copy, scope exit and restored source scalars are all derived. -/
theorem quote_join (n t c r trace after p supplied bounty gas old frame rest)
    (hp : p<R) (hs : supplied<R) (hb : bounty<R)
    (inputs : Inputs r p supplied bounty gas)
    (shape : r.locals=((hoist,.memoryRef old)::frame)::rest)
    (run : ExecutesOK (Stmt.eval (n+3) t c r (quoteBlock [quoteCopy])) trace (.normal after)) :
    ∃ (fn : InternalFunction) (entered : Runtime) (result : Result) (bodyTrace : Interaction.Transcript),
      t.lookup? quoteKey=some fn ∧
      internalCallEnter? fn [.word p,.word supplied,.word bounty] (callRuntime r p supplied bounty)=
        some (entered,(callRuntime r p supplied bounty).locals) ∧
      ExecutesOK (Stmt.eval n t {c with checked:=true} entered fn.body) bodyTrace result ∧
      ∀ callee id a rep halt fee,
        fn.returns=[⟨"quote",quoteType,false⟩] → result=.normal callee →
        callee.lookupLocal? "quote"=some (.memoryRef id) →
        callee.loadMemory? id=some (quoteTuple a rep halt fee) →
        after.lookupLocal? hoist=some (.memoryRef id) ∧
        after.loadMemory? id=some (quoteTuple a rep halt fee) ∧ Inputs after p supplied bounty gas := by
  obtain ⟨fn,entered,result,returned,inner,bodyTrace,finishTrace,copyTrace,
    found,entry,body,finish,copy,pop⟩ := quote_invocation n t c r trace after p supplied bounty
      hp hs hb inputs.1 inputs.2.1 inputs.2.2.1 run
  refine ⟨fn,entered,result,bodyTrace,found,entry,body,?_⟩
  intro callee id a rep halt fee returns same named cell
  subst result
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
  · simpa only [Inputs,Runtime.lookupLocal?,finalShape,shape,LocalEnv.lookup?,Frame.lookup?,hoist,
      String.reduceEq,ite_false] using inputs

/-- One contiguous execution joins the original request's quote invocation to
escrow with the actual sender, bounty, callback gas and returned funding fields. -/
theorem quote_then_escrow (n t c r suffix trace after p supplied bounty gas old frame rest)
    (hp : p<R) (hs : supplied<R) (hb : bounty<R) (hg : gas<2^32)
    (inputs : Inputs r p supplied bounty gas)
    (shape : r.locals=((hoist,.memoryRef old)::frame)::rest)
    (run : Ordered (n+3) t c r [quoteBlock [quoteCopy],
      .memoryVarDecl quoteType "quote" (some (.var hoist)),
      .varDecl .address "escrow" none,escrowBlock suffix] trace after) :
    ∃ (fn : InternalFunction) (entered : Runtime) (result : Result) (bodyTrace : Interaction.Transcript),
      t.lookup? quoteKey=some fn ∧
      internalCallEnter? fn [.word p,.word supplied,.word bounty] (callRuntime r p supplied bounty)=
        some (entered,(callRuntime r p supplied bounty).locals) ∧
      ExecutesOK (Stmt.eval n t {c with checked:=true} entered fn.body) bodyTrace result ∧
      ∀ callee id a rep halt fee,
        fn.returns=[⟨"quote",quoteType,false⟩] → result=.normal callee →
        callee.lookupLocal? "quote"=some (.memoryRef id) →
        callee.loadMemory? id=some (quoteTuple a rep halt fee) →
        a<R → rep<R → halt<R →
        NumericCallee n t c escrowKey [.word c.sender,.word a,.word rep,.word halt,.word bounty,.word gas] := by
  obtain ⟨quoted,_,_,_,quote,remaining⟩ := ordered_head _ _ _ _ _ _ _ _ run
  obtain ⟨fn,entered,result,bodyTrace,found,entry,body,joined⟩ := quote_join n t c r _ quoted p supplied bounty gas
    old frame rest hp hs hb inputs shape quote
  refine ⟨fn,entered,result,bodyTrace,found,entry,body,?_⟩
  intro callee id a rep halt fee returns same named cell ha hr hh
  obtain ⟨binding,allocated,retained⟩ := joined callee id a rep halt fee returns same named cell
  exact quote_to_escrow n t c quoted suffix _ after id a rep halt fee bounty gas
    ha hr hh hb hg binding allocated retained.2.2.1 retained.2.2.2 remaining

end Inv48.PrivatePrefix
#print axioms Inv48.PrivatePrefix.quote_join
#print axioms Inv48.PrivatePrefix.quote_then_escrow

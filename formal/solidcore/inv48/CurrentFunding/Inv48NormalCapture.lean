import Inv48PrivateFlow
open SolidCore.Solidity.Source EvmCompiler.Simulation
namespace Inv48.NormalCapture
open Inv48.MainExecution Inv48.PrivateFrame Inv48.RequestExecution Inv48.OperationsPrefix
set_option maxRecDepth 262144
set_option maxHeartbeats 12000000

/-- Fail-closed grammar for the private request: nested helper returns are
consumed by captureReturn; external success branches are checked recursively. -/
def noReturn : Stmt → Bool
  | .skip | .varDecl .. | .memoryVarDecl .. | .memoryLocalize .. | .assign .. | .requireStmt .. | .emitEvent .. => true
  | .captureReturn .. => true
  | .block rows => rows.all noReturn
  | .ifElse _ yes no => noReturn yes && noReturn no
  | .tryExternalCall kind _ _ value gas first code _ _ success catches =>
    match kind,value,gas,first,code,catches with
    | .staticcall,.word 0,none,false,false,[] => noReturn success
    | _,_,_,_,_,_ => false
  | _ => false

theorem never_returns (fuel t c r stmt trace final values)
    (valid : noReturn stmt=true)
    (run : ExecutesOK (Stmt.eval fuel t c r stmt) trace (.returned final values)) : False := by
  induction fuel generalizing r stmt trace final values with
  | zero => rw [Stmt.eval] at run; cases run
  | succ fuel ih =>
    cases stmt <;> try simp only [noReturn] at valid
    all_goals try contradiction
    case block rows =>
      obtain ⟨inner,_,actual⟩ := block_returned _ _ _ _ _ _ _ _ run
      obtain ⟨prelude,selected,suffix,before,first,checkpoint,shape,_,_,step⟩ :=
        ordered_before_return _ _ _ _ _ _ _ _ actual
      exact ih _ _ _ _ _ (List.all_eq_true.mp valid selected (by rw [shape]; simp)) step
    case captureReturn =>
      rw [Stmt.eval] at run
      obtain ⟨value,_,_,_,_,tail⟩ := normal_bind _ _ _ _ run
      cases value <;> dsimp only at tail
      all_goals repeat' first | split at tail | cases tail
    case ifElse cond yes no =>
      simp only [Bool.and_eq_true] at valid
      obtain ⟨yesValid,noValid⟩ := valid
      rw [Stmt.eval] at run
      obtain ⟨value,_,_,_,_,run⟩ := normal_bind _ _ _ _ run
      cases value with
      | error err => cases run
      | ok pair =>
        dsimp only at run
        repeat' first
          | exact ih _ yes _ _ _ yesValid run
          | exact ih _ no _ _ _ noValid run
          | split at run
          | cases run
    case tryExternalCall =>
      unfold noReturn at valid
      split at valid <;> try contradiction
      rw [Stmt.eval] at run
      dsimp only at run
      have noCatch (raw : List Byte) : TryCatchClause.findMatch? raw []=none := by
        unfold TryCatchClause.findMatch?
        cases revertClassify raw <;> rfl
      repeat' first
        | (simp only [noCatch] at run)
        | split at run
        | obtain ⟨value,_,_,_,_,run⟩ := normal_bind _ _ _ _ run
        | cases run
      have eq := (pureResult _ _ _ run).2
      cases value <;> simp only [Result.mapRuntime] at eq
      all_goals try contradiction
      case returned inner raw =>
        exact ih _ _ _ _ _ valid (by assumption)
    all_goals
      rw [Stmt.eval] at run
      dsimp only at run
      repeat' first
        | split at run
        | obtain ⟨value,_,_,_,_,run⟩ := normal_bind _ _ _ _ run
        | cases run

/-- The actual finish witness excludes every non-returning abort result; the
source grammar excludes explicit returns. Neither witness is discarded. -/
theorem finish_refines_normal (n t c entered fn targets saved result bodyTrace finishTrace after)
    (nonempty : targets.isEmpty=false) (valid : noReturn fn.body=true)
    (body : ExecutesOK (Stmt.eval n t c entered fn.body) bodyTrace result)
    (finish : ExecutesOK (internalCallFinish fn targets saved result) finishTrace (.normal after)) :
    ∃ callee, result=.normal callee ∧
      ExecutesOK (Stmt.eval n t c entered fn.body) bodyTrace (.normal callee) ∧
      ExecutesOK (internalCallFinish fn targets saved (.normal callee)) finishTrace (.normal after) := by
  obtain ⟨callee,values,returned,_,_⟩ := finish_normal_writeback _ _ _ _ _ _ nonempty finish
  cases result <;> simp only [CalleeReturn] at returned
  case normal runtime => exact ⟨runtime,rfl,body,finish⟩
  case returned runtime raw => exact False.elim (never_returns _ _ _ _ _ _ _ _ valid body)

/-- Successful public capture yields a normal private body with the exact
entered runtime, argument read, transcript and original finish evidence. -/
theorem captured_normal (n t c r targets key args trace after)
    (nonempty : targets.isEmpty=false)
    (source : ∀ fn, t.lookup? key=some fn → noReturn fn.body=true)
    (run : ExecutesOK (Stmt.eval (n+2) t c r
      (.captureReturn targets (.internalCall targets key args))) trace (.normal after)) :
    ∃ (fn : InternalFunction) (arguments : List Value) (evaluated entered callee : Runtime)
      (saved : LocalEnv) (argumentTrace bodyTrace finishTrace : Interaction.Transcript),
      t.lookup? key=some fn ∧
      internalCallEnter? fn arguments evaluated=some (entered,saved) ∧
      trace=argumentTrace ++ (bodyTrace ++ finishTrace) ∧
      Interaction.Executes (Expr.evalRefArgList c r args).caught argumentTrace
        (.ok (.ok (arguments,evaluated))) ∧
      ExecutesOK (Stmt.eval n t {c with checked:=true} entered fn.body) bodyTrace (.normal callee) ∧
      ExecutesOK (internalCallFinish fn targets saved (.normal callee)) finishTrace (.normal after) := by
  have actual := captured_call_normal n t c r targets key args trace after run
  obtain ⟨fn,arguments,evaluated,entered,saved,result,a,b,d,found,entry,split,reads,body,finish⟩ :=
    internal_call_outcomes n t c r targets key args trace after actual
  obtain ⟨callee,same,normal,retained⟩ := finish_refines_normal n t {c with checked:=true}
    entered fn targets saved result b d after nonempty (source fn found) body finish
  exact ⟨fn,arguments,evaluated,entered,callee,saved,a,b,d,found,entry,split,reads,normal,retained⟩

/-- Either public route recovers the normal private request invocation and its
actual finish, at the same source-selected checkpoint of the public run. -/
theorem public_request_normal (operations n t c r body trace after)
    (site : capturedSite body (publicPath operations) requestKey=true)
    (source : ∀ fn, t.lookup? requestKey=some fn → noReturn fn.body=true)
    (run : ExecutesOK (Stmt.eval (n+(publicPath operations).length+2) t c r body)
      trace (.normal after)) :
    ∃ (fn : InternalFunction) (arguments : List Value) (caller evaluated entered callee returned : Runtime)
      (saved : LocalEnv) (targets : List String) (args : List Expr)
      (first checkpoint later argumentTrace bodyTrace finishTrace : Interaction.Transcript),
      atPath body (publicPath operations)=some (.captureReturn targets (.internalCall targets requestKey args)) ∧
      t.lookup? requestKey=some fn ∧
      trace=first ++ (checkpoint ++ later) ∧
      checkpoint=argumentTrace ++ (bodyTrace ++ finishTrace) ∧
      Interaction.Executes (Expr.evalRefArgList c caller args).caught argumentTrace
        (.ok (.ok (arguments,evaluated))) ∧
      internalCallEnter? fn arguments evaluated=some (entered,saved) ∧
      ExecutesOK (Stmt.eval n t {c with checked:=true} entered fn.body) bodyTrace (.normal callee) ∧
      ExecutesOK (internalCallFinish fn targets saved (.normal callee)) finishTrace (.normal returned) := by
  obtain ⟨targets,args,nonempty,selected⟩ := captured_source _ _ _ site
  obtain ⟨fuel,caller,returned,first,checkpoint,later,enough,split,actual⟩ :=
    path_normal (publicPath operations) _ _ _ _ _ _ _ _ selected run
  have same : fuel=n+2 := by omega
  subst fuel
  obtain ⟨fn,arguments,evaluated,entered,callee,saved,a,b,d,found,entry,partition,reads,normal,finish⟩ :=
    captured_normal n t c caller targets requestKey args checkpoint returned nonempty source actual
  exact ⟨fn,arguments,caller,evaluated,entered,callee,returned,saved,targets,args,
    first,checkpoint,later,a,b,d,selected,found,split,partition,reads,entry,normal,finish⟩

/-- Numeric argument readback and normal-result refinement refer to this same
captured invocation. This supplies the original scalar entry needed by the
private prefix proof while retaining the actual successful finish. -/
theorem captured_request_entry (n t c r targets args trace after p supplied bounty gas)
    (nonempty : targets.isEmpty=false)
    (source : ∀ fn, t.lookup? requestKey=some fn → noReturn fn.body=true)
    (params : ∀ fn, t.lookup? requestKey=some fn → fn.params=Inv48.RequestTransport.requestParams)
    (words : Expr.evalRefArgList c r args=pure ([.word p,.word supplied,.word bounty,.word gas],r))
    (run : ExecutesOK (Stmt.eval (n+2) t c r
      (.captureReturn targets (.internalCall targets requestKey args))) trace (.normal after)) :
    ∃ (fn : InternalFunction) (entered callee : Runtime) (saved : LocalEnv)
      (bodyTrace finishTrace : Interaction.Transcript),
      t.lookup? requestKey=some fn ∧
      internalCallEnter? fn [.word p,.word supplied,.word bounty,.word gas] r=some (entered,saved) ∧
      Inv48.PrivatePrefix.Inputs entered p supplied bounty gas ∧
      trace=bodyTrace ++ finishTrace ∧
      ExecutesOK (Stmt.eval n t {c with checked:=true} entered fn.body) bodyTrace (.normal callee) ∧
      ExecutesOK (internalCallFinish fn targets saved (.normal callee)) finishTrace (.normal after) := by
  obtain ⟨fn,arguments,evaluated,entered,callee,saved,a,b,d,found,entry,partition,reads,normal,finish⟩ :=
    captured_normal n t c r targets requestKey args trace after nonempty source run
  obtain ⟨same,runtime,empty⟩ := Inv48.RequestArguments.argument_readback c r evaluated args
    arguments [.word p,.word supplied,.word bounty,.word gas] a words reads
  subst arguments
  subst evaluated
  obtain ⟨P,S,B,G,_,_⟩ := Inv48.RequestTransport.request_entry fn r entered saved p supplied bounty gas
    (params fn found) entry
  exact ⟨fn,entered,callee,saved,b,d,found,entry,⟨P,S,B,G⟩,by simpa only [empty,List.nil_append] using partition,
    normal,finish⟩

/-- The selected numeric quote body also has a normal result. This discharges
the result-constructor premise of quote-to-escrow transport; named funding-cell
and width derivation remain separate obligations about this actual callee. -/
theorem quote_invocation_normal (n t c r trace after p supplied bounty)
    (hp : p<Inv32Division.R) (hs : supplied<Inv32Division.R) (hb : bounty<Inv32Division.R)
    (P : r.lookupLocal? "proposedRepPerEthPrice"=some (.word p))
    (S : r.lookupLocal? "requestedInitialAttoWeth"=some (.word supplied))
    (B : r.lookupLocal? "bountyAttoEth"=some (.word bounty))
    (source : ∀ fn, t.lookup? Inv48.MainExecution.quoteKey=some fn → noReturn fn.body=true)
    (run : ExecutesOK (Stmt.eval (n+3) t c r
      (Inv48.RequestNumeric.quoteBlock [Inv48.PrivatePrefix.quoteCopy])) trace (.normal after)) :
    ∃ (fn : InternalFunction) (entered callee returned inner : Runtime)
      (bodyTrace finishTrace copyTrace : Interaction.Transcript),
      t.lookup? Inv48.MainExecution.quoteKey=some fn ∧
      internalCallEnter? fn [.word p,.word supplied,.word bounty]
        (Inv48.PrivatePrefix.callRuntime r p supplied bounty)=
        some (entered,(Inv48.PrivatePrefix.callRuntime r p supplied bounty).locals) ∧
      ExecutesOK (Stmt.eval n t {c with checked:=true} entered fn.body) bodyTrace (.normal callee) ∧
      ExecutesOK (internalCallFinish fn [Inv48.PrivatePrefix.returnName]
        (Inv48.PrivatePrefix.callRuntime r p supplied bounty).locals (.normal callee))
        finishTrace (.normal returned) ∧
      ExecutesOK (Stmt.eval (n+2) t c returned Inv48.PrivatePrefix.quoteCopy) copyTrace (.normal inner) ∧
      after=inner.popScope := by
  obtain ⟨fn,entered,result,returned,inner,b,d,e,found,entry,body,finish,copy,pop⟩ :=
    Inv48.PrivatePrefix.quote_invocation n t c r trace after p supplied bounty hp hs hb P S B run
  obtain ⟨callee,_,normal,finish⟩ := finish_refines_normal n t {c with checked:=true} entered fn
    [Inv48.PrivatePrefix.returnName] _ result b d returned rfl (source fn found) body finish
  exact ⟨fn,entered,callee,returned,inner,b,d,e,found,entry,normal,finish,copy,pop⟩

end Inv48.NormalCapture
#print axioms Inv48.NormalCapture.never_returns

#print axioms Inv48.NormalCapture.finish_refines_normal
#print axioms Inv48.NormalCapture.captured_normal

#print axioms Inv48.NormalCapture.public_request_normal

#print axioms Inv48.NormalCapture.captured_request_entry

#print axioms Inv48.NormalCapture.quote_invocation_normal

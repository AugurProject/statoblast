import Inv48NormalJoin
import Inv48MinimumJoined
open SolidCore.Solidity.Source EvmCompiler.Simulation Inv32Division
namespace Inv48.NormalCapture
open Inv48.MainExecution Inv48.PrivateFrame Inv48.PrivatePrefix Inv48.OperationsPrefix
open Inv48.RequestTransport Inv48.RequestFields Inv48.RequestNumeric Inv48.RequestExecution
set_option maxRecDepth 262144
set_option maxHeartbeats 12000000

/-- The allocated id and default funding tuple come from actual function entry
and localization. Neither a checkpoint binding nor an arbitrary cell is assumed. -/
theorem quote_enter_localized (fn : InternalFunction) (caller entered localized : Runtime)
    (saved : LocalEnv) (p supplied bounty n t c trace)
    (params : fn.params=requestParams.take 3)
    (returns : fn.returns=[⟨"quote",quoteType,false⟩])
    (entry : internalCallEnter? fn [.word p,.word supplied,.word bounty] caller=some (entered,saved))
    (run : ExecutesOK (Stmt.eval (n+1) t c entered
      (.memoryLocalize quoteType "quote")) trace (.normal localized)) :
    trace=[] ∧ localized.lookupLocal? "quote"=some (.memoryRef entered.nextMemory) ∧
      localized.loadMemory? entered.nextMemory=some (quoteTuple 0 0 0 0) ∧
      localized.nextMemory=entered.nextMemory+1 ∧ entered.nextMemory<localized.nextMemory := by
  obtain ⟨initial,actual,binding⟩ := quote_entry_binding fn caller p supplied bounty
    (by simpa [requestParams] using params) returns
  have same := Option.some.inj (actual.symm.trans entry)
  have equal : initial=entered := congrArg Prod.fst same
  subst initial
  obtain ⟨empty,named,cell⟩ := quote_localization n t c entered trace localized 0 0 0 0 binding run
  obtain ⟨counter,fresh⟩ := quote_localization_frontier n t c entered trace localized 0 0 0 0 binding run
  exact ⟨empty,named,cell,counter,fresh⟩

/-- The complete cleanup/localization prefix starts from the actual scalar
callee entry. Its suffix, default cell and fresh id share that execution. -/
theorem quote_body_allocation (fn : InternalFunction) (caller entered final : Runtime)
    (saved : LocalEnv) (p supplied bounty n t c suffix trace)
    (hp : p<R) (hs : supplied<R) (hb : bounty<R)
    (params : fn.params=requestParams.take 3)
    (returns : fn.returns=[⟨"quote",quoteType,false⟩])
    (shape : fn.body=.block (quoteParameterNames.map parameterCleanup ++
      .memoryLocalize quoteType "quote" :: suffix))
    (entry : internalCallEnter? fn [.word p,.word supplied,.word bounty] caller=some (entered,saved))
    (run : ExecutesOK (Stmt.eval (n+2) t c entered fn.body) trace (.normal final)) :
    ∃ allocated inner,
      final=inner.popScope ∧
      allocated.lookupLocal? "quote"=some (.memoryRef entered.nextMemory) ∧
      allocated.loadMemory? entered.nextMemory=some (quoteTuple 0 0 0 0) ∧
      entered.nextMemory<allocated.nextMemory ∧
      Ordered (n+1) t c allocated suffix trace inner := by
  obtain ⟨P,S,B,_,_⟩ := quote_entry fn caller entered saved p supplied bounty params entry
  obtain ⟨initial,actual,binding⟩ := quote_entry_binding fn caller p supplied bounty
    (by simpa [requestParams] using params) returns
  have equal : initial=entered := congrArg Prod.fst (Option.some.inj (actual.symm.trans entry))
  subst initial
  rw [shape] at run
  exact quote_initial_allocation n t c entered suffix trace final p supplied bounty P S B hp hs hb binding run

/-- Authenticate the generated cleanup/allocation prefix without replacing
its remaining body. -/
def allocationSite (body : Stmt) : Bool :=
  match body with
  | .block (.assign (.var "proposedRepPerEthPrice") (.castOp .uintCleanup 256 (.var "proposedRepPerEthPrice")) ::
      .assign (.var "requestedInitialAttoWeth") (.castOp .uintCleanup 256 (.var "requestedInitialAttoWeth")) ::
      .assign (.var "bountyAttoEth") (.castOp .uintCleanup 256 (.var "bountyAttoEth")) ::
      .memoryLocalize (.tuple [.uint256,.uint256,.uint256,.uint256]) "quote" :: _) => true
  | _ => false

theorem allocation_source (body : Stmt) (valid : allocationSite body=true) :
    ∃ suffix, body=.block (quoteParameterNames.map parameterCleanup ++
      .memoryLocalize quoteType "quote" :: suffix) := by
  unfold allocationSite at valid
  split at valid
  · exact ⟨_,rfl⟩
  · contradiction

/-- A numeric call which retains its actual successful epilogue. The body may
return explicitly; normalizing its constructor would lose the escrow's tuple. -/
def FinishedCallee (fuel : Nat) (t : FunctionTable) (c : Context) (key : String)
    (values : List Value) (targets : List String) : Prop :=
  ∃ (fn : InternalFunction) (caller entered returned : Runtime) (saved : LocalEnv)
    (result : Result) (bodyTrace finishTrace : Interaction.Transcript),
    t.lookup? key=some fn ∧ internalCallEnter? fn values caller=some (entered,saved) ∧
    ExecutesOK (Stmt.eval fuel t {c with checked:=true} entered fn.body) bodyTrace result ∧
    ExecutesOK (internalCallFinish fn targets saved result) finishTrace (.normal returned)

/-- Prefix readback and successful finish are recovered from the same call. -/
theorem prefix_call_finished (n t c r declarations suffix targets key arguments expected trace after)
    (prefixWords : ∀ caller checkpoint,
      Ordered (n+2) t c r.pushScope declarations checkpoint caller →
        Expr.evalRefArgList c caller arguments=pure (expected,caller))
    (run : ExecutesOK (Stmt.eval (n+3) t c r
      (.block (declarations ++ .captureReturn targets (.internalCall targets key arguments) :: suffix)))
      trace (.normal after)) : FinishedCallee n t c key expected targets := by
  obtain ⟨inner,_,ordered⟩ := block_ordered _ _ _ _ _ _ _ run
  obtain ⟨caller,checkpoint,_,_,prior,tail⟩ := ordered_split _ _ _ _ _ _ _ _ ordered
  obtain ⟨returned,_,_,_,captured,_⟩ := ordered_head _ _ _ _ _ _ _ _ tail
  have actual := captured_call_normal n _ _ _ _ _ _ _ _ captured
  obtain ⟨fn,values,evaluated,entered,saved,result,a,b,d,found,entry,_,reads,body,finish⟩ :=
    internal_call_outcomes n _ _ _ _ _ _ _ _ actual
  obtain ⟨args,runtime,_⟩ := Inv48.RequestArguments.argument_readback _ _ _ _ _ _ _ (prefixWords caller checkpoint prior) reads
  subst values
  subst evaluated
  exact ⟨fn,caller,entered,returned,saved,result,b,d,found,entry,body,finish⟩

/-- All six escrow words retain the finish which validates the callee result. -/
theorem escrow_block_finished (n t c r suffix trace after id a rep halt fee bounty gas)
    (ha : a<R) (hr : rep<R) (hh : halt<R) (hb : bounty<R) (hg : gas<2^32)
    (binding : r.lookupLocal? "quote"=some (.memoryRef id))
    (cell : r.loadMemory? id=some (quoteTuple a rep halt fee))
    (B : r.lookupLocal? "bountyAttoEth"=some (.word bounty))
    (G : r.lookupLocal? "callbackGasLimit"=some (.word gas))
    (run : ExecutesOK (Stmt.eval (n+3) t c r (escrowBlock suffix)) trace (.normal after)) :
    FinishedCallee n t c escrowKey [.word c.sender,.word a,.word rep,.word halt,.word bounty,.word gas]
      ["_ret__createReportEscrow_0","_ret__createReportEscrow_1"] := by
  apply prefix_call_finished n t c r _ _ _ _ _ _ trace after _ run
  intro caller checkpoint prior
  exact escrow_prefix_words (n+1) t c r.pushScope checkpoint caller id a rep halt fee bounty gas ha hr hh hb hg
    ((lookup_push_scope _ _).trans binding) cell ((lookup_push_scope _ _).trans B)
    ((lookup_push_scope _ _).trans G) prior

/-- Quote aliasing reaches a successfully finished escrow call. -/
theorem quote_to_escrow_finished (n t c r suffix trace after id a rep halt fee bounty gas)
    (ha : a<R) (hr : rep<R) (hh : halt<R) (hb : bounty<R) (hg : gas<2^32)
    (binding : r.lookupLocal? "_sol_hoist_0"=some (.memoryRef id))
    (cell : r.loadMemory? id=some (quoteTuple a rep halt fee))
    (B : r.lookupLocal? "bountyAttoEth"=some (.word bounty))
    (G : r.lookupLocal? "callbackGasLimit"=some (.word gas))
    (run : Ordered (n+3) t c r [
      .memoryVarDecl quoteType "quote" (some (.var "_sol_hoist_0")),
      .varDecl .address "escrow" none,escrowBlock suffix] trace after) :
    FinishedCallee n t c escrowKey [.word c.sender,.word a,.word rep,.word halt,.word bounty,.word gas]
      ["_ret__createReportEscrow_0","_ret__createReportEscrow_1"] := by
  obtain ⟨aliased,_,_,_,aliasRun,tail⟩ := ordered_head _ _ _ _ _ _ _ _ run
  rw [quote_alias (n+2) t c r id binding] at aliasRun
  cases aliasRun
  obtain ⟨declared,_,_,_,decl,tail⟩ := ordered_head _ _ _ _ _ _ _ _ tail
  rw [Stmt.eval] at decl
  dsimp only at decl
  rw [Ty.defaultValue] at decl
  cases decl
  obtain ⟨final,_,_,_,call,tail⟩ := ordered_head _ _ _ _ _ _ _ _ tail
  cases tail
  apply escrow_block_finished n t c
    ((r.declareLocal "quote" (.memoryRef id)).declareLocal "escrow" (.word 0))
    suffix _ after id a rep halt fee bounty gas ha hr hh hb hg
  · simp [lookup_declare_other,lookup_declare_self]
  · exact cell
  · simpa [lookup_declare_other] using B
  · simpa [lookup_declare_other] using G
  · exact call
/-- Preserve successful escrow finish through the contiguous quote/request flow. -/
theorem quote_then_escrow_finished (n t c r suffix trace after p supplied bounty gas old frame rest)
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
        FinishedCallee n t c escrowKey [.word c.sender,.word a,.word rep,.word halt,.word bounty,.word gas]
          ["_ret__createReportEscrow_0","_ret__createReportEscrow_1"] := by
  obtain ⟨quoted,_,_,_,quote,remaining⟩ := ordered_head _ _ _ _ _ _ _ _ run
  obtain ⟨fn,entered,callee,bodyTrace,found,entry,body,joined⟩ := quote_join_normal n t c r _ quoted p supplied bounty gas
    old frame rest hp hs hb inputs shape source quote
  refine ⟨fn,entered,callee,bodyTrace,found,entry,body,?_⟩
  intro id a rep halt fee returns named cell ha hr hh
  obtain ⟨binding,allocated,retained⟩ := joined id a rep halt fee returns named cell
  exact quote_to_escrow_finished n t c quoted suffix _ after id a rep halt fee bounty gas
    ha hr hh hb hg binding allocated retained.2.2.1 retained.2.2.2 remaining

/-- The original private scalar entry reaches escrow through the actual
normal quote result. Only the named funding-cell and width obligations remain. -/
theorem request_quote_escrow_finished (n t c r body trace after p supplied bounty gas)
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
        FinishedCallee (n+3) t c escrowKey
          [.word c.sender,.word a,.word rep,.word halt,.word bounty,.word gas]
          ["_ret__createReportEscrow_0","_ret__createReportEscrow_1"] := by
  obtain ⟨before,inside,suffix,tail,later,old,frame,rest,shape,retained,allocated,ordered⟩ :=
    request_suffix n t c r body trace after p supplied bounty gas hp hs hb hg inputs valid run
  obtain ⟨es,endRows,suffixEq⟩ := flow_source body suffix tail shape quoteSite transport escrow
  rw [suffixEq] at ordered
  obtain ⟨escrowAfter,_,_,_,flow,_⟩ := ordered_split _ _ _ _ _ _ _ _ ordered
  obtain ⟨fn,entered,callee,bodyTrace,found,entry,actual,joined⟩ :=
    quote_then_escrow_finished (n+3) t c before es _ escrowAfter p supplied bounty gas old frame rest
      hp hs hb hg retained allocated source flow
  obtain ⟨P,S,B,_,_⟩ := quote_entry fn _ entered _ p supplied bounty (params fn found) entry
  exact ⟨fn,_,entered,_,callee,bodyTrace,found,entry,P,S,B,actual,joined⟩

/-- Recover quote allocation and its remaining generated statements from the
original request execution. The final-cell/width continuation is kept explicit
until those writes and guards have been joined to this allocated suffix. -/
theorem request_quote_allocation (n t c r body trace after p supplied bounty gas)
    (hp : p<R) (hs : supplied<R) (hb : bounty<R) (hg : gas<2^32)
    (inputs : Inv48.PrivatePrefix.Inputs r p supplied bounty gas) (valid : prefixSite body=true)
    (quoteSite : quoteCopySite body=true) (transport : transportSite body=true)
    (escrow : escrowSite body=true)
    (source : ∀ fn, t.lookup? quoteKey=some fn → noReturn fn.body=true)
    (params : ∀ fn, t.lookup? quoteKey=some fn → fn.params=requestParams.take 3)
    (returns : ∀ fn, t.lookup? quoteKey=some fn → fn.returns=[⟨"quote",quoteType,false⟩])
    (allocation : ∀ fn, t.lookup? quoteKey=some fn → allocationSite fn.body=true)
    (run : ExecutesOK (Stmt.eval (n+8) t c r body) trace (.normal after)) :
    ∃ (fn : InternalFunction) (caller entered : Runtime) (saved : LocalEnv)
      (callee allocated inner : Runtime) (suffix : List Stmt) (bodyTrace : Interaction.Transcript),
      t.lookup? quoteKey=some fn ∧
      internalCallEnter? fn [.word p,.word supplied,.word bounty] caller=some (entered,saved) ∧
      ExecutesOK (Stmt.eval (n+3) t {c with checked:=true} entered fn.body) bodyTrace (.normal callee) ∧
      allocated.lookupLocal? "quote"=some (.memoryRef entered.nextMemory) ∧
      allocated.loadMemory? entered.nextMemory=some (quoteTuple 0 0 0 0) ∧
      entered.nextMemory<allocated.nextMemory ∧
      Ordered (n+2) t {c with checked:=true} allocated suffix bodyTrace inner ∧
      callee=inner.popScope ∧
      ∀ id a rep halt fee,
        callee.lookupLocal? "quote"=some (.memoryRef id) →
        callee.loadMemory? id=some (quoteTuple a rep halt fee) → a<R → rep<R → halt<R →
        FinishedCallee (n+3) t c escrowKey
          [.word c.sender,.word a,.word rep,.word halt,.word bounty,.word gas]
          ["_ret__createReportEscrow_0","_ret__createReportEscrow_1"] := by
  obtain ⟨fn,caller,entered,saved,callee,bodyTrace,found,entry,_,_,_,actual,joined⟩ :=
    request_quote_escrow_finished n t c r body trace after p supplied bounty gas hp hs hb hg inputs
      valid quoteSite transport escrow source params run
  obtain ⟨suffix,shape⟩ := allocation_source fn.body (allocation fn found)
  obtain ⟨allocated,inner,pop,named,cell,fresh,ordered⟩ :=
    quote_body_allocation fn caller entered callee saved p supplied bounty (n+1) t
      {c with checked:=true} suffix bodyTrace hp hs hb (params fn found) (returns fn found) shape entry actual
  exact ⟨fn,caller,entered,saved,callee,allocated,inner,suffix,bodyTrace,
    found,entry,actual,named,cell,fresh,ordered,pop,
    fun id a rep halt fee named cell ha hr hh =>
      joined id a rep halt fee (returns fn found) named cell ha hr hh⟩

/-- Carry the original six arguments and successful finish into the actual
escrow body, keeping its result for subsequent token and CREATE obligations. -/
theorem finished_escrow_entry (n t c weth rep halt bounty gas)
    (params : ∀ fn, t.lookup? escrowKey=some fn → fn.params=escrowParams)
    (actual : FinishedCallee n t c escrowKey
      [.word c.sender,.word weth,.word rep,.word halt,.word bounty,.word gas]
      ["_ret__createReportEscrow_0","_ret__createReportEscrow_1"]) :
    ∃ (fn : InternalFunction) (entered returned : Runtime) (saved : LocalEnv) (result : Result)
      (trace finishTrace : Interaction.Transcript),
      t.lookup? escrowKey=some fn ∧
      entered.lookupLocal? "sponsor"=some (.word c.sender) ∧
      entered.lookupLocal? "wethAmount"=some (.word weth) ∧
      entered.lookupLocal? "repAmount"=some (.word rep) ∧
      entered.lookupLocal? "haltAmount"=some (.word halt) ∧
      entered.lookupLocal? "bounty"=some (.word bounty) ∧
      entered.lookupLocal? "callbackGasLimit"=some (.word gas) ∧
      ExecutesOK (Stmt.eval n t {c with checked:=true} entered fn.body) trace result ∧
      ExecutesOK (internalCallFinish fn ["_ret__createReportEscrow_0","_ret__createReportEscrow_1"]
        saved result) finishTrace (.normal returned) := by
  obtain ⟨fn,caller,entered,returned,saved,result,trace,finishTrace,found,entry,body,finish⟩ := actual
  obtain ⟨S,W,R,H,B,G,_,_⟩ := escrow_entry fn caller entered saved c.sender weth rep halt bounty gas
    (params fn found) entry
  exact ⟨fn,entered,returned,saved,result,trace,finishTrace,found,S,W,R,H,B,G,body,finish⟩

/-- Escrow calls may transfer value. Both ordinary calls and static calls
consume their ABI return in an explicitly return-free success branch. Empty
catch lists and the production gas/code options remain checked. -/
def escrowNoReturn : Stmt → Bool
  | .skip | .varDecl .. | .memoryVarDecl .. | .memoryLocalize .. | .assign .. | .requireStmt .. | .emitEvent .. => true
  | .captureReturn .. => true
  | .block rows => rows.all escrowNoReturn
  | .ifElse _ yes no => escrowNoReturn yes && escrowNoReturn no
  | .tryExternalCall _ _ _ _ gas first code _ _ success catches =>
    match gas,first,code,catches with
    | none,false,false,[] => escrowNoReturn success
    | _,_,_,_ => false
  | _ => false

theorem escrow_never_returns (fuel t c r stmt trace final values)
    (valid : escrowNoReturn stmt=true)
    (run : ExecutesOK (Stmt.eval fuel t c r stmt) trace (.returned final values)) : False := by
  induction fuel generalizing r stmt trace final values with
  | zero => rw [Stmt.eval] at run; cases run
  | succ fuel ih =>
    cases stmt <;> try simp only [escrowNoReturn] at valid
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
      unfold escrowNoReturn at valid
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

theorem escrow_finish_refines_normal (n t c entered fn targets saved result bodyTrace finishTrace after)
    (nonempty : targets.isEmpty=false) (valid : escrowNoReturn fn.body=true)
    (body : ExecutesOK (Stmt.eval n t c entered fn.body) bodyTrace result)
    (finish : ExecutesOK (internalCallFinish fn targets saved result) finishTrace (.normal after)) :
    ∃ callee, result=.normal callee ∧
      ExecutesOK (Stmt.eval n t c entered fn.body) bodyTrace (.normal callee) ∧
      ExecutesOK (internalCallFinish fn targets saved (.normal callee)) finishTrace (.normal after) := by
  obtain ⟨callee,values,returned,_,_⟩ := finish_normal_writeback _ _ _ _ _ _ nonempty finish
  cases result <;> simp only [CalleeReturn] at returned
  case normal runtime => exact ⟨runtime,rfl,body,finish⟩
  case returned runtime raw => exact False.elim (escrow_never_returns _ _ _ _ _ _ _ _ valid body)

def escrowCompositionSite (body : Stmt) : Bool :=
  match body with
  | .block [_,_,_,_,_,_,_,_,.block _] => true
  | _ => false

theorem escrow_composition_source (body : Stmt) (valid : escrowCompositionSite body=true) :
    ∃ outer stages, body=.block (outer ++ [.block stages]) := by
  unfold escrowCompositionSite at valid
  split at valid
  · exact ⟨[_,_,_,_,_,_,_,_],_,rfl⟩
  · contradiction

def feeKey := "__internal__maxSettlementBaseFee()#[]"
def feeTarget := "_ret__maxSettlementBaseFee_0"
def feeHoist : Stmt := .block [
  .varDecl .uint256 feeTarget none,
  .captureReturn [feeTarget] (.internalCall [feeTarget] feeKey []),
  .assign (.var "_sol_hoist_0") (.var feeTarget)]
def feeWrite : Stmt := .assign (.index (.var "quote") (.word 3))
  (.castOp .uintCleanup 256 (.var "_sol_hoist_0"))
def feeTail : List Stmt := [.varDecl .uint256 "_sol_hoist_0" none,feeHoist,feeWrite]

/-- Authenticate the terminal generated helper/copy/write sequence. -/
def feeSite (body : Stmt) : Bool :=
  match body with
  | .block [_,_,_,_,.block rows] =>
    match rows.drop (rows.length-3) with
    | [.varDecl .uint256 "_sol_hoist_0" none,
        .block [.varDecl .uint256 "_ret__maxSettlementBaseFee_0" none,
          .captureReturn ["_ret__maxSettlementBaseFee_0"]
            (.internalCall ["_ret__maxSettlementBaseFee_0"] "__internal__maxSettlementBaseFee()#[]" []),
          .assign (.var "_sol_hoist_0") (.var "_ret__maxSettlementBaseFee_0")],
        .assign (.index (.var "quote") (.word 3))
          (.castOp .uintCleanup 256 (.var "_sol_hoist_0"))] => true
    | _ => false
  | _ => false

theorem fee_source (body : Stmt) (valid : feeSite body=true) :
    ∃ outer prelude, body=.block (outer ++ [.block (prelude ++ feeTail)]) := by
  unfold feeSite at valid
  split at valid
  · rename_i original a b c d rows
    split at valid
    · rename_i tailShape
      refine ⟨[a,b,c,d],rows.take (rows.length-3),?_⟩
      have equal : rows.drop (rows.length-3)=feeTail := tailShape
      rw [←equal,List.take_append_drop]
      rfl
    · contradiction
  · contradiction

/-- The fee update changes precisely field three of the original allocation.
The collateral, REP and halt words, local alias and allocation frontier survive. -/
theorem quote_fee_write (c r id a rep halt old fee after)
    (named : r.lookupLocal? "quote"=some (.memoryRef id))
    (cell : r.loadMemory? id=some (quoteTuple a rep halt old))
    (write : (ResolvedLValue.valueIndex (.memoryCell id) 3).write c r (.word fee)=.ok after) :
    after.lookupLocal? "quote"=some (.memoryRef id) ∧
      after.loadMemory? id=some (quoteTuple a rep halt fee) ∧
      after.locals=r.locals ∧ after.nextMemory=r.nextMemory := by
  have stored := quote_tuple_cell_write c r id a rep halt old 3 fee after a rep halt fee cell rfl write
  have read : (ResolvedLValue.memoryCell id).read c r=.ok (quoteTuple a rep halt old) := by
    simp [ResolvedLValue.read,ResolvedLValue.readRaw,cell,Runtime.derefMemoryValue,
      quoteTuple,Bind.bind,Except.bind]
  simp only [ResolvedLValue.write,read] at write
  change (do
    let updated ← (quoteTuple a rep halt old).setIndex? 3 (.word fee)
    (ResolvedLValue.memoryCell id).writeContainer c r updated)=.ok after at write
  change (match r.storeMemory? id (quoteTuple a rep halt fee) with
    | some updated => Except.ok updated
    | none => Except.error RevertData.typeMismatch)=Except.ok after at write
  simp only [Runtime.storeMemory?,cell] at write
  cases write
  exact ⟨named,stored,rfl,rfl⟩

/-- Extract the real field-three resolution and write from the final assignment.
Its RHS is the helper's scalar return; no post-write tuple is assumed. -/
theorem quote_fee_assignment (n t c r kind bits expr fee trace after id a rep halt old)
    (named : r.lookupLocal? "quote"=some (.memoryRef id))
    (cell : r.loadMemory? id=some (quoteTuple a rep halt old))
    (rhs : Expr.eval c r (.castOp kind bits expr)=pure (.word fee,r))
    (run : ExecutesOK (Stmt.eval (n+1) t c r
      (.assign (.index (.var "quote") (.word 3)) (.castOp kind bits expr))) trace (.normal after)) :
    after.lookupLocal? "quote"=some (.memoryRef id) ∧
      after.loadMemory? id=some (quoteTuple a rep halt fee) ∧
      after.locals=r.locals ∧ after.nextMemory=r.nextMemory := by
  have resolution := quote_other_resolver c r id 3 named (Or.inr (Or.inr rfl))
  have preserving := cast_rhs_preserving _ _ _ _ _ _ rhs
  simp only [Stmt.eval] at run
  split at run
  all_goals
    simp only [rhs,preserving] at run
    obtain ⟨result,_,_,_,expression,tail⟩ := normal_bind _ _ _ _ run
    cases expression
    dsimp only at tail
    rw [resolution] at tail
    obtain ⟨result,_,_,_,resolved,tail⟩ := normal_bind _ _ _ _ tail
    cases resolved
    dsimp only at tail
    cases write : (ResolvedLValue.valueIndex (.memoryCell id) 3).write c r (.word fee) with
    | error err => rw [write] at tail; cases tail
    | ok updated =>
      rw [write] at tail
      cases tail
      exact quote_fee_write _ _ _ _ _ _ _ _ _ named cell write

/-- A real tuple write retains the complete tuple, local environment and
allocation frontier. The replacement tuple is checked by setIndex?. -/
theorem quote_field_write (c r id a rep halt fee index word after x y z w)
    (cell : r.loadMemory? id=some (quoteTuple a rep halt fee))
    (updated : (quoteTuple a rep halt fee).setIndex? index (.word word)=.ok (quoteTuple x y z w))
    (write : (ResolvedLValue.valueIndex (.memoryCell id) index).write c r (.word word)=.ok after) :
    after.loadMemory? id=some (quoteTuple x y z w) ∧
      after.locals=r.locals ∧ after.nextMemory=r.nextMemory := by
  have stored := quote_tuple_cell_write c r id a rep halt fee index word after x y z w cell updated write
  have read : (ResolvedLValue.memoryCell id).read c r=.ok (quoteTuple a rep halt fee) := by
    simp [ResolvedLValue.read,ResolvedLValue.readRaw,cell,Runtime.derefMemoryValue,
      quoteTuple,Bind.bind,Except.bind]
  simp only [ResolvedLValue.write,read] at write
  change (do
    let value ← (quoteTuple a rep halt fee).setIndex? index (.word word)
    (ResolvedLValue.memoryCell id).writeContainer c r value)=.ok after at write
  rw [updated] at write
  change (match r.storeMemory? id (quoteTuple x y z w) with
    | some value => Except.ok value
    | none => Except.error RevertData.typeMismatch)=Except.ok after at write
  simp only [Runtime.storeMemory?,cell] at write
  cases write
  exact ⟨stored,rfl,rfl⟩

/-- All four generated quote assignments use the same authenticated memory
resolution and retain both surrounding local scopes. -/
theorem quote_field_assignment (n t c r kind bits expr word trace after id a rep halt fee index x y z w)
    (named : r.lookupLocal? "quote"=some (.memoryRef id))
    (cell : r.loadMemory? id=some (quoteTuple a rep halt fee))
    (field : index=0 ∨ index=1 ∨ index=2 ∨ index=3)
    (updated : (quoteTuple a rep halt fee).setIndex? index (.word word)=.ok (quoteTuple x y z w))
    (rhs : Expr.eval c r (.castOp kind bits expr)=pure (.word word,r))
    (run : ExecutesOK (Stmt.eval (n+1) t c r
      (.assign (.index (.var "quote") (.word index)) (.castOp kind bits expr))) trace (.normal after)) :
    after.lookupLocal? "quote"=some (.memoryRef id) ∧
      after.loadMemory? id=some (quoteTuple x y z w) ∧
      after.locals=r.locals ∧ after.nextMemory=r.nextMemory := by
  have resolution : ((LValue.index (.var "quote") (.word index)).resolveWithRuntime c r).caught =
      pure (.ok (.valueIndex (.memoryCell id) index,r)) := by
    rcases field with h | h | h | h
    · exact quote_other_resolver c r id index named (Or.inl h)
    · subst index; exact quote_rep_resolver c r id named
    · exact quote_other_resolver c r id index named (Or.inr (Or.inl h))
    · exact quote_other_resolver c r id index named (Or.inr (Or.inr h))
  have preserving := cast_rhs_preserving _ _ _ _ _ _ rhs
  simp only [Stmt.eval] at run
  split at run
  all_goals
    simp only [rhs,preserving] at run
    obtain ⟨result,_,_,_,expression,tail⟩ := normal_bind _ _ _ _ run
    cases expression
    dsimp only at tail
    rw [resolution] at tail
    obtain ⟨result,_,_,_,resolved,tail⟩ := normal_bind _ _ _ _ tail
    cases resolved
    dsimp only at tail
    cases write : (ResolvedLValue.valueIndex (.memoryCell id) index).write c r (.word word) with
    | error err => rw [write] at tail; cases tail
    | ok value =>
      rw [write] at tail
      cases tail
      obtain ⟨stored,locals,frontier⟩ := quote_field_write c r id a rep halt fee index word after x y z w
        cell updated write
      exact ⟨by simpa only [Runtime.lookupLocal?,locals] using named,stored,locals,frontier⟩

def haltMax : Stmt := .ifElse
  (.binary .gt (.castOp .uintCleanup 256 (.var "exposureEscalationHaltAttoEth"))
    (.castOp .uintCleanup 256 (.index (.var "quote") (.word 2))))
  (.assign (.index (.var "quote") (.word 2))
    (.castOp .uintCleanup 256 (.var "exposureEscalationHaltAttoEth"))) .skip

/-- Authenticate the generated conditional at its exact quote-body path. -/
def haltMaxSite (body : Stmt) : Bool :=
  match atPath body [4,14] with
  | some (.ifElse
      (.binary .gt (.castOp .uintCleanup 256 (.var "exposureEscalationHaltAttoEth"))
        (.castOp .uintCleanup 256 (.index (.var "quote") (.word 2))))
      (.assign (.index (.var "quote") (.word 2))
        (.castOp .uintCleanup 256 (.var "exposureEscalationHaltAttoEth"))) .skip) => true
  | _ => false

theorem halt_max_source (body : Stmt) (site : haltMaxSite body=true) :
    atPath body [4,14]=some haltMax := by
  unfold haltMaxSite at site
  split at site
  · assumption
  · contradiction

/-- The selected conditional is a subexecution of the original normal body,
with the exact checkpoint runtime and transcript partition. -/
theorem quote_halt_observed (n t c r body trace final)
    (site : haltMaxSite body=true)
    (run : ExecutesOK (Stmt.eval (n+3) t c r body) trace (.normal final)) :
    ∃ before after first checkpoint later,
      trace=first ++ (checkpoint ++ later) ∧
      ExecutesOK (Stmt.eval (n+1) t c before haltMax) checkpoint (.normal after) := by
  obtain ⟨fuel,before,after,first,checkpoint,later,enough,split,selected⟩ :=
    path_normal [4,14] (n+3) t c r body trace final haltMax (halt_max_source body site) run
  have same : fuel=n+1 := by simp only [List.length_cons,List.length_nil] at enough; omega
  subst fuel
  exact ⟨before,after,first,checkpoint,later,split,selected⟩

/-- The actual conditional computes the maximum, preserving the other three
fields, every local and the allocation frontier on either branch. -/
theorem quote_halt_max (n t c r trace after id a rep halt fee exposure)
    (named : r.lookupLocal? "quote"=some (.memoryRef id))
    (cell : r.loadMemory? id=some (quoteTuple a rep halt fee))
    (hh : halt<R) (he : exposure<R)
    (read : r.lookupLocal? "exposureEscalationHaltAttoEth"=some (.word exposure))
    (run : ExecutesOK (Stmt.eval (n+2) t c r haltMax) trace (.normal after)) :
    after.lookupLocal? "quote"=some (.memoryRef id) ∧
      after.loadMemory? id=some (quoteTuple a rep (max halt exposure) fee) ∧
      after.locals=r.locals ∧ after.nextMemory=r.nextMemory ∧ max halt exposure<R := by
  have expression : Expr.eval c r
      (.binary .gt (.castOp .uintCleanup 256 (.var "exposureEscalationHaltAttoEth"))
        (.castOp .uintCleanup 256 (.index (.var "quote") (.word 2))))=
      pure (.word (if halt<exposure then 1 else 0),r) := by
    change Expr.evalFuel 7 c r
      (.binary .gt (.castOp .uintCleanup 256 (.var "exposureEscalationHaltAttoEth"))
        (.castOp .uintCleanup 256 (.index (.var "quote") (.word 2))))=_
    apply Inv32Eval.binary 6 c r .gt (by intro h; cases h) (by intro h; cases h)
    · exact Inv32Guards.clean 5 c r _ exposure he (Inv32Guards.readWord 4 c r _ exposure read)
    · exact quote_field c r id a rep halt fee 2 halt named cell (Or.inr (Or.inr ⟨rfl,rfl⟩)) hh
    · change BinaryOp.apply false .gt (.word exposure) (.word halt)=_
      exact Inv32WideGuards.gtWord exposure halt he hh
  have rhs : Expr.eval c r (.castOp .uintCleanup 256 (.var "exposureEscalationHaltAttoEth"))=
      pure (.word exposure,r) :=
    Inv32Guards.clean 2 c r _ exposure he (Inv32Guards.readWord 1 c r _ exposure read)
  by_cases greater : halt<exposure
  · have step : Stmt.eval (n+2) t c r haltMax=Stmt.eval (n+1) t c r
        (.assign (.index (.var "quote") (.word 2))
          (.castOp .uintCleanup 256 (.var "exposureEscalationHaltAttoEth"))) := by
      unfold haltMax
      rw [Stmt.eval]
      dsimp only
      rw [expression]
      simp only [greater,ite_true]
      rfl
    rw [step] at run
    obtain ⟨binding,stored,locals,frontier⟩ := quote_field_assignment n t c r .uintCleanup 256 _ exposure
      trace after id a rep halt fee 2 a rep exposure fee named cell (by simp) rfl rhs run
    simpa [max_eq_right (Nat.le_of_lt greater)] using
      And.intro binding (And.intro stored (And.intro locals (And.intro frontier he)))
  · have step : Stmt.eval (n+2) t c r haltMax=pure (.normal r) := by
      unfold haltMax
      rw [Stmt.eval]
      dsimp only
      rw [expression]
      simp only [greater,ite_false]
      change Stmt.eval (n+1) t c r .skip=_
      rw [Stmt.eval]
    rw [step] at run
    cases run
    rw [max_eq_left (by omega : exposure≤halt)]
    exact ⟨named,cell,rfl,rfl,hh⟩

/-- The helper's successful scalar epilogue restores the caller's quote alias
and preserves the allocated tuple. The production body must preserve its
allocated prelude; this states that remaining obligation explicitly. -/
theorem quote_fee_helper_return (fn : InternalFunction) (caller callee after : Runtime)
    (trace : Interaction.Transcript) (target : String) (slot fee id a rep halt old : Nat)
    (returns : fn.returns=[⟨"_ret0",.uint256,false⟩])
    (destination : caller.lookupLocal? target=some (.word slot))
    (different : "quote"≠target)
    (named : caller.lookupLocal? "quote"=some (.memoryRef id))
    (cell : caller.loadMemory? id=some (quoteTuple a rep halt old))
    (fresh : id<caller.nextMemory)
    (production : Inv48.QuoteFrontier.Preserves caller callee)
    (finish : ExecutesOK (internalCallFinish fn [target] caller.locals
      (.returned callee [.word fee])) trace (.normal after)) :
    after.lookupLocal? target=some (.word fee) ∧
      after.lookupLocal? "quote"=some (.memoryRef id) ∧
      after.loadMemory? id=some (quoteTuple a rep halt old) ∧ id<after.nextMemory := by
  obtain ⟨frame,word,locals⟩ := Inv48.QuoteFrontier.restored_return fn caller callee after
    target slot fee trace returns destination production finish
  exact ⟨word,(locals "quote" different).trans named,(frame.cells id fresh).trans cell,
    lt_of_lt_of_le fresh frame.frontier⟩

/-- The final fee assignment and the actual function-block scope exit retain
the same named reference, including all three previously checked funding words. -/
theorem quote_fee_scope_exit (n t c r kind bits expr fee trace inner id a rep halt old)
    (named : r.lookupLocal? "quote"=some (.memoryRef id))
    (cell : r.loadMemory? id=some (quoteTuple a rep halt old))
    (missing : topLookup r "quote"=none)
    (rhs : Expr.eval c r (.castOp kind bits expr)=pure (.word fee,r))
    (run : Ordered (n+1) t c r
      [.assign (.index (.var "quote") (.word 3)) (.castOp kind bits expr)] trace inner) :
    inner.popScope.lookupLocal? "quote"=some (.memoryRef id) ∧
      inner.popScope.loadMemory? id=some (quoteTuple a rep halt fee) := by
  obtain ⟨after,_,_,_,write,tail⟩ := ordered_head _ _ _ _ _ _ _ _ run
  cases tail
  obtain ⟨binding,stored,locals,_⟩ := quote_fee_assignment n t c r kind bits expr fee _ inner
    id a rep halt old named cell rhs write
  have absent : topLookup inner "quote"=none := by
    simpa only [topLookup,locals] using missing
  exact ⟨(lookup_pop_missing inner "quote" absent).trans binding,stored⟩

private theorem fee_word_le (checked : Bool) (word limit : Nat)
    (fit : word<R) (limitFit : limit<R) :
    BinaryOp.apply checked .le (.word word) (.word limit)=
      .ok (.word (boolWord (decide (word≤limit)))) := by
  have val (v : Nat) (h : v < Inv32Division.R) :
      (SolidCore.Solidity.Shared.toEvmWord v).val.val = v := by
    change (v%Inv32Division.R)%Inv32Division.R = v
    simp [Nat.mod_eq_of_lt h]
  have truth : (SolidCore.Solidity.Shared.toEvmWord word >
      SolidCore.Solidity.Shared.toEvmWord limit) ↔ limit < word := by
    change (SolidCore.Solidity.Shared.toEvmWord limit).val.val <
      (SolidCore.Solidity.Shared.toEvmWord word).val.val ↔ _
    rw [val _ limitFit,val _ fit]
  simp [BinaryOp.apply,BinaryOp.applyWord,Value.forceAbiLazy,
    BinaryOp.preservesFixedBytesWidth,SolidCore.Solidity.Shared.gtWord,
    SolidCore.Solidity.Shared.liftEvmBinary,EvmYul.UInt256.gt,
    Bool.toUInt256,Bind.bind,Except.bind,Functor.map,Except.map]
  split <;> rename_i cmp
  · have denied : ¬ word ≤ limit := by have := truth.mp cmp; omega
    change ¬ word ≤ limit at denied
    simp [wordTruthy,boolWord,denied]
    decide
  · have allowed : word ≤ limit := by
      by_contra denied
      exact cmp (truth.mpr (by omega))
    change word ≤ limit at allowed
    simp [wordTruthy,boolWord,allowed]
    rfl

/-- Each observed funding guard supplies its own uint128 bound and leaves the
complete runtime unchanged. Its field read is derived from the allocated cell. -/
theorem quote_width_from_cell (n t c r trace after id a rep halt fee index word reason)
    (named : r.lookupLocal? "quote"=some (.memoryRef id))
    (cell : r.loadMemory? id=some (quoteTuple a rep halt fee))
    (field : (index=0 ∧ word=a) ∨ (index=1 ∧ word=rep) ∨ (index=2 ∧ word=halt))
    (fit : word<R)
    (run : ExecutesOK (Stmt.eval (n+1) t c r (.requireStmt
      (.binary .le (.castOp .uintCleanup 256 (.index (.var "quote") (.word index)))
        (.castOp .uintCleanup 256 (.word (2^128-1)))) reason)) trace (.normal after)) :
    word<2^128 ∧ after=r := by
  have expression : Expr.eval c r
      (.binary .le (.castOp .uintCleanup 256 (.index (.var "quote") (.word index)))
        (.castOp .uintCleanup 256 (.word (2^128-1))))=
      pure (.word (boolWord (decide (word≤2^128-1))),r) := by
    change Expr.evalFuel 7 c r
      (.binary .le (.castOp .uintCleanup 256 (.index (.var "quote") (.word index)))
        (.castOp .uintCleanup 256 (.word (2^128-1))))=_
    apply Inv32Eval.binary 6 c r .le (by intro h; cases h) (by intro h; cases h)
    · exact quote_field c r id a rep halt fee index word named cell field fit
    · exact Inv32Guards.clean 5 c r (.word (2^128-1)) (2^128-1) (by decide) (by rfl)
    · exact fee_word_le c.checked word (2^128-1) fit (by decide)
  have allowed := require_normal _ _ _ _ _ _ _ _ _ _ expression run
  have bound : word≤2^128-1 := of_decide_eq_true allowed
  obtain ⟨value,evaluated,_,read,_,_,equal⟩ := require_read _ _ _ _ _ _ _ _ run
  have stable := quote_width_runtime _ _ _ _ _ _ read
  exact ⟨by omega,equal.trans stable⟩

def fundingGuard (index : Nat) (reason : String) : Stmt := .requireStmt
  (.binary .le (.castOp .uintCleanup 256 (.index (.var "quote") (.word index)))
    (.castOp .uintCleanup 256 (.word (2^128-1)))) (some reason)
def bountyGuard : Stmt := .requireStmt
  (.binary .le (.castOp .uintCleanup 256 (.var "bountyAttoEth"))
    (.castOp .uintCleanup 256 (.word (2^96-1))))
  (some "Oracle settler reward exceeds uint96 maximum")
def fundingGuards : List Stmt := [fundingGuard 0 "WETH report exceeds uint128",
  fundingGuard 1 "REP report exceeds uint128",
  fundingGuard 2 "Oracle escalation halt amount exceeds uint128 maximum",bountyGuard]

/-- The actual bounty guard supplies uint96 fit and preserves the runtime. -/
theorem quote_bounty_width (n t c r trace after bounty)
    (fit : bounty<R) (read : r.lookupLocal? "bountyAttoEth"=some (.word bounty))
    (run : ExecutesOK (Stmt.eval (n+1) t c r bountyGuard) trace (.normal after)) :
    bounty<2^96 ∧ after=r := by
  have expression : Expr.eval c r
      (.binary .le (.castOp .uintCleanup 256 (.var "bountyAttoEth"))
        (.castOp .uintCleanup 256 (.word (2^96-1))))=
      pure (.word (boolWord (decide (bounty≤2^96-1))),r) := by
    change Expr.evalFuel 5 c r
      (.binary .le (.castOp .uintCleanup 256 (.var "bountyAttoEth"))
        (.castOp .uintCleanup 256 (.word (2^96-1))))=_
    apply Inv32Eval.binary 4 c r .le (by intro h; cases h) (by intro h; cases h)
    · exact Inv32Guards.clean 3 c r (.var "bountyAttoEth") bounty fit
        (Inv32Guards.readWord 2 c r "bountyAttoEth" bounty read)
    · exact Inv32Guards.clean 3 c r (.word (2^96-1)) (2^96-1) (by decide) (by rfl)
    · exact fee_word_le c.checked bounty (2^96-1) fit (by decide)
  have allowed := require_normal _ _ _ _ _ _ _ _ _ _ expression run
  have bound : bounty≤2^96-1 := of_decide_eq_true allowed
  obtain ⟨_,evaluated,_,actual,_,_,equal⟩ := require_read _ _ _ _ _ _ _ _ run
  rw [expression] at actual
  cases actual
  exact ⟨by omega,equal⟩

/-- All four observed guards refer to one cell and one runtime. No uint128 or
uint96 premise, guard-value observation, or final-state width is assumed. -/
theorem quote_funding_widths (n t c r trace after id a rep halt fee bounty)
    (named : r.lookupLocal? "quote"=some (.memoryRef id))
    (cell : r.loadMemory? id=some (quoteTuple a rep halt fee))
    (ha : a<R) (hr : rep<R) (hh : halt<R) (hb : bounty<R)
    (read : r.lookupLocal? "bountyAttoEth"=some (.word bounty))
    (run : Ordered (n+1) t c r fundingGuards trace after) :
    a<2^128 ∧ rep<2^128 ∧ halt<2^128 ∧ bounty<2^96 ∧ after=r := by
  obtain ⟨r1,_,_,_,g0,tail⟩ := ordered_head _ _ _ _ _ _ _ _ run
  obtain ⟨wa,same⟩ := quote_width_from_cell n t c r _ r1 id a rep halt fee 0 a _
    named cell (Or.inl ⟨rfl,rfl⟩) ha g0
  subst r1
  obtain ⟨r2,_,_,_,g1,tail⟩ := ordered_head _ _ _ _ _ _ _ _ tail
  obtain ⟨wr,same⟩ := quote_width_from_cell n t c r _ r2 id a rep halt fee 1 rep _
    named cell (Or.inr (Or.inl ⟨rfl,rfl⟩)) hr g1
  subst r2
  obtain ⟨r3,_,_,_,g2,tail⟩ := ordered_head _ _ _ _ _ _ _ _ tail
  obtain ⟨wh,same⟩ := quote_width_from_cell n t c r _ r3 id a rep halt fee 2 halt _
    named cell (Or.inr (Or.inr ⟨rfl,rfl⟩)) hh g2
  subst r3
  obtain ⟨r4,_,_,_,g3,tail⟩ := ordered_head _ _ _ _ _ _ _ _ tail
  cases tail
  obtain ⟨wb,same⟩ := quote_bounty_width n t c r _ after bounty hb read g3
  exact ⟨wa,wr,wh,wb,same⟩

/-- Execute the entire authenticated fee tail, including the actual helper,
return coercion, copy and field-three write. Production helper evaluation and
responder compatibility remain explicit, with no final quote-cell premise. -/
theorem quote_fee_tail_completed (n t c r trace inner id a rep halt old fee)
    (fn : InternalFunction) (callee : Runtime) (rows : ScriptedResponder)
    (found : t.lookup? feeKey=some fn) (params : fn.params=[])
    (returns : fn.returns=[⟨"_ret0",.uint256,false⟩])
    (fit : fee<R)
    (named : r.lookupLocal? "quote"=some (.memoryRef id))
    (cell : r.loadMemory? id=some (quoteTuple a rep halt old)) (fresh : id<r.nextMemory)
    (body : (Stmt.eval n t {c with checked:=true}
      (Inv48.CurrentCollateralMinimum.entered
        ((r.declareLocal "_sol_hoist_0" (.word 0)).pushScope.declareLocal feeTarget (.word 0)))
      fn.body).runWith rows=.ok (.returned callee [.word fee]))
    (production : Inv48.QuoteFrontier.Preserves r callee)
    (compatible : ScriptedCompatible rows trace)
    (run : Ordered (n+3) t c r feeTail trace inner) :
    inner.lookupLocal? "quote"=some (.memoryRef id) ∧
      inner.loadMemory? id=some (quoteTuple a rep halt fee) ∧
      inner.locals=(r.declareLocal "_sol_hoist_0" (.word fee)).locals := by
  obtain ⟨declared,first,later,split,decl,tail⟩ := ordered_head _ _ _ _ _ _ _ _ run
  rw [Stmt.eval] at decl
  dsimp only at decl
  rw [Ty.defaultValue] at decl
  cases decl
  obtain ⟨returned,helperTrace,writeTrace,tailSplit,helper,tail⟩ := ordered_head _ _ _ _ _ _ _ _ tail
  obtain ⟨after,_,_,_,write,empty⟩ := ordered_head _ _ _ _ _ _ _ _ tail
  cases empty
  have actual := Inv48.ScalarTransport.hoistRun t fn feeKey feeTarget "_sol_hoist_0" n c r callee rows fee
    (by decide) found params returns body
  have consistent : ScriptedCompatible rows helperTrace := by
    intro event member
    apply compatible event
    rw [split,tailSplit]
    simp [member]
  have observed := scripted_observed_run rows _ _ _ helper consistent
  change (Stmt.eval (n+3) t c (r.declareLocal "_sol_hoist_0" (.word 0))
    (Inv48.MinimumScalars.scalarHoist feeTarget "_sol_hoist_0" feeKey)).runWith rows=_ at observed
  rw [actual] at observed
  have equal := Result.normal.inj (Except.ok.inj observed)
  subst returned
  let base := (Inv48.CurrentCollateralMinimum.restored callee r).declareLocal "_sol_hoist_0" (.word fee)
  have binding : base.lookupLocal? "quote"=some (.memoryRef id) := by
    exact (lookup_declare_other _ _ _ _ (by decide)).trans named
  have stored : base.loadMemory? id=some (quoteTuple a rep halt old) := (production.cells id fresh).trans cell
  have rhs : Expr.eval c base (.castOp .uintCleanup 256 (.var "_sol_hoist_0"))=pure (.word fee,base) := by
    apply Inv32Guards.clean 2 c base (.var "_sol_hoist_0") fee fit
    exact Inv32Guards.readWord 1 c base "_sol_hoist_0" fee (lookup_declare_self _ _ _)
  obtain ⟨named,cell,locals,_⟩ := quote_fee_assignment (n+2) t c base .uintCleanup 256
    (.var "_sol_hoist_0") fee _ inner id a rep halt old binding stored rhs write
  exact ⟨named,cell,locals⟩

/-- The two real quote-body scope exits return the original allocation.
The fee tail changes only its hoist in the inner local frame. -/
theorem quote_fee_two_scopes (r inner : Runtime) (id a rep halt fee : Nat)
    (locals : inner.locals=(r.declareLocal "_sol_hoist_0" (.word fee)).locals)
    (original : r.popScope.popScope.lookupLocal? "quote"=some (.memoryRef id))
    (cell : inner.loadMemory? id=some (quoteTuple a rep halt fee)) :
    inner.popScope.popScope.lookupLocal? "quote"=some (.memoryRef id) ∧
      inner.popScope.popScope.loadMemory? id=some (quoteTuple a rep halt fee) := by
  have same : inner.popScope.popScope.locals=r.popScope.popScope.locals := by
    change (inner.locals.drop 1).drop 1 = (r.locals.drop 1).drop 1
    rw [locals]
    cases shape : r.locals <;> simp [Runtime.declareLocal,LocalEnv.declare,shape]
  exact ⟨by simpa only [Runtime.lookupLocal?,same] using original,cell⟩

/-- Compose observed width checks with the actual fee helper/write suffix.
The checked funding fields survive both scope exits with their original tuple
reference; no final named-cell or funding-width premise is needed. The prefix
cell, original outer alias and production helper semantics remain explicit. -/
theorem quote_terminal_completed (n t c r trace inner id a rep halt old bounty fee)
    (fn : InternalFunction) (callee : Runtime) (rows : ScriptedResponder)
    (found : t.lookup? feeKey=some fn) (params : fn.params=[])
    (returns : fn.returns=[⟨"_ret0",.uint256,false⟩]) (fit : fee<R)
    (named : r.lookupLocal? "quote"=some (.memoryRef id))
    (original : r.popScope.popScope.lookupLocal? "quote"=some (.memoryRef id))
    (cell : r.loadMemory? id=some (quoteTuple a rep halt old)) (fresh : id<r.nextMemory)
    (ha : a<R) (hr : rep<R) (hh : halt<R) (hb : bounty<R)
    (read : r.lookupLocal? "bountyAttoEth"=some (.word bounty))
    (body : (Stmt.eval n t {c with checked:=true}
      (Inv48.CurrentCollateralMinimum.entered
        ((r.declareLocal "_sol_hoist_0" (.word 0)).pushScope.declareLocal feeTarget (.word 0)))
      fn.body).runWith rows=.ok (.returned callee [.word fee]))
    (production : Inv48.QuoteFrontier.Preserves r callee)
    (compatible : ScriptedCompatible rows trace)
    (run : Ordered (n+3) t c r (fundingGuards ++ feeTail) trace inner) :
    inner.popScope.popScope.lookupLocal? "quote"=some (.memoryRef id) ∧
      inner.popScope.popScope.loadMemory? id=some (quoteTuple a rep halt fee) ∧
      a<2^128 ∧ rep<2^128 ∧ halt<2^128 ∧ bounty<2^96 := by
  obtain ⟨checked,first,later,split,guards,tail⟩ := ordered_split _ _ _ _ _ _ _ _ run
  obtain ⟨wa,wr,wh,wb,same⟩ := quote_funding_widths (n+2) t c r first checked id a rep halt old bounty
    named cell ha hr hh hb read guards
  subst checked
  have consistent : ScriptedCompatible rows later := by
    intro event member
    apply compatible event
    rw [split]
    simp [member]
  obtain ⟨_,stored,locals⟩ := quote_fee_tail_completed n t c r later inner id a rep halt old fee fn callee rows
    found params returns fit named cell fresh body production consistent tail
  obtain ⟨binding,cell⟩ := quote_fee_two_scopes r inner id a rep halt fee locals original stored
  exact ⟨binding,cell,wa,wr,wh,wb⟩

/-- The real halt-max step supplies the terminal tuple, numerical halt fit,
frontier and outer alias to the existing terminal theorem. Both steps form one
ordered trace; there is no post-conditional cell or alias premise. -/
theorem quote_halt_terminal (n t c r checked first later inner id a rep halt old exposure bounty fee)
    (fn : InternalFunction) (callee : Runtime) (rows : ScriptedResponder)
    (found : t.lookup? feeKey=some fn) (params : fn.params=[])
    (returns : fn.returns=[⟨"_ret0",.uint256,false⟩]) (fit : fee<R)
    (named : r.lookupLocal? "quote"=some (.memoryRef id))
    (original : r.popScope.popScope.lookupLocal? "quote"=some (.memoryRef id))
    (cell : r.loadMemory? id=some (quoteTuple a rep halt old)) (fresh : id<r.nextMemory)
    (ha : a<R) (hr : rep<R) (hh : halt<R) (he : exposure<R) (hb : bounty<R)
    (read : r.lookupLocal? "bountyAttoEth"=some (.word bounty))
    (exposed : r.lookupLocal? "exposureEscalationHaltAttoEth"=some (.word exposure))
    (halts : ExecutesOK (Stmt.eval (n+3) t c r haltMax) first (.normal checked))
    (body : (Stmt.eval n t {c with checked:=true}
      (Inv48.CurrentCollateralMinimum.entered
        ((checked.declareLocal "_sol_hoist_0" (.word 0)).pushScope.declareLocal feeTarget (.word 0)))
      fn.body).runWith rows=.ok (.returned callee [.word fee]))
    (production : Inv48.QuoteFrontier.Preserves checked callee)
    (compatible : ScriptedCompatible rows later)
    (run : Ordered (n+3) t c checked (fundingGuards ++ feeTail) later inner) :
    Ordered (n+3) t c r (haltMax :: fundingGuards ++ feeTail) (first ++ later) inner ∧
      inner.popScope.popScope.lookupLocal? "quote"=some (.memoryRef id) ∧
      inner.popScope.popScope.loadMemory? id=some (quoteTuple a rep (max halt exposure) fee) ∧
      a<2^128 ∧ rep<2^128 ∧ max halt exposure<2^128 ∧ bounty<2^96 := by
  obtain ⟨binding,stored,locals,frontier,haltFit⟩ := quote_halt_max (n+1) t c r first checked
    id a rep halt old exposure named cell hh he exposed halts
  have outer : checked.popScope.popScope.lookupLocal? "quote"=some (.memoryRef id) := by
    simpa only [Runtime.popScope,Runtime.lookupLocal?,locals] using original
  have bountyRead : checked.lookupLocal? "bountyAttoEth"=some (.word bounty) := by
    simpa only [Runtime.lookupLocal?,locals] using read
  have terminal := quote_terminal_completed n t c checked later inner id a rep (max halt exposure) old bounty fee
    fn callee rows found params returns fit binding outer stored (by omega) ha hr haltFit hb bountyRead
    body production compatible run
  exact ⟨.cons halts run,terminal⟩

/-- Feed the completed terminal certificate directly into the request join.
The join's final named-cell and width obligations are all discharged here. -/
theorem quote_terminal_escrow_join (n t c) (quoteFinal : Runtime) (id a rep halt fee bounty gas)
    (completed : quoteFinal.lookupLocal? "quote"=some (.memoryRef id) ∧
      quoteFinal.loadMemory? id=some (quoteTuple a rep halt fee) ∧
      a<2^128 ∧ rep<2^128 ∧ halt<2^128 ∧ bounty<2^96)
    (joined : ∀ id a rep halt fee,
      quoteFinal.lookupLocal? "quote"=some (.memoryRef id) →
      quoteFinal.loadMemory? id=some (quoteTuple a rep halt fee) → a<R → rep<R → halt<R →
      NumericCallee n t c escrowKey [.word c.sender,.word a,.word rep,.word halt,.word bounty,.word gas]) :
    NumericCallee n t c escrowKey [.word c.sender,.word a,.word rep,.word halt,.word bounty,.word gas] := by
  obtain ⟨named,cell,ha,hr,hh,_⟩ := completed
  exact joined id a rep halt fee named cell
    (lt_trans ha (by decide)) (lt_trans hr (by decide)) (lt_trans hh (by decide))

/-- The terminal fee sequence belongs to the original quote transcript.
Both surrounding scope exits are retained instead of assuming a final alias. -/
theorem quote_fee_observed (n t c r body trace final)
    (site : feeSite body=true)
    (run : ExecutesOK (Stmt.eval (n+3) t c r body) trace (.normal final)) :
    ∃ before inner prelude outerTrace prefixTrace feeTrace,
      Ordered (n+1) t c before feeTail feeTrace inner ∧
      final=inner.popScope.popScope ∧
      trace=outerTrace ++ (prefixTrace ++ feeTrace) ∧
      ∃ outerStart, Ordered (n+1) t c outerStart prelude prefixTrace before := by
  obtain ⟨outer,prelude,shape⟩ := fee_source body site
  rw [shape] at run
  obtain ⟨outerInner,pop,ordered⟩ := block_ordered _ _ _ _ _ _ _ run
  obtain ⟨before,first,later,split,prior,tail⟩ := ordered_split _ _ _ _ _ _ _ _ ordered
  obtain ⟨after,checkpoint,endTrace,tailSplit,block,empty⟩ := ordered_head _ _ _ _ _ _ _ _ tail
  cases empty
  obtain ⟨inner,popInner,inside⟩ := block_ordered _ _ _ _ _ _ _ block
  obtain ⟨feeStart,pre,feeTrace,insideSplit,preludeRun,fees⟩ := ordered_split _ _ _ _ _ _ _ _ inside
  refine ⟨feeStart,inner,prelude,first,pre,feeTrace,fees,?_,?_,_,preludeRun⟩
  · rw [pop,popInner]
  · rw [split,tailSplit,insideSplit]
    simp

/-- The successful escrow finish and the authenticated no-return grammar force
normal body completion. This permits observation of every transfer/start stage. -/
theorem finished_escrow_normal (n t c weth rep halt bounty gas)
    (params : ∀ fn, t.lookup? escrowKey=some fn → fn.params=escrowParams)
    (source : ∀ fn, t.lookup? escrowKey=some fn → escrowNoReturn fn.body=true)
    (actual : FinishedCallee n t c escrowKey
      [.word c.sender,.word weth,.word rep,.word halt,.word bounty,.word gas]
      ["_ret__createReportEscrow_0","_ret__createReportEscrow_1"]) :
    ∃ (fn : InternalFunction) (entered callee returned : Runtime) (saved : LocalEnv)
      (trace finishTrace : Interaction.Transcript),
      t.lookup? escrowKey=some fn ∧
      entered.lookupLocal? "sponsor"=some (.word c.sender) ∧
      entered.lookupLocal? "wethAmount"=some (.word weth) ∧
      entered.lookupLocal? "repAmount"=some (.word rep) ∧
      entered.lookupLocal? "haltAmount"=some (.word halt) ∧
      entered.lookupLocal? "bounty"=some (.word bounty) ∧
      entered.lookupLocal? "callbackGasLimit"=some (.word gas) ∧
      ExecutesOK (Stmt.eval n t {c with checked:=true} entered fn.body) trace (.normal callee) ∧
      ExecutesOK (internalCallFinish fn ["_ret__createReportEscrow_0","_ret__createReportEscrow_1"]
        saved (.normal callee)) finishTrace (.normal returned) := by
  obtain ⟨fn,entered,returned,saved,result,trace,finishTrace,found,S,W,R,H,B,G,body,finish⟩ :=
    finished_escrow_entry n t c weth rep halt bounty gas params actual
  obtain ⟨callee,_,normal,completed⟩ := escrow_finish_refines_normal n t {c with checked:=true}
    entered fn _ saved result trace finishTrace returned (by decide) (source fn found) body finish
  exact ⟨fn,entered,callee,returned,saved,trace,finishTrace,found,S,W,R,H,B,G,normal,completed⟩

/-- The actual successful escrow call executes every inner stage in order.
Production source composition is explicit; selected getter, CREATE, collateral
pull, REP transfer, parameter-write and start statements share this transcript.
This observation does not assert their ledger semantics or canonical identities. -/
theorem finished_escrow_stages (n t c weth rep halt bounty gas)
    (params : ∀ fn, t.lookup? escrowKey=some fn → fn.params=escrowParams)
    (source : ∀ fn, t.lookup? escrowKey=some fn → escrowNoReturn fn.body=true)
    (composition : ∀ fn, t.lookup? escrowKey=some fn →
      ∃ outer stages, fn.body=.block (outer ++ [.block stages]))
    (actual : FinishedCallee (n+3) t c escrowKey
      [.word c.sender,.word weth,.word rep,.word halt,.word bounty,.word gas]
      ["_ret__createReportEscrow_0","_ret__createReportEscrow_1"]) :
    ∃ (fn : InternalFunction) (entered stageStart inner callee returned : Runtime) (saved : LocalEnv)
      (stages : List Stmt) (trace finishTrace first stageTrace : Interaction.Transcript),
      t.lookup? escrowKey=some fn ∧
      entered.lookupLocal? "sponsor"=some (.word c.sender) ∧
      entered.lookupLocal? "wethAmount"=some (.word weth) ∧
      entered.lookupLocal? "repAmount"=some (.word rep) ∧
      entered.lookupLocal? "haltAmount"=some (.word halt) ∧
      entered.lookupLocal? "bounty"=some (.word bounty) ∧
      entered.lookupLocal? "callbackGasLimit"=some (.word gas) ∧
      ExecutesOK (Stmt.eval (n+3) t {c with checked:=true} entered fn.body) trace (.normal callee) ∧
      ExecutesOK (internalCallFinish fn ["_ret__createReportEscrow_0","_ret__createReportEscrow_1"]
        saved (.normal callee)) finishTrace (.normal returned) ∧
      Ordered (n+1) t {c with checked:=true} stageStart stages stageTrace inner ∧
      callee=inner.popScope.popScope ∧ trace=first ++ stageTrace ∧
      ∀ (index : Nat) (stmt : Stmt), stages[index]?=some stmt →
        ∃ before after leading checkpoint later,
          stageTrace=leading ++ (checkpoint ++ later) ∧
          ExecutesOK (Stmt.eval (n+1) t {c with checked:=true} before stmt) checkpoint (.normal after) := by
  obtain ⟨fn,entered,callee,returned,saved,trace,finishTrace,found,S,W,R,H,B,G,body,finish⟩ :=
    finished_escrow_normal (n+3) t c weth rep halt bounty gas params source actual
  obtain ⟨outer,stages,shape⟩ := composition fn found
  have execution := body
  rw [shape] at execution
  obtain ⟨outerInner,pop,ordered⟩ := block_ordered _ _ _ _ _ _ _ execution
  obtain ⟨before,first,later,split,prior,tail⟩ := ordered_split _ _ _ _ _ _ _ _ ordered
  obtain ⟨after,stageTrace,emptyTrace,tailSplit,block,empty⟩ := ordered_head _ _ _ _ _ _ _ _ tail
  cases empty
  obtain ⟨inner,popInner,inside⟩ := block_ordered _ _ _ _ _ _ _ block
  refine ⟨fn,entered,before.pushScope,inner,callee,returned,saved,stages,trace,finishTrace,first,stageTrace,
    found,S,W,R,H,B,G,body,finish,inside,?_,?_,?_⟩
  · rw [pop,popInner]
  · rw [split,tailSplit,List.append_nil]
  · intro index stmt selected
    exact ordered_at _ _ _ _ _ _ _ index stmt inside selected

/-- Exact generated custody nodes. These authenticate source identity and
arguments, not production CREATE, token-ledger or start postconditions. -/
def escrowCreate : Stmt := .assign (.var "escrow") (.contractCreate "SharedPoolReportEscrow"
  (.encode .plain none [] [.address,.address,.address,.address,.uint256]
    [.var "sponsor",.immutable "openOracle",.var "collateral",.var "rep",.var "callbackGasLimit"])
  (.word 0) none true)

def escrowCreateSite (body : Stmt) : Bool :=
  match atPath body [8,6] with
  | some (.assign (.var "escrow") (.contractCreate "SharedPoolReportEscrow"
  (.encode .plain none [] [.address,.address,.address,.address,.uint256]
    [.var "sponsor",.immutable "openOracle",.var "collateral",.var "rep",.var "callbackGasLimit"])
  (.word 0) none true)) => true
  | _ => false

theorem escrow_create_source (body : Stmt) (site : escrowCreateSite body=true) :
    atPath body [8,6]=some escrowCreate := by
  unfold escrowCreateSite at site
  split at site
  · assumption
  · contradiction

def escrowPull : Stmt := .block [
  .varDecl .address "_ic_arg_0" (some (.var "collateral")),
  .varDecl .address "_ic_arg_1" (some (.var "sponsor")),
  .varDecl .address "_ic_arg_2" (some (.var "escrow")),
  .varDecl .uint256 "_ic_arg_3" (some (.castOp .uintCleanup 256 (.var "wethAmount"))),
  .captureReturn [] (.internalCall [] "__internal___library_Collateral_pull(address,address,address,uint256)#[SolidCore.Solidity.Ty.user { segments := [\"IERC20_1\"] },\n SolidCore.Solidity.Ty.address false,\n SolidCore.Solidity.Ty.address false,\n SolidCore.Solidity.Ty.uint 256]"
    [.var "_ic_arg_0",.var "_ic_arg_1",.var "_ic_arg_2",.var "_ic_arg_3"])]

def escrowPullSite (body : Stmt) : Bool :=
  match atPath body [8,7] with
  | some (.block [
  .varDecl .address "_ic_arg_0" (some (.var "collateral")),
  .varDecl .address "_ic_arg_1" (some (.var "sponsor")),
  .varDecl .address "_ic_arg_2" (some (.var "escrow")),
  .varDecl .uint256 "_ic_arg_3" (some (.castOp .uintCleanup 256 (.var "wethAmount"))),
  .captureReturn [] (.internalCall [] "__internal___library_Collateral_pull(address,address,address,uint256)#[SolidCore.Solidity.Ty.user { segments := [\"IERC20_1\"] },\n SolidCore.Solidity.Ty.address false,\n SolidCore.Solidity.Ty.address false,\n SolidCore.Solidity.Ty.uint 256]"
    [.var "_ic_arg_0",.var "_ic_arg_1",.var "_ic_arg_2",.var "_ic_arg_3"])]) => true
  | _ => false

theorem escrow_pull_source (body : Stmt) (site : escrowPullSite body=true) :
    atPath body [8,7]=some escrowPull := by
  unfold escrowPullSite at site
  split at site
  · assumption
  · contradiction

def escrowRep : Stmt := .tryExternalCall .call (.var "rep")
  (.encode .withSelector (some (.word 599290589)) [] [.address,.address,.uint256]
    [.var "sponsor",.var "escrow",.castOp .uintCast 256 (.var "repAmount")])
  (.word 0) none false false [⟨"__ext0",.bool,false⟩] [.none]
  (.assign (.var "_sol_hoist_0") (.var "__ext0")) []

def escrowRepSite (body : Stmt) : Bool :=
  match atPath body [8,9] with
  | some (.tryExternalCall .call (.var "rep")
  (.encode .withSelector (some (.word 599290589)) [] [.address,.address,.uint256]
    [.var "sponsor",.var "escrow",.castOp .uintCast 256 (.var "repAmount")])
  (.word 0) none false false [⟨"__ext0",.bool,false⟩] [.none]
  (.assign (.var "_sol_hoist_0") (.var "__ext0")) []) => true
  | _ => false

theorem escrow_rep_source (body : Stmt) (site : escrowRepSite body=true) :
    atPath body [8,9]=some escrowRep := by
  unfold escrowRepSite at site
  split at site
  · assumption
  · contradiction

def escrowStart : Stmt := .tryExternalCall .call (.var "escrow")
  (.encode .withSelector (some (.word 4260369541)) [] [.tuple [.uint256,.uint256,.address,.uint256,.uint256,.address,.uint256,.uint256,.uint256,
  .address,.uint256,.address,.uint256,.uint256,.uint256,.uint256,.address,.uint256,.uint256,.uint256]] [.var "parameters"])
  (.var "bounty") none false false [⟨"__ext0",.uint256,false⟩] [.uint 256]
  (.assign (.var "_sol_hoist_0") (.castOp .uintCleanup 256 (.var "__ext0"))) []

def escrowStartSite (body : Stmt) : Bool :=
  match atPath body [8,29] with
  | some (.tryExternalCall .call (.var "escrow")
  (.encode .withSelector (some (.word 4260369541)) [] [.tuple [.uint256,.uint256,.address,.uint256,.uint256,.address,.uint256,.uint256,.uint256,
  .address,.uint256,.address,.uint256,.uint256,.uint256,.uint256,.address,.uint256,.uint256,.uint256]] [.var "parameters"])
  (.var "bounty") none false false [⟨"__ext0",.uint256,false⟩] [.uint 256]
  (.assign (.var "_sol_hoist_0") (.castOp .uintCleanup 256 (.var "__ext0"))) []) => true
  | _ => false

theorem escrow_start_source (body : Stmt) (site : escrowStartSite body=true) :
    atPath body [8,29]=some escrowStart := by
  unfold escrowStartSite at site
  split at site
  · assumption
  · contradiction

/-- A named stage retains its exact original transcript partition. -/
theorem escrow_stage_observed (n t c r body trace final index stmt)
    (site : atPath body [8,index]=some stmt)
    (run : ExecutesOK (Stmt.eval (n+3) t c r body) trace (.normal final)) :
    ∃ before after first checkpoint later,
      trace=first ++ (checkpoint ++ later) ∧
      ExecutesOK (Stmt.eval (n+1) t c before stmt) checkpoint (.normal after) := by
  obtain ⟨fuel,before,after,first,checkpoint,later,enough,split,selected⟩ :=
    path_normal [8,index] (n+3) t c r body trace final stmt site run
  have same : fuel=n+1 := by simp only [List.length_cons,List.length_nil] at enough; omega
  subst fuel
  exact ⟨before,after,first,checkpoint,later,split,selected⟩

/-- CREATE, collateral pull, REP transfer and bounty-bearing start all belong
to the same successful normal escrow execution. Production effect semantics
remain explicit obligations; source observations do not imply ledger changes. -/
theorem escrow_effects_observed (n t c r body trace final)
    (create : escrowCreateSite body=true) (pull : escrowPullSite body=true)
    (rep : escrowRepSite body=true) (start : escrowStartSite body=true)
    (run : ExecutesOK (Stmt.eval (n+3) t c r body) trace (.normal final)) :
    ∀ stmt ∈ [escrowCreate,escrowPull,escrowRep,escrowStart],
      ∃ before after first checkpoint later,
        trace=first ++ (checkpoint ++ later) ∧
        ExecutesOK (Stmt.eval (n+1) t c before stmt) checkpoint (.normal after) := by
  intro stmt selected
  simp only [List.mem_cons,List.not_mem_nil,or_false] at selected
  rcases selected with rfl | rfl | rfl | rfl
  · exact escrow_stage_observed n t c r body trace final 6 escrowCreate (escrow_create_source body create) run
  · exact escrow_stage_observed n t c r body trace final 7 escrowPull (escrow_pull_source body pull) run
  · exact escrow_stage_observed n t c r body trace final 9 escrowRep (escrow_rep_source body rep) run
  · exact escrow_stage_observed n t c r body trace final 29 escrowStart (escrow_start_source body start) run

/-- The actual escrow call supplies the body and all four authenticated
custody observations, retaining the exact entered funding arguments. -/
theorem finished_escrow_effects (n t c weth rep halt bounty gas)
    (params : ∀ fn, t.lookup? escrowKey=some fn → fn.params=escrowParams)
    (source : ∀ fn, t.lookup? escrowKey=some fn → escrowNoReturn fn.body=true)
    (sites : ∀ fn, t.lookup? escrowKey=some fn →
      escrowCreateSite fn.body=true ∧ escrowPullSite fn.body=true ∧
      escrowRepSite fn.body=true ∧ escrowStartSite fn.body=true)
    (actual : FinishedCallee (n+3) t c escrowKey
      [.word c.sender,.word weth,.word rep,.word halt,.word bounty,.word gas]
      ["_ret__createReportEscrow_0","_ret__createReportEscrow_1"]) :
    ∃ (fn : InternalFunction) (entered callee : Runtime) (trace : Interaction.Transcript),
      t.lookup? escrowKey=some fn ∧
      entered.lookupLocal? "sponsor"=some (.word c.sender) ∧
      entered.lookupLocal? "wethAmount"=some (.word weth) ∧
      entered.lookupLocal? "repAmount"=some (.word rep) ∧
      entered.lookupLocal? "haltAmount"=some (.word halt) ∧
      entered.lookupLocal? "bounty"=some (.word bounty) ∧
      entered.lookupLocal? "callbackGasLimit"=some (.word gas) ∧
      ExecutesOK (Stmt.eval (n+3) t {c with checked:=true} entered fn.body) trace (.normal callee) ∧
      ∀ stmt ∈ [escrowCreate,escrowPull,escrowRep,escrowStart],
        ∃ before after first checkpoint later,
          trace=first ++ (checkpoint ++ later) ∧
          ExecutesOK (Stmt.eval (n+1) t {c with checked:=true} before stmt) checkpoint (.normal after) := by
  obtain ⟨fn,entered,callee,returned,saved,trace,finishTrace,found,S,W,R,H,B,G,body,finish⟩ :=
    finished_escrow_normal (n+3) t c weth rep halt bounty gas params source actual
  obtain ⟨create,pull,rep,start⟩ := sites fn found
  exact ⟨fn,entered,callee,trace,found,S,W,R,H,B,G,body,
    escrow_effects_observed n t {c with checked:=true} entered fn.body trace callee create pull rep start body⟩

/-- The complete funding tuple and its original allocated id, rather than
only the REP projection, travel through the actual arithmetic/helper hoists. -/
def QuoteCell (runtime : Runtime) (id collateral rep halt fee : Nat) : Prop :=
  runtime.lookupLocal? "quote"=some (.memoryRef id) ∧
    runtime.loadMemory? id=some (quoteTuple collateral rep halt fee) ∧ id<runtime.nextMemory

theorem quote_scalar_return_frame (runtime target old word after id collateral rep halt fee)
    (destination : runtime.lookupLocal? target=some (.word old))
    (different : "quote"≠target)
    (assigned : runtime.assignNamedValuesRef? [target] [.word word]=some after)
    (initial : QuoteCell runtime id collateral rep halt fee) : QuoteCell after id collateral rep halt fee := by
  obtain ⟨memory,locals⟩ := single_word_return_frame _ _ _ _ _ destination assigned
  have write : runtime.assignLocal? target (.word word)=some after := by
    simp only [Runtime.assignNamedValuesRef?,Runtime.assignLocalRefAware?] at assigned
    change (match runtime.assignLocal? target (.word word) with
      | some updated => some updated | none => none)=some after at assigned
    cases found : runtime.assignLocal? target (.word word) <;> simp_all
  have counters := assign_word_allocation _ _ _ _ _ destination write
  obtain ⟨binding,cell,frontier⟩ := initial
  refine ⟨(locals "quote" different).trans binding,?_,?_⟩
  · unfold Runtime.loadMemory? at cell ⊢
    rwa [memory]
  · rwa [counters.1]

theorem quote_word_assignment_frame (runtime target old word after id collateral rep halt fee)
    (destination : runtime.lookupLocal? target=some (.word old))
    (different : "quote"≠target)
    (assigned : runtime.assignLocal? target (.word word)=some after)
    (initial : QuoteCell runtime id collateral rep halt fee) : QuoteCell after id collateral rep halt fee := by
  apply quote_scalar_return_frame runtime target old word after id collateral rep halt fee destination different
  · simp only [Runtime.assignNamedValuesRef?,Runtime.assignLocalRefAware?,assigned]
  · exact initial

theorem quote_pop_scope_frame (runtime id collateral rep halt fee)
    (missing : topLookup runtime "quote"=none)
    (initial : QuoteCell runtime id collateral rep halt fee) : QuoteCell runtime.popScope id collateral rep halt fee := by
  obtain ⟨binding,cell,frontier⟩ := initial
  exact ⟨(lookup_pop_missing _ _ missing).trans binding,cell,frontier⟩

theorem quote_scalar_hoist_exit (n table context runtime target old word returned trace after id collateral rep halt fee)
    (different : "quote"≠target) (hoistDifferent : "_sol_hoist_0"≠target)
    (destination : runtime.lookupLocal? target=some (.word old))
    (hoist : runtime.lookupLocal? "_sol_hoist_0"=some (.word 0))
    (missing : topLookup runtime "quote"=none)
    (assigned : runtime.assignLocal? target (.word word)=some returned)
    (copy : Interaction.Executes (Stmt.eval (n+1) table context returned
      (.assign (.var "_sol_hoist_0") (.var target))) trace (.ok (.normal after)))
    (initial : QuoteCell runtime id collateral rep halt fee) : QuoteCell after.popScope id collateral rep halt fee := by
  have returnedCell := quote_word_assignment_frame _ _ _ _ _ _ _ _ _ _ destination different assigned initial
  have returnedWord := assign_word_lookup _ _ _ _ _ destination assigned
  have returnedHoist : returned.lookupLocal? "_sol_hoist_0"=some (.word 0) :=
    (assign_word_other _ _ _ _ _ _ hoistDifferent destination assigned).trans hoist
  obtain ⟨_,copied,_⟩ := copy_word_readback _ _ _ _ _ _ _ _ _ _ returnedHoist returnedWord copy
  have copiedCell := quote_word_assignment_frame _ _ _ _ _ _ _ _ _ _ returnedHoist (by decide) copied returnedCell
  apply quote_pop_scope_frame _ _ _ _ _ _ _ copiedCell
  rw [assign_word_top_other _ _ _ _ _ _ (by decide) returnedHoist copied,
    assign_word_top_other _ _ _ _ _ _ different destination assigned]
  exact missing

theorem quote_rounded_hoist_frame (n table context runtime trace after id collateral rep halt fee)
    (links : MathLinked table) (rejectionLinks : Inv32Rejection.Links table)
    (hoist : runtime.lookupLocal? "_sol_hoist_0"=some (.word 0))
    (run : Interaction.Executes (Stmt.eval (n+20) table context runtime
      (.block (pinnedPipeline pinnedMathKey))) trace (.ok (.normal after)))
    (initial : QuoteCell runtime id collateral rep halt fee) : QuoteCell after id collateral rep halt fee := by
  obtain ⟨inner,exit,ordered⟩ := block_ordered _ _ _ _ _ _ _ run
  obtain ⟨r0,_,_,_,decl0,tail0⟩ := ordered_head _ _ _ _ _ _ _ _ ordered
  obtain ⟨r1,_,_,_,decl1,tail1⟩ := ordered_head _ _ _ _ _ _ _ _ tail0
  obtain ⟨r2,_,_,_,decl2,tail2⟩ := ordered_head _ _ _ _ _ _ _ _ tail1
  obtain ⟨r3,_,_,_,decl3,tail3⟩ := ordered_head _ _ _ _ _ _ _ _ tail2
  obtain ⟨r4,_,_,_,decl4,tail4⟩ := ordered_head _ _ _ _ _ _ _ _ tail3
  obtain ⟨r5,_,_,_,captured,tail5⟩ := ordered_head _ _ _ _ _ _ _ _ tail4
  obtain ⟨r6,_,_,_,copy,done⟩ := ordered_head _ _ _ _ _ _ _ _ tail5
  obtain ⟨x,hx,A⟩ := cleanup_index_declaration _ _ _ _ _ _ _ _ _ decl0
  obtain ⟨y,hy,B⟩ := cleanup_variable_declaration _ _ _ _ _ _ _ _ decl1
  rw [precision_declaration] at decl2
  cases decl2
  rw [mode_declaration] at decl3
  cases decl3
  rw [Stmt.eval] at decl4
  cases decl4
  have actual := captured_call_normal _ _ _ _ _ _ _ _ _ captured
  obtain ⟨fit,empty,assigned⟩ := successful_ceiling_call _ _ _ _ x y _ _ links rejectionLinks hx hy
    (by rw [B,A]; simp [lookup_declare_other,lookup_declare_self])
    (by rw [B]; simp [lookup_declare_other,lookup_declare_self])
    (by simp [lookup_declare_other,lookup_declare_self])
    (by simp [lookup_declare_other,lookup_declare_self]) actual
  simp only [pinnedTargets,Runtime.assignNamedValuesRef?,Runtime.assignLocalRefAware?,Ty.defaultValue] at assigned
  change (match (r1.declareLocal "_ic_arg_2" (.word (10^18)) |>.declareLocal "_ic_arg_3" (.word 1)
      |>.declareLocal "_ret___library_Math_mulDiv_overload_1_0" (.word 0)).assignLocal?
      "_ret___library_Math_mulDiv_overload_1_0" (.word (Inv03.ceilQuot (x*y) (10^18))) with
    | some updated => some updated | none => none)=some r5 at assigned
  cases write : (r1.declareLocal "_ic_arg_2" (.word (10^18)) |>.declareLocal "_ic_arg_3" (.word 1)
      |>.declareLocal "_ret___library_Math_mulDiv_overload_1_0" (.word 0)).assignLocal?
      "_ret___library_Math_mulDiv_overload_1_0" (.word (Inv03.ceilQuot (x*y) (10^18))) with
  | none => rw [write] at assigned; cases assigned
  | some changed =>
    rw [write] at assigned
    simp only [Option.some.injEq] at assigned
    subst r5
    have cell : QuoteCell (r1.declareLocal "_ic_arg_2" (.word (10^18)) |>.declareLocal "_ic_arg_3" (.word 1)
        |>.declareLocal "_ret___library_Math_mulDiv_overload_1_0" (.word 0)) id collateral rep halt fee := by
      rw [B,A]
      obtain ⟨binding,cell,frontier⟩ := initial
      exact ⟨by simpa [lookup_declare_other,lookup_push_scope] using binding,cell,frontier⟩
    have framed := quote_scalar_hoist_exit (n+18) table context _ "_ret___library_Math_mulDiv_overload_1_0" 0
      (Inv03.ceilQuot (x*y) (10^18)) changed _ r6 id collateral rep halt fee (by decide) (by decide)
      (lookup_declare_self _ _ _) (by rw [B,A]; simpa [lookup_declare_other,lookup_push_scope] using hoist)
      (by rw [B,A]; repeat rw [top_declare_other _ _ _ _ (by decide)]; rfl) write copy cell
    cases done
    rwa [exit]

theorem quote_floor_hoist_frame (n table context runtime trace after id collateral rep halt fee)
    (links : Inv32Rejection.Links table)
    (hoist : runtime.lookupLocal? "_sol_hoist_0"=some (.word 0))
    (run : Interaction.Executes (Stmt.eval (n+20) table context runtime repFloorHoist)
      trace (.ok (.normal after)))
    (initial : QuoteCell runtime id collateral rep halt fee) : QuoteCell after id collateral rep halt fee := by
  obtain ⟨inner,exit,ordered⟩ := block_ordered _ _ _ _ _ _ _ run
  obtain ⟨r0,_,_,_,decl0,tail0⟩ := ordered_head _ _ _ _ _ _ _ _ ordered
  obtain ⟨r1,_,_,_,decl1,tail1⟩ := ordered_head _ _ _ _ _ _ _ _ tail0
  obtain ⟨r2,_,_,_,decl2,tail2⟩ := ordered_head _ _ _ _ _ _ _ _ tail1
  obtain ⟨r3,_,_,_,decl3,tail3⟩ := ordered_head _ _ _ _ _ _ _ _ tail2
  obtain ⟨r4,_,_,_,captured,tail4⟩ := ordered_head _ _ _ _ _ _ _ _ tail3
  obtain ⟨r5,_,_,_,copy,done⟩ := ordered_head _ _ _ _ _ _ _ _ tail4
  obtain ⟨a,ha,A⟩ := cleanup_index_declaration _ _ _ _ _ _ _ _ _ decl0
  obtain ⟨b,hb,B⟩ := cleanup_immutable_declaration _ _ _ _ _ _ _ _ decl1
  have denominator : Stmt.eval (n+19) table context r1
      (.varDecl .uint256 "_ic_arg_2" (some (.ternary (.word 1) (.word 10000) (.word 10000)))) =
      pure (.normal (r1.declareLocal "_ic_arg_2" (.word 10000))) := by
    apply Inv32Hoist.declEval <;> rfl
  rw [denominator] at decl2
  cases decl2
  rw [Stmt.eval] at decl3
  cases decl3
  have actual := captured_call_normal _ _ _ _ _ _ _ _ _ captured
  obtain ⟨fit,assigned⟩ := successful_floor_assignment _ _ _ _ _ a b 10000 _ _ links ha hb (by decide) (by decide)
    (by rw [B,A]; simp [lookup_declare_other,lookup_declare_self])
    (by rw [B]; simp [lookup_declare_other,lookup_declare_self])
    (by simp [lookup_declare_other,lookup_declare_self]) actual
  simp only [Runtime.assignNamedValuesRef?,Runtime.assignLocalRefAware?] at assigned
  simp only [Ty.defaultValue] at assigned
  change (match (r1.declareLocal "_ic_arg_2" (.word 10000) |>.declareLocal "_ret___library_Math_mulDiv_0" (.word 0)).assignLocal? "_ret___library_Math_mulDiv_0" (.word (a*b/10000)) with
    | some updated => some updated | none => none)=some r4 at assigned
  cases write : (r1.declareLocal "_ic_arg_2" (.word 10000) |>.declareLocal
      "_ret___library_Math_mulDiv_0" (.word 0)).assignLocal? "_ret___library_Math_mulDiv_0"
      (.word (a*b/10000)) with
  | none => rw [write] at assigned; cases assigned
  | some changed =>
    rw [write] at assigned
    simp only [Option.some.injEq] at assigned
    subst r4
    have cell : QuoteCell (r1.declareLocal "_ic_arg_2" (.word 10000) |>.declareLocal
        "_ret___library_Math_mulDiv_0" (.word 0)) id collateral rep halt fee := by
      rw [B,A]
      obtain ⟨binding,cell,frontier⟩ := initial
      exact ⟨by simpa [lookup_declare_other,lookup_push_scope] using binding,cell,frontier⟩
    have framed := quote_scalar_hoist_exit (n+18) table context _ "_ret___library_Math_mulDiv_0" 0
      (a*b/10000) changed _ r5 id collateral rep halt fee (by decide) (by decide)
      (lookup_declare_self _ _ _) (by rw [B,A]; simpa [lookup_declare_other,lookup_push_scope] using hoist)
      (by rw [B,A]; repeat rw [top_declare_other _ _ _ _ (by decide)]; rfl) write copy cell
    cases done
    rwa [exit]

theorem quote_ceil_hoist_frame (n table context runtime trace after id collateral rep halt fee)
    (ceilLinked : Inv32Library.LinkAt table Inv48.CurrentCeilDiv.ceilKey
      [.word "a",.word "b"] [.word "_ret0"] Inv48.CurrentCeilDiv.ceilShape.value)
    (uintLinked : Inv32Library.LinkAt table Inv32Bodies.ToUint.key
      [.flag "b"] [.word "u"] Inv32Bodies.ToUint.body)
    (hoist : runtime.lookupLocal? "_sol_hoist_0"=some (.word 0))
    (run : Interaction.Executes (Stmt.eval (n+20) table context runtime repCeilHoist)
      trace (.ok (.normal after)))
    (initial : QuoteCell runtime id collateral rep halt fee) : QuoteCell after id collateral rep halt fee := by
  obtain ⟨inner,exit,ordered⟩ := block_ordered _ _ _ _ _ _ _ run
  obtain ⟨r0,_,_,_,decl0,tail0⟩ := ordered_head _ _ _ _ _ _ _ _ ordered
  obtain ⟨r1,_,_,_,decl1,tail1⟩ := ordered_head _ _ _ _ _ _ _ _ tail0
  obtain ⟨r2,_,_,_,decl2,tail2⟩ := ordered_head _ _ _ _ _ _ _ _ tail1
  obtain ⟨r3,_,_,_,captured,tail3⟩ := ordered_head _ _ _ _ _ _ _ _ tail2
  obtain ⟨r4,_,_,_,copy,done⟩ := ordered_head _ _ _ _ _ _ _ _ tail3
  obtain ⟨x,small,declared⟩ := cleanup_variable_declaration _ _ _ _ _ _ _ _ decl0
  have denominator : Stmt.eval (n+19) table context r0
      (.varDecl .uint256 "_ic_arg_1" (some (.ternary (.word 1) (.word 100) (.word 100)))) =
      pure (.normal (r0.declareLocal "_ic_arg_1" (.word 100))) := by
    apply Inv32Hoist.declEval <;> rfl
  rw [denominator] at decl1
  cases decl1
  rw [Stmt.eval] at decl2
  cases decl2
  have actual := captured_call_normal _ _ _ _ _ _ _ _ _ captured
  have call := Inv48.MainFuel.replay (by omega : n+18≤n+27) table context _ _ _ _ actual
  rw [Inv48.CurrentCeilDiv.call table ceilLinked uintLinked (n+13) context _ x small
    "_ic_arg_0" "_ic_arg_1" "_ret___library_Math_ceilDiv_0"
    (by rw [declared]; simp [lookup_declare_other,lookup_declare_self])
    (by simp [lookup_declare_other,lookup_declare_self])] at call
  obtain ⟨_,assigned⟩ := assign_normal_writeback _ _ _ _ _ rfl call
  simp only [Runtime.assignNamedValuesRef?,Runtime.assignLocalRefAware?] at assigned
  simp only [Ty.defaultValue] at assigned
  change (match (r0.declareLocal "_ic_arg_1" (.word 100) |>.declareLocal "_ret___library_Math_ceilDiv_0" (.word 0)).assignLocal? "_ret___library_Math_ceilDiv_0" (.word (Inv03.ceilQuot x 100)) with
    | some updated => some updated | none => none)=some r3 at assigned
  cases write : (r0.declareLocal "_ic_arg_1" (.word 100) |>.declareLocal
      "_ret___library_Math_ceilDiv_0" (.word 0)).assignLocal? "_ret___library_Math_ceilDiv_0"
      (.word (Inv03.ceilQuot x 100)) with
  | none => rw [write] at assigned; cases assigned
  | some changed =>
    rw [write] at assigned
    simp only [Option.some.injEq] at assigned
    subst r3
    have cell : QuoteCell (r0.declareLocal "_ic_arg_1" (.word 100) |>.declareLocal
        "_ret___library_Math_ceilDiv_0" (.word 0)) id collateral rep halt fee := by
      rw [declared]
      obtain ⟨binding,cell,frontier⟩ := initial
      exact ⟨by simpa [lookup_declare_other,lookup_push_scope] using binding,cell,frontier⟩
    have framed := quote_scalar_hoist_exit (n+18) table context _ "_ret___library_Math_ceilDiv_0" 0
      (Inv03.ceilQuot x 100) changed _ r4 id collateral rep halt fee (by decide) (by decide)
      (lookup_declare_self _ _ _) (by rw [declared]; simpa [lookup_declare_other,lookup_push_scope] using hoist)
      (by rw [declared]; repeat rw [top_declare_other _ _ _ _ (by decide)]; rfl) write copy cell
    cases done
    rwa [exit]

theorem quote_aggregate_base_frame (table context runtime trace)
    (env : Inv48.MainExecution.AggregateEnvironment table context runtime trace) (id collateral rep halt fee)
    (initial : QuoteCell runtime id collateral rep halt fee) :
    QuoteCell (aggregateReturnBase context runtime env) id collateral rep halt fee := by
  obtain ⟨binding,cell,frontier⟩ := initial
  refine ⟨binding,?_,?_⟩
  · change (Inv48.CurrentClone.post context (Inv48.CurrentClone.post context runtime)).loadMemory? id=
      some (quoteTuple collateral rep halt fee)
    rw [Inv48.CurrentCloneFrames.two_allocations context runtime id frontier,cell]
  · change id<runtime.nextMemory+1+1
    omega

theorem quote_aggregate_hoist_frame (n table context runtime trace after id collateral rep halt fee)
    (cut : Inv48.MainExecution.AggregateHoistCut n table context runtime trace after)
    (env : Inv48.MainExecution.AggregateEnvironment table context
      (runtime.pushScope.declareLocal "_ret_aggregateExposureAttoEth_0" (.word 0)) cut.callTrace)
    (hoist : runtime.lookupLocal? "_sol_hoist_0"=some (.word 0))
    (initial : QuoteCell runtime id collateral rep halt fee) : QuoteCell after id collateral rep halt fee := by
  have assigned := aggregate_observed_assignment _ _ _ _ _ _ _ env cut.call
  let caller := runtime.pushScope.declareLocal "_ret_aggregateExposureAttoEth_0" (.word 0)
  let base := aggregateReturnBase context caller env
  have destination : base.lookupLocal? "_ret_aggregateExposureAttoEth_0"=some (.word 0) :=
    by change caller.lookupLocal? "_ret_aggregateExposureAttoEth_0"=_; exact lookup_declare_self _ _ _
  have callerCell : QuoteCell caller id collateral rep halt fee := by
    obtain ⟨binding,cell,frontier⟩ := initial
    exact ⟨by simpa [caller,lookup_declare_other,lookup_push_scope] using binding,cell,frontier⟩
  have baseCell := quote_aggregate_base_frame _ _ _ _ env id collateral rep halt fee callerCell
  simp only [Runtime.assignNamedValuesRef?,Runtime.assignLocalRefAware?] at assigned
  change (match base.assignLocal? "_ret_aggregateExposureAttoEth_0" (.word env.value) with
    | some updated => some updated | none => none)=some cut.returned at assigned
  cases write : base.assignLocal? "_ret_aggregateExposureAttoEth_0" (.word env.value) with
  | none => rw [write] at assigned; cases assigned
  | some changed =>
    have same : changed=cut.returned := by simpa [write] using assigned
    subst changed
    have framed := quote_scalar_hoist_exit (n+18) table context base "_ret_aggregateExposureAttoEth_0" 0
      env.value cut.returned cut.copyTrace cut.copied id collateral rep halt fee (by decide) (by decide) destination
      (by change caller.lookupLocal? "_sol_hoist_0"=_; simpa [caller,lookup_declare_other,lookup_push_scope] using hoist)
      (by change topLookup caller "quote"=none; dsimp only [caller]; rw [top_declare_other _ _ _ _ (by decide)]; rfl)
      write cut.copy baseCell
    rwa [cut.exit]

/-- Scalar hoist writeback preserves enclosing lookups at every depth.
The two generated destinations are the only excluded local names. -/
theorem quote_scalar_hoist_locals (n table context) (runtime : Runtime) (target : String) (old word : Nat) (returned : Runtime) (trace) (after : Runtime)
    (hoistDifferent : "_sol_hoist_0"≠target)
    (destination : runtime.lookupLocal? target=some (.word old))
    (hoist : runtime.lookupLocal? "_sol_hoist_0"=some (.word 0))
    (assigned : runtime.assignLocal? target (.word word)=some returned)
    (copy : Interaction.Executes (Stmt.eval (n+1) table context returned
      (.assign (.var "_sol_hoist_0") (.var target))) trace (.ok (.normal after))) :
    ∀ other depth, other≠"_sol_hoist_0" → other≠target →
      LocalEnv.lookup? (after.locals.drop depth) other=
        LocalEnv.lookup? (runtime.locals.drop depth) other := by
  have returnedWord := assign_word_lookup _ _ _ _ _ destination assigned
  have returnedHoist : returned.lookupLocal? "_sol_hoist_0"=some (.word 0) :=
    (assign_word_other _ _ _ _ _ _ hoistDifferent destination assigned).trans hoist
  obtain ⟨_,copied,_⟩ := copy_word_readback _ _ _ _ _ _ _ _ _ _ returnedHoist returnedWord copy
  intro other depth dh dt
  exact (Inv48.MinimumJoined.assign_drop_other _ _ _ _ _ _ _ dh returnedHoist copied).trans
    (Inv48.MinimumJoined.assign_drop_other _ _ _ _ _ _ _ dt destination assigned)

theorem quote_scalar_hoist_value (n table context runtime target old word returned trace after)
    (hoistDifferent : "_sol_hoist_0"≠target)
    (destination : runtime.lookupLocal? target=some (.word old))
    (hoist : runtime.lookupLocal? "_sol_hoist_0"=some (.word 0))
    (missing : topLookup runtime "_sol_hoist_0"=none)
    (assigned : runtime.assignLocal? target (.word word)=some returned)
    (copy : Interaction.Executes (Stmt.eval (n+1) table context returned
      (.assign (.var "_sol_hoist_0") (.var target))) trace (.ok (.normal after)))
    : after.popScope.lookupLocal? "_sol_hoist_0"=some (.word word) := by
  have returnedWord := assign_word_lookup _ _ _ _ _ destination assigned
  have returnedHoist : returned.lookupLocal? "_sol_hoist_0"=some (.word 0) :=
    (assign_word_other _ _ _ _ _ _ hoistDifferent destination assigned).trans hoist
  obtain ⟨_,copied,_⟩ := copy_word_readback _ _ _ _ _ _ _ _ _ _ returnedHoist returnedWord copy
  apply assign_word_pop_lookup _ _ _ _ _ returnedHoist _ copied
  rw [assign_word_top_other _ _ _ _ _ _ hoistDifferent destination assigned]
  exact missing

theorem quote_rounded_hoist_complete (n table context runtime trace after id collateral rep halt fee)
    (links : MathLinked table) (rejectionLinks : Inv32Rejection.Links table)
    (hoist : runtime.lookupLocal? "_sol_hoist_0"=some (.word 0))
    (run : Interaction.Executes (Stmt.eval (n+20) table context runtime
      (.block (pinnedPipeline pinnedMathKey))) trace (.ok (.normal after)))
    (initial : QuoteCell runtime id collateral rep halt fee) :
    ∃ x y, x<R ∧ y<R ∧ Inv03.ceilQuot (x*y) (10^18)<R ∧
      after.lookupLocal? "_sol_hoist_0"=some (.word (Inv03.ceilQuot (x*y) (10^18))) ∧
      QuoteCell after id collateral rep halt fee ∧
      ∀ other depth, other≠"_sol_hoist_0" → other≠"_ret___library_Math_mulDiv_overload_1_0" →
        LocalEnv.lookup? (after.locals.drop depth) other=
          LocalEnv.lookup? (runtime.locals.drop depth) other := by
  obtain ⟨inner,exit,ordered⟩ := block_ordered _ _ _ _ _ _ _ run
  obtain ⟨r0,_,_,_,decl0,tail0⟩ := ordered_head _ _ _ _ _ _ _ _ ordered
  obtain ⟨r1,_,_,_,decl1,tail1⟩ := ordered_head _ _ _ _ _ _ _ _ tail0
  obtain ⟨r2,_,_,_,decl2,tail2⟩ := ordered_head _ _ _ _ _ _ _ _ tail1
  obtain ⟨r3,_,_,_,decl3,tail3⟩ := ordered_head _ _ _ _ _ _ _ _ tail2
  obtain ⟨r4,_,_,_,decl4,tail4⟩ := ordered_head _ _ _ _ _ _ _ _ tail3
  obtain ⟨r5,_,_,_,captured,tail5⟩ := ordered_head _ _ _ _ _ _ _ _ tail4
  obtain ⟨r6,_,_,_,copy,done⟩ := ordered_head _ _ _ _ _ _ _ _ tail5
  obtain ⟨x,hx,A⟩ := cleanup_index_declaration _ _ _ _ _ _ _ _ _ decl0
  obtain ⟨y,hy,B⟩ := cleanup_variable_declaration _ _ _ _ _ _ _ _ decl1
  rw [precision_declaration] at decl2
  cases decl2
  rw [mode_declaration] at decl3
  cases decl3
  rw [Stmt.eval] at decl4
  cases decl4
  have actual := captured_call_normal _ _ _ _ _ _ _ _ _ captured
  obtain ⟨fit,empty,assigned⟩ := successful_ceiling_call _ _ _ _ x y _ _ links rejectionLinks hx hy
    (by rw [B,A]; simp [lookup_declare_other,lookup_declare_self])
    (by rw [B]; simp [lookup_declare_other,lookup_declare_self])
    (by simp [lookup_declare_other,lookup_declare_self])
    (by simp [lookup_declare_other,lookup_declare_self]) actual
  simp only [pinnedTargets,Runtime.assignNamedValuesRef?,Runtime.assignLocalRefAware?,Ty.defaultValue] at assigned
  change (match (r1.declareLocal "_ic_arg_2" (.word (10^18)) |>.declareLocal "_ic_arg_3" (.word 1)
      |>.declareLocal "_ret___library_Math_mulDiv_overload_1_0" (.word 0)).assignLocal?
      "_ret___library_Math_mulDiv_overload_1_0" (.word (Inv03.ceilQuot (x*y) (10^18))) with
    | some updated => some updated | none => none)=some r5 at assigned
  cases write : (r1.declareLocal "_ic_arg_2" (.word (10^18)) |>.declareLocal "_ic_arg_3" (.word 1)
      |>.declareLocal "_ret___library_Math_mulDiv_overload_1_0" (.word 0)).assignLocal?
      "_ret___library_Math_mulDiv_overload_1_0" (.word (Inv03.ceilQuot (x*y) (10^18))) with
  | none => rw [write] at assigned; cases assigned
  | some changed =>
    rw [write] at assigned
    simp only [Option.some.injEq] at assigned
    subst r5
    have cell : QuoteCell (r1.declareLocal "_ic_arg_2" (.word (10^18)) |>.declareLocal "_ic_arg_3" (.word 1)
        |>.declareLocal "_ret___library_Math_mulDiv_overload_1_0" (.word 0)) id collateral rep halt fee := by
      rw [B,A]
      obtain ⟨binding,cell,frontier⟩ := initial
      exact ⟨by simpa [lookup_declare_other,lookup_push_scope] using binding,cell,frontier⟩
    have framed := quote_scalar_hoist_exit (n+18) table context _ "_ret___library_Math_mulDiv_overload_1_0" 0
      (Inv03.ceilQuot (x*y) (10^18)) changed _ r6 id collateral rep halt fee (by decide) (by decide)
      (lookup_declare_self _ _ _) (by rw [B,A]; simpa [lookup_declare_other,lookup_push_scope] using hoist)
      (by rw [B,A]; repeat rw [top_declare_other _ _ _ _ (by decide)]; rfl) write copy cell
    have value := quote_scalar_hoist_value (n+18) table context _ "_ret___library_Math_mulDiv_overload_1_0" 0
      (Inv03.ceilQuot (x*y) (10^18)) changed _ r6 (by decide)
      (lookup_declare_self _ _ _) (by rw [B,A]; simpa [lookup_declare_other,lookup_push_scope] using hoist)
      (by rw [B,A]; repeat rw [top_declare_other _ _ _ _ (by decide)]; rfl) write copy
    have locals := quote_scalar_hoist_locals (n+18) table context _ "_ret___library_Math_mulDiv_overload_1_0" 0
      (Inv03.ceilQuot (x*y) (10^18)) changed _ r6 (by decide)
      (lookup_declare_self _ _ _) (by rw [B,A]; simpa [lookup_declare_other,lookup_push_scope] using hoist)
      write copy
    cases done
    rw [exit]
    refine ⟨x,y,hx,hy,fit,value,framed,?_⟩
    intro other depth dh dt
    have retained := locals other (depth+1) dh dt
    rw [B,A] at retained
    simpa only [Runtime.declareLocal,Runtime.pushScope,LocalEnv.declare,List.drop_succ_cons,
      Runtime.popScope,List.drop_drop,Nat.add_comm] using retained

theorem quote_floor_hoist_complete (n table context runtime trace after id collateral rep halt fee)
    (links : Inv32Rejection.Links table)
    (hoist : runtime.lookupLocal? "_sol_hoist_0"=some (.word 0))
    (run : Interaction.Executes (Stmt.eval (n+20) table context runtime repFloorHoist)
      trace (.ok (.normal after)))
    (initial : QuoteCell runtime id collateral rep halt fee) :
    ∃ a b, a<R ∧ b<R ∧ a*b/10000<R ∧
      after.lookupLocal? "_sol_hoist_0"=some (.word (a*b/10000)) ∧
      QuoteCell after id collateral rep halt fee ∧
      ∀ other depth, other≠"_sol_hoist_0" → other≠"_ret___library_Math_mulDiv_0" →
        LocalEnv.lookup? (after.locals.drop depth) other=
          LocalEnv.lookup? (runtime.locals.drop depth) other := by
  obtain ⟨inner,exit,ordered⟩ := block_ordered _ _ _ _ _ _ _ run
  obtain ⟨r0,_,_,_,decl0,tail0⟩ := ordered_head _ _ _ _ _ _ _ _ ordered
  obtain ⟨r1,_,_,_,decl1,tail1⟩ := ordered_head _ _ _ _ _ _ _ _ tail0
  obtain ⟨r2,_,_,_,decl2,tail2⟩ := ordered_head _ _ _ _ _ _ _ _ tail1
  obtain ⟨r3,_,_,_,decl3,tail3⟩ := ordered_head _ _ _ _ _ _ _ _ tail2
  obtain ⟨r4,_,_,_,captured,tail4⟩ := ordered_head _ _ _ _ _ _ _ _ tail3
  obtain ⟨r5,_,_,_,copy,done⟩ := ordered_head _ _ _ _ _ _ _ _ tail4
  obtain ⟨a,ha,A⟩ := cleanup_index_declaration _ _ _ _ _ _ _ _ _ decl0
  obtain ⟨b,hb,B⟩ := cleanup_immutable_declaration _ _ _ _ _ _ _ _ decl1
  have denominator : Stmt.eval (n+19) table context r1
      (.varDecl .uint256 "_ic_arg_2" (some (.ternary (.word 1) (.word 10000) (.word 10000)))) =
      pure (.normal (r1.declareLocal "_ic_arg_2" (.word 10000))) := by
    apply Inv32Hoist.declEval <;> rfl
  rw [denominator] at decl2
  cases decl2
  rw [Stmt.eval] at decl3
  cases decl3
  have actual := captured_call_normal _ _ _ _ _ _ _ _ _ captured
  obtain ⟨fit,assigned⟩ := successful_floor_assignment _ _ _ _ _ a b 10000 _ _ links ha hb (by decide) (by decide)
    (by rw [B,A]; simp [lookup_declare_other,lookup_declare_self])
    (by rw [B]; simp [lookup_declare_other,lookup_declare_self])
    (by simp [lookup_declare_other,lookup_declare_self]) actual
  simp only [Runtime.assignNamedValuesRef?,Runtime.assignLocalRefAware?] at assigned
  simp only [Ty.defaultValue] at assigned
  change (match (r1.declareLocal "_ic_arg_2" (.word 10000) |>.declareLocal "_ret___library_Math_mulDiv_0" (.word 0)).assignLocal? "_ret___library_Math_mulDiv_0" (.word (a*b/10000)) with
    | some updated => some updated | none => none)=some r4 at assigned
  cases write : (r1.declareLocal "_ic_arg_2" (.word 10000) |>.declareLocal
      "_ret___library_Math_mulDiv_0" (.word 0)).assignLocal? "_ret___library_Math_mulDiv_0"
      (.word (a*b/10000)) with
  | none => rw [write] at assigned; cases assigned
  | some changed =>
    rw [write] at assigned
    simp only [Option.some.injEq] at assigned
    subst r4
    have cell : QuoteCell (r1.declareLocal "_ic_arg_2" (.word 10000) |>.declareLocal
        "_ret___library_Math_mulDiv_0" (.word 0)) id collateral rep halt fee := by
      rw [B,A]
      obtain ⟨binding,cell,frontier⟩ := initial
      exact ⟨by simpa [lookup_declare_other,lookup_push_scope] using binding,cell,frontier⟩
    have framed := quote_scalar_hoist_exit (n+18) table context _ "_ret___library_Math_mulDiv_0" 0
      (a*b/10000) changed _ r5 id collateral rep halt fee (by decide) (by decide)
      (lookup_declare_self _ _ _) (by rw [B,A]; simpa [lookup_declare_other,lookup_push_scope] using hoist)
      (by rw [B,A]; repeat rw [top_declare_other _ _ _ _ (by decide)]; rfl) write copy cell
    have value := quote_scalar_hoist_value (n+18) table context _ "_ret___library_Math_mulDiv_0" 0
      (a*b/10000) changed _ r5 (by decide)
      (lookup_declare_self _ _ _) (by rw [B,A]; simpa [lookup_declare_other,lookup_push_scope] using hoist)
      (by rw [B,A]; repeat rw [top_declare_other _ _ _ _ (by decide)]; rfl) write copy
    have locals := quote_scalar_hoist_locals (n+18) table context _ "_ret___library_Math_mulDiv_0" 0
      (a*b/10000) changed _ r5 (by decide)
      (lookup_declare_self _ _ _) (by rw [B,A]; simpa [lookup_declare_other,lookup_push_scope] using hoist)
      write copy
    cases done
    rw [exit]
    refine ⟨a,b,ha,hb,fit,value,framed,?_⟩
    intro other depth dh dt
    have retained := locals other (depth+1) dh dt
    rw [B,A] at retained
    simpa only [Runtime.declareLocal,Runtime.pushScope,LocalEnv.declare,List.drop_succ_cons,
      Runtime.popScope,List.drop_drop,Nat.add_comm] using retained

theorem quote_ceil_hoist_complete (n table context runtime trace after id collateral rep halt fee)
    (ceilLinked : Inv32Library.LinkAt table Inv48.CurrentCeilDiv.ceilKey
      [.word "a",.word "b"] [.word "_ret0"] Inv48.CurrentCeilDiv.ceilShape.value)
    (uintLinked : Inv32Library.LinkAt table Inv32Bodies.ToUint.key
      [.flag "b"] [.word "u"] Inv32Bodies.ToUint.body)
    (hoist : runtime.lookupLocal? "_sol_hoist_0"=some (.word 0))
    (run : Interaction.Executes (Stmt.eval (n+20) table context runtime repCeilHoist)
      trace (.ok (.normal after)))
    (initial : QuoteCell runtime id collateral rep halt fee) :
    ∃ x, x<R ∧ Inv03.ceilQuot x 100<R ∧
      after.lookupLocal? "_sol_hoist_0"=some (.word (Inv03.ceilQuot x 100)) ∧
      QuoteCell after id collateral rep halt fee ∧
      ∀ other depth, other≠"_sol_hoist_0" → other≠"_ret___library_Math_ceilDiv_0" →
        LocalEnv.lookup? (after.locals.drop depth) other=
          LocalEnv.lookup? (runtime.locals.drop depth) other := by
  obtain ⟨inner,exit,ordered⟩ := block_ordered _ _ _ _ _ _ _ run
  obtain ⟨r0,_,_,_,decl0,tail0⟩ := ordered_head _ _ _ _ _ _ _ _ ordered
  obtain ⟨r1,_,_,_,decl1,tail1⟩ := ordered_head _ _ _ _ _ _ _ _ tail0
  obtain ⟨r2,_,_,_,decl2,tail2⟩ := ordered_head _ _ _ _ _ _ _ _ tail1
  obtain ⟨r3,_,_,_,captured,tail3⟩ := ordered_head _ _ _ _ _ _ _ _ tail2
  obtain ⟨r4,_,_,_,copy,done⟩ := ordered_head _ _ _ _ _ _ _ _ tail3
  obtain ⟨x,small,declared⟩ := cleanup_variable_declaration _ _ _ _ _ _ _ _ decl0
  have denominator : Stmt.eval (n+19) table context r0
      (.varDecl .uint256 "_ic_arg_1" (some (.ternary (.word 1) (.word 100) (.word 100)))) =
      pure (.normal (r0.declareLocal "_ic_arg_1" (.word 100))) := by
    apply Inv32Hoist.declEval <;> rfl
  rw [denominator] at decl1
  cases decl1
  rw [Stmt.eval] at decl2
  cases decl2
  have actual := captured_call_normal _ _ _ _ _ _ _ _ _ captured
  have call := Inv48.MainFuel.replay (by omega : n+18≤n+27) table context _ _ _ _ actual
  rw [Inv48.CurrentCeilDiv.call table ceilLinked uintLinked (n+13) context _ x small
    "_ic_arg_0" "_ic_arg_1" "_ret___library_Math_ceilDiv_0"
    (by rw [declared]; simp [lookup_declare_other,lookup_declare_self])
    (by simp [lookup_declare_other,lookup_declare_self])] at call
  obtain ⟨_,assigned⟩ := assign_normal_writeback _ _ _ _ _ rfl call
  simp only [Runtime.assignNamedValuesRef?,Runtime.assignLocalRefAware?] at assigned
  simp only [Ty.defaultValue] at assigned
  change (match (r0.declareLocal "_ic_arg_1" (.word 100) |>.declareLocal "_ret___library_Math_ceilDiv_0" (.word 0)).assignLocal? "_ret___library_Math_ceilDiv_0" (.word (Inv03.ceilQuot x 100)) with
    | some updated => some updated | none => none)=some r3 at assigned
  cases write : (r0.declareLocal "_ic_arg_1" (.word 100) |>.declareLocal
      "_ret___library_Math_ceilDiv_0" (.word 0)).assignLocal? "_ret___library_Math_ceilDiv_0"
      (.word (Inv03.ceilQuot x 100)) with
  | none => rw [write] at assigned; cases assigned
  | some changed =>
    rw [write] at assigned
    simp only [Option.some.injEq] at assigned
    subst r3
    have cell : QuoteCell (r0.declareLocal "_ic_arg_1" (.word 100) |>.declareLocal
        "_ret___library_Math_ceilDiv_0" (.word 0)) id collateral rep halt fee := by
      rw [declared]
      obtain ⟨binding,cell,frontier⟩ := initial
      exact ⟨by simpa [lookup_declare_other,lookup_push_scope] using binding,cell,frontier⟩
    have framed := quote_scalar_hoist_exit (n+18) table context _ "_ret___library_Math_ceilDiv_0" 0
      (Inv03.ceilQuot x 100) changed _ r4 id collateral rep halt fee (by decide) (by decide)
      (lookup_declare_self _ _ _) (by rw [declared]; simpa [lookup_declare_other,lookup_push_scope] using hoist)
      (by rw [declared]; repeat rw [top_declare_other _ _ _ _ (by decide)]; rfl) write copy cell
    have value := quote_scalar_hoist_value (n+18) table context _ "_ret___library_Math_ceilDiv_0" 0
      (Inv03.ceilQuot x 100) changed _ r4 (by decide)
      (lookup_declare_self _ _ _) (by rw [declared]; simpa [lookup_declare_other,lookup_push_scope] using hoist)
      (by rw [declared]; repeat rw [top_declare_other _ _ _ _ (by decide)]; rfl) write copy
    have locals := quote_scalar_hoist_locals (n+18) table context _ "_ret___library_Math_ceilDiv_0" 0
      (Inv03.ceilQuot x 100) changed _ r4 (by decide)
      (lookup_declare_self _ _ _) (by rw [declared]; simpa [lookup_declare_other,lookup_push_scope] using hoist)
      write copy
    cases done
    rw [exit]
    refine ⟨x,small,Inv48.CurrentRepMinimum.ceilingFits x small,value,framed,?_⟩
    intro other depth dh dt
    have retained := locals other (depth+1) dh dt
    rw [declared] at retained
    simpa only [Runtime.declareLocal,Runtime.pushScope,LocalEnv.declare,List.drop_succ_cons,
      Runtime.popScope,List.drop_drop,Nat.add_comm] using retained

/-- A known fitting scalar is copied by the real generated declaration. -/
theorem quote_clean_declaration (n t c r name source word)
    (fit : word<R) (read : r.lookupLocal? source=some (.word word)) :
    Stmt.eval (n+1) t c r (.varDecl .uint256 name
      (some (.castOp .uintCleanup 256 (.var source))))=pure (.normal (r.declareLocal name (.word word))) := by
  apply Inv32Hoist.declEval
  · change Expr.evalFuel 3 c r (.castOp .uintCleanup 256 (.var source))=_
    apply Inv32Guards.clean 2 _ _ _ _ fit
    exact variable_word_eval _ _ _ _ _ read
  · rfl

/-- The rounded call operands are read from the actual quote cell and original
price local by the two production declarations. -/
theorem quote_rounded_hoist_operands (n table context runtime trace after id collateral rep halt fee price)
    (links : MathLinked table) (rejectionLinks : Inv32Rejection.Links table)
    (hoist : runtime.lookupLocal? "_sol_hoist_0"=some (.word 0))
    (run : Interaction.Executes (Stmt.eval (n+20) table context runtime
      (.block (pinnedPipeline pinnedMathKey))) trace (.ok (.normal after)))
    (initial : QuoteCell runtime id collateral rep halt fee)
    (collateralFit : collateral<R) (priceFit : price<R)
    (priceRead : runtime.lookupLocal? "proposedRepPerEthPrice"=some (.word price)) :
    ∃ x y, x=collateral ∧ y=price ∧ x<R ∧ y<R ∧ Inv03.ceilQuot (x*y) (10^18)<R ∧
      after.lookupLocal? "_sol_hoist_0"=some (.word (Inv03.ceilQuot (x*y) (10^18))) ∧
      QuoteCell after id collateral rep halt fee ∧
      ∀ other depth, other≠"_sol_hoist_0" → other≠"_ret___library_Math_mulDiv_overload_1_0" →
        LocalEnv.lookup? (after.locals.drop depth) other=
          LocalEnv.lookup? (runtime.locals.drop depth) other := by
  obtain ⟨inner,exit,ordered⟩ := block_ordered _ _ _ _ _ _ _ run
  obtain ⟨r0,_,_,_,decl0,tail0⟩ := ordered_head _ _ _ _ _ _ _ _ ordered
  obtain ⟨r1,_,_,_,decl1,tail1⟩ := ordered_head _ _ _ _ _ _ _ _ tail0
  obtain ⟨r2,_,_,_,decl2,tail2⟩ := ordered_head _ _ _ _ _ _ _ _ tail1
  obtain ⟨r3,_,_,_,decl3,tail3⟩ := ordered_head _ _ _ _ _ _ _ _ tail2
  obtain ⟨r4,_,_,_,decl4,tail4⟩ := ordered_head _ _ _ _ _ _ _ _ tail3
  obtain ⟨r5,_,_,_,captured,tail5⟩ := ordered_head _ _ _ _ _ _ _ _ tail4
  obtain ⟨r6,_,_,_,copy,done⟩ := ordered_head _ _ _ _ _ _ _ _ tail5
  obtain ⟨x,hx,A⟩ := cleanup_index_declaration _ _ _ _ _ _ _ _ _ decl0
  obtain ⟨y,hy,B⟩ := cleanup_variable_declaration _ _ _ _ _ _ _ _ decl1
  have firstEval : Stmt.eval (n+19) table context runtime.pushScope pinnedOperand0=
      pure (.normal (runtime.pushScope.declareLocal "_ic_arg_0" (.word collateral))) := by
    apply Inv32Hoist.declEval
    · exact quote_field context runtime.pushScope id collateral rep halt fee 0 collateral
        ((lookup_push_scope _ _).trans initial.1) initial.2.1 (Or.inl ⟨rfl,rfl⟩) collateralFit
    · rfl
  have actualX : x=collateral := by
    rw [firstEval] at decl0
    cases decl0
    have equal := congrArg (fun r => r.lookupLocal? "_ic_arg_0") A
    simpa only [lookup_declare_self,Option.some.injEq,Value.word.injEq] using equal.symm
  have secondEval : Stmt.eval (n+19) table context r0 pinnedOperand1=
      pure (.normal (r0.declareLocal "_ic_arg_1" (.word price))) := by
    apply quote_clean_declaration
    · exact priceFit
    · rw [A]
      simpa [lookup_declare_other,lookup_push_scope] using priceRead
  have actualY : y=price := by
    rw [secondEval] at decl1
    cases decl1
    have equal := congrArg (fun r => r.lookupLocal? "_ic_arg_1") B
    simpa only [lookup_declare_self,Option.some.injEq,Value.word.injEq] using equal.symm
  rw [precision_declaration] at decl2
  cases decl2
  rw [mode_declaration] at decl3
  cases decl3
  rw [Stmt.eval] at decl4
  cases decl4
  have actual := captured_call_normal _ _ _ _ _ _ _ _ _ captured
  obtain ⟨fit,empty,assigned⟩ := successful_ceiling_call _ _ _ _ x y _ _ links rejectionLinks hx hy
    (by rw [B,A]; simp [lookup_declare_other,lookup_declare_self])
    (by rw [B]; simp [lookup_declare_other,lookup_declare_self])
    (by simp [lookup_declare_other,lookup_declare_self])
    (by simp [lookup_declare_other,lookup_declare_self]) actual
  simp only [pinnedTargets,Runtime.assignNamedValuesRef?,Runtime.assignLocalRefAware?,Ty.defaultValue] at assigned
  change (match (r1.declareLocal "_ic_arg_2" (.word (10^18)) |>.declareLocal "_ic_arg_3" (.word 1)
      |>.declareLocal "_ret___library_Math_mulDiv_overload_1_0" (.word 0)).assignLocal?
      "_ret___library_Math_mulDiv_overload_1_0" (.word (Inv03.ceilQuot (x*y) (10^18))) with
    | some updated => some updated | none => none)=some r5 at assigned
  cases write : (r1.declareLocal "_ic_arg_2" (.word (10^18)) |>.declareLocal "_ic_arg_3" (.word 1)
      |>.declareLocal "_ret___library_Math_mulDiv_overload_1_0" (.word 0)).assignLocal?
      "_ret___library_Math_mulDiv_overload_1_0" (.word (Inv03.ceilQuot (x*y) (10^18))) with
  | none => rw [write] at assigned; cases assigned
  | some changed =>
    rw [write] at assigned
    simp only [Option.some.injEq] at assigned
    subst r5
    have cell : QuoteCell (r1.declareLocal "_ic_arg_2" (.word (10^18)) |>.declareLocal "_ic_arg_3" (.word 1)
        |>.declareLocal "_ret___library_Math_mulDiv_overload_1_0" (.word 0)) id collateral rep halt fee := by
      rw [B,A]
      obtain ⟨binding,cell,frontier⟩ := initial
      exact ⟨by simpa [lookup_declare_other,lookup_push_scope] using binding,cell,frontier⟩
    have framed := quote_scalar_hoist_exit (n+18) table context _ "_ret___library_Math_mulDiv_overload_1_0" 0
      (Inv03.ceilQuot (x*y) (10^18)) changed _ r6 id collateral rep halt fee (by decide) (by decide)
      (lookup_declare_self _ _ _) (by rw [B,A]; simpa [lookup_declare_other,lookup_push_scope] using hoist)
      (by rw [B,A]; repeat rw [top_declare_other _ _ _ _ (by decide)]; rfl) write copy cell
    have value := quote_scalar_hoist_value (n+18) table context _ "_ret___library_Math_mulDiv_overload_1_0" 0
      (Inv03.ceilQuot (x*y) (10^18)) changed _ r6 (by decide)
      (lookup_declare_self _ _ _) (by rw [B,A]; simpa [lookup_declare_other,lookup_push_scope] using hoist)
      (by rw [B,A]; repeat rw [top_declare_other _ _ _ _ (by decide)]; rfl) write copy
    have locals := quote_scalar_hoist_locals (n+18) table context _ "_ret___library_Math_mulDiv_overload_1_0" 0
      (Inv03.ceilQuot (x*y) (10^18)) changed _ r6 (by decide)
      (lookup_declare_self _ _ _) (by rw [B,A]; simpa [lookup_declare_other,lookup_push_scope] using hoist)
      write copy
    cases done
    rw [exit]
    refine ⟨x,y,actualX,actualY,hx,hy,fit,value,framed,?_⟩
    intro other depth dh dt
    have retained := locals other (depth+1) dh dt
    rw [B,A] at retained
    simpa only [Runtime.declareLocal,Runtime.pushScope,LocalEnv.declare,List.drop_succ_cons,
      Runtime.popScope,List.drop_drop,Nat.add_comm] using retained

theorem quote_ceil_hoist_canonical (n table context runtime trace after id collateral rep halt fee exposure)
    (ceilLinked : Inv32Library.LinkAt table Inv48.CurrentCeilDiv.ceilKey
      [.word "a",.word "b"] [.word "_ret0"] Inv48.CurrentCeilDiv.ceilShape.value)
    (uintLinked : Inv32Library.LinkAt table Inv32Bodies.ToUint.key
      [.flag "b"] [.word "u"] Inv32Bodies.ToUint.body)
    (exposureFit : exposure<R)
    (exposureRead : runtime.lookupLocal? "#view43031"=some (.word exposure))
    (hoist : runtime.lookupLocal? "_sol_hoist_0"=some (.word 0))
    (run : Interaction.Executes (Stmt.eval (n+20) table context runtime repCeilHoist)
      trace (.ok (.normal after)))
    (initial : QuoteCell runtime id collateral rep halt fee) :
    Inv03.ceilQuot exposure 100<R ∧
      after.lookupLocal? "_sol_hoist_0"=some (.word (Inv03.ceilQuot exposure 100)) ∧
      QuoteCell after id collateral rep halt fee ∧
      ∀ other depth, other≠"_sol_hoist_0" → other≠"_ret___library_Math_ceilDiv_0" →
        LocalEnv.lookup? (after.locals.drop depth) other=
          LocalEnv.lookup? (runtime.locals.drop depth) other := by
  obtain ⟨inner,exit,ordered⟩ := block_ordered _ _ _ _ _ _ _ run
  obtain ⟨r0,_,_,_,decl0,tail0⟩ := ordered_head _ _ _ _ _ _ _ _ ordered
  obtain ⟨r1,_,_,_,decl1,tail1⟩ := ordered_head _ _ _ _ _ _ _ _ tail0
  obtain ⟨r2,_,_,_,decl2,tail2⟩ := ordered_head _ _ _ _ _ _ _ _ tail1
  obtain ⟨r3,_,_,_,captured,tail3⟩ := ordered_head _ _ _ _ _ _ _ _ tail2
  obtain ⟨r4,_,_,_,copy,done⟩ := ordered_head _ _ _ _ _ _ _ _ tail3
  have expected := quote_clean_declaration (n+18) table context runtime.pushScope "_ic_arg_0" "#view43031" exposure
    exposureFit ((lookup_push_scope _ _).trans exposureRead)
  rw [expected] at decl0
  cases decl0
  let x := exposure
  have small : x<R := exposureFit
  have declared : runtime.pushScope.declareLocal "_ic_arg_0" (.word exposure)=runtime.pushScope.declareLocal "_ic_arg_0" (.word x) := rfl
  have denominator : Stmt.eval (n+19) table context (runtime.pushScope.declareLocal "_ic_arg_0" (.word exposure))
      (.varDecl .uint256 "_ic_arg_1" (some (.ternary (.word 1) (.word 100) (.word 100)))) =
      pure (.normal ((runtime.pushScope.declareLocal "_ic_arg_0" (.word exposure)).declareLocal "_ic_arg_1" (.word 100))) := by
    apply Inv32Hoist.declEval <;> rfl
  rw [denominator] at decl1
  cases decl1
  rw [Stmt.eval] at decl2
  cases decl2
  have actual := captured_call_normal _ _ _ _ _ _ _ _ _ captured
  have call := Inv48.MainFuel.replay (by omega : n+18≤n+27) table context _ _ _ _ actual
  rw [Inv48.CurrentCeilDiv.call table ceilLinked uintLinked (n+13) context _ x small
    "_ic_arg_0" "_ic_arg_1" "_ret___library_Math_ceilDiv_0"
    (by rw [declared]; simp [lookup_declare_other,lookup_declare_self])
    (by simp [lookup_declare_other,lookup_declare_self])] at call
  obtain ⟨_,assigned⟩ := assign_normal_writeback _ _ _ _ _ rfl call
  simp only [Runtime.assignNamedValuesRef?,Runtime.assignLocalRefAware?] at assigned
  simp only [Ty.defaultValue] at assigned
  change (match ((runtime.pushScope.declareLocal "_ic_arg_0" (.word exposure)).declareLocal "_ic_arg_1" (.word 100) |>.declareLocal "_ret___library_Math_ceilDiv_0" (.word 0)).assignLocal? "_ret___library_Math_ceilDiv_0" (.word (Inv03.ceilQuot exposure 100)) with
    | some updated => some updated | none => none)=some r3 at assigned
  cases write : ((runtime.pushScope.declareLocal "_ic_arg_0" (.word exposure)).declareLocal "_ic_arg_1" (.word 100) |>.declareLocal
      "_ret___library_Math_ceilDiv_0" (.word 0)).assignLocal? "_ret___library_Math_ceilDiv_0"
      (.word (Inv03.ceilQuot exposure 100)) with
  | none => rw [write] at assigned; cases assigned
  | some changed =>
    rw [write] at assigned
    simp only [Option.some.injEq] at assigned
    subst r3
    have cell : QuoteCell ((runtime.pushScope.declareLocal "_ic_arg_0" (.word exposure)).declareLocal "_ic_arg_1" (.word 100) |>.declareLocal
        "_ret___library_Math_ceilDiv_0" (.word 0)) id collateral rep halt fee := by
      rw [declared]
      obtain ⟨binding,cell,frontier⟩ := initial
      exact ⟨by simpa [lookup_declare_other,lookup_push_scope] using binding,cell,frontier⟩
    have framed := quote_scalar_hoist_exit (n+18) table context _ "_ret___library_Math_ceilDiv_0" 0
      (Inv03.ceilQuot exposure 100) changed _ r4 id collateral rep halt fee (by decide) (by decide)
      (lookup_declare_self _ _ _) (by rw [declared]; simpa [lookup_declare_other,lookup_push_scope] using hoist)
      (by rw [declared]; repeat rw [top_declare_other _ _ _ _ (by decide)]; rfl) write copy cell
    have value := quote_scalar_hoist_value (n+18) table context _ "_ret___library_Math_ceilDiv_0" 0
      (Inv03.ceilQuot exposure 100) changed _ r4 (by decide)
      (lookup_declare_self _ _ _) (by rw [declared]; simpa [lookup_declare_other,lookup_push_scope] using hoist)
      (by rw [declared]; repeat rw [top_declare_other _ _ _ _ (by decide)]; rfl) write copy
    have locals := quote_scalar_hoist_locals (n+18) table context _ "_ret___library_Math_ceilDiv_0" 0
      (Inv03.ceilQuot exposure 100) changed _ r4 (by decide)
      (lookup_declare_self _ _ _) (by rw [declared]; simpa [lookup_declare_other,lookup_push_scope] using hoist)
      write copy
    cases done
    rw [exit]
    refine ⟨Inv48.CurrentRepMinimum.ceilingFits x small,value,framed,?_⟩
    intro other depth dh dt
    have retained := locals other (depth+1) dh dt
    rw [declared] at retained
    simpa only [Runtime.declareLocal,Runtime.pushScope,LocalEnv.declare,List.drop_succ_cons,
      Runtime.popScope,List.drop_drop,Nat.add_comm] using retained

theorem quote_minimum_call_cell (t : FunctionTable)
    (product : Inv32Internal.ProductLinked t) (floor : Inv32FloorCall.FloorLinked t)
    (liquidationFn minimumFn : InternalFunction) (n : Nat) (c : Context)
    (caller after : Runtime) (p old : Nat) (argument target : String)
    (found : t.lookup? Inv48.CurrentLiquidation.key=some liquidationFn) (checked : Inv48.CurrentLiquidation.bodyCheck liquidationFn=true)
    (minimumFound : t.lookup? "__internal_minimumToken1ReportAttoEthForPrice(uint256)#[SolidCore.Solidity.Ty.uint 256]"=some minimumFn)
    (params : minimumFn.params=[⟨"proposedRepPerEthPrice",.uint256,false⟩])
    (returns : minimumFn.returns=[⟨"_ret0",.uint256,false⟩])
    (body : minimumFn.body=observedMinimumBody)
    (fit : p<R) (read : caller.lookupLocal? argument=some (.word p))
    (destination : caller.lookupLocal? target=some (.word old))
    (different : "quote"≠target)
    (trace : Interaction.Transcript)
    (links : MathLinked t) (rejectionLinks : Inv32Rejection.Links t)
    (maxLinked : Inv32Library.LinkAt t minimumMaxKey [.word "a",.word "b"] [.word "_ret0"] Inv48.MinimumMax.body)
    (id collateral rep halt fee : Nat)
    (initial : QuoteCell caller id collateral rep halt fee)
    (run : Interaction.Executes (Stmt.eval (n+95) t c caller
      (.internalCall [target] "__internal_minimumToken1ReportAttoEthForPrice(uint256)#[SolidCore.Solidity.Ty.uint 256]" [.var argument]))
      trace (.ok (.normal after))) :
    ∃ (r middle : Runtime) (first second : Interaction.Transcript), 0<p ∧
      ∀ (rows : ScriptedResponder)
        (env : Inv48.MinimumDerived.Environment t {c with checked:=true} r middle rows first second),
        after.lookupLocal? target=some (.word (max (Inv48.MinimumDerived.collateralValue env)
          (Inv03.ceilQuot (Inv48.MinimumDerived.repValue env*10^18) p))) ∧
        QuoteCell after id collateral rep halt fee := by
  obtain ⟨r,middle,first,second,positive,derived⟩ :=
    Inv48.MinimumJoined.caller_writeback t product floor liquidationFn minimumFn n c caller after p old
      argument target found checked minimumFound params returns body fit read destination different trace
      links rejectionLinks maxLinked run
  refine ⟨r,middle,first,second,positive,?_⟩
  intro rows env
  obtain ⟨value,quote,frame⟩ := derived rows env
  obtain ⟨binding,cell,frontier⟩ := initial
  exact ⟨value,quote.trans binding,(frame.cells id frontier).trans cell,
    lt_of_lt_of_le frontier frame.frontier⟩

/-- Allocation preserves the actual scalar inputs together with the original
return binding. The remaining quote statements share the original body trace. -/
theorem quote_body_allocation_inputs (fn : InternalFunction) (caller entered final : Runtime)
    (saved : LocalEnv) (p supplied bounty n t c suffix trace)
    (hp : p<R) (hs : supplied<R) (hb : bounty<R)
    (params : fn.params=requestParams.take 3)
    (returns : fn.returns=[⟨"quote",quoteType,false⟩])
    (shape : fn.body=.block (quoteParameterNames.map parameterCleanup ++
      .memoryLocalize quoteType "quote" :: suffix))
    (entry : internalCallEnter? fn [.word p,.word supplied,.word bounty] caller=some (entered,saved))
    (run : ExecutesOK (Stmt.eval (n+2) t c entered fn.body) trace (.normal final)) :
    ∃ allocated inner,
      final=inner.popScope ∧ QuoteCell allocated entered.nextMemory 0 0 0 0 ∧
      allocated.popScope.lookupLocal? "quote"=some (.memoryRef entered.nextMemory) ∧
      allocated.lookupLocal? "proposedRepPerEthPrice"=some (.word p) ∧
      allocated.lookupLocal? "requestedInitialAttoWeth"=some (.word supplied) ∧
      allocated.lookupLocal? "bountyAttoEth"=some (.word bounty) ∧
      Ordered (n+1) t c allocated suffix trace inner := by
  obtain ⟨P,S,B,_,_⟩ := quote_entry fn caller entered saved p supplied bounty params entry
  obtain ⟨initial,actual,binding⟩ := quote_entry_binding fn caller p supplied bounty
    (by simpa [requestParams] using params) returns
  have equal : initial=entered := congrArg Prod.fst (Option.some.inj (actual.symm.trans entry))
  subst initial
  rw [shape] at run
  obtain ⟨inner,exit,ordered⟩ := block_ordered _ _ _ _ _ _ _ run
  obtain ⟨cleaned,first,rest,split,cleanups,tail⟩ := ordered_split _ _ _ _ _ _ _ _ ordered
  obtain ⟨same,empty⟩ := source_prefix n t c entered.pushScope first cleaned p supplied bounty hp hs hb
    ((lookup_push_scope _ _).trans P) ((lookup_push_scope _ _).trans S) ((lookup_push_scope _ _).trans B) cleanups
  subst cleaned
  obtain ⟨allocated,localTrace,later,restSplit,localization,suffixRun⟩ := ordered_head _ _ _ _ _ _ _ _ tail
  obtain ⟨localEmpty,named,cell⟩ := quote_localization n t c entered.pushScope localTrace allocated 0 0 0 0
    ((lookup_push_scope _ _).trans binding) localization
  obtain ⟨_,fresh⟩ := quote_localization_frontier n t c entered.pushScope localTrace allocated 0 0 0 0
    ((lookup_push_scope _ _).trans binding) localization
  have localTransport : ∀ other, other≠"quote" → allocated.lookupLocal? other=entered.lookupLocal? other := by
    intro other different
    simp only [Stmt.eval,Runtime.localizeMemoryLocal,(lookup_push_scope _ _).trans binding] at localization
    change Interaction.Executes (match (entered.pushScope.allocMemory (quoteTuple 0 0 0 0)).1.assignLocalRaw?
      "quote" (.memoryRef entered.nextMemory) with
      | some updated => pure (Result.normal updated)
      | none => pure (Result.reverted entered.pushScope RevertData.typeMismatch)) localTrace (.ok (.normal allocated)) at localization
    cases assigned : (entered.pushScope.allocMemory (quoteTuple 0 0 0 0)).1.assignLocalRaw?
        "quote" (.memoryRef entered.nextMemory) with
    | none => rw [assigned] at localization; cases localization
    | some changed =>
      rw [assigned] at localization
      cases localization
      unfold Runtime.assignLocalRaw? at assigned
      cases locals : LocalEnv.assign? entered.pushScope.locals "quote" (.memoryRef entered.nextMemory) with
      | none => simp [Runtime.allocMemory,locals] at assigned
      | some frames =>
        simp only [Runtime.allocMemory,locals,Option.some.injEq] at assigned
        subst allocated
        exact (locals_assign_other _ _ _ _ _ different locals).trans (lookup_push_scope _ _)
  have outer : allocated.popScope.lookupLocal? "quote"=some (.memoryRef entered.nextMemory) := by
    have missing : topLookup allocated "quote"=none := by
      simp only [Stmt.eval,Runtime.localizeMemoryLocal,(lookup_push_scope _ _).trans binding] at localization
      change Interaction.Executes (match (entered.pushScope.allocMemory (quoteTuple 0 0 0 0)).1.assignLocalRaw?
        "quote" (.memoryRef entered.nextMemory) with
        | some updated => pure (Result.normal updated)
        | none => pure (Result.reverted entered.pushScope RevertData.typeMismatch)) localTrace (.ok (.normal allocated)) at localization
      cases assigned : (entered.pushScope.allocMemory (quoteTuple 0 0 0 0)).1.assignLocalRaw?
          "quote" (.memoryRef entered.nextMemory) with
      | none => rw [assigned] at localization; cases localization
      | some changed =>
        rw [assigned] at localization
        cases localization
        unfold Runtime.assignLocalRaw? at assigned
        simp only [Runtime.allocMemory,Runtime.pushScope,LocalEnv.assign?,Frame.assign?] at assigned
        cases later : LocalEnv.assign? entered.locals "quote" (.memoryRef entered.nextMemory) <;> simp_all [topLookup]
        rw [← assigned]
        rfl
    exact (lookup_pop_missing _ _ missing).trans named
  refine ⟨allocated,inner,exit,⟨named,cell,fresh⟩,outer,
    (localTransport _ (by decide)).trans P,(localTransport _ (by decide)).trans S,
    (localTransport _ (by decide)).trans B,?_⟩
  have traceEqual : trace=later := by simpa [empty,localEmpty] using split.trans (congrArg (first ++ ·) restSplit)
  simpa only [traceEqual] using suffixRun

theorem quote_minimum_call_complete (t : FunctionTable)
    (product : Inv32Internal.ProductLinked t) (floor : Inv32FloorCall.FloorLinked t)
    (liquidationFn minimumFn : InternalFunction) (n : Nat) (c : Context)
    (caller after : Runtime) (p old : Nat) (argument target : String)
    (found : t.lookup? Inv48.CurrentLiquidation.key=some liquidationFn) (checked : Inv48.CurrentLiquidation.bodyCheck liquidationFn=true)
    (minimumFound : t.lookup? "__internal_minimumToken1ReportAttoEthForPrice(uint256)#[SolidCore.Solidity.Ty.uint 256]"=some minimumFn)
    (params : minimumFn.params=[⟨"proposedRepPerEthPrice",.uint256,false⟩])
    (returns : minimumFn.returns=[⟨"_ret0",.uint256,false⟩])
    (body : minimumFn.body=observedMinimumBody)
    (fit : p<R) (read : caller.lookupLocal? argument=some (.word p))
    (destination : caller.lookupLocal? target=some (.word old))
    (_different : "quote"≠target)
    (trace : Interaction.Transcript)
    (links : MathLinked t) (rejectionLinks : Inv32Rejection.Links t)
    (maxLinked : Inv32Library.LinkAt t minimumMaxKey [.word "a",.word "b"] [.word "_ret0"] Inv48.MinimumMax.body)
    (run : Interaction.Executes (Stmt.eval (n+95) t c caller
      (.internalCall [target] "__internal_minimumToken1ReportAttoEthForPrice(uint256)#[SolidCore.Solidity.Ty.uint 256]" [.var argument]))
      trace (.ok (.normal after))) :
    ∃ (r middle : Runtime) (first second : Interaction.Transcript), 0<p ∧
      ∀ (rows : ScriptedResponder)
        (env : Inv48.MinimumDerived.Environment t {c with checked:=true} r middle rows first second),
        after.lookupLocal? target=some (.word (max (Inv48.MinimumDerived.collateralValue env)
          (Inv03.ceilQuot (Inv48.MinimumDerived.repValue env*10^18) p))) ∧
        (∀ other depth, other≠target →
          LocalEnv.lookup? (after.locals.drop depth) other=LocalEnv.lookup? (caller.locals.drop depth) other) ∧
        (∀ other, other≠target → topLookup after other=topLookup caller other) ∧
        Inv48.QuoteFrontier.Preserves caller after := by
  obtain ⟨actualFn,arguments,evaluated,entered,saved,result,a,b,d,
    lookup,enter,split,reads,actual,finish⟩ := internal_call_outcomes (n+94) _ _ _ _ _ _ _ _ run
  have same : actualFn=minimumFn := Option.some.inj (lookup.symm.trans minimumFound)
  subst actualFn
  have args : Expr.evalRefArgList c caller [.var argument]=pure ([.word p],caller) := by
    change Expr.evalRefArgListFuel 2 c caller [.var argument]=_
    simp only [Expr.evalRefArgListFuel,Inv32ProductCall.wordArg _ _ _ _ read,Inv48.CurrentClone.bindPure]
  rw [args] at reads
  cases reads
  have entry : internalCallEnter? minimumFn [.word p] caller=
      some (({caller with locals:=[]} : Runtime).withFrame
        [("proposedRepPerEthPrice",.word p),("_ret0",.word 0)],caller.locals) := by
    unfold internalCallEnter? InternalFunction.initialFrame? InternalFunction.returnDefaultBindings
    rw [params,returns]
    simp [BindingDecl.bindArgsRef?,BindingDecl.bindArgRef?,BindingDecl.bindArg?,BindingDecl.defaultBinding,
      Ty.coerceValue?,Ty.defaultValue,Runtime.withFrame]
  rw [entry] at enter
  cases enter
  rw [body] at actual
  obtain ⟨callee,values,returned,_,_⟩ := finish_normal_writeback _ _ _ _ _ _ rfl finish
  cases result with
  | normal runtime => exact False.elim (observed_minimum_never_normal _ _ _ _ _ _ actual)
  | returned callee raw =>
    have initial : (({caller with locals:=[]} : Runtime).withFrame
        [("proposedRepPerEthPrice",.word p),("_ret0",.word 0)]).lookupLocal? "proposedRepPerEthPrice"=some (.word p) := by
      simp [Runtime.withFrame,Runtime.lookupLocal?,LocalEnv.lookup?,Frame.lookup?]
    obtain ⟨r,middle,first,second,positive,price,u,bound,nonzero,derived⟩ :=
      Inv48.MinimumJoined.whole_return t product floor liquidationFn (n+1) {c with checked:=true} _ callee p found checked fit initial
        b raw links rejectionLinks maxLinked actual
    refine ⟨r,middle,first,second,positive,?_⟩
    intro rows env
    obtain ⟨value,frame⟩ := derived rows env
    rw [value] at finish
    have original : Inv48.QuoteFrontier.Preserves caller callee :=
      ⟨frame.frontier,frame.byteFrontier,frame.cells⟩
    obtain ⟨retained,output,locals⟩ := Inv48.QuoteFrontier.restored_return minimumFn caller callee after target old _ d
      returns destination original finish
    have coerce : coerceReturnBindingsRef minimumFn.returns callee [.word (max (Inv48.MinimumDerived.collateralValue env)
        (Inv03.ceilQuot (Inv48.MinimumDerived.repValue env*10^18) p))]=.ok [.word (max (Inv48.MinimumDerived.collateralValue env)
        (Inv03.ceilQuot (Inv48.MinimumDerived.repValue env*10^18) p))] := by
      rw [returns]
      simp [coerceReturnBindingsRef,coerceReturnBindingsRef.coerce,
        Runtime.derefMemoryValueDeep,Runtime.derefMemoryValueWithFuel,Ty.coerceValue?,Bind.bind,Except.bind]
    simp only [internalCallFinish,List.isEmpty_cons,Bool.false_eq_true,ite_false,coerce] at finish
    obtain ⟨_,assigned⟩ := assign_normal_writeback _ _ _ _ _ rfl finish
    let restored := {callee with locals:=caller.locals}
    have prior : restored.lookupLocal? target=some (.word old) := destination
    have write : restored.assignLocal? target (.word (max (Inv48.MinimumDerived.collateralValue env)
        (Inv03.ceilQuot (Inv48.MinimumDerived.repValue env*10^18) p)))=some after := by
      simp only [Runtime.assignNamedValuesRef?,Runtime.assignLocalRefAware?] at assigned
      change (match restored.assignLocal? target _ with
        | some updated => some updated | none => none)=some after at assigned
      cases eqn : restored.assignLocal? target _ <;> simp_all
    exact ⟨output,fun other depth different =>
      Inv48.MinimumJoined.assign_drop_other restored _ _ _ _ _ _ different prior write,
      fun other different => assign_word_top_other restored _ _ _ _ _ different prior write,retained⟩
  | _ => exact False.elim returned


/-- The actual minimum hoist returns its oracle-backed scalar and retains the
same allocated quote and all enclosing locals through its generated scope. -/
theorem quote_minimum_hoist_complete (t : FunctionTable)
    (product : Inv32Internal.ProductLinked t) (floor : Inv32FloorCall.FloorLinked t)
    (liquidationFn minimumFn : InternalFunction) (n : Nat) (c : Context)
    (runtime after : Runtime) (p : Nat)
    (found : t.lookup? Inv48.CurrentLiquidation.key=some liquidationFn)
    (checked : Inv48.CurrentLiquidation.bodyCheck liquidationFn=true)
    (minimumFound : t.lookup? "__internal_minimumToken1ReportAttoEthForPrice(uint256)#[SolidCore.Solidity.Ty.uint 256]"=some minimumFn)
    (params : minimumFn.params=[⟨"proposedRepPerEthPrice",.uint256,false⟩])
    (returns : minimumFn.returns=[⟨"_ret0",.uint256,false⟩])
    (body : minimumFn.body=observedMinimumBody)
    (fit : p<R) (read : runtime.lookupLocal? "proposedRepPerEthPrice"=some (.word p))
    (hoist : runtime.lookupLocal? "_sol_hoist_0"=some (.word 0))
    (trace : Interaction.Transcript)
    (links : MathLinked t) (rejectionLinks : Inv32Rejection.Links t)
    (maxLinked : Inv32Library.LinkAt t minimumMaxKey [.word "a",.word "b"] [.word "_ret0"] Inv48.MinimumMax.body)
    (id collateral rep halt fee : Nat) (initial : QuoteCell runtime id collateral rep halt fee)
    (run : ExecutesOK (Stmt.eval (n+97) t c runtime minimumQuoteHoist) trace (.normal after)) :
    ∃ (r middle : Runtime) (first second : Interaction.Transcript), 0<p ∧
      ∀ (rows : ScriptedResponder)
        (env : Inv48.MinimumDerived.Environment t {c with checked:=true} r middle rows first second),
        after.lookupLocal? "_sol_hoist_0"=some (.word (max (Inv48.MinimumDerived.collateralValue env)
          (Inv03.ceilQuot (Inv48.MinimumDerived.repValue env*10^18) p))) ∧
        QuoteCell after id collateral rep halt fee ∧
        ∀ other depth, other≠"_sol_hoist_0" → other≠"_ret_minimumToken1ReportAttoEthForPrice_0" →
          LocalEnv.lookup? (after.locals.drop depth) other=LocalEnv.lookup? (runtime.locals.drop depth) other := by
  obtain ⟨inner,exit,ordered⟩ := block_ordered _ _ _ _ _ _ _ run
  obtain ⟨r0,_,_,_,decl0,tail0⟩ := ordered_head _ _ _ _ _ _ _ _ ordered
  obtain ⟨r1,_,_,_,decl1,tail1⟩ := ordered_head _ _ _ _ _ _ _ _ tail0
  obtain ⟨price,hp,declared⟩ := cleanup_variable_declaration _ _ _ _ _ _ _ _ decl0
  have actualPrice : price=p := by
    have expression : Expr.eval c runtime.pushScope (.castOp .uintCleanup 256 (.var "proposedRepPerEthPrice"))=pure (.word p,runtime.pushScope) := by
      change Expr.evalFuel 3 c runtime.pushScope (.castOp .uintCleanup 256 (.var "proposedRepPerEthPrice"))=_
      apply Inv32Guards.clean 2 _ _ _ _ fit
      exact variable_word_eval _ _ _ _ _ ((lookup_push_scope _ _).trans read)
    rw [Stmt.eval] at decl0
    dsimp only at decl0
    rw [expression] at decl0
    cases decl0
    have equal := congrArg (fun r => r.lookupLocal? "_ic_arg_0") declared
    simp only [lookup_declare_self,Option.some.injEq,Value.word.injEq] at equal
    exact equal.symm
  subst price
  rw [declared] at decl1
  rw [Stmt.eval] at decl1
  dsimp only at decl1
  rw [Ty.defaultValue] at decl1
  cases decl1
  let caller := (runtime.pushScope.declareLocal "_ic_arg_0" (.word p)).declareLocal
    "_ret_minimumToken1ReportAttoEthForPrice_0" (.word 0)
  obtain ⟨returned,_,_,_,captured,tail2⟩ := ordered_head _ _ _ _ _ _ _ _ tail1
  obtain ⟨copied,_,_,_,copy,done⟩ := ordered_head _ _ _ _ _ _ _ _ tail2
  cases done
  have call := captured_call_normal (n+94) _ _ _ _ _ _ _ _ captured
  obtain ⟨r,middle,first,second,positive,derived⟩ := quote_minimum_call_complete t product floor liquidationFn minimumFn n c caller returned p 0
    "_ic_arg_0" "_ret_minimumToken1ReportAttoEthForPrice_0" found checked minimumFound params returns body fit
    (by simp [caller,lookup_declare_other,lookup_declare_self]) (lookup_declare_self _ _ _) (by decide) _ links rejectionLinks maxLinked call
  refine ⟨r,middle,first,second,positive,?_⟩
  intro rows env
  obtain ⟨value,locals,tops,frame⟩ := derived rows env
  have returnedHoist : returned.lookupLocal? "_sol_hoist_0"=some (.word 0) := by
    have retained := locals "_sol_hoist_0" 0 (by decide)
    change returned.lookupLocal? "_sol_hoist_0"=caller.lookupLocal? "_sol_hoist_0" at retained
    rw [retained]
    simpa [caller,lookup_declare_other,lookup_push_scope] using hoist
  obtain ⟨_,written,_⟩ := copy_word_readback _ _ _ _ _ _ _ _ _ _ returnedHoist value copy
  have named : returned.lookupLocal? "quote"=some (.memoryRef id) := by
    have retained := locals "quote" 0 (by decide)
    change returned.lookupLocal? "quote"=caller.lookupLocal? "quote" at retained
    rw [retained]
    simpa [caller,lookup_declare_other,lookup_push_scope] using initial.1
  have callerCell : caller.loadMemory? id=some (quoteTuple collateral rep halt fee) := initial.2.1
  have callerFresh : id<caller.nextMemory := initial.2.2
  have cell : QuoteCell returned id collateral rep halt fee :=
    ⟨named,(frame.cells id callerFresh).trans callerCell,lt_of_lt_of_le callerFresh frame.frontier⟩
  have copiedCell := quote_word_assignment_frame _ _ _ _ _ _ _ _ _ _ returnedHoist (by decide) written cell
  have transports : ∀ other depth, other≠"_sol_hoist_0" → other≠"_ret_minimumToken1ReportAttoEthForPrice_0" →
      LocalEnv.lookup? (after.locals.drop depth) other=LocalEnv.lookup? (runtime.locals.drop depth) other := by
    intro other depth different temporary
    rw [exit]
    simp only [Runtime.popScope,List.drop_drop,Nat.add_comm 1 depth]
    rw [Inv48.MinimumJoined.assign_drop_other _ _ _ _ _ _ _ different returnedHoist written]
    rw [locals other (depth+1) temporary]
    simp only [caller,Runtime.declareLocal,Runtime.pushScope,LocalEnv.declare,List.drop_succ_cons]
  refine ⟨?_,?_,transports⟩
  · rw [exit]
    apply assign_word_pop_lookup _ _ _ _ _ returnedHoist _ written
    rw [tops "_sol_hoist_0" (by decide)]
    dsimp only [caller]
    repeat rw [top_declare_other _ _ _ _ (by decide)]
    rfl
  · refine ⟨?_,by simpa only [exit,Runtime.popScope,Runtime.loadMemory?] using copiedCell.2⟩
    have retained := transports "quote" 0 (by decide) (by decide)
    exact retained.trans initial.1

/-- Allocation and the minimum hoist are cuts of one quote invocation. The
outer alias, supplied amount and bounty are transported to that same call cut. -/
theorem quote_allocated_minimum (fn liquidationFn minimumFn : InternalFunction)
    (caller entered final : Runtime) (saved : LocalEnv) (p supplied bounty n t c minRest rest suffix trace)
    (hp : p<R) (hs : supplied<R) (hb : bounty<R)
    (params : fn.params=requestParams.take 3) (returns : fn.returns=[⟨"quote",quoteType,false⟩])
    (shape : fn.body=.block (quoteParameterNames.map parameterCleanup ++
      [.memoryLocalize quoteType "quote",.block (.block
        (.varDecl .uint256 "_sol_hoist_0" none :: minimumQuoteHoist :: minRest) :: rest)] ++ suffix))
    (entry : internalCallEnter? fn [.word p,.word supplied,.word bounty] caller=some (entered,saved))
    (product : Inv32Internal.ProductLinked t) (floor : Inv32FloorCall.FloorLinked t)
    (found : t.lookup? Inv48.CurrentLiquidation.key=some liquidationFn)
    (checked : Inv48.CurrentLiquidation.bodyCheck liquidationFn=true)
    (minimumFound : t.lookup? "__internal_minimumToken1ReportAttoEthForPrice(uint256)#[SolidCore.Solidity.Ty.uint 256]"=some minimumFn)
    (minimumParams : minimumFn.params=[⟨"proposedRepPerEthPrice",.uint256,false⟩])
    (minimumReturns : minimumFn.returns=[⟨"_ret0",.uint256,false⟩])
    (minimumBody : minimumFn.body=observedMinimumBody)
    (links : MathLinked t) (rejectionLinks : Inv32Rejection.Links t)
    (maxLinked : Inv32Library.LinkAt t minimumMaxKey [.word "a",.word "b"] [.word "_ret0"] Inv48.MinimumMax.body)
    (run : ExecutesOK (Stmt.eval (n+100) t c entered fn.body) trace (.normal final)) :
    ∃ (allocated before after r middle : Runtime) (checkpoint first second : Interaction.Transcript),
      QuoteCell allocated entered.nextMemory 0 0 0 0 ∧
      ExecutesOK (Stmt.eval (n+97) t c before minimumQuoteHoist) checkpoint (.normal after) ∧
      0<p ∧ ∀ (rows : ScriptedResponder)
        (env : Inv48.MinimumDerived.Environment t {c with checked:=true} r middle rows first second),
        after.lookupLocal? "_sol_hoist_0"=some (.word (max (Inv48.MinimumDerived.collateralValue env)
          (Inv03.ceilQuot (Inv48.MinimumDerived.repValue env*10^18) p))) ∧
        QuoteCell after entered.nextMemory 0 0 0 0 ∧
        after.popScope.popScope.lookupLocal? "quote"=some (.memoryRef entered.nextMemory) ∧
        after.lookupLocal? "requestedInitialAttoWeth"=some (.word supplied) ∧
        after.lookupLocal? "bountyAttoEth"=some (.word bounty) := by
  obtain ⟨allocated,inner,exit,cell,outer,P,S,B,ordered⟩ :=
    quote_body_allocation_inputs fn caller entered final saved p supplied bounty (n+98) t c _ trace
      hp hs hb params returns (by simpa only [List.append_assoc,List.cons_append,List.nil_append] using shape) entry run
  obtain ⟨outerDone,_,_,_,outerBlock,_⟩ := ordered_head _ _ _ _ _ _ _ _ ordered
  obtain ⟨outerInner,_,outerRows⟩ := block_ordered _ _ _ _ _ _ _ outerBlock
  obtain ⟨minDone,_,_,_,minBlock,_⟩ := ordered_head _ _ _ _ _ _ _ _ outerRows
  obtain ⟨minInner,_,minRows⟩ := block_ordered _ _ _ _ _ _ _ minBlock
  obtain ⟨declared,_,_,_,declaration,tail⟩ := ordered_head _ _ _ _ _ _ _ _ minRows
  rw [Stmt.eval] at declaration
  dsimp only at declaration
  rw [Ty.defaultValue] at declaration
  cases declaration
  obtain ⟨after,checkpoint,_,_,hoist,_⟩ := ordered_head _ _ _ _ _ _ _ _ tail
  let before := allocated.pushScope.pushScope.declareLocal "_sol_hoist_0" (.word 0)
  have beforeCell : QuoteCell before entered.nextMemory 0 0 0 0 := by
    exact ⟨by simpa [before,lookup_declare_other,lookup_push_scope] using cell.1,cell.2⟩
  obtain ⟨r,middle,first,second,positive,derived⟩ := quote_minimum_hoist_complete t product floor liquidationFn minimumFn n c before after p
    found checked minimumFound minimumParams minimumReturns minimumBody hp
    (by simpa [before,lookup_declare_other,lookup_push_scope] using P)
    (lookup_declare_self _ _ _) checkpoint links rejectionLinks maxLinked entered.nextMemory 0 0 0 0 beforeCell hoist
  refine ⟨allocated,before,after,r,middle,checkpoint,first,second,cell,hoist,positive,?_⟩
  intro rows env
  obtain ⟨value,afterCell,locals⟩ := derived rows env
  refine ⟨value,afterCell,?_,?_,?_⟩
  · have retained := locals "quote" 2 (by decide) (by decide)
    simpa only [before,Runtime.declareLocal,Runtime.pushScope,LocalEnv.declare,Runtime.popScope,
      List.drop_succ_cons,List.drop_drop,Runtime.lookupLocal?] using retained.trans cell.1
  · have retained := locals "requestedInitialAttoWeth" 0 (by decide) (by decide)
    change after.lookupLocal? "requestedInitialAttoWeth"=before.lookupLocal? "requestedInitialAttoWeth" at retained
    exact retained.trans (by simpa [before,lookup_declare_other,lookup_push_scope] using S)
  · have retained := locals "bountyAttoEth" 0 (by decide) (by decide)
    change after.lookupLocal? "bountyAttoEth"=before.lookupLocal? "bountyAttoEth" at retained
    exact retained.trans (by simpa [before,lookup_declare_other,lookup_push_scope] using B)

/-- The observed floor call and the following halt-field write share one
ordered trace. Its fit is supplied by successful arithmetic, not by the caller. -/
theorem quote_floor_halt_write (n table context runtime trace after id collateral rep halt fee)
    (links : Inv32Rejection.Links table)
    (hoist : runtime.lookupLocal? "_sol_hoist_0"=some (.word 0))
    (initial : QuoteCell runtime id collateral rep halt fee)
    (run : Ordered (n+20) table context runtime [repFloorHoist,
      .assign (.index (.var "quote") (.word 2))
        (.castOp .uintCleanup 256 (.castOp .uintCast 256 (.var "_sol_hoist_0")))] trace after) :
    ∃ a b, a<R ∧ b<R ∧ a*b/10000<R ∧
      QuoteCell after id collateral rep (a*b/10000) fee ∧
      ∀ other depth, other≠"_sol_hoist_0" → other≠"_ret___library_Math_mulDiv_0" →
        LocalEnv.lookup? (after.locals.drop depth) other=
          LocalEnv.lookup? (runtime.locals.drop depth) other := by
  obtain ⟨computed,_,_,_,call,tail⟩ := ordered_head _ _ _ _ _ _ _ _ run
  obtain ⟨a,b,ha,hb,fit,value,cell,locals⟩ := quote_floor_hoist_complete n table context runtime _ computed
    id collateral rep halt fee links hoist call initial
  obtain ⟨written,_,_,_,write,done⟩ := ordered_head _ _ _ _ _ _ _ _ tail
  cases done
  obtain ⟨binding,stored,same,frontier⟩ := quote_field_assignment (n+19) table context computed
    .uintCleanup 256 (.castOp .uintCast 256 (.var "_sol_hoist_0")) (a*b/10000) _ after
    id collateral rep halt fee 2 collateral rep (a*b/10000) fee cell.1 cell.2.1
    (Or.inr (Or.inr (Or.inl rfl))) (by rfl) (hoist_rhs _ _ _ fit value) write
  refine ⟨a,b,ha,hb,fit,⟨binding,stored,?_⟩,?_⟩
  · rw [frontier]; exact cell.2.2
  · intro other depth dh dt
    rw [same]
    exact locals other depth dh dt

theorem quote_aggregate_hoist_complete (n table context runtime trace after id collateral rep halt fee)
    (cut : Inv48.MainExecution.AggregateHoistCut n table context runtime trace after)
    (env : Inv48.MainExecution.AggregateEnvironment table context
      (runtime.pushScope.declareLocal "_ret_aggregateExposureAttoEth_0" (.word 0)) cut.callTrace)
    (hoist : runtime.lookupLocal? "_sol_hoist_0"=some (.word 0))
    (initial : QuoteCell runtime id collateral rep halt fee) :
    env.value<R ∧ after.lookupLocal? "_sol_hoist_0"=some (.word env.value) ∧
      QuoteCell after id collateral rep halt fee ∧
      ∀ other depth, other≠"_sol_hoist_0" → other≠"_ret_aggregateExposureAttoEth_0" →
        LocalEnv.lookup? (after.locals.drop depth) other=
          LocalEnv.lookup? (runtime.locals.drop depth) other := by
  have assigned := aggregate_observed_assignment _ _ _ _ _ _ _ env cut.call
  let caller := runtime.pushScope.declareLocal "_ret_aggregateExposureAttoEth_0" (.word 0)
  let base := aggregateReturnBase context caller env
  have destination : base.lookupLocal? "_ret_aggregateExposureAttoEth_0"=some (.word 0) :=
    by change caller.lookupLocal? "_ret_aggregateExposureAttoEth_0"=_; exact lookup_declare_self _ _ _
  have callerCell : QuoteCell caller id collateral rep halt fee := by
    obtain ⟨binding,cell,frontier⟩ := initial
    exact ⟨by simpa [caller,lookup_declare_other,lookup_push_scope] using binding,cell,frontier⟩
  have baseCell := quote_aggregate_base_frame _ _ _ _ env id collateral rep halt fee callerCell
  simp only [Runtime.assignNamedValuesRef?,Runtime.assignLocalRefAware?] at assigned
  change (match base.assignLocal? "_ret_aggregateExposureAttoEth_0" (.word env.value) with
    | some updated => some updated | none => none)=some cut.returned at assigned
  cases write : base.assignLocal? "_ret_aggregateExposureAttoEth_0" (.word env.value) with
  | none => rw [write] at assigned; cases assigned
  | some changed =>
    have same : changed=cut.returned := by simpa [write] using assigned
    subst changed
    have framed := quote_scalar_hoist_exit (n+18) table context base "_ret_aggregateExposureAttoEth_0" 0
      env.value cut.returned cut.copyTrace cut.copied id collateral rep halt fee (by decide) (by decide) destination
      (by change caller.lookupLocal? "_sol_hoist_0"=_; simpa [caller,lookup_declare_other,lookup_push_scope] using hoist)
      (by change topLookup caller "quote"=none; dsimp only [caller]; rw [top_declare_other _ _ _ _ (by decide)]; rfl)
      write cut.copy baseCell
    have value := quote_scalar_hoist_value (n+18) table context base "_ret_aggregateExposureAttoEth_0" 0
      env.value cut.returned cut.copyTrace cut.copied (by decide) destination
      (by change caller.lookupLocal? "_sol_hoist_0"=_; simpa [caller,lookup_declare_other,lookup_push_scope] using hoist)
      (by change topLookup caller "_sol_hoist_0"=none; dsimp only [caller]; rw [top_declare_other _ _ _ _ (by decide)]; rfl)
      write cut.copy
    have locals := quote_scalar_hoist_locals (n+18) table context base "_ret_aggregateExposureAttoEth_0" 0
      env.value cut.returned cut.copyTrace cut.copied (by decide) destination
      (by change caller.lookupLocal? "_sol_hoist_0"=_; simpa [caller,lookup_declare_other,lookup_push_scope] using hoist)
      write cut.copy
    refine ⟨env.fit,?_,?_,?_⟩
    · simpa only [cut.exit] using value
    · simpa only [cut.exit] using framed
    · intro other depth dh dt
      have retained := locals other (depth+1) dh dt
      change LocalEnv.lookup? (cut.copied.locals.drop (depth+1)) other=
        LocalEnv.lookup? (caller.locals.drop (depth+1)) other at retained
      simpa only [cut.exit,caller,Runtime.declareLocal,Runtime.pushScope,LocalEnv.declare,
        List.drop_succ_cons,Runtime.popScope,List.drop_drop,Nat.add_comm] using retained

/-- The floor write, aggregate reply and canonical ceil exposure belong to one
ordered suffix. Its result is the actual full pre-halt cell, outer alias and
bounty binding, ready for the terminal halt/fee theorem. -/
theorem quote_pre_halt (n table context runtime trace after id collateral rep oldHalt fee bounty)
    (floorLinks : Inv32Rejection.Links table)
    (ceilLinked : Inv32Library.LinkAt table Inv48.CurrentCeilDiv.ceilKey
      [.word "a",.word "b"] [.word "_ret0"] Inv48.CurrentCeilDiv.ceilShape.value)
    (uintLinked : Inv32Library.LinkAt table Inv32Bodies.ToUint.key
      [.flag "b"] [.word "u"] Inv32Bodies.ToUint.body)
    (initial : QuoteCell runtime id collateral rep oldHalt fee)
    (original : runtime.popScope.popScope.lookupLocal? "quote"=some (.memoryRef id))
    (read : runtime.lookupLocal? "bountyAttoEth"=some (.word bounty))
    (run : Ordered (n+20) table context runtime
      (repCheckPrefix ++ repCheckTail.take 1) trace after) :
    ∃ (caller returned : Runtime) (callTrace : Interaction.Transcript),
      ExecutesOK (Stmt.eval (n+18) table context caller
        (.internalCall ["_ret_aggregateExposureAttoEth_0"] Inv48.CurrentAggregateBody.key [])) callTrace (.normal returned) ∧
      ∀ (env : AggregateEnvironment table context caller callTrace),
        ∃ x y, x<R ∧ y<R ∧ x*y/10000<R ∧ Inv03.ceilQuot env.value 100<R ∧
          QuoteCell after id collateral rep (x*y/10000) fee ∧
          after.popScope.popScope.lookupLocal? "quote"=some (.memoryRef id) ∧
          after.lookupLocal? "bountyAttoEth"=some (.word bounty) ∧
          after.lookupLocal? "exposureEscalationHaltAttoEth"=some (.word (Inv03.ceilQuot env.value 100)) := by
  let finalRuntime := after
  have declareTransport : ∀ (r : Runtime) name value other depth, other≠name →
      LocalEnv.lookup? ((r.declareLocal name value).locals.drop depth) other=LocalEnv.lookup? (r.locals.drop depth) other := by
    intro r name value other depth different
    cases depth with
    | zero => exact lookup_declare_other _ _ _ _ different
    | succ depth => cases frames : r.locals <;> simp [Runtime.declareLocal,LocalEnv.declare,frames]
  obtain ⟨r0,_,_,_,decl0,tail0⟩ := ordered_head _ _ _ _ _ _ _ _ run
  obtain ⟨r1,t1,_,_,floor,tail1⟩ := ordered_head _ _ _ _ _ _ _ _ tail0
  obtain ⟨r2,t2,_,_,write,tail2⟩ := ordered_head _ _ _ _ _ _ _ _ tail1
  obtain ⟨r3,_,_,_,decl3,tail3⟩ := ordered_head _ _ _ _ _ _ _ _ tail2
  obtain ⟨r4,aggregateTrace,_,_,aggregate,tail4⟩ := ordered_head _ _ _ _ _ _ _ _ tail3
  obtain ⟨r5,_,_,_,view,tail5⟩ := ordered_head _ _ _ _ _ _ _ _ tail4
  obtain ⟨r6,_,_,_,decl6,tail6⟩ := ordered_head _ _ _ _ _ _ _ _ tail5
  obtain ⟨r7,_,_,_,ceil,tail7⟩ := ordered_head _ _ _ _ _ _ _ _ tail6
  obtain ⟨r8,_,_,_,exposure,done⟩ := ordered_head _ _ _ _ _ _ _ _ tail7
  cases done
  rw [Stmt.eval] at decl0 decl3 decl6
  dsimp only at decl0 decl3 decl6
  rw [Ty.defaultValue] at decl0 decl3 decl6
  cases decl0
  cases decl3
  cases decl6
  obtain ⟨cut⟩ := aggregate_hoist_cut n table context _ aggregateTrace r4 aggregate
  refine ⟨_,cut.returned,cut.callTrace,cut.call,?_⟩
  intro env
  have firstCell : QuoteCell (runtime.declareLocal "_sol_hoist_0" (.word 0)) id collateral rep oldHalt fee :=
    ⟨(lookup_declare_other _ _ _ _ (by decide)).trans initial.1,initial.2⟩
  obtain ⟨x,y,hx,hy,floorFit,floorCell,floorLocals⟩ := quote_floor_halt_write n table context _ (t1++t2) r2
    id collateral rep oldHalt fee floorLinks (lookup_declare_self _ _ _) firstCell (by simpa only [List.append_nil] using Ordered.cons floor (Ordered.cons write (.nil _)))
  have aggregateCell : QuoteCell (r2.declareLocal "_sol_hoist_0" (.word 0)) id collateral rep (x*y/10000) fee :=
    ⟨(lookup_declare_other _ _ _ _ (by decide)).trans floorCell.1,floorCell.2⟩
  obtain ⟨aggregateFit,aggregateValue,aggregateResult,aggregateLocals⟩ := quote_aggregate_hoist_complete n table context _ aggregateTrace r4
    id collateral rep (x*y/10000) fee cut env (lookup_declare_self _ _ _) aggregateCell
  rw [quote_clean_declaration (n+19) table context r4 "#view43031" "_sol_hoist_0" env.value aggregateFit aggregateValue] at view
  cases view
  have viewCell : QuoteCell ((r4.declareLocal "#view43031" (.word env.value)).declareLocal "_sol_hoist_0" (.word 0))
      id collateral rep (x*y/10000) fee :=
    ⟨(lookup_declare_other _ _ _ _ (by decide)).trans
      ((lookup_declare_other _ _ _ _ (by decide)).trans aggregateResult.1),aggregateResult.2⟩
  obtain ⟨ceilFit,ceilValue,ceilCell,ceilLocals⟩ := quote_ceil_hoist_canonical n table context _ _ r7
    id collateral rep (x*y/10000) fee env.value ceilLinked uintLinked aggregateFit
    (by simp [lookup_declare_other,lookup_declare_self]) (lookup_declare_self _ _ _) ceil viewCell
  have declaration := Inv32Hoist.declEval (n+19) table context r7 "exposureEscalationHaltAttoEth" .uint256
    (.castOp .uintCleanup 256 (.castOp .uintCast 256 (.var "_sol_hoist_0")))
    (Inv03.ceilQuot env.value 100) (hoist_rhs _ _ _ ceilFit ceilValue) rfl
  rw [declaration] at exposure
  cases exposure
  have transports : ∀ other depth, other≠"_sol_hoist_0" → other≠"#view43031" → other≠"exposureEscalationHaltAttoEth" →
      other≠"_ret___library_Math_mulDiv_0" → other≠"_ret_aggregateExposureAttoEth_0" → other≠"_ret___library_Math_ceilDiv_0" →
      LocalEnv.lookup? (finalRuntime.locals.drop depth) other=LocalEnv.lookup? (runtime.locals.drop depth) other := by
    intro other depth dh dv de df da dc
    rw [declareTransport _ _ _ other depth de,ceilLocals other depth dh dc,
      declareTransport _ _ _ other depth dh,declareTransport _ _ _ other depth dv,
      aggregateLocals other depth dh da,declareTransport _ _ _ other depth dh,
      floorLocals other depth dh df,declareTransport _ _ _ other depth dh]
  refine ⟨x,y,hx,hy,floorFit,ceilFit,?_,?_,?_,lookup_declare_self _ _ _⟩
  · exact ⟨(lookup_declare_other _ _ _ _ (by decide)).trans ceilCell.1,ceilCell.2⟩
  · have retained := transports "quote" 2 (by decide) (by decide) (by decide) (by decide) (by decide) (by decide)
    have old : LocalEnv.lookup? (runtime.locals.drop 2) "quote"=some (.memoryRef id) := by
      simpa only [Runtime.popScope,Runtime.lookupLocal?,List.drop_drop] using original
    simpa only [Runtime.popScope,Runtime.lookupLocal?,List.drop_drop] using retained.trans old
  · exact (transports "bountyAttoEth" 0 (by decide) (by decide) (by decide) (by decide) (by decide) (by decide)).trans read

/-- Instantiate the halt terminal on the pre-halt suffix's actual aggregate
cut. The remaining production max-base-fee body obligations stay explicit. -/
theorem quote_pre_halt_terminal (n table context runtime prefixTrace before checked first later inner id collateral rep oldHalt oldFee bounty fee)
    (floorLinks : Inv32Rejection.Links table)
    (ceilLinked : Inv32Library.LinkAt table Inv48.CurrentCeilDiv.ceilKey
      [.word "a",.word "b"] [.word "_ret0"] Inv48.CurrentCeilDiv.ceilShape.value)
    (uintLinked : Inv32Library.LinkAt table Inv32Bodies.ToUint.key
      [.flag "b"] [.word "u"] Inv32Bodies.ToUint.body)
    (initial : QuoteCell runtime id collateral rep oldHalt oldFee)
    (original : runtime.popScope.popScope.lookupLocal? "quote"=some (.memoryRef id))
    (read : runtime.lookupLocal? "bountyAttoEth"=some (.word bounty))
    (ha : collateral<R) (hr : rep<R) (hb : bounty<R)
    (prior : Ordered (n+20) table context runtime (repCheckPrefix ++ repCheckTail.take 1) prefixTrace before)
    (halts : ExecutesOK (Stmt.eval (n+20) table context before haltMax) first (.normal checked))
    (fn : InternalFunction) (callee : Runtime) (rows : ScriptedResponder)
    (found : table.lookup? feeKey=some fn) (params : fn.params=[])
    (returns : fn.returns=[⟨"_ret0",.uint256,false⟩]) (fit : fee<R)
    (body : (Stmt.eval (n+17) table {context with checked:=true}
      (Inv48.CurrentCollateralMinimum.entered
        ((checked.declareLocal "_sol_hoist_0" (.word 0)).pushScope.declareLocal feeTarget (.word 0)))
      fn.body).runWith rows=.ok (.returned callee [.word fee]))
    (production : Inv48.QuoteFrontier.Preserves checked callee)
    (compatible : ScriptedCompatible rows later)
    (tail : Ordered (n+20) table context checked (fundingGuards ++ feeTail) later inner) :
    ∃ (caller returned : Runtime) (callTrace : Interaction.Transcript),
      ExecutesOK (Stmt.eval (n+18) table context caller
        (.internalCall ["_ret_aggregateExposureAttoEth_0"] Inv48.CurrentAggregateBody.key [])) callTrace (.normal returned) ∧
      ∀ (env : AggregateEnvironment table context caller callTrace),
        ∃ x y,
          inner.popScope.popScope.lookupLocal? "quote"=some (.memoryRef id) ∧
          inner.popScope.popScope.loadMemory? id=some
            (quoteTuple collateral rep (max (x*y/10000) (Inv03.ceilQuot env.value 100)) fee) ∧
          collateral<2^128 ∧ rep<2^128 ∧ max (x*y/10000) (Inv03.ceilQuot env.value 100)<2^128 ∧ bounty<2^96 := by
  obtain ⟨caller,returned,callTrace,call,derived⟩ := quote_pre_halt n table context runtime prefixTrace before
    id collateral rep oldHalt oldFee bounty floorLinks ceilLinked uintLinked initial original read prior
  refine ⟨caller,returned,callTrace,call,?_⟩
  intro env
  obtain ⟨x,y,_,_,haltFit,exposureFit,cell,outer,bountyRead,exposed⟩ := derived env
  have terminal := quote_halt_terminal (n+17) table context before checked first later inner id collateral rep
    (x*y/10000) oldFee (Inv03.ceilQuot env.value 100) bounty fee fn callee rows found params returns fit
    cell.1 outer cell.2.1 cell.2.2 ha hr haltFit exposureFit hb bountyRead exposed halts body production compatible tail
  exact ⟨x,y,terminal.2⟩

namespace PriorityFee
open SolidCore.Solidity Inv32Shapes
open Inv08 CurrentClone CurrentGetters
open CurrentAggregateBody (Links hoist hoistRun poolValue seqRun blockRun seqAppend runWithBind)
set_option maxRecDepth 65536
set_option maxHeartbeats 6000000
abbrev poolView := "#view42376"
def key := "__internal_initialReportPriorityFeeAttoEthPerGas()#[]"
def wire : List Source.Byte := wordToBytesBE selectorBytes 1042745269
def data : Source.Expr := .encode .withSelector (some (.word 1042745269)) [] [] []
def getterPrefix : List Source.Stmt := [
  .varDecl .address tmp none,hoist .address CurrentAggregateBody.poolRet poolKey,
  .varDecl .address poolView (some (.var tmp))]
def body : Source.Stmt := .block [.skip,.block [.block (getterPrefix ++ [
  .varDecl .uint256 tmp none,CurrentAggregate.readWord (.var poolView) data,
  .returnValues [.castOp .uintCleanup 256 (.var tmp)]])]]
def poolState (c : Context) (r : Runtime) :=
  ((post c r).declareLocal tmp (.word (poolValue c r))).declareLocal poolView (.word (poolValue c r))
def start (r : Runtime) := (entry r).pushScope.pushScope.pushScope

theorem prefixRun (t : FunctionTable) (linked : Links t) (n : Nat) (c : Context) (r : Runtime)
    (size : (bytes c r).length=141) :
    Stmt.evalList (n+57) t c r getterPrefix=pure (.normal (poolState c r)) := by
  obtain ⟨pf,pfound,pps,prs,pbody⟩ := linked.pool
  have PD : Stmt.eval (n+57) t c r (.varDecl .address tmp none)=
      pure (.normal (r.declareLocal tmp (.word 0))) := by
    rw [Stmt.eval];dsimp only;rw [Source.Ty.defaultValue]
  have PC := hoistRun .address CurrentAggregateBody.poolRet poolKey n t c r (poolValue c r) (by decide)
    (by rw [Source.Ty.defaultValue])
    (poolCall t linked.word linked.bound pf pfound pps prs pbody n c _ [CurrentAggregateBody.poolRet] size)
  have PV := Inv32Hoist.declEval (n+56) t c ((post c r).declareLocal tmp (.word (poolValue c r)))
    poolView .address (.var tmp) (poolValue c r)
    (localReads _ _ _ _ (Inv48.MainExecution.lookup_declare_self _ _ _) _ (Nat.le_succ _)) rfl
  exact (Inv32FloorStart.seqStep _ _ _ _ _ _ _ PD).trans
    ((Inv32FloorStart.seqStep _ _ _ _ _ _ _ PC).trans
    ((Inv32FloorStart.seqStep _ _ _ _ _ _ [] PV).trans (by rw [Stmt.evalList];rfl)))

theorem calldata (c : Context) (r : Runtime) :
    data.evalWithRuntimeByContext c r=.ok (.bytes wire,r) := by
  rfl

/-- The target is computed by the actual clone getter. The external response
belongs to this runtime's snapshot, independently of any later oracle world. -/
theorem bodyRun (t : FunctionTable) (linked : Links t) (n : Nat) (c : Context) (r : Runtime)
    (size : (bytes c r).length=141) (value : Nat) (rows : ScriptedResponder)
    (out : CallResponse) (fit : value<R)
    (away : wordEq (poolValue c (start r)) c.self=false)
    (ok : out.success=true)
    (ans : rows.answerCall? (snapshotWorld c r.state)
      (buildCallRequest c .staticcall (poolValue c (start r)) wire 0 none)=some out)
    (decoded : abiDecodeValuesExcept? [.uint256]
      ((byteArrayToBytes out.returnData).map normByte)=.ok [.word value]) :
    (Stmt.eval (n+60) t c (entry r) body).runWith rows=
      .ok (.returned (entry (CurrentAggregate.wordReply c (post c r)
        (poolValue c (start r)) wire out)) [.word value]) := by
  let base := poolState c (start r)
  let after := (CurrentAggregate.wordReply c base (poolValue c (start r)) wire out).declareLocal tmp (.word value)
  have pre := prefixRun t linked n c (start r) size
  have D := Inv32FloorStart.zero (n+56) t c base tmp
  have target : (Source.Expr.var poolView).evalWithRuntimeByContext c (base.declareLocal tmp (.word 0))=
      .ok (.word (poolValue c (start r)),base.declareLocal tmp (.word 0)) := by
    have read : (base.declareLocal tmp (.word 0)).lookupLocal? poolView=some (.word (poolValue c (start r))) := by
      simp [base,poolState,poolView,tmp,Inv48.MainExecution.lookup_declare_other,
        Inv48.MainExecution.lookup_declare_self]
    have E := localReads c (base.declareLocal tmp (.word 0)) poolView (poolValue c (start r)) read 2 (by decide)
    change Source.Expr.evalFuel 2 c (base.declareLocal tmp (.word 0)) (.var poolView)=_ at E
    unfold Source.Expr.evalWithRuntimeByContext Source.Expr.eval
    change SolI.foldExpr 2 c (Source.Expr.evalFuel 2 c (base.declareLocal tmp (.word 0)) (.var poolView))=_
    rw [E]
    rfl
  have O := CurrentAggregate.declared_oracle (n+55) t c base (poolValue c (start r)) value rows out
    (.var poolView) data wire (calldata _ _) (CurrentOracleInputs.word_clean _ _) target fit
    (lt_trans (Nat.mod_lt _ (by decide)) (by decide : 2^160<R)) away ok ans decoded
  have R := Inv32CompareValues.retOne (n+56) t c after (.castOp .uintCleanup 256 (.var tmp)) value
    (ReleaseQuote.readClean (localReads _ _ _ _ (Inv48.MainExecution.lookup_declare_self _ _ _))
      fit _ (Nat.le_succ _))
  have tail : (Stmt.evalList (n+57) t c base [
      .varDecl .uint256 tmp none,CurrentAggregate.readWord (.var poolView) data,
      .returnValues [.castOp .uintCleanup 256 (.var tmp)]]).runWith rows=.ok (.returned after [.word value]) := by
    apply seqRun _ _ _ _ _ _ _ _ _ (by rw [D];rfl)
    apply seqRun _ _ _ _ _ _ _ _ _ O
    change (Stmt.evalList (n+57) t c after [.returnValues [.castOp .uintCleanup 256 (.var tmp)]]).runWith rows=_
    rw [Stmt.evalList,R];rfl
  have inside := seqAppend (n+57) t c (start r) base getterPrefix [.varDecl .uint256 tmp none,CurrentAggregate.readWord (.var poolView) data,
    .returnValues [.castOp .uintCleanup 256 (.var tmp)]] pre
  have inner := blockRun (n+57) t c (entry r).pushScope.pushScope rows _ _ (inside ▸ tail)
  let ss := getterPrefix ++ [.varDecl .uint256 tmp none,CurrentAggregate.readWord (.var poolView) data,
    .returnValues [.castOp .uintCleanup 256 (.var tmp)]]
  have middle : (Stmt.eval (n+59) t c (entry r).pushScope (.block [.block ss])).runWith rows=
      .ok (.returned after.popScope.popScope [.word value]) := by
    apply blockRun (n+58) t c (entry r).pushScope rows _ (.returned after.popScope [.word value])
    rw [Stmt.evalList,runWithBind,inner];rfl
  have outer : (Stmt.eval (n+60) t c (entry r) body).runWith rows=
      .ok (.returned after.popScope.popScope.popScope [.word value]) := by
    apply blockRun (n+59) t c (entry r) rows _ (.returned after.popScope.popScope [.word value])
    apply seqRun _ _ _ _ _ _ _ _ _ (by rw [Stmt.eval];rfl)
    rw [Stmt.evalList,runWithBind,middle];rfl
  exact outer

def oraclePattern : Pattern Source.Stmt := ⟨
  CurrentAggregate.readWord (.var poolView) data,
  fun
  | .tryExternalCall .staticcall (.var "#view42376")
      (.encode .withSelector (some (.word 1042745269)) [] [] [])
      (.word 0) none false false [⟨"__ext0",.uint256,false⟩] [.uint 256]
      (.assign (.var "_sol_hoist_0") (.castOp .uintCleanup 256 (.var "__ext0"))) [] => true
  | _ => false,
  by intro v h;split at h <;> first | rfl | contradiction⟩

open Inv03.Bodies CurrentCloneSites in
def bodyPattern := block [Stmt_skip,block [block [
  Stmt_varDecl Inv08.MainClone.addressTy (lit CurrentGetters.tmp) Option_none,
  hoistPattern Inv08.MainClone.addressTy CurrentAggregateBody.poolRet poolKey,
  Stmt_varDecl Inv08.MainClone.addressTy (lit poolView) (Option_some (varP CurrentGetters.tmp)),
  decl CurrentGetters.tmp Option_none,oraclePattern,ret (wvar CurrentGetters.tmp)]]]

def bodyCheck (fn : InternalFunction) : Bool :=
  match fn.params,fn.returns with
  | [],[⟨"_ret0",.uint256,false⟩] => bodyPattern.test fn.body
  | _,_ => false

theorem body_sound (fn : InternalFunction) (valid : bodyCheck fn=true) :
    fn.params=[] ∧ fn.returns=[⟨"_ret0",.uint256,false⟩] ∧ fn.body=body := by
  unfold bodyCheck at valid
  split at valid
  · exact ⟨by assumption,by assumption,bodyPattern.sound _ valid⟩
  · contradiction

end PriorityFee

/-- The current priority getter is the clone-backed production getter. -/
theorem quote_priority_source (fn : InternalFunction) (valid : PriorityFee.bodyCheck fn=true) :
    fn.params=[] ∧ fn.returns=[⟨"_ret0",.uint256,false⟩] ∧ fn.body=PriorityFee.body :=
  PriorityFee.body_sound fn valid

/-- The actual priority getter allocates the clone code bytes, adopts the
external reply world and preserves every earlier allocated cell. -/
theorem quote_priority_body_frame (t : FunctionTable) (linked : Inv48.CurrentAggregateBody.Links t)
    (n : Nat) (c : Context) (r : Runtime)
    (size : (Inv48.CurrentClone.bytes c r).length=141) (value : Nat) (rows : ScriptedResponder)
    (out : CallResponse) (fit : value<R)
    (away : wordEq (Inv48.CurrentAggregateBody.poolValue c (PriorityFee.start r)) c.self=false)
    (ok : out.success=true)
    (ans : rows.answerCall? (snapshotWorld c r.state)
      (buildCallRequest c .staticcall (Inv48.CurrentAggregateBody.poolValue c (PriorityFee.start r)) PriorityFee.wire 0 none)=some out)
    (decoded : abiDecodeValuesExcept? [.uint256]
      ((byteArrayToBytes out.returnData).map normByte)=.ok [.word value]) :
    ∃ final,
      (Stmt.eval (n+60) t c (Inv48.CurrentGetters.entry r) PriorityFee.body).runWith rows=.ok (.returned final [.word value]) ∧
      Inv48.QuoteFrontier.Preserves r final ∧
      snapshotWorld c final.state=out.postWorld := by
  let final := Inv48.CurrentGetters.entry (Inv48.CurrentAggregate.wordReply c (Inv48.CurrentClone.post c r)
    (Inv48.CurrentAggregateBody.poolValue c (PriorityFee.start r)) PriorityFee.wire out)
  refine ⟨final,PriorityFee.bodyRun t linked n c r size value rows out fit away ok ans decoded,?_,?_⟩
  · refine ⟨?_,?_,fun id earlier => ?_⟩
    · change r.nextMemory≤r.nextMemory+1
      omega
    · change r.nextMemoryByte≤r.nextMemoryByte+(Value.bytes (Inv48.CurrentClone.bytes c r)).memoryAllocationBytes
      omega
    · change (Inv48.CurrentClone.post c r).loadMemory? id=r.loadMemory? id
      exact Inv48.CurrentClone.post_cell c r id earlier
  · rfl

/-- The state after the real escrow CREATE adopts the response world and
records the creation; it does not manufacture constructor or token postconditions. -/
def escrowCreated (c : Context) (r : Runtime) (args : List Byte) (response : CreateResponse) : Runtime :=
  ({r with state:=adoptWorld response.postWorld c r.state}).recordExternalInteraction
    (.contractCreation (decodeCreateResponse response "SharedPoolReportEscrow" args 0 none))

def escrowCreationReply (c : Context) (r : Runtime) (args : List Byte) (response : CreateResponse) :
    SolI (Value × Runtime) :=
  if (decodeCreateResponse response "SharedPoolReportEscrow" args 0 none).success then
    pure (.word (u256ToWord response.address),escrowCreated c r args response)
  else throw (SolidityFailure.revert (.fromRawBytes (byteArrayToBytes response.returnData)))

/-- The constructor argument evaluation is the actual preceding expression
execution. CREATE's query carries its real pre-world and resumes on that answer. -/
theorem escrow_creation_tree (n : Nat) (c : Context) (r : Runtime) (arguments : Expr) (args : List Byte)
    (encoded : Expr.evalFuel (n+1) c r arguments=pure (.bytes args,r))
    (clean : args.map normByte=args) :
    Expr.evalFuel (n+2) c r
      (.contractCreate "SharedPoolReportEscrow" arguments (.word 0) none true)=
      .request (.external (snapshotWorld c r.state)
        (.create (buildCreateRequest c "SharedPoolReportEscrow" args 0 none)))
        (escrowCreationReply c r args) := by
  rw [Expr.evalFuel]
  have value : Expr.evalFuel (n+1) c r (.word 0)=pure (.word 0,r) := rfl
  have raw : isRawCreateName "SharedPoolReportEscrow"=false := by decide
  have zero : (liftM (Value.word 0).expectWord : SolI Word)=pure 0 := rfl
  simp only [raw,Bool.false_eq_true,ite_false,Inv48.CurrentClone.bindPure,value,zero,encoded,Value.asBytes?,clean]
  change (emitContractCreation c r.state "SharedPoolReportEscrow" args 0 none >>= _)=_
  unfold emitContractCreation
  change Interaction.request _ (fun response => _)=_
  congr 1
  funext response
  change (if (decodeCreateResponse response "SharedPoolReportEscrow" args 0 none).success || false ||
    (false && _) then _ else _)=_
  simp only [Bool.false_and,Bool.or_false]
  rfl

/-- The production constructor encoding reads the actual sponsor, immutable
oracle, collateral, REP and callback gas bindings; no evaluated-ABI premise is
substituted for those source reads. -/
theorem escrow_creation_arguments (n : Nat) (c : Context) (r : Runtime)
    (sponsor oracle collateral rep gas : Nat) (args : List Byte)
    (S : r.lookupLocal? "sponsor"=some (.word sponsor))
    (O : r.loadImmutableField c "openOracle"=.ok (.word oracle))
    (C : r.lookupLocal? "collateral"=some (.word collateral))
    (P : r.lookupLocal? "rep"=some (.word rep))
    (G : r.lookupLocal? "callbackGasLimit"=some (.word gas))
    (encoded : abiEncodeValues? [.address,.address,.address,.address,.uint256]
      [.word sponsor,.word oracle,.word collateral,.word rep,.word gas]=some args) :
    Expr.evalFuel (n+8) c r
      (.encode .plain none [] [.address,.address,.address,.address,.uint256]
        [.var "sponsor",.immutable "openOracle",.var "collateral",.var "rep",.var "callbackGasLimit"])=
      pure (.bytes args,r) := by
  have values : Expr.evalListFuel (n+7) c r
      [.var "sponsor",.immutable "openOracle",.var "collateral",.var "rep",.var "callbackGasLimit"]=
      pure ([.word sponsor,.word oracle,.word collateral,.word rep,.word gas],r) := by
    simp only [Expr.evalListFuel,Expr.evalFuel,Runtime.lookupStorageBase?,S,C,P,G,O,
      Runtime.derefMemoryValue,Inv48.CurrentClone.liftPure,Inv48.CurrentClone.bindPure]
  rw [Expr.evalFuel,values]
  simp only [Inv48.CurrentClone.bindPure]
  have materialized : r.materializeForValueUseList c
      [.word sponsor,.word oracle,.word collateral,.word rep,.word gas]=
      .ok [.word sponsor,.word oracle,.word collateral,.word rep,.word gas] := by
    simp [Runtime.materializeForValueUseList,Runtime.materializeForValueUse,Runtime.materializeForValueUseFuel,Bind.bind,Except.bind]
  simp only [materialized,Inv48.CurrentClone.liftPure,Inv48.CurrentClone.bindPure,encoded]

/-- The authenticated CREATE expression now uses the real five-word ABI
encoding, including its immutable oracle, before requesting a production world. -/
theorem escrow_creation_source_tree (n : Nat) (c : Context) (r : Runtime)
    (sponsor oracle collateral rep gas : Nat) (args : List Byte)
    (S : r.lookupLocal? "sponsor"=some (.word sponsor))
    (O : r.loadImmutableField c "openOracle"=.ok (.word oracle))
    (C : r.lookupLocal? "collateral"=some (.word collateral))
    (P : r.lookupLocal? "rep"=some (.word rep))
    (G : r.lookupLocal? "callbackGasLimit"=some (.word gas))
    (encoded : abiEncodeValues? [.address,.address,.address,.address,.uint256]
      [.word sponsor,.word oracle,.word collateral,.word rep,.word gas]=some args)
    (clean : args.map normByte=args) :
    Expr.evalFuel (n+9) c r
      (.contractCreate "SharedPoolReportEscrow"
        (.encode .plain none [] [.address,.address,.address,.address,.uint256]
          [.var "sponsor",.immutable "openOracle",.var "collateral",.var "rep",.var "callbackGasLimit"])
        (.word 0) none true)=
      .request (.external (snapshotWorld c r.state)
        (.create (buildCreateRequest c "SharedPoolReportEscrow" args 0 none)))
        (escrowCreationReply c r args) := by
  exact escrow_creation_tree (n+7) c r _ args
    (escrow_creation_arguments n c r sponsor oracle collateral rep gas args S O C P G encoded) clean

/-- A successful real CREATE answer supplies both its actual address and its
adopted world. Earlier allocated quote cells and saved caller locals survive. -/
theorem escrow_creation_success (c : Context) (r : Runtime) (args : List Byte) (response : CreateResponse)
    (nonzero : response.address.toNat≠0) :
    escrowCreationReply c r args response=
      pure (.word (u256ToWord response.address),escrowCreated c r args response) ∧
      snapshotWorld c (escrowCreated c r args response).state=response.postWorld ∧
      (escrowCreated c r args response).locals=r.locals ∧
      (escrowCreated c r args response).memory=r.memory ∧
      (escrowCreated c r args response).nextMemory=r.nextMemory := by
  have success : (decodeCreateResponse response "SharedPoolReportEscrow" args 0 none).success=true := by
    simpa [decodeCreateResponse,u256ToWord] using nonzero
  exact ⟨by simp only [escrowCreationReply,success,ite_true],rfl,rfl,rfl,rfl⟩

/-- The production constructor ABI succeeds for clean address words and emits
normalized bytes. This discharges both previously explicit encoding premises. -/
def escrowConstructorBytes (sponsor oracle collateral rep gas : Nat) : List Byte :=
  wordToBytesBE wordBytes sponsor ++ wordToBytesBE wordBytes oracle ++
  wordToBytesBE wordBytes collateral ++ wordToBytesBE wordBytes rep ++
  wordToBytesBE wordBytes gas

theorem escrow_constructor_encoding (sponsor oracle collateral rep gas : Nat)
    (S : sponsor<2^160) (O : oracle<2^160) (C : collateral<2^160) (P : rep<2^160)
    (_G : gas<R) :
    abiEncodeValues? [.address,.address,.address,.address,.uint256]
      [.word sponsor,.word oracle,.word collateral,.word rep,.word gas]=
      some (escrowConstructorBytes sponsor oracle collateral rep gas) ∧
    (escrowConstructorBytes sponsor oracle collateral rep gas).map normByte=
      escrowConstructorBytes sponsor oracle collateral rep gas := by
  have address_clean (v : Nat) (h : v<2^160) : abiAddressFits v=true := by
    change decide (v%(2^256)<2^160)=true
    rw [Nat.mod_eq_of_lt (lt_trans h (by decide))]
    simpa only [decide_eq_true_eq] using h
  constructor
  · simp only [abiEncodeValues?,Ty.listAbiHeadWords?,Ty.abiHeadWords?,Ty.isDynamicAbi,
      abiEncodeValuesAux?,abiEncodeStaticValue?,abiStaticBytes?,Ty.staticAbiHeadWords?,
      address_clean sponsor S,address_clean oracle O,address_clean collateral C,address_clean rep P,
      Bool.false_eq_true,ite_false,ite_true,escrowConstructorBytes,Bind.bind,Option.bind,
      List.append_nil,List.append_assoc]
  · simp only [escrowConstructorBytes,List.map_append,Inv48.CurrentOracleInputs.word_clean]

theorem escrow_creation_encoded_tree (n : Nat) (c : Context) (r : Runtime)
    (sponsor oracle collateral rep gas : Nat)
    (S : r.lookupLocal? "sponsor"=some (.word sponsor))
    (O : r.loadImmutableField c "openOracle"=.ok (.word oracle))
    (C : r.lookupLocal? "collateral"=some (.word collateral))
    (P : r.lookupLocal? "rep"=some (.word rep))
    (G : r.lookupLocal? "callbackGasLimit"=some (.word gas))
    (SF : sponsor<2^160) (OF : oracle<2^160) (CF : collateral<2^160) (PF : rep<2^160)
    (GF : gas<R) :
    Expr.evalFuel (n+9) c r
      (.contractCreate "SharedPoolReportEscrow"
        (.encode .plain none [] [.address,.address,.address,.address,.uint256]
          [.var "sponsor",.immutable "openOracle",.var "collateral",.var "rep",.var "callbackGasLimit"])
        (.word 0) none true)=
      .request (.external (snapshotWorld c r.state)
        (.create (buildCreateRequest c "SharedPoolReportEscrow"
          (escrowConstructorBytes sponsor oracle collateral rep gas) 0 none)))
        (escrowCreationReply c r (escrowConstructorBytes sponsor oracle collateral rep gas)) := by
  obtain ⟨encoded,clean⟩ := escrow_constructor_encoding sponsor oracle collateral rep gas SF OF CF PF GF
  exact escrow_creation_source_tree n c r sponsor oracle collateral rep gas _ S O C P G encoded clean

/-- The actual production CREATE expression is answered at its own pre-world.
The responder supplies an address and post-world; constructor correctness is a
separate obligation, rather than a consequence of a nonzero address. -/
theorem escrow_creation_responded (n : Nat) (c : Context) (r : Runtime)
    (sponsor oracle collateral rep gas : Nat) (rows : ScriptedResponder) (response : CreateResponse)
    (S : r.lookupLocal? "sponsor"=some (.word sponsor))
    (O : r.loadImmutableField c "openOracle"=.ok (.word oracle))
    (C : r.lookupLocal? "collateral"=some (.word collateral))
    (P : r.lookupLocal? "rep"=some (.word rep))
    (G : r.lookupLocal? "callbackGasLimit"=some (.word gas))
    (SF : sponsor<2^160) (OF : oracle<2^160) (CF : collateral<2^160) (PF : rep<2^160)
    (GF : gas<R)
    (answer : rows.answerCreate? (snapshotWorld c r.state)
      (buildCreateRequest c "SharedPoolReportEscrow"
        (escrowConstructorBytes sponsor oracle collateral rep gas) 0 none)=some response)
    (nonzero : response.address.toNat≠0) :
    let args := escrowConstructorBytes sponsor oracle collateral rep gas
    (Expr.evalFuel (n+9) c r
      (.contractCreate "SharedPoolReportEscrow"
        (.encode .plain none [] [.address,.address,.address,.address,.uint256]
          [.var "sponsor",.immutable "openOracle",.var "collateral",.var "rep",.var "callbackGasLimit"])
        (.word 0) none true)).runWith rows=
      .ok (.word (u256ToWord response.address),escrowCreated c r args response) ∧
    snapshotWorld c (escrowCreated c r args response).state=response.postWorld ∧
    (escrowCreated c r args response).locals=r.locals ∧
    (escrowCreated c r args response).memory=r.memory ∧
    (escrowCreated c r args response).nextMemory=r.nextMemory ∧
    (escrowCreated c r args response).nextMemoryByte=r.nextMemoryByte := by
  dsimp only
  obtain ⟨reply,world,locals,memory,frontier⟩ := escrow_creation_success c r
    (escrowConstructorBytes sponsor oracle collateral rep gas) response nonzero
  refine ⟨?_,world,locals,memory,frontier,rfl⟩
  rw [escrow_creation_encoded_tree n c r sponsor oracle collateral rep gas S O C P G SF OF CF PF GF]
  change SolI.runWith rows (Interaction.request
    (.external (snapshotWorld c r.state) (.create (buildCreateRequest c "SharedPoolReportEscrow"
      (escrowConstructorBytes sponsor oracle collateral rep gas) 0 none)))
    (fun (out : Answer (.external (snapshotWorld c r.state)
      (.create (buildCreateRequest c "SharedPoolReportEscrow"
        (escrowConstructorBytes sponsor oracle collateral rep gas) 0 none)))) =>
      escrowCreationReply c r (escrowConstructorBytes sponsor oracle collateral rep gas) out))=_
  simp only [SolI.runWith,answer,reply]
  rfl

/-- The production clone-backed priority getter now runs through the actual
captured internal call, scalar copy and scope exit used by its caller. -/
theorem quote_priority_hoist (t : FunctionTable) (linked : Inv48.CurrentAggregateBody.Links t)
    (fn : InternalFunction) (found : t.lookup? PriorityFee.key=some fn)
    (valid : PriorityFee.bodyCheck fn=true) (n : Nat) (c : Context) (r : Runtime)
    (ret target : String) (different : ret≠target)
    (size : (Inv48.CurrentClone.bytes {c with checked:=true} r).length=141)
    (value : Nat) (rows : ScriptedResponder) (out : CallResponse) (fit : value<R)
    (away : wordEq (Inv48.CurrentAggregateBody.poolValue {c with checked:=true}
      (PriorityFee.start {r with locals:=[]})) c.self=false)
    (ok : out.success=true)
    (ans : rows.answerCall? (snapshotWorld {c with checked:=true} r.state)
      (buildCallRequest {c with checked:=true} .staticcall
        (Inv48.CurrentAggregateBody.poolValue {c with checked:=true}
          (PriorityFee.start {r with locals:=[]})) PriorityFee.wire 0 none)=some out)
    (decoded : abiDecodeValuesExcept? [.uint256]
      ((byteArrayToBytes out.returnData).map normByte)=.ok [.word value]) :
    ∃ after,
      (Stmt.eval (n+63) t c (r.declareLocal target (.word 0))
        (Inv48.MinimumScalars.scalarHoist ret target PriorityFee.key)).runWith rows=.ok (.normal after) ∧
      Inv48.QuoteFrontier.Preserves r after ∧
      after.locals=(r.declareLocal target (.word value)).locals ∧
      snapshotWorld c after.state=out.postWorld := by
  obtain ⟨params,returns,source⟩ := quote_priority_source fn valid
  obtain ⟨callee,body,frame,world⟩ := quote_priority_body_frame t linked n {c with checked:=true}
    {r with locals:=[]} size value rows out fit away ok ans decoded
  have actual := Inv48.ScalarTransport.hoistRun t fn PriorityFee.key ret target (n+60) c r callee rows value
    different found params returns (by rw [source]; exact body)
  refine ⟨(Inv48.CurrentCollateralMinimum.restored callee r).declareLocal target (.word value),?_,?_,rfl,?_⟩
  · exact actual
  · exact ⟨frame.frontier,frame.byteFrontier,fun id earlier => frame.cells id earlier⟩
  · exact world

/- Successful minimum arithmetic supplies the guard width through the actual
helper return, caller writeback and hoist; no independent width is assumed. -/
open Inv48.MinimumDerived in
theorem quote_minimum_pair_bounded (n : Nat) (t : FunctionTable) (c : Context)
    (r middle arithmetic before final : Runtime) (rows : ScriptedResponder)
    (first second suffixTrace terminalTrace : Interaction.Transcript) (price : Nat) (raw : List Value)
    (env : Environment t c r middle rows first second)
    (links : MathLinked t) (rejectionLinks : Inv32Rejection.Links t)
    (maxLinked : Inv32Library.LinkAt t minimumMaxKey [.word "a",.word "b"] [.word "_ret0"] Inv48.MinimumMax.body)
    (priceFit : price<Inv32Division.R) (positive : 0<price)
    (priceRead : r.lookupLocal? "proposedRepPerEthPrice"=some (.word price))
    (collateralRun : Interaction.Executes (Stmt.eval (n+69) t c (r.declareLocal "_sol_hoist_0" (.word 0))
      (Inv48.MinimumScalars.scalarHoist Inv48.MinimumScalars.collateralRet "_sol_hoist_0"
        Inv48.CurrentCollateralMinimum.key)) first (.ok (.normal middle)))
    (repRun : Interaction.Executes (Stmt.eval (n+69) t c (middle.declareLocal "_sol_hoist_1" (.word 0))
      (Inv48.MinimumScalars.scalarHoist Inv48.MinimumScalars.repRet "_sol_hoist_1"
        Inv48.CurrentRepMinimum.key)) second (.ok (.normal arithmetic)))
    (suffixRun : Ordered (n+69) t c arithmetic (observedMinimumPrefix.drop 6) suffixTrace before)
    (terminal : Interaction.Executes (Stmt.eval (n+69) t c before observedMinimumReturn)
      terminalTrace (.ok (.returned final raw))) :
    raw=[.word (max (collateralValue env) (Inv03.ceilQuot (repValue env*10^18) price))] ∧
      max (collateralValue env) (Inv03.ceilQuot (repValue env*10^18) price)<R ∧
      Inv48.QuoteFrontier.Preserves r final := by
  obtain ⟨collateralRead,repRead,guardedPrice,helperFrame⟩ := pair_result n t c r middle arithmetic rows first second price
    env priceRead collateralRun repRun
  have repFit := Inv48.CurrentRepMinimum.ceilingFits _ env.rep.fit
  obtain ⟨value,bound,memory,frontier,byteFrontier⟩ := Inv48.MinimumScalars.arithmetic_value (n+65) t c arithmetic
    suffixTrace before (collateralValue env) (repValue env) price links rejectionLinks maxLinked
    (collateral_fits env) repFit priceFit positive collateralRead repRead guardedPrice suffixRun
  have expression := Inv48.MinimumMax.cast_local c before "_sol_hoist_3" _ bound value
  have ret := Inv32CompareValues.retOne (n+68) t c before
    (.castOp .uintCleanup 256 (.castOp .uintCast 256 (.var "_sol_hoist_3"))) _ expression
  unfold observedMinimumReturn at terminal
  rw [ret] at terminal
  cases terminal
  exact ⟨rfl,bound,Inv48.QuoteFrontier.trans _ _ _ helperFrame
    (Inv48.QuoteFrontier.of_memory _ _ memory (by omega) (by omega))⟩

open Inv48.MinimumJoined Inv48.CurrentLiquidation Inv32Shapes in
theorem quote_minimum_whole_bounded (t : FunctionTable)
    (product : Inv32Internal.ProductLinked t) (floor : Inv32FloorCall.FloorLinked t)
    (fn : InternalFunction) (n : Nat) (c : Context) (runtime final : Runtime) (p : Nat)
    (found : t.lookup? key=some fn) (checked : bodyCheck fn=true)
    (fit : p<R) (read : runtime.lookupLocal? "proposedRepPerEthPrice"=some (.word p))
    (trace : Interaction.Transcript) (raw : List Value)
    (links : MathLinked t) (rejectionLinks : Inv32Rejection.Links t)
    (maxLinked : Inv32Library.LinkAt t minimumMaxKey [.word "a",.word "b"] [.word "_ret0"] Inv48.MinimumMax.body)
    (run : Interaction.Executes (Stmt.eval (n+93) t c runtime observedMinimumBody)
      trace (.ok (.returned final raw))) :
    ∃ (r middle : Runtime) (first second : Interaction.Transcript),
      0<p ∧ r.lookupLocal? "proposedRepPerEthPrice"=some (.word p) ∧
      ∃ u, u<10000000 ∧ 0<quotient p u ∧
      ∀ (rows : ScriptedResponder) (env : Inv48.MinimumDerived.Environment t c r middle rows first second),
        raw=[.word (max (Inv48.MinimumDerived.collateralValue env)
          (Inv03.ceilQuot (Inv48.MinimumDerived.repValue env*10^18) p))] ∧
        max (Inv48.MinimumDerived.collateralValue env)
          (Inv03.ceilQuot (Inv48.MinimumDerived.repValue env*10^18) p)<R ∧
        Inv48.QuoteFrontier.Preserves runtime final := by
  obtain ⟨entered,r,middle,arithmetic,before,inner,outerTrace,priorTrace,first,second,suffixTrace,terminalTrace,
    exit,outer,prior,collateral,rep,suffix,terminal⟩ := Inv48.MinimumDerived.whole_checkpoints (n+22) _ _ _ _ _ _ run
  have initial : runtime.pushScope.lookupLocal? "proposedRepPerEthPrice"=some (.word p) :=
    (lookup_push_scope _ _).trans read
  have binding := minimum_outer_price (n+91) _ _ _ _ _ _ fit initial outer
  have positive : 0<p := by
    obtain ⟨guardEntered,_,_,_,_,_,_,_,guardOuter,guardPrior,_⟩ :=
      observed_minimum_return_prefix (n+90) _ _ _ _ _ _ run
    have guardBinding := minimum_outer_price (n+91) _ _ _ _ _ _ fit initial guardOuter
    exact (minimum_observed_guards (n+88) _ _ _ _ _ _ fit guardBinding guardPrior).1
  obtain ⟨memory,frontier,bytes⟩ := outer_frame (n+91) _ _ _ _ _ _ fit initial outer
  obtain ⟨_,u,bound,nonzero,preMemory,preFrontier,preBytes,price,quote⟩ :=
    prelude_frame t product floor fn (n+69) c entered.pushScope r p found checked fit binding priorTrace prior
  refine ⟨r,middle,first,second,positive,price,u,bound,nonzero,?_⟩
  intro rows env
  obtain ⟨value,minimumFit,frame⟩ := quote_minimum_pair_bounded (n+22) t c r middle arithmetic before inner rows
    first second suffixTrace terminalTrace p raw env links rejectionLinks maxLinked fit positive price
    collateral rep suffix terminal
  have pre : Inv48.QuoteFrontier.Preserves runtime r := by
    apply Inv48.QuoteFrontier.of_memory
    · exact preMemory.trans memory
    · exact le_of_eq (preFrontier.trans frontier).symm
    · exact le_of_eq (preBytes.trans bytes).symm
  refine ⟨value,minimumFit,?_⟩
  rw [exit]
  have complete := Inv48.QuoteFrontier.trans _ _ _ pre frame
  exact ⟨complete.frontier,complete.byteFrontier,complete.cells⟩

theorem quote_minimum_call_bounded (t : FunctionTable)
    (product : Inv32Internal.ProductLinked t) (floor : Inv32FloorCall.FloorLinked t)
    (liquidationFn minimumFn : InternalFunction) (n : Nat) (c : Context)
    (caller after : Runtime) (p old : Nat) (argument target : String)
    (found : t.lookup? Inv48.CurrentLiquidation.key=some liquidationFn) (checked : Inv48.CurrentLiquidation.bodyCheck liquidationFn=true)
    (minimumFound : t.lookup? "__internal_minimumToken1ReportAttoEthForPrice(uint256)#[SolidCore.Solidity.Ty.uint 256]"=some minimumFn)
    (params : minimumFn.params=[⟨"proposedRepPerEthPrice",.uint256,false⟩])
    (returns : minimumFn.returns=[⟨"_ret0",.uint256,false⟩])
    (body : minimumFn.body=observedMinimumBody)
    (fit : p<R) (read : caller.lookupLocal? argument=some (.word p))
    (destination : caller.lookupLocal? target=some (.word old))
    (_different : "quote"≠target)
    (trace : Interaction.Transcript)
    (links : MathLinked t) (rejectionLinks : Inv32Rejection.Links t)
    (maxLinked : Inv32Library.LinkAt t minimumMaxKey [.word "a",.word "b"] [.word "_ret0"] Inv48.MinimumMax.body)
    (run : Interaction.Executes (Stmt.eval (n+95) t c caller
      (.internalCall [target] "__internal_minimumToken1ReportAttoEthForPrice(uint256)#[SolidCore.Solidity.Ty.uint 256]" [.var argument]))
      trace (.ok (.normal after))) :
    ∃ (r middle : Runtime) (first second : Interaction.Transcript), 0<p ∧
      ∀ (rows : ScriptedResponder)
        (env : Inv48.MinimumDerived.Environment t {c with checked:=true} r middle rows first second),
        after.lookupLocal? target=some (.word (max (Inv48.MinimumDerived.collateralValue env)
          (Inv03.ceilQuot (Inv48.MinimumDerived.repValue env*10^18) p))) ∧
        max (Inv48.MinimumDerived.collateralValue env)
          (Inv03.ceilQuot (Inv48.MinimumDerived.repValue env*10^18) p)<R ∧
        (∀ other depth, other≠target →
          LocalEnv.lookup? (after.locals.drop depth) other=LocalEnv.lookup? (caller.locals.drop depth) other) ∧
        (∀ other, other≠target → topLookup after other=topLookup caller other) ∧
        Inv48.QuoteFrontier.Preserves caller after := by
  obtain ⟨actualFn,arguments,evaluated,entered,saved,result,a,b,d,
    lookup,enter,split,reads,actual,finish⟩ := internal_call_outcomes (n+94) _ _ _ _ _ _ _ _ run
  have same : actualFn=minimumFn := Option.some.inj (lookup.symm.trans minimumFound)
  subst actualFn
  have args : Expr.evalRefArgList c caller [.var argument]=pure ([.word p],caller) := by
    change Expr.evalRefArgListFuel 2 c caller [.var argument]=_
    simp only [Expr.evalRefArgListFuel,Inv32ProductCall.wordArg _ _ _ _ read,Inv48.CurrentClone.bindPure]
  rw [args] at reads
  cases reads
  have entry : internalCallEnter? minimumFn [.word p] caller=
      some (({caller with locals:=[]} : Runtime).withFrame
        [("proposedRepPerEthPrice",.word p),("_ret0",.word 0)],caller.locals) := by
    unfold internalCallEnter? InternalFunction.initialFrame? InternalFunction.returnDefaultBindings
    rw [params,returns]
    simp [BindingDecl.bindArgsRef?,BindingDecl.bindArgRef?,BindingDecl.bindArg?,BindingDecl.defaultBinding,
      Ty.coerceValue?,Ty.defaultValue,Runtime.withFrame]
  rw [entry] at enter
  cases enter
  rw [body] at actual
  obtain ⟨callee,values,returned,_,_⟩ := finish_normal_writeback _ _ _ _ _ _ rfl finish
  cases result with
  | normal runtime => exact False.elim (observed_minimum_never_normal _ _ _ _ _ _ actual)
  | returned callee raw =>
    have initial : (({caller with locals:=[]} : Runtime).withFrame
        [("proposedRepPerEthPrice",.word p),("_ret0",.word 0)]).lookupLocal? "proposedRepPerEthPrice"=some (.word p) := by
      simp [Runtime.withFrame,Runtime.lookupLocal?,LocalEnv.lookup?,Frame.lookup?]
    obtain ⟨r,middle,first,second,positive,price,u,bound,nonzero,derived⟩ :=
      quote_minimum_whole_bounded t product floor liquidationFn (n+1) {c with checked:=true} _ callee p found checked fit initial
        b raw links rejectionLinks maxLinked actual
    refine ⟨r,middle,first,second,positive,?_⟩
    intro rows env
    obtain ⟨value,minimumFit,frame⟩ := derived rows env
    rw [value] at finish
    have original : Inv48.QuoteFrontier.Preserves caller callee :=
      ⟨frame.frontier,frame.byteFrontier,frame.cells⟩
    obtain ⟨retained,output,locals⟩ := Inv48.QuoteFrontier.restored_return minimumFn caller callee after target old _ d
      returns destination original finish
    have coerce : coerceReturnBindingsRef minimumFn.returns callee [.word (max (Inv48.MinimumDerived.collateralValue env)
        (Inv03.ceilQuot (Inv48.MinimumDerived.repValue env*10^18) p))]=.ok [.word (max (Inv48.MinimumDerived.collateralValue env)
        (Inv03.ceilQuot (Inv48.MinimumDerived.repValue env*10^18) p))] := by
      rw [returns]
      simp [coerceReturnBindingsRef,coerceReturnBindingsRef.coerce,
        Runtime.derefMemoryValueDeep,Runtime.derefMemoryValueWithFuel,Ty.coerceValue?,Bind.bind,Except.bind]
    simp only [internalCallFinish,List.isEmpty_cons,Bool.false_eq_true,ite_false,coerce] at finish
    obtain ⟨_,assigned⟩ := assign_normal_writeback _ _ _ _ _ rfl finish
    let restored := {callee with locals:=caller.locals}
    have prior : restored.lookupLocal? target=some (.word old) := destination
    have write : restored.assignLocal? target (.word (max (Inv48.MinimumDerived.collateralValue env)
        (Inv03.ceilQuot (Inv48.MinimumDerived.repValue env*10^18) p)))=some after := by
      simp only [Runtime.assignNamedValuesRef?,Runtime.assignLocalRefAware?] at assigned
      change (match restored.assignLocal? target _ with
        | some updated => some updated | none => none)=some after at assigned
      cases eqn : restored.assignLocal? target _ <;> simp_all
    exact ⟨output,minimumFit,fun other depth different =>
      Inv48.MinimumJoined.assign_drop_other restored _ _ _ _ _ _ different prior write,
      fun other different => assign_word_top_other restored _ _ _ _ _ different prior write,retained⟩
  | _ => exact False.elim returned

theorem quote_minimum_hoist_bounded (t : FunctionTable)
    (product : Inv32Internal.ProductLinked t) (floor : Inv32FloorCall.FloorLinked t)
    (liquidationFn minimumFn : InternalFunction) (n : Nat) (c : Context)
    (runtime after : Runtime) (p : Nat)
    (found : t.lookup? Inv48.CurrentLiquidation.key=some liquidationFn)
    (checked : Inv48.CurrentLiquidation.bodyCheck liquidationFn=true)
    (minimumFound : t.lookup? "__internal_minimumToken1ReportAttoEthForPrice(uint256)#[SolidCore.Solidity.Ty.uint 256]"=some minimumFn)
    (params : minimumFn.params=[⟨"proposedRepPerEthPrice",.uint256,false⟩])
    (returns : minimumFn.returns=[⟨"_ret0",.uint256,false⟩])
    (body : minimumFn.body=observedMinimumBody)
    (fit : p<R) (read : runtime.lookupLocal? "proposedRepPerEthPrice"=some (.word p))
    (hoist : runtime.lookupLocal? "_sol_hoist_0"=some (.word 0))
    (trace : Interaction.Transcript)
    (links : MathLinked t) (rejectionLinks : Inv32Rejection.Links t)
    (maxLinked : Inv32Library.LinkAt t minimumMaxKey [.word "a",.word "b"] [.word "_ret0"] Inv48.MinimumMax.body)
    (id collateral rep halt fee : Nat) (initial : QuoteCell runtime id collateral rep halt fee)
    (run : ExecutesOK (Stmt.eval (n+97) t c runtime minimumQuoteHoist) trace (.normal after)) :
    ∃ (r middle : Runtime) (first second : Interaction.Transcript), 0<p ∧
      ∀ (rows : ScriptedResponder)
        (env : Inv48.MinimumDerived.Environment t {c with checked:=true} r middle rows first second),
        after.lookupLocal? "_sol_hoist_0"=some (.word (max (Inv48.MinimumDerived.collateralValue env)
          (Inv03.ceilQuot (Inv48.MinimumDerived.repValue env*10^18) p))) ∧
        max (Inv48.MinimumDerived.collateralValue env)
          (Inv03.ceilQuot (Inv48.MinimumDerived.repValue env*10^18) p)<R ∧
        QuoteCell after id collateral rep halt fee ∧
        ∀ other depth, other≠"_sol_hoist_0" → other≠"_ret_minimumToken1ReportAttoEthForPrice_0" →
          LocalEnv.lookup? (after.locals.drop depth) other=LocalEnv.lookup? (runtime.locals.drop depth) other := by
  obtain ⟨inner,exit,ordered⟩ := block_ordered _ _ _ _ _ _ _ run
  obtain ⟨r0,_,_,_,decl0,tail0⟩ := ordered_head _ _ _ _ _ _ _ _ ordered
  obtain ⟨r1,_,_,_,decl1,tail1⟩ := ordered_head _ _ _ _ _ _ _ _ tail0
  obtain ⟨price,hp,declared⟩ := cleanup_variable_declaration _ _ _ _ _ _ _ _ decl0
  have actualPrice : price=p := by
    have expression : Expr.eval c runtime.pushScope (.castOp .uintCleanup 256 (.var "proposedRepPerEthPrice"))=pure (.word p,runtime.pushScope) := by
      change Expr.evalFuel 3 c runtime.pushScope (.castOp .uintCleanup 256 (.var "proposedRepPerEthPrice"))=_
      apply Inv32Guards.clean 2 _ _ _ _ fit
      exact variable_word_eval _ _ _ _ _ ((lookup_push_scope _ _).trans read)
    rw [Stmt.eval] at decl0
    dsimp only at decl0
    rw [expression] at decl0
    cases decl0
    have equal := congrArg (fun r => r.lookupLocal? "_ic_arg_0") declared
    simp only [lookup_declare_self,Option.some.injEq,Value.word.injEq] at equal
    exact equal.symm
  subst price
  rw [declared] at decl1
  rw [Stmt.eval] at decl1
  dsimp only at decl1
  rw [Ty.defaultValue] at decl1
  cases decl1
  let caller := (runtime.pushScope.declareLocal "_ic_arg_0" (.word p)).declareLocal
    "_ret_minimumToken1ReportAttoEthForPrice_0" (.word 0)
  obtain ⟨returned,_,_,_,captured,tail2⟩ := ordered_head _ _ _ _ _ _ _ _ tail1
  obtain ⟨copied,_,_,_,copy,done⟩ := ordered_head _ _ _ _ _ _ _ _ tail2
  cases done
  have call := captured_call_normal (n+94) _ _ _ _ _ _ _ _ captured
  obtain ⟨r,middle,first,second,positive,derived⟩ := quote_minimum_call_bounded t product floor liquidationFn minimumFn n c caller returned p 0
    "_ic_arg_0" "_ret_minimumToken1ReportAttoEthForPrice_0" found checked minimumFound params returns body fit
    (by simp [caller,lookup_declare_other,lookup_declare_self]) (lookup_declare_self _ _ _) (by decide) _ links rejectionLinks maxLinked call
  refine ⟨r,middle,first,second,positive,?_⟩
  intro rows env
  obtain ⟨value,minimumFit,locals,tops,frame⟩ := derived rows env
  have returnedHoist : returned.lookupLocal? "_sol_hoist_0"=some (.word 0) := by
    have retained := locals "_sol_hoist_0" 0 (by decide)
    change returned.lookupLocal? "_sol_hoist_0"=caller.lookupLocal? "_sol_hoist_0" at retained
    rw [retained]
    simpa [caller,lookup_declare_other,lookup_push_scope] using hoist
  obtain ⟨_,written,_⟩ := copy_word_readback _ _ _ _ _ _ _ _ _ _ returnedHoist value copy
  have named : returned.lookupLocal? "quote"=some (.memoryRef id) := by
    have retained := locals "quote" 0 (by decide)
    change returned.lookupLocal? "quote"=caller.lookupLocal? "quote" at retained
    rw [retained]
    simpa [caller,lookup_declare_other,lookup_push_scope] using initial.1
  have callerCell : caller.loadMemory? id=some (quoteTuple collateral rep halt fee) := initial.2.1
  have callerFresh : id<caller.nextMemory := initial.2.2
  have cell : QuoteCell returned id collateral rep halt fee :=
    ⟨named,(frame.cells id callerFresh).trans callerCell,lt_of_lt_of_le callerFresh frame.frontier⟩
  have copiedCell := quote_word_assignment_frame _ _ _ _ _ _ _ _ _ _ returnedHoist (by decide) written cell
  have transports : ∀ other depth, other≠"_sol_hoist_0" → other≠"_ret_minimumToken1ReportAttoEthForPrice_0" →
      LocalEnv.lookup? (after.locals.drop depth) other=LocalEnv.lookup? (runtime.locals.drop depth) other := by
    intro other depth different temporary
    rw [exit]
    simp only [Runtime.popScope,List.drop_drop,Nat.add_comm 1 depth]
    rw [Inv48.MinimumJoined.assign_drop_other _ _ _ _ _ _ _ different returnedHoist written]
    rw [locals other (depth+1) temporary]
    simp only [caller,Runtime.declareLocal,Runtime.pushScope,LocalEnv.declare,List.drop_succ_cons]
  refine ⟨?_,minimumFit,?_,transports⟩
  · rw [exit]
    apply assign_word_pop_lookup _ _ _ _ _ returnedHoist _ written
    rw [tops "_sol_hoist_0" (by decide)]
    dsimp only [caller]
    repeat rw [top_declare_other _ _ _ _ (by decide)]
    rfl
  · refine ⟨?_,by simpa only [exit,Runtime.popScope,Runtime.loadMemory?] using copiedCell.2⟩
    have retained := transports "quote" 0 (by decide) (by decide)
    exact retained.trans initial.1

/-- Retain the minimum guard and both enclosing suffixes from the same allocated
quote execution, rather than supplying unrelated continuation runs. -/
theorem quote_allocated_minimum_suffix (fn liquidationFn minimumFn : InternalFunction)
    (caller entered final : Runtime) (saved : LocalEnv) (p supplied bounty n t c minRest rest suffix trace)
    (hp : p<R) (hs : supplied<R) (hb : bounty<R)
    (params : fn.params=requestParams.take 3) (returns : fn.returns=[⟨"quote",quoteType,false⟩])
    (shape : fn.body=.block (quoteParameterNames.map parameterCleanup ++
      [.memoryLocalize quoteType "quote",.block (.block
        (.varDecl .uint256 "_sol_hoist_0" none :: minimumQuoteHoist :: minRest) :: rest)] ++ suffix))
    (entry : internalCallEnter? fn [.word p,.word supplied,.word bounty] caller=some (entered,saved))
    (product : Inv32Internal.ProductLinked t) (floor : Inv32FloorCall.FloorLinked t)
    (found : t.lookup? Inv48.CurrentLiquidation.key=some liquidationFn)
    (checked : Inv48.CurrentLiquidation.bodyCheck liquidationFn=true)
    (minimumFound : t.lookup? "__internal_minimumToken1ReportAttoEthForPrice(uint256)#[SolidCore.Solidity.Ty.uint 256]"=some minimumFn)
    (minimumParams : minimumFn.params=[⟨"proposedRepPerEthPrice",.uint256,false⟩])
    (minimumReturns : minimumFn.returns=[⟨"_ret0",.uint256,false⟩])
    (minimumBody : minimumFn.body=observedMinimumBody)
    (links : MathLinked t) (rejectionLinks : Inv32Rejection.Links t)
    (maxLinked : Inv32Library.LinkAt t minimumMaxKey [.word "a",.word "b"] [.word "_ret0"] Inv48.MinimumMax.body)
    (run : ExecutesOK (Stmt.eval (n+100) t c entered fn.body) trace (.normal final)) :
    ∃ (allocated before after r middle minInner outerInner inner : Runtime)
      (checkpoint first second minLater restTrace suffixTrace : Interaction.Transcript),
      QuoteCell allocated entered.nextMemory 0 0 0 0 ∧
      ExecutesOK (Stmt.eval (n+97) t c before minimumQuoteHoist) checkpoint (.normal after) ∧
      Ordered (n+97) t c after minRest minLater minInner ∧
      Ordered (n+98) t c minInner.popScope rest restTrace outerInner ∧
      Ordered (n+99) t c outerInner.popScope suffix suffixTrace inner ∧
      final=inner.popScope ∧
      0<p ∧ ∀ (rows : ScriptedResponder)
        (env : Inv48.MinimumDerived.Environment t {c with checked:=true} r middle rows first second),
        after.lookupLocal? "_sol_hoist_0"=some (.word (max (Inv48.MinimumDerived.collateralValue env)
          (Inv03.ceilQuot (Inv48.MinimumDerived.repValue env*10^18) p))) ∧
        QuoteCell after entered.nextMemory 0 0 0 0 ∧
        after.popScope.popScope.lookupLocal? "quote"=some (.memoryRef entered.nextMemory) ∧
        after.lookupLocal? "requestedInitialAttoWeth"=some (.word supplied) ∧
        after.lookupLocal? "bountyAttoEth"=some (.word bounty) := by
  obtain ⟨allocated,inner,exit,cell,outer,P,S,B,ordered⟩ :=
    quote_body_allocation_inputs fn caller entered final saved p supplied bounty (n+98) t c _ trace
      hp hs hb params returns (by simpa only [List.append_assoc,List.cons_append,List.nil_append] using shape) entry run
  obtain ⟨outerDone,_,suffixTrace,_,outerBlock,suffixRun⟩ := ordered_head _ _ _ _ _ _ _ _ ordered
  obtain ⟨outerInner,outerExit,outerRows⟩ := block_ordered _ _ _ _ _ _ _ outerBlock
  obtain ⟨minDone,_,restTrace,_,minBlock,restRun⟩ := ordered_head _ _ _ _ _ _ _ _ outerRows
  obtain ⟨minInner,minExit,minRows⟩ := block_ordered _ _ _ _ _ _ _ minBlock
  obtain ⟨declared,_,_,_,declaration,tail⟩ := ordered_head _ _ _ _ _ _ _ _ minRows
  rw [Stmt.eval] at declaration
  dsimp only at declaration
  rw [Ty.defaultValue] at declaration
  cases declaration
  obtain ⟨after,checkpoint,minLater,_,hoist,minRun⟩ := ordered_head _ _ _ _ _ _ _ _ tail
  let before := allocated.pushScope.pushScope.declareLocal "_sol_hoist_0" (.word 0)
  have beforeCell : QuoteCell before entered.nextMemory 0 0 0 0 := by
    exact ⟨by simpa [before,lookup_declare_other,lookup_push_scope] using cell.1,cell.2⟩
  obtain ⟨r,middle,first,second,positive,derived⟩ := quote_minimum_hoist_complete t product floor liquidationFn minimumFn n c before after p
    found checked minimumFound minimumParams minimumReturns minimumBody hp
    (by simpa [before,lookup_declare_other,lookup_push_scope] using P)
    (lookup_declare_self _ _ _) checkpoint links rejectionLinks maxLinked entered.nextMemory 0 0 0 0 beforeCell hoist
  rw [minExit] at restRun
  rw [outerExit] at suffixRun
  refine ⟨allocated,before,after,r,middle,minInner,outerInner,inner,checkpoint,first,second,
    minLater,restTrace,suffixTrace,cell,hoist,minRun,restRun,suffixRun,exit,positive,?_⟩
  intro rows env
  obtain ⟨value,afterCell,locals⟩ := derived rows env
  refine ⟨value,afterCell,?_,?_,?_⟩
  · have retained := locals "quote" 2 (by decide) (by decide)
    simpa only [before,Runtime.declareLocal,Runtime.pushScope,LocalEnv.declare,Runtime.popScope,
      List.drop_succ_cons,List.drop_drop,Runtime.lookupLocal?] using retained.trans cell.1
  · have retained := locals "requestedInitialAttoWeth" 0 (by decide) (by decide)
    change after.lookupLocal? "requestedInitialAttoWeth"=before.lookupLocal? "requestedInitialAttoWeth" at retained
    exact retained.trans (by simpa [before,lookup_declare_other,lookup_push_scope] using S)
  · have retained := locals "bountyAttoEth" 0 (by decide) (by decide)
    change after.lookupLocal? "bountyAttoEth"=before.lookupLocal? "bountyAttoEth" at retained
    exact retained.trans (by simpa [before,lookup_declare_other,lookup_push_scope] using B)

/-- The allocated minimum cut retains its original inputs and the complete local
transport, including depths one and three needed by the guard scope exit. -/
theorem quote_allocated_minimum_transport (fn liquidationFn minimumFn : InternalFunction)
    (caller entered final : Runtime) (saved : LocalEnv) (p supplied bounty n t c minRest rest suffix trace)
    (hp : p<R) (hs : supplied<R) (hb : bounty<R)
    (params : fn.params=requestParams.take 3) (returns : fn.returns=[⟨"quote",quoteType,false⟩])
    (shape : fn.body=.block (quoteParameterNames.map parameterCleanup ++
      [.memoryLocalize quoteType "quote",.block (.block
        (.varDecl .uint256 "_sol_hoist_0" none :: minimumQuoteHoist :: minRest) :: rest)] ++ suffix))
    (entry : internalCallEnter? fn [.word p,.word supplied,.word bounty] caller=some (entered,saved))
    (product : Inv32Internal.ProductLinked t) (floor : Inv32FloorCall.FloorLinked t)
    (found : t.lookup? Inv48.CurrentLiquidation.key=some liquidationFn)
    (checked : Inv48.CurrentLiquidation.bodyCheck liquidationFn=true)
    (minimumFound : t.lookup? "__internal_minimumToken1ReportAttoEthForPrice(uint256)#[SolidCore.Solidity.Ty.uint 256]"=some minimumFn)
    (minimumParams : minimumFn.params=[⟨"proposedRepPerEthPrice",.uint256,false⟩])
    (minimumReturns : minimumFn.returns=[⟨"_ret0",.uint256,false⟩])
    (minimumBody : minimumFn.body=observedMinimumBody)
    (links : MathLinked t) (rejectionLinks : Inv32Rejection.Links t)
    (maxLinked : Inv32Library.LinkAt t minimumMaxKey [.word "a",.word "b"] [.word "_ret0"] Inv48.MinimumMax.body)
    (run : ExecutesOK (Stmt.eval (n+100) t c entered fn.body) trace (.normal final)) :
    ∃ (allocated before after r middle minInner outerInner inner : Runtime)
      (checkpoint first second minLater restTrace suffixTrace : Interaction.Transcript),
      QuoteCell allocated entered.nextMemory 0 0 0 0 ∧
      allocated.popScope.lookupLocal? "quote"=some (.memoryRef entered.nextMemory) ∧
      allocated.lookupLocal? "proposedRepPerEthPrice"=some (.word p) ∧
      allocated.lookupLocal? "requestedInitialAttoWeth"=some (.word supplied) ∧
      allocated.lookupLocal? "bountyAttoEth"=some (.word bounty) ∧
      ExecutesOK (Stmt.eval (n+97) t c before minimumQuoteHoist) checkpoint (.normal after) ∧
      Ordered (n+97) t c after minRest minLater minInner ∧
      Ordered (n+98) t c minInner.popScope rest restTrace outerInner ∧
      Ordered (n+99) t c outerInner.popScope suffix suffixTrace inner ∧
      final=inner.popScope ∧
      0<p ∧ ∀ (rows : ScriptedResponder)
        (env : Inv48.MinimumDerived.Environment t {c with checked:=true} r middle rows first second),
        after.lookupLocal? "_sol_hoist_0"=some (.word (max (Inv48.MinimumDerived.collateralValue env)
          (Inv03.ceilQuot (Inv48.MinimumDerived.repValue env*10^18) p))) ∧
        QuoteCell after entered.nextMemory 0 0 0 0 ∧
        after.popScope.popScope.lookupLocal? "quote"=some (.memoryRef entered.nextMemory) ∧
        after.lookupLocal? "requestedInitialAttoWeth"=some (.word supplied) ∧
        after.lookupLocal? "bountyAttoEth"=some (.word bounty) ∧
        ∀ other depth, other≠"_sol_hoist_0" → other≠"_ret_minimumToken1ReportAttoEthForPrice_0" →
          LocalEnv.lookup? (after.locals.drop depth) other=
            LocalEnv.lookup? ((allocated.pushScope.pushScope.declareLocal "_sol_hoist_0" (.word 0)).locals.drop depth) other := by
  obtain ⟨allocated,inner,exit,cell,outer,P,S,B,ordered⟩ :=
    quote_body_allocation_inputs fn caller entered final saved p supplied bounty (n+98) t c _ trace
      hp hs hb params returns (by simpa only [List.append_assoc,List.cons_append,List.nil_append] using shape) entry run
  obtain ⟨outerDone,_,suffixTrace,_,outerBlock,suffixRun⟩ := ordered_head _ _ _ _ _ _ _ _ ordered
  obtain ⟨outerInner,outerExit,outerRows⟩ := block_ordered _ _ _ _ _ _ _ outerBlock
  obtain ⟨minDone,_,restTrace,_,minBlock,restRun⟩ := ordered_head _ _ _ _ _ _ _ _ outerRows
  obtain ⟨minInner,minExit,minRows⟩ := block_ordered _ _ _ _ _ _ _ minBlock
  obtain ⟨declared,_,_,_,declaration,tail⟩ := ordered_head _ _ _ _ _ _ _ _ minRows
  rw [Stmt.eval] at declaration
  dsimp only at declaration
  rw [Ty.defaultValue] at declaration
  cases declaration
  obtain ⟨after,checkpoint,minLater,_,hoist,minRun⟩ := ordered_head _ _ _ _ _ _ _ _ tail
  let before := allocated.pushScope.pushScope.declareLocal "_sol_hoist_0" (.word 0)
  have beforeCell : QuoteCell before entered.nextMemory 0 0 0 0 := by
    exact ⟨by simpa [before,lookup_declare_other,lookup_push_scope] using cell.1,cell.2⟩
  obtain ⟨r,middle,first,second,positive,derived⟩ := quote_minimum_hoist_complete t product floor liquidationFn minimumFn n c before after p
    found checked minimumFound minimumParams minimumReturns minimumBody hp
    (by simpa [before,lookup_declare_other,lookup_push_scope] using P)
    (lookup_declare_self _ _ _) checkpoint links rejectionLinks maxLinked entered.nextMemory 0 0 0 0 beforeCell hoist
  rw [minExit] at restRun
  rw [outerExit] at suffixRun
  refine ⟨allocated,before,after,r,middle,minInner,outerInner,inner,checkpoint,first,second,
    minLater,restTrace,suffixTrace,cell,outer,P,S,B,hoist,minRun,restRun,suffixRun,exit,positive,?_⟩
  intro rows env
  obtain ⟨value,afterCell,locals⟩ := derived rows env
  refine ⟨value,afterCell,?_,?_,?_,locals⟩
  · have retained := locals "quote" 2 (by decide) (by decide)
    simpa only [before,Runtime.declareLocal,Runtime.pushScope,LocalEnv.declare,Runtime.popScope,
      List.drop_succ_cons,List.drop_drop,Runtime.lookupLocal?] using retained.trans cell.1
  · have retained := locals "requestedInitialAttoWeth" 0 (by decide) (by decide)
    change after.lookupLocal? "requestedInitialAttoWeth"=before.lookupLocal? "requestedInitialAttoWeth" at retained
    exact retained.trans (by simpa [before,lookup_declare_other,lookup_push_scope] using S)
  · have retained := locals "bountyAttoEth" 0 (by decide) (by decide)
    change after.lookupLocal? "bountyAttoEth"=before.lookupLocal? "bountyAttoEth" at retained
    exact retained.trans (by simpa [before,lookup_declare_other,lookup_push_scope] using B)

/-- The allocated suffix retains the successful arithmetic width together with
all local transports from the same minimum execution. -/
theorem quote_allocated_minimum_bounded (fn liquidationFn minimumFn : InternalFunction)
    (caller entered final : Runtime) (saved : LocalEnv) (p supplied bounty n t c minRest rest suffix trace)
    (hp : p<R) (hs : supplied<R) (hb : bounty<R)
    (params : fn.params=requestParams.take 3) (returns : fn.returns=[⟨"quote",quoteType,false⟩])
    (shape : fn.body=.block (quoteParameterNames.map parameterCleanup ++
      [.memoryLocalize quoteType "quote",.block (.block
        (.varDecl .uint256 "_sol_hoist_0" none :: minimumQuoteHoist :: minRest) :: rest)] ++ suffix))
    (entry : internalCallEnter? fn [.word p,.word supplied,.word bounty] caller=some (entered,saved))
    (product : Inv32Internal.ProductLinked t) (floor : Inv32FloorCall.FloorLinked t)
    (found : t.lookup? Inv48.CurrentLiquidation.key=some liquidationFn)
    (checked : Inv48.CurrentLiquidation.bodyCheck liquidationFn=true)
    (minimumFound : t.lookup? "__internal_minimumToken1ReportAttoEthForPrice(uint256)#[SolidCore.Solidity.Ty.uint 256]"=some minimumFn)
    (minimumParams : minimumFn.params=[⟨"proposedRepPerEthPrice",.uint256,false⟩])
    (minimumReturns : minimumFn.returns=[⟨"_ret0",.uint256,false⟩])
    (minimumBody : minimumFn.body=observedMinimumBody)
    (links : MathLinked t) (rejectionLinks : Inv32Rejection.Links t)
    (maxLinked : Inv32Library.LinkAt t minimumMaxKey [.word "a",.word "b"] [.word "_ret0"] Inv48.MinimumMax.body)
    (run : ExecutesOK (Stmt.eval (n+100) t c entered fn.body) trace (.normal final)) :
    ∃ (allocated before after r middle minInner outerInner inner : Runtime)
      (checkpoint first second minLater restTrace suffixTrace : Interaction.Transcript),
      QuoteCell allocated entered.nextMemory 0 0 0 0 ∧
      allocated.popScope.lookupLocal? "quote"=some (.memoryRef entered.nextMemory) ∧
      allocated.lookupLocal? "proposedRepPerEthPrice"=some (.word p) ∧
      allocated.lookupLocal? "requestedInitialAttoWeth"=some (.word supplied) ∧
      allocated.lookupLocal? "bountyAttoEth"=some (.word bounty) ∧
      ExecutesOK (Stmt.eval (n+97) t c before minimumQuoteHoist) checkpoint (.normal after) ∧
      Ordered (n+97) t c after minRest minLater minInner ∧
      Ordered (n+98) t c minInner.popScope rest restTrace outerInner ∧
      Ordered (n+99) t c outerInner.popScope suffix suffixTrace inner ∧
      final=inner.popScope ∧
      0<p ∧ ∀ (rows : ScriptedResponder)
        (env : Inv48.MinimumDerived.Environment t {c with checked:=true} r middle rows first second),
        after.lookupLocal? "_sol_hoist_0"=some (.word (max (Inv48.MinimumDerived.collateralValue env)
          (Inv03.ceilQuot (Inv48.MinimumDerived.repValue env*10^18) p))) ∧
        max (Inv48.MinimumDerived.collateralValue env)
          (Inv03.ceilQuot (Inv48.MinimumDerived.repValue env*10^18) p)<R ∧
        QuoteCell after entered.nextMemory 0 0 0 0 ∧
        after.popScope.popScope.lookupLocal? "quote"=some (.memoryRef entered.nextMemory) ∧
        after.lookupLocal? "requestedInitialAttoWeth"=some (.word supplied) ∧
        after.lookupLocal? "bountyAttoEth"=some (.word bounty) ∧
        ∀ other depth, other≠"_sol_hoist_0" → other≠"_ret_minimumToken1ReportAttoEthForPrice_0" →
          LocalEnv.lookup? (after.locals.drop depth) other=
            LocalEnv.lookup? ((allocated.pushScope.pushScope.declareLocal "_sol_hoist_0" (.word 0)).locals.drop depth) other := by
  obtain ⟨allocated,inner,exit,cell,outer,P,S,B,ordered⟩ :=
    quote_body_allocation_inputs fn caller entered final saved p supplied bounty (n+98) t c _ trace
      hp hs hb params returns (by simpa only [List.append_assoc,List.cons_append,List.nil_append] using shape) entry run
  obtain ⟨outerDone,_,suffixTrace,_,outerBlock,suffixRun⟩ := ordered_head _ _ _ _ _ _ _ _ ordered
  obtain ⟨outerInner,outerExit,outerRows⟩ := block_ordered _ _ _ _ _ _ _ outerBlock
  obtain ⟨minDone,_,restTrace,_,minBlock,restRun⟩ := ordered_head _ _ _ _ _ _ _ _ outerRows
  obtain ⟨minInner,minExit,minRows⟩ := block_ordered _ _ _ _ _ _ _ minBlock
  obtain ⟨declared,_,_,_,declaration,tail⟩ := ordered_head _ _ _ _ _ _ _ _ minRows
  rw [Stmt.eval] at declaration
  dsimp only at declaration
  rw [Ty.defaultValue] at declaration
  cases declaration
  obtain ⟨after,checkpoint,minLater,_,hoist,minRun⟩ := ordered_head _ _ _ _ _ _ _ _ tail
  let before := allocated.pushScope.pushScope.declareLocal "_sol_hoist_0" (.word 0)
  have beforeCell : QuoteCell before entered.nextMemory 0 0 0 0 := by
    exact ⟨by simpa [before,lookup_declare_other,lookup_push_scope] using cell.1,cell.2⟩
  obtain ⟨r,middle,first,second,positive,derived⟩ := quote_minimum_hoist_bounded t product floor liquidationFn minimumFn n c before after p
    found checked minimumFound minimumParams minimumReturns minimumBody hp
    (by simpa [before,lookup_declare_other,lookup_push_scope] using P)
    (lookup_declare_self _ _ _) checkpoint links rejectionLinks maxLinked entered.nextMemory 0 0 0 0 beforeCell hoist
  rw [minExit] at restRun
  rw [outerExit] at suffixRun
  refine ⟨allocated,before,after,r,middle,minInner,outerInner,inner,checkpoint,first,second,
    minLater,restTrace,suffixTrace,cell,outer,P,S,B,hoist,minRun,restRun,suffixRun,exit,positive,?_⟩
  intro rows env
  obtain ⟨value,minimumFit,afterCell,locals⟩ := derived rows env
  refine ⟨value,minimumFit,afterCell,?_,?_,?_,locals⟩
  · have retained := locals "quote" 2 (by decide) (by decide)
    simpa only [before,Runtime.declareLocal,Runtime.pushScope,LocalEnv.declare,Runtime.popScope,
      List.drop_succ_cons,List.drop_drop,Runtime.lookupLocal?] using retained.trans cell.1
  · have retained := locals "requestedInitialAttoWeth" 0 (by decide) (by decide)
    change after.lookupLocal? "requestedInitialAttoWeth"=before.lookupLocal? "requestedInitialAttoWeth" at retained
    exact retained.trans (by simpa [before,lookup_declare_other,lookup_push_scope] using S)
  · have retained := locals "bountyAttoEth" 0 (by decide) (by decide)
    change after.lookupLocal? "bountyAttoEth"=before.lookupLocal? "bountyAttoEth" at retained
    exact retained.trans (by simpa [before,lookup_declare_other,lookup_push_scope] using B)

def minimumGuard : Stmt := .requireStmt
  (.binary .ge (.castOp .uintCleanup 256 (.var "requestedInitialAttoWeth"))
    (.castOp .uintCleanup 256 (.var "#view42986"))) (some "Report funding below minimum")
def minimumGuardTail : List Stmt := [
  .varDecl .uint256 "#view42986" (some (.castOp .uintCleanup 256 (.var "_sol_hoist_0"))),minimumGuard]

/-- The actual minimum guard yields its numeric lower bound and leaves the
runtime unchanged after the generated view declaration. -/
theorem quote_minimum_guard (n t c r trace after minimum supplied)
    (minimumFit : minimum<R) (suppliedFit : supplied<R)
    (M : r.lookupLocal? "_sol_hoist_0"=some (.word minimum))
    (S : r.lookupLocal? "requestedInitialAttoWeth"=some (.word supplied))
    (run : Ordered (n+1) t c r minimumGuardTail trace after) :
    minimum≤supplied ∧ after=r.declareLocal "#view42986" (.word minimum) := by
  obtain ⟨declared,_,_,_,declaration,tail⟩ := ordered_head _ _ _ _ _ _ _ _ run
  rw [quote_clean_declaration n t c r "#view42986" "_sol_hoist_0" minimum minimumFit M] at declaration
  cases declaration
  obtain ⟨done,_,_,_,guard,empty⟩ := ordered_head _ _ _ _ _ _ _ _ tail
  cases empty
  let view := r.declareLocal "#view42986" (.word minimum)
  have compare : BinaryOp.apply c.checked .ge (.word supplied) (.word minimum)=
      .ok (.word (boolWord (decide (minimum≤supplied)))) := by
    have val (v : Nat) (fit : v<R) : (SolidCore.Solidity.Shared.toEvmWord v).val.val=v := by
      change (v%R)%R=v
      simp [Nat.mod_eq_of_lt fit]
    have truth : (SolidCore.Solidity.Shared.toEvmWord supplied <
        SolidCore.Solidity.Shared.toEvmWord minimum) ↔ supplied<minimum := by
      change (SolidCore.Solidity.Shared.toEvmWord supplied).val.val <
        (SolidCore.Solidity.Shared.toEvmWord minimum).val.val ↔ _
      rw [val _ suppliedFit,val _ minimumFit]
    simp [BinaryOp.apply,BinaryOp.applyWord,Value.forceAbiLazy,
      BinaryOp.preservesFixedBytesWidth,SolidCore.Solidity.Shared.ltWord,
      SolidCore.Solidity.Shared.liftEvmBinary,EvmYul.UInt256.lt,
      Bool.toUInt256,Bind.bind,Except.bind,Functor.map,Except.map]
    split <;> rename_i cmp
    · have denied : ¬minimum≤supplied := by have := truth.mp cmp; omega
      simp [wordTruthy,boolWord,denied]
      decide
    · have allowed : minimum≤supplied := by
        by_contra denied
        exact cmp (truth.mpr (by omega))
      simp [wordTruthy,boolWord,allowed]
      rfl
  have expression : Expr.eval c view (.binary .ge
      (.castOp .uintCleanup 256 (.var "requestedInitialAttoWeth"))
      (.castOp .uintCleanup 256 (.var "#view42986")))=
      pure (.word (boolWord (decide (minimum≤supplied))),view) := by
    change Expr.evalFuel 6 c view _=_
    apply Inv32Eval.binary 5 _ _ _ (by intro h; cases h) (by intro h; cases h)
    · apply Inv32Guards.clean _ _ _ _ _ suppliedFit
      apply Inv32Guards.readWord
      simpa [view,lookup_declare_other] using S
    · exact Inv32Guards.clean _ _ _ _ _ minimumFit
        (Inv32Guards.readWord _ _ _ _ _ (lookup_declare_self _ _ _))
    · exact compare
  have allowed := require_normal n t c view view after _ _ _ _ expression guard
  have actual : Stmt.eval (n+1) t c view minimumGuard=pure (.normal view) := by
    unfold minimumGuard
    rw [Stmt.eval]
    dsimp only
    rw [expression]
    simp [SolI.caught,allowed,wordTruthy,boolWord]
    rfl
  rw [actual] at guard
  have equal := (pureResult (Result.normal view) (Result.normal after) _ guard).2
  exact ⟨of_decide_eq_true allowed,Result.normal.inj equal⟩

/-- The guard declaration and enclosing pop preserve the actual quote cell,
original return binding and funding inputs at their required depths. -/
theorem quote_minimum_guard_transport (n t c r trace after minimum supplied p bounty id)
    (minimumFit : minimum<R) (suppliedFit : supplied<R)
    (M : r.lookupLocal? "_sol_hoist_0"=some (.word minimum))
    (initial : QuoteCell r id 0 0 0 0)
    (aliasRead : r.popScope.lookupLocal? "quote"=some (.memoryRef id))
    (original : r.popScope.popScope.popScope.lookupLocal? "quote"=some (.memoryRef id))
    (P : r.popScope.lookupLocal? "proposedRepPerEthPrice"=some (.word p))
    (S : r.lookupLocal? "requestedInitialAttoWeth"=some (.word supplied))
    (outerS : r.popScope.lookupLocal? "requestedInitialAttoWeth"=some (.word supplied))
    (B : r.popScope.lookupLocal? "bountyAttoEth"=some (.word bounty))
    (run : Ordered (n+1) t c r minimumGuardTail trace after) :
    minimum≤supplied ∧ QuoteCell after.popScope id 0 0 0 0 ∧
      after.popScope.popScope.popScope.lookupLocal? "quote"=some (.memoryRef id) ∧
      after.popScope.lookupLocal? "proposedRepPerEthPrice"=some (.word p) ∧
      after.popScope.lookupLocal? "requestedInitialAttoWeth"=some (.word supplied) ∧
      after.popScope.lookupLocal? "bountyAttoEth"=some (.word bounty) := by
  obtain ⟨bound,equal⟩ := quote_minimum_guard n t c r trace after minimum supplied
    minimumFit suppliedFit M S run
  subst after
  have pop : (r.declareLocal "#view42986" (.word minimum)).popScope=r.popScope := by
    cases frames : r.locals <;> simp [Runtime.declareLocal,LocalEnv.declare,Runtime.popScope,frames]
  rw [pop]
  exact ⟨bound,⟨aliasRead,initial.2⟩,original,P,outerS,B⟩

def collateralWrite : Stmt := .assign (.index (.var "quote") (.word 0))
  (.castOp .uintCleanup 256 (.var "requestedInitialAttoWeth"))
def fundingMiddle : List Stmt := [collateralWrite,
  .varDecl .uint256 "_sol_hoist_0" none,.block (pinnedPipeline pinnedMathKey),repWriteback]

/-- The collateral write, rounded REP hoist and REP write share one ordered
execution. The remaining suffix starts at their actual final runtime, with the
original depth-two quote and bounty bindings retained for quote_pre_halt. -/
theorem quote_funding_middle (n t c r trace final suffix id supplied bounty)
    (links : MathLinked t) (rejectionLinks : Inv32Rejection.Links t)
    (suppliedFit : supplied<R)
    (initial : QuoteCell r id 0 0 0 0)
    (original : r.popScope.popScope.lookupLocal? "quote"=some (.memoryRef id))
    (S : r.lookupLocal? "requestedInitialAttoWeth"=some (.word supplied))
    (B : r.lookupLocal? "bountyAttoEth"=some (.word bounty))
    (run : Ordered (n+20) t c r (fundingMiddle ++ suffix) trace final) :
    ∃ (before : Runtime) (later : Interaction.Transcript) (x y : Nat),
      x<R ∧ y<R ∧ Inv03.ceilQuot (x*y) (10^18)<R ∧
      QuoteCell before id supplied (Inv03.ceilQuot (x*y) (10^18)) 0 0 ∧
      before.popScope.popScope.lookupLocal? "quote"=some (.memoryRef id) ∧
      before.lookupLocal? "bountyAttoEth"=some (.word bounty) ∧
      Ordered (n+20) t c before suffix later final := by
  obtain ⟨written,_,_,_,write,tail⟩ := ordered_head _ _ _ _ _ _ _ _ run
  obtain ⟨declared,_,_,_,declaration,tail⟩ := ordered_head _ _ _ _ _ _ _ _ tail
  obtain ⟨rounded,_,_,_,hoist,tail⟩ := ordered_head _ _ _ _ _ _ _ _ tail
  obtain ⟨before,_,later,_,repWrite,rest⟩ := ordered_head _ _ _ _ _ _ _ _ tail
  have rhs : Expr.eval c r (.castOp .uintCleanup 256 (.var "requestedInitialAttoWeth"))=
      pure (.word supplied,r) := by
    change Expr.evalFuel 3 c r _=_
    exact Inv32Guards.clean _ _ _ _ _ suppliedFit (variable_word_eval _ _ _ _ _ S)
  obtain ⟨named,cell,locals,frontier⟩ := quote_field_assignment (n+19) t c r .uintCleanup 256
    (.var "requestedInitialAttoWeth") supplied _ written id 0 0 0 0 0 supplied 0 0 0
    initial.1 initial.2.1 (Or.inl rfl) rfl rhs write
  have writtenCell : QuoteCell written id supplied 0 0 0 :=
    ⟨named,cell,by rw [frontier];exact initial.2.2⟩
  rw [Stmt.eval] at declaration
  dsimp only at declaration
  rw [Ty.defaultValue] at declaration
  cases declaration
  have declaredCell : QuoteCell (written.declareLocal "_sol_hoist_0" (.word 0)) id supplied 0 0 0 :=
    ⟨(lookup_declare_other _ _ _ _ (by decide)).trans named,cell,writtenCell.2.2⟩
  obtain ⟨x,y,hx,hy,fit,value,roundedCell,retained⟩ := quote_rounded_hoist_complete n t c _ _ rounded
    id supplied 0 0 0 links rejectionLinks (lookup_declare_self _ _ _) hoist declaredCell
  obtain ⟨repNamed,repCell,repLocals,repFrontier⟩ := quote_field_assignment (n+19) t c rounded .uintCleanup 256
    (.castOp .uintCast 256 (.var "_sol_hoist_0")) (Inv03.ceilQuot (x*y) (10^18)) _ before
    id supplied 0 0 0 1 supplied (Inv03.ceilQuot (x*y) (10^18)) 0 0
    roundedCell.1 roundedCell.2.1 (Or.inr (Or.inl rfl)) rfl
    (hoist_rhs c rounded _ fit value) repWrite
  refine ⟨before,later,x,y,hx,hy,fit,
    ⟨repNamed,repCell,by rw [repFrontier];exact roundedCell.2.2⟩,?_,?_,rest⟩
  · have kept := retained "quote" 2 (by decide) (by decide)
    change LocalEnv.lookup? (rounded.locals.drop 2) "quote"=_ at kept
    simp only [Runtime.popScope,Runtime.lookupLocal?,List.drop_drop]
    change LocalEnv.lookup? (before.locals.drop 2) "quote"=_
    rw [repLocals,kept]
    have same : (written.declareLocal "_sol_hoist_0" (.word 0)).locals.drop 2=written.locals.drop 2 := by
      cases frames : written.locals <;> simp [Runtime.declareLocal,LocalEnv.declare,frames]
    rw [same,locals]
    simpa only [Runtime.popScope,Runtime.lookupLocal?,List.drop_drop] using original
  · have kept := retained "bountyAttoEth" 0 (by decide) (by decide)
    change rounded.lookupLocal? "bountyAttoEth"=_ at kept
    change LocalEnv.lookup? before.locals "bountyAttoEth"=_
    rw [repLocals]
    change rounded.lookupLocal? "bountyAttoEth"=_
    rw [kept]
    change (written.declareLocal "_sol_hoist_0" (.word 0)).lookupLocal? "bountyAttoEth"=_
    rw [lookup_declare_other _ _ _ _ (by decide)]
    change LocalEnv.lookup? written.locals "bountyAttoEth"=_
    rw [locals]
    exact B

/-- The funding middle identifies both rounded operands from its own writes
and operand declarations. -/
theorem quote_funding_middle_canonical (n t c r trace final suffix id supplied bounty price)
    (links : MathLinked t) (rejectionLinks : Inv32Rejection.Links t)
    (priceFit : price<R)
    (P : r.lookupLocal? "proposedRepPerEthPrice"=some (.word price))
    (suppliedFit : supplied<R)
    (initial : QuoteCell r id 0 0 0 0)
    (original : r.popScope.popScope.lookupLocal? "quote"=some (.memoryRef id))
    (S : r.lookupLocal? "requestedInitialAttoWeth"=some (.word supplied))
    (B : r.lookupLocal? "bountyAttoEth"=some (.word bounty))
    (run : Ordered (n+20) t c r (fundingMiddle ++ suffix) trace final) :
    ∃ (before : Runtime) (later : Interaction.Transcript) (x y : Nat),
      x=supplied ∧ y=price ∧ x<R ∧ y<R ∧ Inv03.ceilQuot (x*y) (10^18)<R ∧
      QuoteCell before id supplied (Inv03.ceilQuot (x*y) (10^18)) 0 0 ∧
      before.popScope.popScope.lookupLocal? "quote"=some (.memoryRef id) ∧
      before.lookupLocal? "bountyAttoEth"=some (.word bounty) ∧
      Ordered (n+20) t c before suffix later final := by
  obtain ⟨written,_,_,_,write,tail⟩ := ordered_head _ _ _ _ _ _ _ _ run
  obtain ⟨declared,_,_,_,declaration,tail⟩ := ordered_head _ _ _ _ _ _ _ _ tail
  obtain ⟨rounded,_,_,_,hoist,tail⟩ := ordered_head _ _ _ _ _ _ _ _ tail
  obtain ⟨before,_,later,_,repWrite,rest⟩ := ordered_head _ _ _ _ _ _ _ _ tail
  have rhs : Expr.eval c r (.castOp .uintCleanup 256 (.var "requestedInitialAttoWeth"))=
      pure (.word supplied,r) := by
    change Expr.evalFuel 3 c r _=_
    exact Inv32Guards.clean _ _ _ _ _ suppliedFit (variable_word_eval _ _ _ _ _ S)
  obtain ⟨named,cell,locals,frontier⟩ := quote_field_assignment (n+19) t c r .uintCleanup 256
    (.var "requestedInitialAttoWeth") supplied _ written id 0 0 0 0 0 supplied 0 0 0
    initial.1 initial.2.1 (Or.inl rfl) rfl rhs write
  have writtenCell : QuoteCell written id supplied 0 0 0 :=
    ⟨named,cell,by rw [frontier];exact initial.2.2⟩
  rw [Stmt.eval] at declaration
  dsimp only at declaration
  rw [Ty.defaultValue] at declaration
  cases declaration
  have declaredCell : QuoteCell (written.declareLocal "_sol_hoist_0" (.word 0)) id supplied 0 0 0 :=
    ⟨(lookup_declare_other _ _ _ _ (by decide)).trans named,cell,writtenCell.2.2⟩
  have priceRead : (written.declareLocal "_sol_hoist_0" (.word 0)).lookupLocal?
      "proposedRepPerEthPrice"=some (.word price) := by
    rw [lookup_declare_other _ _ _ _ (by decide)]
    change LocalEnv.lookup? written.locals "proposedRepPerEthPrice"=_
    rw [locals]
    exact P
  obtain ⟨x,y,actualX,actualY,hx,hy,fit,value,roundedCell,retained⟩ := quote_rounded_hoist_operands n t c _ _ rounded
    id supplied 0 0 0 price links rejectionLinks (lookup_declare_self _ _ _) hoist declaredCell
      suppliedFit priceFit priceRead
  obtain ⟨repNamed,repCell,repLocals,repFrontier⟩ := quote_field_assignment (n+19) t c rounded .uintCleanup 256
    (.castOp .uintCast 256 (.var "_sol_hoist_0")) (Inv03.ceilQuot (x*y) (10^18)) _ before
    id supplied 0 0 0 1 supplied (Inv03.ceilQuot (x*y) (10^18)) 0 0
    roundedCell.1 roundedCell.2.1 (Or.inr (Or.inl rfl)) rfl
    (hoist_rhs c rounded _ fit value) repWrite
  refine ⟨before,later,x,y,actualX,actualY,hx,hy,fit,
    ⟨repNamed,repCell,by rw [repFrontier];exact roundedCell.2.2⟩,?_,?_,rest⟩
  · have kept := retained "quote" 2 (by decide) (by decide)
    change LocalEnv.lookup? (rounded.locals.drop 2) "quote"=_ at kept
    simp only [Runtime.popScope,Runtime.lookupLocal?,List.drop_drop]
    change LocalEnv.lookup? (before.locals.drop 2) "quote"=_
    rw [repLocals,kept]
    have same : (written.declareLocal "_sol_hoist_0" (.word 0)).locals.drop 2=written.locals.drop 2 := by
      cases frames : written.locals <;> simp [Runtime.declareLocal,LocalEnv.declare,frames]
    rw [same,locals]
    simpa only [Runtime.popScope,Runtime.lookupLocal?,List.drop_drop] using original
  · have kept := retained "bountyAttoEth" 0 (by decide) (by decide)
    change rounded.lookupLocal? "bountyAttoEth"=_ at kept
    change LocalEnv.lookup? before.locals "bountyAttoEth"=_
    rw [repLocals]
    change rounded.lookupLocal? "bountyAttoEth"=_
    rw [kept]
    change (written.declareLocal "_sol_hoist_0" (.word 0)).lookupLocal? "bountyAttoEth"=_
    rw [lookup_declare_other _ _ _ _ (by decide)]
    change LocalEnv.lookup? written.locals "bountyAttoEth"=_
    rw [locals]
    exact B

/-- Feed the post-write suffix directly into quote_pre_halt. Both funding
writes and the halt-prefix arithmetic are selected from this one Ordered run. -/
theorem quote_funding_pre_halt (n t c r trace after id supplied bounty)
    (links : MathLinked t) (floorLinks : Inv32Rejection.Links t)
    (ceilLinked : Inv32Library.LinkAt t Inv48.CurrentCeilDiv.ceilKey
      [.word "a",.word "b"] [.word "_ret0"] Inv48.CurrentCeilDiv.ceilShape.value)
    (uintLinked : Inv32Library.LinkAt t Inv32Bodies.ToUint.key
      [.flag "b"] [.word "u"] Inv32Bodies.ToUint.body)
    (suppliedFit : supplied<R) (initial : QuoteCell r id 0 0 0 0)
    (original : r.popScope.popScope.lookupLocal? "quote"=some (.memoryRef id))
    (S : r.lookupLocal? "requestedInitialAttoWeth"=some (.word supplied))
    (B : r.lookupLocal? "bountyAttoEth"=some (.word bounty))
    (run : Ordered (n+20) t c r
      (fundingMiddle ++ (repCheckPrefix ++ repCheckTail.take 1)) trace after) :
    ∃ (x y : Nat) (caller returned : Runtime) (callTrace : Interaction.Transcript),
      x<R ∧ y<R ∧ Inv03.ceilQuot (x*y) (10^18)<R ∧
      ExecutesOK (Stmt.eval (n+18) t c caller
        (.internalCall ["_ret_aggregateExposureAttoEth_0"] Inv48.CurrentAggregateBody.key []))
        callTrace (.normal returned) ∧
      ∀ (env : AggregateEnvironment t c caller callTrace),
        ∃ a b, a<R ∧ b<R ∧ a*b/10000<R ∧ Inv03.ceilQuot env.value 100<R ∧
          QuoteCell after id supplied (Inv03.ceilQuot (x*y) (10^18)) (a*b/10000) 0 ∧
          after.popScope.popScope.lookupLocal? "quote"=some (.memoryRef id) ∧
          after.lookupLocal? "bountyAttoEth"=some (.word bounty) ∧
          after.lookupLocal? "exposureEscalationHaltAttoEth"=some (.word (Inv03.ceilQuot env.value 100)) := by
  obtain ⟨before,later,x,y,hx,hy,fit,cell,named,bountyRead,suffix⟩ :=
    quote_funding_middle n t c r trace after _ id supplied bounty links floorLinks suppliedFit
      initial original S B run
  obtain ⟨caller,returned,callTrace,call,derived⟩ := quote_pre_halt n t c before later after id supplied
    (Inv03.ceilQuot (x*y) (10^18)) 0 0 bounty floorLinks ceilLinked uintLinked cell named bountyRead suffix
  exact ⟨x,y,caller,returned,callTrace,hx,hy,fit,call,derived⟩

/-- The actual funding suffix reaches the aggregate cut with canonical rounded
operands, retaining its original Ordered continuation. -/
theorem quote_funding_pre_halt_canonical (n t c r trace after id supplied bounty price)
    (links : MathLinked t) (floorLinks : Inv32Rejection.Links t)
    (ceilLinked : Inv32Library.LinkAt t Inv48.CurrentCeilDiv.ceilKey
      [.word "a",.word "b"] [.word "_ret0"] Inv48.CurrentCeilDiv.ceilShape.value)
    (uintLinked : Inv32Library.LinkAt t Inv32Bodies.ToUint.key
      [.flag "b"] [.word "u"] Inv32Bodies.ToUint.body)
    (priceFit : price<R)
    (P : r.lookupLocal? "proposedRepPerEthPrice"=some (.word price))
    (suppliedFit : supplied<R) (initial : QuoteCell r id 0 0 0 0)
    (original : r.popScope.popScope.lookupLocal? "quote"=some (.memoryRef id))
    (S : r.lookupLocal? "requestedInitialAttoWeth"=some (.word supplied))
    (B : r.lookupLocal? "bountyAttoEth"=some (.word bounty))
    (run : Ordered (n+20) t c r
      (fundingMiddle ++ (repCheckPrefix ++ repCheckTail.take 1)) trace after) :
    ∃ (x y : Nat) (caller returned : Runtime) (callTrace : Interaction.Transcript),
      x=supplied ∧ y=price ∧ x<R ∧ y<R ∧ Inv03.ceilQuot (x*y) (10^18)<R ∧
      ExecutesOK (Stmt.eval (n+18) t c caller
        (.internalCall ["_ret_aggregateExposureAttoEth_0"] Inv48.CurrentAggregateBody.key []))
        callTrace (.normal returned) ∧
      ∀ (env : AggregateEnvironment t c caller callTrace),
        ∃ a b, a<R ∧ b<R ∧ a*b/10000<R ∧ Inv03.ceilQuot env.value 100<R ∧
          QuoteCell after id supplied (Inv03.ceilQuot (x*y) (10^18)) (a*b/10000) 0 ∧
          after.popScope.popScope.lookupLocal? "quote"=some (.memoryRef id) ∧
          after.lookupLocal? "bountyAttoEth"=some (.word bounty) ∧
          after.lookupLocal? "exposureEscalationHaltAttoEth"=some (.word (Inv03.ceilQuot env.value 100)) := by
  obtain ⟨before,later,x,y,actualX,actualY,hx,hy,fit,cell,named,bountyRead,suffix⟩ :=
    quote_funding_middle_canonical n t c r trace after _ id supplied bounty price links floorLinks priceFit P suppliedFit
      initial original S B run
  obtain ⟨caller,returned,callTrace,call,derived⟩ := quote_pre_halt n t c before later after id supplied
    (Inv03.ceilQuot (x*y) (10^18)) 0 0 bounty floorLinks ceilLinked uintLinked cell named bountyRead suffix
  exact ⟨x,y,caller,returned,callTrace,actualX,actualY,hx,hy,fit,call,derived⟩

/-- Allocation, successful minimum arithmetic, guard scope exit and canonical
funding all use cuts of the same production quote execution. -/
theorem quote_allocated_funding_pre_halt (fn liquidationFn minimumFn : InternalFunction)
    (caller entered final : Runtime) (saved : LocalEnv) (p supplied bounty n t c suffix trace)
    (hp : p<R) (hs : supplied<R) (hb : bounty<R)
    (params : fn.params=requestParams.take 3) (returns : fn.returns=[⟨"quote",quoteType,false⟩])
    (shape : fn.body=.block (quoteParameterNames.map parameterCleanup ++
      [.memoryLocalize quoteType "quote",.block (.block
        (.varDecl .uint256 "_sol_hoist_0" none :: minimumQuoteHoist :: minimumGuardTail) ::
        (fundingMiddle ++ (repCheckPrefix ++ repCheckTail.take 1)))] ++ suffix))
    (entry : internalCallEnter? fn [.word p,.word supplied,.word bounty] caller=some (entered,saved))
    (product : Inv32Internal.ProductLinked t) (floor : Inv32FloorCall.FloorLinked t)
    (found : t.lookup? Inv48.CurrentLiquidation.key=some liquidationFn)
    (checked : Inv48.CurrentLiquidation.bodyCheck liquidationFn=true)
    (minimumFound : t.lookup? "__internal_minimumToken1ReportAttoEthForPrice(uint256)#[SolidCore.Solidity.Ty.uint 256]"=some minimumFn)
    (minimumParams : minimumFn.params=[⟨"proposedRepPerEthPrice",.uint256,false⟩])
    (minimumReturns : minimumFn.returns=[⟨"_ret0",.uint256,false⟩])
    (minimumBody : minimumFn.body=observedMinimumBody)
    (links : MathLinked t) (rejectionLinks : Inv32Rejection.Links t)
    (maxLinked : Inv32Library.LinkAt t minimumMaxKey [.word "a",.word "b"] [.word "_ret0"] Inv48.MinimumMax.body)
    (ceilLinked : Inv32Library.LinkAt t Inv48.CurrentCeilDiv.ceilKey
      [.word "a",.word "b"] [.word "_ret0"] Inv48.CurrentCeilDiv.ceilShape.value)
    (uintLinked : Inv32Library.LinkAt t Inv32Bodies.ToUint.key
      [.flag "b"] [.word "u"] Inv32Bodies.ToUint.body)
    (run : ExecutesOK (Stmt.eval (n+100) t c entered fn.body) trace (.normal final)) :
    ∃ (r middle funded inner : Runtime) (first second suffixTrace : Interaction.Transcript),
      final=inner.popScope ∧
      Ordered (n+99) t c funded.popScope suffix suffixTrace inner ∧ 0<p ∧
      ∀ (rows : ScriptedResponder)
        (env : Inv48.MinimumDerived.Environment t {c with checked:=true} r middle rows first second),
        max (Inv48.MinimumDerived.collateralValue env)
          (Inv03.ceilQuot (Inv48.MinimumDerived.repValue env*10^18) p)≤supplied ∧
    ∃ (x y : Nat) (caller returned : Runtime) (callTrace : Interaction.Transcript),
      x=supplied ∧ y=p ∧ x<R ∧ y<R ∧ Inv03.ceilQuot (x*y) (10^18)<R ∧
      ExecutesOK (Stmt.eval (n+96) t c caller
        (.internalCall ["_ret_aggregateExposureAttoEth_0"] Inv48.CurrentAggregateBody.key []))
        callTrace (.normal returned) ∧
      ∀ (env : AggregateEnvironment t c caller callTrace),
        ∃ a b, a<R ∧ b<R ∧ a*b/10000<R ∧ Inv03.ceilQuot env.value 100<R ∧
          QuoteCell funded entered.nextMemory supplied (Inv03.ceilQuot (x*y) (10^18)) (a*b/10000) 0 ∧
          funded.popScope.popScope.lookupLocal? "quote"=some (.memoryRef entered.nextMemory) ∧
          funded.lookupLocal? "bountyAttoEth"=some (.word bounty) ∧
          funded.lookupLocal? "exposureEscalationHaltAttoEth"=some (.word (Inv03.ceilQuot env.value 100)) := by
  obtain ⟨allocated,before,after,r,middle,minInner,funded,inner,checkpoint,first,second,
    minLater,restTrace,suffixTrace,cell,outer,P,S,B,hoist,minRun,restRun,suffixRun,exit,positive,derived⟩ :=
    quote_allocated_minimum_bounded fn liquidationFn minimumFn caller entered final saved
      p supplied bounty n t c minimumGuardTail (fundingMiddle ++ (repCheckPrefix ++ repCheckTail.take 1))
      suffix trace hp hs hb params returns shape entry product floor found checked minimumFound
      minimumParams minimumReturns minimumBody links rejectionLinks maxLinked run
  refine ⟨r,middle,funded,inner,first,second,suffixTrace,exit,suffixRun,positive,?_⟩
  intro rows env
  obtain ⟨value,minimumFit,afterCell,_,suppliedRead,_,locals⟩ := derived rows env
  have atDepth (name : String) (depth : Nat) (different : name≠"_sol_hoist_0")
      (temporary : name≠"_ret_minimumToken1ReportAttoEthForPrice_0") := locals name depth different temporary
  have aliasRead : after.popScope.lookupLocal? "quote"=some (.memoryRef entered.nextMemory) := by
    have kept := atDepth "quote" 1 (by decide) (by decide)
    simpa only [Runtime.declareLocal,Runtime.pushScope,LocalEnv.declare,Runtime.popScope,
      Runtime.lookupLocal?,List.drop_succ_cons] using kept.trans cell.1
  have original : after.popScope.popScope.popScope.lookupLocal? "quote"=some (.memoryRef entered.nextMemory) := by
    have kept := atDepth "quote" 3 (by decide) (by decide)
    simpa only [Runtime.declareLocal,Runtime.pushScope,LocalEnv.declare,Runtime.popScope,
      Runtime.lookupLocal?,List.drop_succ_cons,List.drop_drop] using kept.trans outer
  have priceRead : after.popScope.lookupLocal? "proposedRepPerEthPrice"=some (.word p) := by
    have kept := atDepth "proposedRepPerEthPrice" 1 (by decide) (by decide)
    simpa only [Runtime.declareLocal,Runtime.pushScope,LocalEnv.declare,Runtime.popScope,
      Runtime.lookupLocal?,List.drop_succ_cons,lookup_push_scope] using kept.trans P
  have outerS : after.popScope.lookupLocal? "requestedInitialAttoWeth"=some (.word supplied) := by
    have kept := atDepth "requestedInitialAttoWeth" 1 (by decide) (by decide)
    simpa only [Runtime.declareLocal,Runtime.pushScope,LocalEnv.declare,Runtime.popScope,
      Runtime.lookupLocal?,List.drop_succ_cons,lookup_push_scope] using kept.trans S
  have bountyRead : after.popScope.lookupLocal? "bountyAttoEth"=some (.word bounty) := by
    have kept := atDepth "bountyAttoEth" 1 (by decide) (by decide)
    simpa only [Runtime.declareLocal,Runtime.pushScope,LocalEnv.declare,Runtime.popScope,
      Runtime.lookupLocal?,List.drop_succ_cons,lookup_push_scope] using kept.trans B
  obtain ⟨bound,initial,original,P,S,B⟩ := quote_minimum_guard_transport (n+96) t c after minLater minInner
    _ supplied p bounty entered.nextMemory minimumFit hs value afterCell aliasRead original priceRead
    suppliedRead outerS bountyRead minRun
  exact ⟨bound,quote_funding_pre_halt_canonical (n+78) t c minInner.popScope restTrace funded
    entered.nextMemory supplied bounty p links rejectionLinks ceilLinked uintLinked hp P hs
      initial original S B restRun⟩

namespace SettlementFee

def priorityRet := "_ret_initialReportPriorityFeeAttoEthPerGas_0"
def sum : Expr := .castOp .uintCleanup 256 (.castOp .uintCleanup 256
  (.binary .add (.castOp .uintCleanup 256 (.env .blockBasefee))
    (.castOp .uintCleanup 256 (.var "_sol_hoist_0"))))
def multiplier : Expr := .castOp .uintCleanup 256 (.immutable "maxSettlementBaseFeeMultiplierBps")
def divisor : Expr := .ternary (.word 1) (.word 10000) (.word 10000)
def floorHoist : Stmt := Inv32FloorHoist.code "_sol_hoist_1" sum multiplier divisor

theorem sum_eval (c : Context) (r : Runtime) (base priority : Nat)
    (baseRead : EnvWord.blockBasefee.eval c=base)
    (priorityRead : r.lookupLocal? "_sol_hoist_0"=some (.word priority))
    (baseFit : base<R) (priorityFit : priority<R) (sumFit : base+priority<R) :
    Expr.eval {c with checked:=true} r sum=pure (.word (base+priority),r) := by
  have bn : SolidCore.Solidity.Shared.norm base=base := Nat.mod_eq_of_lt baseFit
  have pn : SolidCore.Solidity.Shared.norm priority=priority := Nat.mod_eq_of_lt priorityFit
  have same : checkedAdd true base priority=checkedAdd false base priority := by
    simp only [checkedAdd,bn,pn]
    have bound : ¬wordModulus≤base+priority := Nat.not_le_of_gt sumFit
    simp only [bound,decide_false,Bool.and_false,Bool.false_eq_true,ite_false]
  have add : BinaryOp.apply true .add (.word base) (.word priority)=.ok (.word (base+priority)) := by
    have actual := Inv32CompareValues.addWord base priority baseFit priorityFit
    rw [Nat.mod_eq_of_lt sumFit] at actual
    simpa only [BinaryOp.apply,BinaryOp.applyWord,BinaryOp.preservesFixedBytesWidth,
      Value.forceAbiLazy,Bind.bind,Except.bind,same] using actual
  change Expr.evalFuel 5 {c with checked:=true} r sum=_
  apply Inv32Guards.clean _ _ _ _ _ sumFit
  apply Inv32Guards.clean _ _ _ _ _ sumFit
  apply Inv32Eval.binary _ _ _ _ (by intro h; cases h) (by intro h; cases h) _ _ (.word base) (.word priority)
  · apply Inv32Guards.clean _ _ _ _ _ baseFit
    rw [Expr.evalFuel]
    change (pure (Value.word (EnvWord.blockBasefee.eval c),r) : SolI (Value × Runtime))=_
    rw [baseRead]
    intro h; cases h
  · exact Inv32Guards.clean _ _ _ _ _ priorityFit (Inv32Guards.readWord _ _ _ _ _ priorityRead)
  · exact add

/-- The arithmetic hoist uses the observed priority local, checked addition,
the production immutable and the concrete BPS divisor. It leaves all allocated
memory and both allocation counters unchanged. -/
theorem floor_run (t : FunctionTable) (product : Inv32Internal.ProductLinked t)
    (floor : Inv32FloorCall.FloorLinked t) (n : Nat) (c : Context) (r : Runtime)
    (base priority factor : Nat)
    (baseRead : EnvWord.blockBasefee.eval c=base)
    (priorityRead : r.lookupLocal? "_sol_hoist_0"=some (.word priority))
    (factorRead : r.loadImmutableField c "maxSettlementBaseFeeMultiplierBps"=.ok (.word factor))
    (baseFit : base<R) (priorityFit : priority<R) (sumFit : base+priority<R)
    (factorFit : factor<R) (resultFit : (base+priority)*factor/10000<R) :
    Stmt.eval (n+15) t {c with checked:=true}
      (r.declareLocal "_sol_hoist_1" (.word 0)) floorHoist=
      pure (.normal (r.declareLocal "_sol_hoist_1" (.word ((base+priority)*factor/10000)))) := by
  apply Inv32FloorHoist.successAt t product floor n {c with checked:=true} r
    "_sol_hoist_1" sum multiplier divisor (base+priority) factor 10000 sumFit factorFit
    (by decide) (by decide) resultFit _ (by decide) (by decide) (by decide) (by decide)
  refine ⟨?_,?_,?_⟩
  · apply sum_eval c _ base priority baseRead _ baseFit priorityFit sumFit
    simpa [Inv32FloorHoist.start,Inv32OneArg.store,lookup_push_scope,lookup_declare_other] using priorityRead
  · change Expr.evalFuel 2 {c with checked:=true} _ multiplier=_
    apply Inv32Guards.clean _ _ _ _ _ factorFit
    rw [Expr.evalFuel]
    have read : (Inv32FloorHoist.st1 r "_sol_hoist_1" 0 (base+priority)).loadImmutableField
        {c with checked:=true} "maxSettlementBaseFeeMultiplierBps"=.ok (.word factor) := factorRead
    rw [read]
    rfl
  · rfl

def terminal : Stmt := .returnValues [
  .castOp .uintCleanup 256 (.castOp .uintCast 256 (.var "_sol_hoist_1"))]
def body : Stmt := .block [.skip,.block [
  .varDecl .uint256 "_sol_hoist_0" none,
  Inv48.MinimumScalars.scalarHoist priorityRet "_sol_hoist_0" PriorityFee.key,
  .varDecl .uint256 "_sol_hoist_1" none,floorHoist,terminal]]
def bodyCheck (fn : InternalFunction) : Bool :=
  match fn.params,fn.returns,fn.body with
  | [],[⟨"_ret0",.uint256,false⟩],.block [.skip,.block [
    .varDecl .uint256 "_sol_hoist_0" none,
    .block [.varDecl .uint256 "_ret_initialReportPriorityFeeAttoEthPerGas_0" none,
      .captureReturn ["_ret_initialReportPriorityFeeAttoEthPerGas_0"]
        (.internalCall ["_ret_initialReportPriorityFeeAttoEthPerGas_0"]
          "__internal_initialReportPriorityFeeAttoEthPerGas()#[]" []),
      .assign (.var "_sol_hoist_0") (.var "_ret_initialReportPriorityFeeAttoEthPerGas_0")],
    .varDecl .uint256 "_sol_hoist_1" none,
    .block [
      .varDecl .uint256 "_ic_arg_0" (some (.castOp .uintCleanup 256 (.castOp .uintCleanup 256
        (.binary .add (.castOp .uintCleanup 256 (.env .blockBasefee))
          (.castOp .uintCleanup 256 (.var "_sol_hoist_0")))))),
      .varDecl .uint256 "_ic_arg_1" (some (.castOp .uintCleanup 256 (.immutable "maxSettlementBaseFeeMultiplierBps"))),
      .varDecl .uint256 "_ic_arg_2" (some (.ternary (.word 1) (.word 10000) (.word 10000))),
      .varDecl .uint256 "_ret___library_Math_mulDiv_0" none,
      .captureReturn ["_ret___library_Math_mulDiv_0"]
        (.internalCall ["_ret___library_Math_mulDiv_0"]
          "__internal___library_Math_mulDiv(uint256,uint256,uint256)#[SolidCore.Solidity.Ty.uint 256, SolidCore.Solidity.Ty.uint 256, SolidCore.Solidity.Ty.uint 256]"
          [.var "_ic_arg_0",.var "_ic_arg_1",.var "_ic_arg_2"]),
      .assign (.var "_sol_hoist_1") (.var "_ret___library_Math_mulDiv_0")],
    .returnValues [.castOp .uintCleanup 256 (.castOp .uintCast 256 (.var "_sol_hoist_1"))]]] => true
  | _,_,_ => false

theorem source (fn : InternalFunction) (valid : bodyCheck fn=true) :
    fn.params=[] ∧ fn.returns=[⟨"_ret0",.uint256,false⟩] ∧ fn.body=body := by
  unfold bodyCheck at valid
  split at valid
  · exact ⟨by assumption,by assumption,by assumption⟩
  · contradiction

/-- The complete helper returns the numeric floor result and preserves the
allocated caller memory. The priority checkpoint is the actual first hoist in
this body; no terminal run or return value is assumed. -/
theorem body_run (t : FunctionTable) (product : Inv32Internal.ProductLinked t)
    (floor : Inv32FloorCall.FloorLinked t) (n : Nat) (c : Context) (r after : Runtime)
    (rows : ScriptedResponder) (base priority factor : Nat)
    (baseRead : EnvWord.blockBasefee.eval c=base)
    (priorityRun : (Stmt.eval (n+64) t {c with checked:=true}
      (r.pushScope.pushScope.declareLocal "_sol_hoist_0" (.word 0))
      (Inv48.MinimumScalars.scalarHoist priorityRet "_sol_hoist_0" PriorityFee.key)).runWith rows=
      .ok (.normal after))
    (priorityRead : after.lookupLocal? "_sol_hoist_0"=some (.word priority))
    (frame : Inv48.QuoteFrontier.Preserves r after)
    (factorRead : after.loadImmutableField c "maxSettlementBaseFeeMultiplierBps"=.ok (.word factor))
    (baseFit : base<R) (priorityFit : priority<R) (sumFit : base+priority<R)
    (factorFit : factor<R) (resultFit : (base+priority)*factor/10000<R) :
    ∃ final,
      (Stmt.eval (n+66) t {c with checked:=true} r body).runWith rows=
        .ok (.returned final [.word ((base+priority)*factor/10000)]) ∧
      Inv48.QuoteFrontier.Preserves r final := by
  let q := (base+priority)*factor/10000
  let done := after.declareLocal "_sol_hoist_1" (.word q)
  have arithmetic := floor_run t product floor (n+49) c after base priority factor
    baseRead priorityRead factorRead baseFit priorityFit sumFit factorFit resultFit
  have read : Expr.eval {c with checked:=true} done
      (.castOp .uintCleanup 256 (.castOp .uintCast 256 (.var "_sol_hoist_1")))=
      pure (.word q,done) := by
    change Expr.evalFuel 4 {c with checked:=true} done _=_
    apply Inv32Guards.clean _ _ _ _ _ resultFit
    rw [Expr.evalFuel,Inv32Guards.readWord 1 _ _ _ _ (lookup_declare_self _ _ _)]
    simp only [CurrentClone.bindPure]
    have cast : uintCast? 256 (.word q)=.ok (.word q) := by
      have norm : SolidCore.Solidity.Shared.norm q=q := Nat.mod_eq_of_lt resultFit
      simp [uintCast?,Value.forceAbiLazy,Value.asStorageWord?,norm,Bind.bind,Except.bind]
      exact resultFit
    rw [cast]
    rfl
  have returned : Stmt.eval (n+64) t {c with checked:=true} done terminal=
      pure (.returned done [.word q]) := by
    unfold terminal
    apply Inv32CompareValues.retOne
    exact read
  refine ⟨done.popScope.popScope,?_,⟨frame.frontier,frame.byteFrontier,frame.cells⟩⟩
  apply Inv48.CurrentAggregateBody.blockRun (n+65) t {c with checked:=true} r rows
    _ (.returned done.popScope [.word q])
  apply Inv48.CurrentAggregateBody.seqRun _ _ _ _ _ _ _ _ _ (by rw [Stmt.eval];rfl)
  rw [Stmt.evalList]
  rw [Inv48.CurrentAggregateBody.runWithBind]
  have inner : (Stmt.eval (n+65) t {c with checked:=true} r.pushScope
      (.block [.varDecl .uint256 "_sol_hoist_0" none,
        Inv48.MinimumScalars.scalarHoist priorityRet "_sol_hoist_0" PriorityFee.key,
        .varDecl .uint256 "_sol_hoist_1" none,floorHoist,terminal])).runWith rows=
      .ok (.returned done.popScope [.word q]) := by
    apply Inv48.CurrentAggregateBody.blockRun (n+64) _ _ _ _ _ (.returned done [.word q])
    apply Inv48.CurrentAggregateBody.seqRun _ _ _ _ _ _ _ _ _ (by rw [Stmt.eval];dsimp only;rw [Ty.defaultValue];rfl)
    apply Inv48.CurrentAggregateBody.seqRun _ _ _ _ _ _ _ _ _ priorityRun
    apply Inv48.CurrentAggregateBody.seqRun _ _ _ _ _ _ _ _ _ (by rw [Stmt.eval];dsimp only;rw [Ty.defaultValue];rfl)
    apply Inv48.CurrentAggregateBody.seqRun _ _ _ _ _ _ _ _ _ (by rw [arithmetic];rfl)
    rw [Stmt.evalList,returned]
    rfl
  rw [inner]
  rfl

/-- Instantiate the clone-backed priority hoist at the production helper's
real local names. Its returned checkpoint supplies the immutable read for the
remaining body, so the numeric and memory results share this execution. -/
theorem priority_body (t : FunctionTable) (linked : Inv48.CurrentAggregateBody.Links t)
    (product : Inv32Internal.ProductLinked t) (floor : Inv32FloorCall.FloorLinked t)
    (fn : InternalFunction) (found : t.lookup? PriorityFee.key=some fn)
    (valid : PriorityFee.bodyCheck fn=true) (n : Nat) (c : Context) (r : Runtime)
    (size : (Inv48.CurrentClone.bytes {c with checked:=true} r.pushScope.pushScope).length=141)
    (priority : Nat) (rows : ScriptedResponder) (out : CallResponse) (priorityFit : priority<R)
    (away : wordEq (Inv48.CurrentAggregateBody.poolValue {c with checked:=true}
      (PriorityFee.start {r.pushScope.pushScope with locals:=[]})) c.self=false)
    (ok : out.success=true)
    (ans : rows.answerCall? (snapshotWorld {c with checked:=true} r.state)
      (buildCallRequest {c with checked:=true} .staticcall
        (Inv48.CurrentAggregateBody.poolValue {c with checked:=true}
          (PriorityFee.start {r.pushScope.pushScope with locals:=[]})) PriorityFee.wire 0 none)=some out)
    (decoded : abiDecodeValuesExcept? [.uint256]
      ((byteArrayToBytes out.returnData).map normByte)=.ok [.word priority]) :
    ∃ (after : Runtime),
      snapshotWorld c after.state=out.postWorld ∧
      ∀ base factor,
        EnvWord.blockBasefee.eval c=base →
        after.loadImmutableField c "maxSettlementBaseFeeMultiplierBps"=.ok (.word factor) →
        base<R → base+priority<R → factor<R → (base+priority)*factor/10000<R →
        ∃ final,
          (Stmt.eval (n+66) t {c with checked:=true} r body).runWith rows=
            .ok (.returned final [.word ((base+priority)*factor/10000)]) ∧
          Inv48.QuoteFrontier.Preserves r final := by
  obtain ⟨after,actual,frame,locals,world⟩ := quote_priority_hoist t linked fn found valid
    (n+1) {c with checked:=true} r.pushScope.pushScope priorityRet "_sol_hoist_0"
    (by decide) size priority rows out priorityFit away ok ans decoded
  refine ⟨after,world,?_⟩
  intro base factor baseRead factorRead baseFit sumFit factorFit resultFit
  apply body_run t product floor n c r after rows base priority factor baseRead actual _
    ⟨frame.frontier,frame.byteFrontier,frame.cells⟩ factorRead baseFit priorityFit sumFit factorFit resultFit
  change LocalEnv.lookup? after.locals "_sol_hoist_0"=_
  rw [locals]
  exact lookup_declare_self _ _ _

end SettlementFee


theorem quote_settlement_fee_sum : type_of% SettlementFee.sum_eval := SettlementFee.sum_eval

theorem quote_settlement_fee_floor : type_of% SettlementFee.floor_run := SettlementFee.floor_run

theorem quote_settlement_fee_source : type_of% SettlementFee.source := SettlementFee.source

theorem quote_settlement_fee_body : type_of% SettlementFee.body_run := SettlementFee.body_run

theorem quote_settlement_fee_priority_body : type_of% SettlementFee.priority_body := SettlementFee.priority_body

def settlementFeeEntry (r : Runtime) : Runtime :=
  Inv48.CurrentCollateralMinimum.entered
    ((r.declareLocal "_sol_hoist_0" (.word 0)).pushScope.declareLocal feeTarget (.word 0))

/-- Instantiate the actual fee tail with the derived whole-body arithmetic.
The terminal field write and its responder compatibility belong to the same
observed suffix; no callee return or final quote tuple is supplied. -/
theorem quote_settlement_fee_tail (n t c r trace inner id a rep halt old base priority factor)
    (fn : InternalFunction) (rows : ScriptedResponder) (after : Runtime)
    (found : t.lookup? feeKey=some fn) (valid : SettlementFee.bodyCheck fn=true)
    (product : Inv32Internal.ProductLinked t) (floor : Inv32FloorCall.FloorLinked t)
    (baseRead : EnvWord.blockBasefee.eval c=base)
    (priorityRun : (Stmt.eval (n+64) t {c with checked:=true}
      ((settlementFeeEntry r).pushScope.pushScope.declareLocal "_sol_hoist_0" (.word 0))
      (Inv48.MinimumScalars.scalarHoist SettlementFee.priorityRet "_sol_hoist_0" PriorityFee.key)).runWith rows=
      .ok (.normal after))
    (priorityRead : after.lookupLocal? "_sol_hoist_0"=some (.word priority))
    (frame : Inv48.QuoteFrontier.Preserves r after)
    (factorRead : after.loadImmutableField c "maxSettlementBaseFeeMultiplierBps"=.ok (.word factor))
    (baseFit : base<R) (priorityFit : priority<R) (sumFit : base+priority<R)
    (factorFit : factor<R) (resultFit : (base+priority)*factor/10000<R)
    (initial : QuoteCell r id a rep halt old)
    (compatible : ScriptedCompatible rows trace)
    (run : Ordered (n+69) t c r feeTail trace inner) :
    inner.lookupLocal? "quote"=some (.memoryRef id) ∧
      inner.loadMemory? id=some (quoteTuple a rep halt ((base+priority)*factor/10000)) ∧
      inner.locals=(r.declareLocal "_sol_hoist_0" (.word ((base+priority)*factor/10000))).locals := by
  obtain ⟨params,returns,source⟩ := SettlementFee.source fn valid
  obtain ⟨callee,body,production⟩ := SettlementFee.body_run t product floor n c (settlementFeeEntry r)
    after rows base priority factor baseRead priorityRun priorityRead
    ⟨frame.frontier,frame.byteFrontier,frame.cells⟩ factorRead baseFit priorityFit sumFit factorFit resultFit
  apply quote_fee_tail_completed (n+66) t c r trace inner id a rep halt old
    ((base+priority)*factor/10000) fn callee rows found params returns resultFit initial.1 initial.2.1 initial.2.2
    _ ⟨production.frontier,production.byteFrontier,production.cells⟩ compatible run
  rw [source]
  exact body

/-- The concrete clone-backed priority getter and fee body execute at the
callee selected by the observed fee tail. -/
theorem quote_settlement_fee_priority_tail (t : FunctionTable) (linked : Inv48.CurrentAggregateBody.Links t)
    (product : Inv32Internal.ProductLinked t) (floor : Inv32FloorCall.FloorLinked t)
    (fn : InternalFunction) (found : t.lookup? PriorityFee.key=some fn)
    (valid : PriorityFee.bodyCheck fn=true) (n : Nat) (c : Context) (r : Runtime)
    (size : (Inv48.CurrentClone.bytes {c with checked:=true} (settlementFeeEntry r).pushScope.pushScope).length=141)
    (priority : Nat) (rows : ScriptedResponder) (out : CallResponse) (priorityFit : priority<R)
    (away : wordEq (Inv48.CurrentAggregateBody.poolValue {c with checked:=true}
      (PriorityFee.start {(settlementFeeEntry r).pushScope.pushScope with locals:=[]})) c.self=false)
    (ok : out.success=true)
    (ans : rows.answerCall? (snapshotWorld {c with checked:=true} r.state)
      (buildCallRequest {c with checked:=true} .staticcall
        (Inv48.CurrentAggregateBody.poolValue {c with checked:=true}
          (PriorityFee.start {(settlementFeeEntry r).pushScope.pushScope with locals:=[]})) PriorityFee.wire 0 none)=some out)
    (decoded : abiDecodeValuesExcept? [.uint256]
      ((byteArrayToBytes out.returnData).map normByte)=.ok [.word priority])
    (trace : Interaction.Transcript) (inner : Runtime) (id a rep halt old : Nat)
    (feeFn : InternalFunction) (feeFound : t.lookup? feeKey=some feeFn)
    (feeValid : SettlementFee.bodyCheck feeFn=true)
    (initial : QuoteCell r id a rep halt old)
    (compatible : ScriptedCompatible rows trace)
    (run : Ordered (n+69) t c r feeTail trace inner) :
    ∃ (after : Runtime),
      snapshotWorld c after.state=out.postWorld ∧
      ∀ base factor,
        EnvWord.blockBasefee.eval c=base →
        after.loadImmutableField c "maxSettlementBaseFeeMultiplierBps"=.ok (.word factor) →
        base<R → base+priority<R → factor<R → (base+priority)*factor/10000<R →
        inner.lookupLocal? "quote"=some (.memoryRef id) ∧
        inner.loadMemory? id=some (quoteTuple a rep halt ((base+priority)*factor/10000)) ∧
        inner.locals=(r.declareLocal "_sol_hoist_0" (.word ((base+priority)*factor/10000))).locals := by
  obtain ⟨after,world,derived⟩ := SettlementFee.priority_body t linked product floor fn found valid
    n c (settlementFeeEntry r) size priority rows out priorityFit away ok ans decoded
  refine ⟨after,world,?_⟩
  intro base factor baseRead factorRead baseFit sumFit factorFit resultFit
  obtain ⟨callee,body,production⟩ := derived base factor baseRead factorRead baseFit sumFit factorFit resultFit
  obtain ⟨params,returns,source⟩ := SettlementFee.source feeFn feeValid
  apply quote_fee_tail_completed (n+66) t c r trace inner id a rep halt old
    ((base+priority)*factor/10000) feeFn callee rows feeFound params returns resultFit initial.1 initial.2.1 initial.2.2
    _ ⟨production.frontier,production.byteFrontier,production.cells⟩ compatible run
  rw [source]
  exact body

/-- The pre-halt quote, maximum, width guards and concrete priority/fee tail
share one observed continuation. Remaining clone/response, immutable and
checked-arithmetic obligations are exposed at the actual post-halt runtime. -/
theorem quote_halt_guards_priority_tail (t : FunctionTable) (linked : Inv48.CurrentAggregateBody.Links t)
    (product : Inv32Internal.ProductLinked t) (floor : Inv32FloorCall.FloorLinked t)
    (fn : InternalFunction) (found : t.lookup? PriorityFee.key=some fn)
    (valid : PriorityFee.bodyCheck fn=true) (n : Nat) (c : Context) (r before : Runtime)
    (size : (Inv48.CurrentClone.bytes {c with checked:=true} (settlementFeeEntry r).pushScope.pushScope).length=141)
    (priority : Nat) (rows : ScriptedResponder) (out : CallResponse) (priorityFit : priority<R)
    (away : wordEq (Inv48.CurrentAggregateBody.poolValue {c with checked:=true}
      (PriorityFee.start {(settlementFeeEntry r).pushScope.pushScope with locals:=[]})) c.self=false)
    (ok : out.success=true)
    (ans : rows.answerCall? (snapshotWorld {c with checked:=true} r.state)
      (buildCallRequest {c with checked:=true} .staticcall
        (Inv48.CurrentAggregateBody.poolValue {c with checked:=true}
          (PriorityFee.start {(settlementFeeEntry r).pushScope.pushScope with locals:=[]})) PriorityFee.wire 0 none)=some out)
    (decoded : abiDecodeValuesExcept? [.uint256]
      ((byteArrayToBytes out.returnData).map normByte)=.ok [.word priority])
    (trace : Interaction.Transcript) (inner : Runtime) (id a rep halt old : Nat)
    (feeFn : InternalFunction) (feeFound : t.lookup? feeKey=some feeFn)
    (feeValid : SettlementFee.bodyCheck feeFn=true)
    (exposure bounty : Nat)
    (initial : QuoteCell before id a rep halt old)
    (original : before.popScope.popScope.lookupLocal? "quote"=some (.memoryRef id))
    (ha : a<R) (hr : rep<R) (hh : halt<R) (he : exposure<R) (hb : bounty<R)
    (bountyRead : before.lookupLocal? "bountyAttoEth"=some (.word bounty))
    (exposed : before.lookupLocal? "exposureEscalationHaltAttoEth"=some (.word exposure))
    (haltTrace : Interaction.Transcript)
    (halts : ExecutesOK (Stmt.eval (n+69) t c before haltMax) haltTrace (.normal r))
    (compatible : ScriptedCompatible rows trace)
    (run : Ordered (n+69) t c r (fundingGuards ++ feeTail) trace inner) :
    ∃ (after : Runtime),
      snapshotWorld c after.state=out.postWorld ∧
      ∀ base factor,
        EnvWord.blockBasefee.eval c=base →
        after.loadImmutableField c "maxSettlementBaseFeeMultiplierBps"=.ok (.word factor) →
        base<R → base+priority<R → factor<R → (base+priority)*factor/10000<R →
        inner.popScope.popScope.lookupLocal? "quote"=some (.memoryRef id) ∧
        inner.popScope.popScope.loadMemory? id=some (quoteTuple a rep (max halt exposure) ((base+priority)*factor/10000)) ∧
        a<2^128 ∧ rep<2^128 ∧ max halt exposure<2^128 ∧ bounty<2^96 := by
  obtain ⟨named,cell,locals,frontier,haltFit⟩ := quote_halt_max (n+67) t c before haltTrace r
    id a rep halt old exposure initial.1 initial.2.1 hh he exposed halts
  have outer : r.popScope.popScope.lookupLocal? "quote"=some (.memoryRef id) := by
    simpa only [Runtime.popScope,Runtime.lookupLocal?,locals] using original
  have bountyAt : r.lookupLocal? "bountyAttoEth"=some (.word bounty) := by
    simpa only [Runtime.lookupLocal?,locals] using bountyRead
  obtain ⟨guarded,guardTrace,feeTrace,split,guards,tail⟩ := ordered_split _ _ _ _ _ _ _ _ run
  obtain ⟨wa,wr,wh,wb,same⟩ := quote_funding_widths (n+68) t c r guardTrace guarded
    id a rep (max halt exposure) old bounty named cell ha hr haltFit hb bountyAt guards
  subst guarded
  have feeCompatible : ScriptedCompatible rows feeTrace := by
    intro event member
    apply compatible event
    rw [split]
    simp [member]
  obtain ⟨after,world,derived⟩ := quote_settlement_fee_priority_tail t linked product floor fn found valid
    n c r size priority rows out priorityFit away ok ans decoded feeTrace inner id a rep
    (max halt exposure) old feeFn feeFound feeValid ⟨named,cell,by rw [frontier]; exact initial.2.2⟩ feeCompatible tail
  refine ⟨after,world,?_⟩
  intro base factor baseRead factorRead baseFit sumFit factorFit resultFit
  obtain ⟨binding,stored,kept⟩ := derived base factor baseRead factorRead baseFit sumFit factorFit resultFit
  obtain ⟨binding,stored⟩ := quote_fee_two_scopes r inner id a rep (max halt exposure)
    ((base+priority)*factor/10000) kept outer stored
  exact ⟨binding,stored,wa,wr,wh,wb⟩

/-- External priority response and clone obligations at the actual fee entry.
Arithmetic and immutable reads after the response remain forward obligations. -/
structure PriorityEnvironment (n : Nat) (t : FunctionTable) (c : Context) (r : Runtime) where
  linked : Inv48.CurrentAggregateBody.Links t
  fn : InternalFunction
  found : t.lookup? PriorityFee.key=some fn
  valid : PriorityFee.bodyCheck fn=true
  size : (Inv48.CurrentClone.bytes {c with checked:=true} (settlementFeeEntry r).pushScope.pushScope).length=141
  priority : Nat
  rows : ScriptedResponder
  out : CallResponse
  priorityFit : priority<R
  away : wordEq (Inv48.CurrentAggregateBody.poolValue {c with checked:=true}
    (PriorityFee.start {(settlementFeeEntry r).pushScope.pushScope with locals:=[]})) c.self=false
  ok : out.success=true
  ans : rows.answerCall? (snapshotWorld {c with checked:=true} r.state)
    (buildCallRequest {c with checked:=true} .staticcall
      (Inv48.CurrentAggregateBody.poolValue {c with checked:=true}
        (PriorityFee.start {(settlementFeeEntry r).pushScope.pushScope with locals:=[]})) PriorityFee.wire 0 none)=some out
  decoded : abiDecodeValuesExcept? [.uint256]
    ((byteArrayToBytes out.returnData).map normByte)=.ok [.word priority]
  feeFn : InternalFunction
  feeFound : t.lookup? feeKey=some feeFn
  feeValid : SettlementFee.bodyCheck feeFn=true

/-- Allocation and both environment cuts belong to one invocation. The inner
continuation is retained until its real fee write and two scope exits. -/
theorem quote_allocated_funding_priority_terminal (fn liquidationFn minimumFn : InternalFunction)
    (caller entered final : Runtime) (saved : LocalEnv) (p supplied bounty n t c suffix trace)
    (hp : p<R) (hs : supplied<R) (hb : bounty<R)
    (params : fn.params=requestParams.take 3) (returns : fn.returns=[⟨"quote",quoteType,false⟩])
    (shape : fn.body=.block (quoteParameterNames.map parameterCleanup ++
      [.memoryLocalize quoteType "quote",.block (.block
        (.varDecl .uint256 "_sol_hoist_0" none :: minimumQuoteHoist :: minimumGuardTail) ::
        ((fundingMiddle ++ (repCheckPrefix ++ repCheckTail.take 1)) ++
          (haltMax :: fundingGuards ++ feeTail)))] ++ suffix))
    (entry : internalCallEnter? fn [.word p,.word supplied,.word bounty] caller=some (entered,saved))
    (product : Inv32Internal.ProductLinked t) (floor : Inv32FloorCall.FloorLinked t)
    (found : t.lookup? Inv48.CurrentLiquidation.key=some liquidationFn)
    (checked : Inv48.CurrentLiquidation.bodyCheck liquidationFn=true)
    (minimumFound : t.lookup? "__internal_minimumToken1ReportAttoEthForPrice(uint256)#[SolidCore.Solidity.Ty.uint 256]"=some minimumFn)
    (minimumParams : minimumFn.params=[⟨"proposedRepPerEthPrice",.uint256,false⟩])
    (minimumReturns : minimumFn.returns=[⟨"_ret0",.uint256,false⟩])
    (minimumBody : minimumFn.body=observedMinimumBody)
    (links : MathLinked t) (rejectionLinks : Inv32Rejection.Links t)
    (maxLinked : Inv32Library.LinkAt t minimumMaxKey [.word "a",.word "b"] [.word "_ret0"] Inv48.MinimumMax.body)
    (ceilLinked : Inv32Library.LinkAt t Inv48.CurrentCeilDiv.ceilKey
      [.word "a",.word "b"] [.word "_ret0"] Inv48.CurrentCeilDiv.ceilShape.value)
    (uintLinked : Inv32Library.LinkAt t Inv32Bodies.ToUint.key
      [.flag "b"] [.word "u"] Inv32Bodies.ToUint.body)
    (run : ExecutesOK (Stmt.eval (n+100) t c entered fn.body) trace (.normal final)) :
    ∃ (r middle done inner : Runtime) (first second suffixTrace : Interaction.Transcript),
      final=inner.popScope ∧
      Ordered (n+99) t c done.popScope suffix suffixTrace inner ∧ 0<p ∧
      ∀ (rows : ScriptedResponder)
        (env : Inv48.MinimumDerived.Environment t {c with checked:=true} r middle rows first second),
        max (Inv48.MinimumDerived.collateralValue env)
          (Inv03.ceilQuot (Inv48.MinimumDerived.repValue env*10^18) p)≤supplied ∧
    ∃ (x y : Nat) (caller returned checked : Runtime)
      (callTrace later : Interaction.Transcript),
      x=supplied ∧ y=p ∧ x<R ∧ y<R ∧ Inv03.ceilQuot (x*y) (10^18)<R ∧
      ExecutesOK (Stmt.eval (n+96) t c caller
        (.internalCall ["_ret_aggregateExposureAttoEth_0"] Inv48.CurrentAggregateBody.key []))
        callTrace (.normal returned) ∧
      ∀ (aggregate : AggregateEnvironment t c caller callTrace),
        ∃ a b, a<R ∧ b<R ∧
        ∀ (fee : PriorityEnvironment (n+29) t c checked),
          ScriptedCompatible fee.rows later →
          ∃ (after : Runtime),
            snapshotWorld c after.state=fee.out.postWorld ∧
            ∀ base factor,
              EnvWord.blockBasefee.eval c=base →
              after.loadImmutableField c "maxSettlementBaseFeeMultiplierBps"=.ok (.word factor) →
              base<R → base+fee.priority<R → factor<R → (base+fee.priority)*factor/10000<R →
              done.popScope.popScope.lookupLocal? "quote"=some (.memoryRef entered.nextMemory) ∧
              done.popScope.popScope.loadMemory? entered.nextMemory=some
                (quoteTuple supplied (Inv03.ceilQuot (x*y) (10^18))
                  (max (a*b/10000) (Inv03.ceilQuot aggregate.value 100))
                  ((base+fee.priority)*factor/10000)) ∧
              supplied<2^128 ∧ Inv03.ceilQuot (x*y) (10^18)<2^128 ∧
              max (a*b/10000) (Inv03.ceilQuot aggregate.value 100)<2^128 ∧ bounty<2^96 := by
  obtain ⟨allocated,before,after,r,middle,minInner,done,inner,checkpoint,first,second,
    minLater,restTrace,suffixTrace,cell,outer,P,S,B,hoist,minRun,restRun,suffixRun,exit,positive,derived⟩ :=
    quote_allocated_minimum_bounded fn liquidationFn minimumFn caller entered final saved
      p supplied bounty n t c minimumGuardTail ((fundingMiddle ++ (repCheckPrefix ++ repCheckTail.take 1)) ++
        (haltMax :: fundingGuards ++ feeTail))
      suffix trace hp hs hb params returns shape entry product floor found checked minimumFound
      minimumParams minimumReturns minimumBody links rejectionLinks maxLinked run
  refine ⟨r,middle,done,inner,first,second,suffixTrace,exit,suffixRun,positive,?_⟩
  intro rows env
  obtain ⟨value,minimumFit,afterCell,_,suppliedRead,_,locals⟩ := derived rows env
  have atDepth (name : String) (depth : Nat) (different : name≠"_sol_hoist_0")
      (temporary : name≠"_ret_minimumToken1ReportAttoEthForPrice_0") := locals name depth different temporary
  have aliasRead : after.popScope.lookupLocal? "quote"=some (.memoryRef entered.nextMemory) := by
    have kept := atDepth "quote" 1 (by decide) (by decide)
    simpa only [Runtime.declareLocal,Runtime.pushScope,LocalEnv.declare,Runtime.popScope,
      Runtime.lookupLocal?,List.drop_succ_cons] using kept.trans cell.1
  have original : after.popScope.popScope.popScope.lookupLocal? "quote"=some (.memoryRef entered.nextMemory) := by
    have kept := atDepth "quote" 3 (by decide) (by decide)
    simpa only [Runtime.declareLocal,Runtime.pushScope,LocalEnv.declare,Runtime.popScope,
      Runtime.lookupLocal?,List.drop_succ_cons,List.drop_drop] using kept.trans outer
  have priceRead : after.popScope.lookupLocal? "proposedRepPerEthPrice"=some (.word p) := by
    have kept := atDepth "proposedRepPerEthPrice" 1 (by decide) (by decide)
    simpa only [Runtime.declareLocal,Runtime.pushScope,LocalEnv.declare,Runtime.popScope,
      Runtime.lookupLocal?,List.drop_succ_cons,lookup_push_scope] using kept.trans P
  have outerS : after.popScope.lookupLocal? "requestedInitialAttoWeth"=some (.word supplied) := by
    have kept := atDepth "requestedInitialAttoWeth" 1 (by decide) (by decide)
    simpa only [Runtime.declareLocal,Runtime.pushScope,LocalEnv.declare,Runtime.popScope,
      Runtime.lookupLocal?,List.drop_succ_cons,lookup_push_scope] using kept.trans S
  have bountyRead : after.popScope.lookupLocal? "bountyAttoEth"=some (.word bounty) := by
    have kept := atDepth "bountyAttoEth" 1 (by decide) (by decide)
    simpa only [Runtime.declareLocal,Runtime.pushScope,LocalEnv.declare,Runtime.popScope,
      Runtime.lookupLocal?,List.drop_succ_cons,lookup_push_scope] using kept.trans B
  obtain ⟨bound,initial,original,P,S,B⟩ := quote_minimum_guard_transport (n+96) t c after minLater minInner
    _ supplied p bounty entered.nextMemory minimumFit hs value afterCell aliasRead original priceRead
    suppliedRead outerS bountyRead minRun
  obtain ⟨funded,preTrace,terminalTrace,split,preRun,terminalRun⟩ :=
    ordered_split _ _ _ _ _ _ _ _ restRun
  obtain ⟨checked,haltTrace,later,terminalSplit,halts,tail⟩ := ordered_head _ _ _ _ _ _ _ _ terminalRun
  obtain ⟨x,y,caller,returned,callTrace,X,Y,hx,hy,repFit,call,derived⟩ :=
    quote_funding_pre_halt_canonical (n+78) t c minInner.popScope preTrace funded
      entered.nextMemory supplied bounty p links rejectionLinks ceilLinked uintLinked hp P hs
      initial original S B preRun
  refine ⟨bound,x,y,caller,returned,checked,callTrace,later,X,Y,hx,hy,repFit,call,?_⟩
  intro aggregate
  obtain ⟨a,b,ha,hb',haltFit,exposureFit,cell,outer,bountyRead,exposed⟩ := derived aggregate
  refine ⟨a,b,ha,hb',?_⟩
  intro fee compatible
  exact quote_halt_guards_priority_tail t fee.linked product floor fee.fn fee.found fee.valid
    (n+29) c checked funded fee.size fee.priority fee.rows fee.out fee.priorityFit fee.away fee.ok
    fee.ans fee.decoded later done entered.nextMemory supplied (Inv03.ceilQuot (x*y) (10^18))
    (a*b/10000) 0 fee.feeFn fee.feeFound fee.feeValid (Inv03.ceilQuot aggregate.value 100) bounty
    cell outer hs repFit haltFit exposureFit hb bountyRead exposed haltTrace halts compatible tail

/-- All custody boundaries now have successive runtimes from one ordered
execution, including the intervening declarations and parameter construction.
Ledger semantics can be attached only to these exact pre/post worlds. -/
theorem escrow_successive_stages (n t c r body trace final prelude between gap suffix)
    (site : atPath body [8]=some (.block (prelude ++
      [escrowCreate,escrowPull] ++ between ++ [escrowRep] ++ gap ++ [escrowStart] ++ suffix)))
    (run : ExecutesOK (Stmt.eval (n+3) t c r body) trace (.normal final)) :
    ∃ (before created pulled repBefore repAfter startBefore started : Runtime)
      (createTrace pullTrace betweenTrace repTrace gapTrace startTrace : Interaction.Transcript),
      ExecutesOK (Stmt.eval (n+1) t c before escrowCreate) createTrace (.normal created) ∧
      ExecutesOK (Stmt.eval (n+1) t c created escrowPull) pullTrace (.normal pulled) ∧
      Ordered (n+1) t c pulled between betweenTrace repBefore ∧
      ExecutesOK (Stmt.eval (n+1) t c repBefore escrowRep) repTrace (.normal repAfter) ∧
      Ordered (n+1) t c repAfter gap gapTrace startBefore ∧
      ExecutesOK (Stmt.eval (n+1) t c startBefore escrowStart) startTrace (.normal started) := by
  obtain ⟨fuel,blockBefore,blockAfter,first,checkpoint,later,enough,split,selected⟩ :=
    path_normal [8] (n+3) t c r body trace final _ site run
  have same : fuel=n+2 := by simp only [List.length_cons,List.length_nil] at enough; omega
  subst fuel
  obtain ⟨inner,exit,ordered⟩ := block_ordered (n+1) t c blockBefore _ checkpoint blockAfter selected
  have flat : Ordered (n+1) t c blockBefore.pushScope
      (prelude ++ escrowCreate :: escrowPull :: (between ++ escrowRep :: (gap ++ escrowStart :: suffix))) checkpoint inner := by
    simpa only [List.append_assoc,List.cons_append,List.nil_append] using ordered
  obtain ⟨before,_,_,_,_,steps⟩ := ordered_split _ _ _ _ _ _ _ _ flat
  obtain ⟨created,createTrace,_,_,createRun,steps⟩ := ordered_head _ _ _ _ _ _ _ _ steps
  obtain ⟨pulled,pullTrace,_,_,pullRun,steps⟩ := ordered_head _ _ _ _ _ _ _ _ steps
  obtain ⟨repBefore,betweenTrace,_,_,betweenRun,steps⟩ := ordered_split _ _ _ _ _ _ _ _ steps
  obtain ⟨repAfter,repTrace,_,_,repRun,steps⟩ := ordered_head _ _ _ _ _ _ _ _ steps
  obtain ⟨startBefore,gapTrace,_,_,gapRun,steps⟩ := ordered_split _ _ _ _ _ _ _ _ steps
  obtain ⟨started,startTrace,_,_,startRun,_⟩ := ordered_head _ _ _ _ _ _ _ _ steps
  exact ⟨before,created,pulled,repBefore,repAfter,startBefore,started,
    createTrace,pullTrace,betweenTrace,repTrace,gapTrace,startTrace,
    createRun,pullRun,betweenRun,repRun,gapRun,startRun⟩

/-- An exact token-account storage observation in the current open world.
The balance mapping slot is an explicit layout obligation of the token callee. -/
def tokenLedgerWord (world : SolidCore.Solidity.Shared.OpenWorld) (token slot : Nat) : Nat :=
  match world.accounts.find? (wordToAddress token) with
  | none => 0
  | some account =>
    match account.storage.find? (wordToU256 slot) with
    | none => 0
    | some value => u256ToWord value

/-- Funding is advanced over the successive pull, REP and pre-start worlds.
External transfer/allowance semantics and intervening ledger frames remain
explicit at these exact worlds, rather than at independent token fixtures. -/
theorem escrow_successive_ledger (c : Context)
    (created pulled repBefore repAfter startBefore : Runtime)
    (collateral rep collateralSlot repSlot wethAmount repAmount : Nat)
    (pull : tokenLedgerWord (snapshotWorld c pulled.state) collateral collateralSlot=
      tokenLedgerWord (snapshotWorld c created.state) collateral collateralSlot+wethAmount)
    (beforeCollateral : tokenLedgerWord (snapshotWorld c repBefore.state) collateral collateralSlot=
      tokenLedgerWord (snapshotWorld c pulled.state) collateral collateralSlot)
    (repTransfer : tokenLedgerWord (snapshotWorld c repAfter.state) rep repSlot=
      tokenLedgerWord (snapshotWorld c repBefore.state) rep repSlot+repAmount)
    (repCollateral : tokenLedgerWord (snapshotWorld c repAfter.state) collateral collateralSlot=
      tokenLedgerWord (snapshotWorld c repBefore.state) collateral collateralSlot)
    (startCollateral : tokenLedgerWord (snapshotWorld c startBefore.state) collateral collateralSlot=
      tokenLedgerWord (snapshotWorld c repAfter.state) collateral collateralSlot)
    (startRep : tokenLedgerWord (snapshotWorld c startBefore.state) rep repSlot=
      tokenLedgerWord (snapshotWorld c repAfter.state) rep repSlot) :
    tokenLedgerWord (snapshotWorld c startBefore.state) collateral collateralSlot=
      tokenLedgerWord (snapshotWorld c created.state) collateral collateralSlot+wethAmount ∧
    tokenLedgerWord (snapshotWorld c startBefore.state) rep repSlot=
      tokenLedgerWord (snapshotWorld c repBefore.state) rep repSlot+repAmount := by
  exact ⟨startCollateral.trans (repCollateral.trans (beforeCollateral.trans pull)),startRep.trans repTransfer⟩

structure EscrowLedgerEnvironment (c : Context)
    (created pulled repBefore repAfter startBefore : Runtime)
    (collateral rep collateralSlot repSlot wethAmount repAmount : Nat) : Prop where
  pull : tokenLedgerWord (snapshotWorld c pulled.state) collateral collateralSlot=
    tokenLedgerWord (snapshotWorld c created.state) collateral collateralSlot+wethAmount
  beforeCollateral : tokenLedgerWord (snapshotWorld c repBefore.state) collateral collateralSlot=
    tokenLedgerWord (snapshotWorld c pulled.state) collateral collateralSlot
  repTransfer : tokenLedgerWord (snapshotWorld c repAfter.state) rep repSlot=
    tokenLedgerWord (snapshotWorld c repBefore.state) rep repSlot+repAmount
  repCollateral : tokenLedgerWord (snapshotWorld c repAfter.state) collateral collateralSlot=
    tokenLedgerWord (snapshotWorld c repBefore.state) collateral collateralSlot
  startCollateral : tokenLedgerWord (snapshotWorld c startBefore.state) collateral collateralSlot=
    tokenLedgerWord (snapshotWorld c repAfter.state) collateral collateralSlot
  startRep : tokenLedgerWord (snapshotWorld c startBefore.state) rep repSlot=
    tokenLedgerWord (snapshotWorld c repAfter.state) rep repSlot

/-- Ledger obligations are indexed by the very witnesses extracted from the
production invocation, including all intervening execution boundaries. -/
theorem escrow_successive_funding (n t c r body trace final prelude between gap suffix)
    (site : atPath body [8]=some (.block (prelude ++
      [escrowCreate,escrowPull] ++ between ++ [escrowRep] ++ gap ++ [escrowStart] ++ suffix)))
    (run : ExecutesOK (Stmt.eval (n+3) t c r body) trace (.normal final)) :
    ∃ (before created pulled repBefore repAfter startBefore started : Runtime)
      (createTrace pullTrace betweenTrace repTrace gapTrace startTrace : Interaction.Transcript),
      ExecutesOK (Stmt.eval (n+1) t c before escrowCreate) createTrace (.normal created) ∧
      ExecutesOK (Stmt.eval (n+1) t c created escrowPull) pullTrace (.normal pulled) ∧
      Ordered (n+1) t c pulled between betweenTrace repBefore ∧
      ExecutesOK (Stmt.eval (n+1) t c repBefore escrowRep) repTrace (.normal repAfter) ∧
      Ordered (n+1) t c repAfter gap gapTrace startBefore ∧
      ExecutesOK (Stmt.eval (n+1) t c startBefore escrowStart) startTrace (.normal started) ∧
      ∀ collateral rep collateralSlot repSlot wethAmount repAmount,
        EscrowLedgerEnvironment c created pulled repBefore repAfter startBefore
          collateral rep collateralSlot repSlot wethAmount repAmount →
        tokenLedgerWord (snapshotWorld c startBefore.state) collateral collateralSlot=
          tokenLedgerWord (snapshotWorld c created.state) collateral collateralSlot+wethAmount ∧
        tokenLedgerWord (snapshotWorld c startBefore.state) rep repSlot=
          tokenLedgerWord (snapshotWorld c repBefore.state) rep repSlot+repAmount := by
  obtain ⟨before,created,pulled,repBefore,repAfter,startBefore,started,
    createTrace,pullTrace,betweenTrace,repTrace,gapTrace,startTrace,
    createRun,pullRun,betweenRun,repRun,gapRun,startRun⟩ :=
    escrow_successive_stages n t c r body trace final prelude between gap suffix site run
  refine ⟨before,created,pulled,repBefore,repAfter,startBefore,started,
    createTrace,pullTrace,betweenTrace,repTrace,gapTrace,startTrace,
    createRun,pullRun,betweenRun,repRun,gapRun,startRun,?_⟩
  intro collateral rep collateralSlot repSlot wethAmount repAmount ledger
  exact escrow_successive_ledger c created pulled repBefore repAfter startBefore
    collateral rep collateralSlot repSlot wethAmount repAmount ledger.pull ledger.beforeCollateral
    ledger.repTransfer ledger.repCollateral ledger.startCollateral ledger.startRep

def escrowStartData : Expr :=
  match escrowStart with
  | .tryExternalCall _ _ data _ _ _ _ _ _ _ _ => data
  | _ => .word 0

def escrowStarted (c : Context) (r : Runtime) (escrow : Nat) (bytes : List Byte)
    (bounty : Nat) (out : CallResponse) : Runtime :=
  ({r with state:=adoptWorld out.postWorld c r.state}).recordExternalInteraction
    (.lowLevelCall (decodeCallResponse out .call escrow bytes bounty none))

/-- The actual caller start call uses its funded bounty, adopts its response
world, decodes reportId and copies it into the observed scalar destination. -/
theorem escrow_start_responded (n : Nat) (t : FunctionTable) (c : Context) (r : Runtime) (root addr bounty : Nat)
    (rows : ScriptedResponder) (out : EvmCompiler.Simulation.CallResponse)
    (bytes : List Byte) (E : escrowStartData.evalWithRuntimeByContext c r=.ok (.bytes bytes,r))
    (clean : bytes.map normByte=bytes)
    (read : (Expr.var "escrow").evalWithRuntimeByContext c r=.ok (.word root,r))
    (valueRead : (Expr.var "bounty").evalWithRuntimeByContext c r=.ok (.word bounty,r))
    (bountyFit : bounty<R) (fit : addr<Inv32Division.R) (size : root<Inv32Division.R) (away : wordEq root c.self=false) (ok : out.success=true)
    (ans : rows.answerCall? (snapshotWorld c r.state) (buildCallRequest c .call root bytes bounty none)=some out)
    (decoded : abiDecodeValuesExcept? [.uint256] ((byteArrayToBytes out.returnData).map normByte)=.ok [.word addr])
    (old : r.lookupLocal? "_sol_hoist_0"=some (.word 0)) (next : Runtime)
    (written : ((escrowStarted c r root bytes bounty out).withFrame [("__ext0",.word addr)]).assignLocal? "_sol_hoist_0" (.word addr)=some next) :
    (Stmt.eval (n+2) t c r escrowStart).runWith rows=.ok (.normal next.popScope) := by
  let inner := (escrowStarted c r root bytes bounty out).withFrame [("__ext0",.word addr)]
  have prior : inner.lookupLocal? "_sol_hoist_0"=some (.word 0) := old
  have copy := Inv48.CurrentAggregate.copyClean n t c inner next "_sol_hoist_0" "__ext0" 0 addr prior fit rfl written
  unfold escrowStart
  change (Stmt.eval (n+2) t c r (.tryExternalCall .call (.var "escrow") escrowStartData
    (.var "bounty") none false false [⟨"__ext0",.uint256,false⟩] [.uint 256]
    (.assign (.var "_sol_hoist_0") (.castOp .uintCleanup 256 (.var "__ext0"))) [])).runWith rows=_
  rw [Stmt.eval]
  simp only [read,valueRead,E,Value.expectWord,Value.asBytes?,show SolidCore.Solidity.Shared.norm root=root from Nat.mod_eq_of_lt size,
    clean,show SolidCore.Solidity.Shared.norm bounty=bounty from Nat.mod_eq_of_lt bountyFit,selfDispatchKindOk,away,Bool.false_and,
    Bool.not_false,Bool.and_false,Bool.false_or,Bool.false_eq_true,ite_false]
  unfold selfDispatchCall
  simp only [selfDispatchKindOk,away,Bool.and_false,Bool.false_eq_true,ite_false]
  unfold emitLowLevelCall
  simp only [Bind.bind,EvmCompiler.Simulation.Interaction.bind,SolI.runWith,ans]
  have success : (decodeCallResponse out .call root bytes bounty none).success=true := ok
  have ret : abiDecodeValuesExcept? [.uint256] ((decodeCallResponse out .call root bytes bounty none).output.map normByte)=.ok [.word addr] := decoded
  simp only [success,ite_true,List.map_cons,List.map_nil,ret]
  have accept : AbiCleanups.acceptOrUnspecified [.uint 256] [.word addr]=true := by
    simp [AbiCleanups.acceptOrUnspecified,AbiCleanups.accept,AbiCleanup.accepts,SolidCore.Solidity.Shared.norm]
    exact decide_eq_true (Nat.mod_lt addr (by decide : 0 < SolidCore.Solidity.Shared.wordModulus))
  have frame : BindingDecl.bindArgs? [⟨"__ext0",.uint256,false⟩] [.word addr]=some [("__ext0",.word addr)] := rfl
  simp only [accept,ite_true,frame]
  change SolI.runWith rows (Stmt.eval (n+1) t c inner (.assign (.var "_sol_hoist_0") (.castOp .uintCleanup 256 (.var "__ext0"))) >>= fun result =>
    pure (result.mapRuntime Runtime.popScope))=_
  rw [copy];rfl

/-- A scalar response copy preserves exactly the world adopted from start. -/
theorem escrow_start_response_world (c : Context) (r : Runtime) (escrow bounty reportId : Nat)
    (bytes : List Byte) (out : CallResponse) (next : Runtime)
    (old : r.lookupLocal? "_sol_hoist_0"=some (.word 0))
    (written : ((escrowStarted c r escrow bytes bounty out).withFrame [("__ext0",.word reportId)]).assignLocal? "_sol_hoist_0" (.word reportId)=some next) :
    snapshotWorld c next.popScope.state=out.postWorld := by
  let inner := (escrowStarted c r escrow bytes bounty out).withFrame [("__ext0",.word reportId)]
  have bound : inner.lookupLocal? "_sol_hoist_0"=some (.word 0) := old
  change inner.assignLocal? "_sol_hoist_0" (.word reportId)=some next at written
  simp only [Runtime.assignLocal?,bound,Value.coerceLike?] at written
  cases assigned : LocalEnv.assign? inner.locals "_sol_hoist_0" (.word reportId) with
  | none => simp [assigned] at written
  | some locals =>
    simp only [assigned,Option.some.injEq] at written
    subst next
    rfl

/-- The responder must identify each actual callee post-world. Immutables are
callee metadata; deployment code installation is a separate environmental
obligation and is not inferred from OpenWorld equality. -/
theorem escrow_callee_response_worlds (c constructorContext startContext : Context)
    (createCaller startCaller constructed started : Runtime)
    (args bytes : List Byte) (created : CreateResponse) (startOut : CallResponse)
    (escrow bounty : Nat)
    (constructorWorld : created.postWorld=snapshotWorld constructorContext constructed.state)
    (startWorld : startOut.postWorld=snapshotWorld startContext started.state) :
    snapshotWorld c (escrowCreated c createCaller args created).state=
      snapshotWorld constructorContext constructed.state ∧
    snapshotWorld c (escrowStarted c startCaller escrow bytes bounty startOut).state=
      snapshotWorld startContext started.state := by
  exact ⟨constructorWorld,startWorld⟩

namespace EscrowProduction

def constructor : FunctionDef :=
  { name := "__constructor",
    selector? := none,
    payable := false,
    params := [{ name := "_sponsor", ty := Ty.address, isStorageRef := false },
               { name := "_openOracle", ty := Ty.address, isStorageRef := false },
               { name := "_collateralToken", ty := Ty.address, isStorageRef := false },
               { name := "_reputationToken", ty := Ty.address, isStorageRef := false },
               { name := "_callbackGasLimit", ty := Ty.uint256, isStorageRef := false }],
    paramAbiCleanups := [AbiCleanup.none,
                         AbiCleanup.none,
                         AbiCleanup.none,
                         AbiCleanup.none,
                         AbiCleanup.uint 32],
    returns := [],
    body := Stmt.block
              [Stmt.skip,
               Stmt.skip,
               Stmt.skip,
               Stmt.skip,
               Stmt.skip,
               Stmt.skip,
               Stmt.skip,
               Stmt.skip,
               Stmt.skip,
               Stmt.skip,
               Stmt.skip,
               Stmt.skip,
               Stmt.assign
                 (LValue.var "_callbackGasLimit")
                 (Expr.castOp
                   (CastKind.uintCleanup)
                   32
                   (Expr.var "_callbackGasLimit")),
               Stmt.block
                 [Stmt.assign
                    (LValue.immutable "callbackGasLimit")
                    (Expr.castOp
                      (CastKind.uintCleanup)
                      32
                      (Expr.var "_callbackGasLimit")),
                  Stmt.assign
                    (LValue.immutable "feed")
                    (Expr.caller),
                  Stmt.assign
                    (LValue.immutable "sponsor")
                    (Expr.var "_sponsor"),
                  Stmt.assign
                    (LValue.immutable "openOracle")
                    (Expr.var "_openOracle"),
                  Stmt.assign
                    (LValue.immutable "collateralToken")
                    (Expr.var "_collateralToken"),
                  Stmt.assign
                    (LValue.immutable "reputationToken")
                    (Expr.var "_reputationToken")]],
    dispatchId? := none }

def constructorCheck (fn : FunctionDef) : Bool :=
  match fn with
  | { name := "__constructor",
      selector? := none,
      payable := false,
      params := [{ name := "_sponsor", ty := Ty.address, isStorageRef := false },
                 { name := "_openOracle", ty := Ty.address, isStorageRef := false },
                 { name := "_collateralToken", ty := Ty.address, isStorageRef := false },
                 { name := "_reputationToken", ty := Ty.address, isStorageRef := false },
                 { name := "_callbackGasLimit", ty := Ty.uint256, isStorageRef := false }],
      paramAbiCleanups := [AbiCleanup.none,
                           AbiCleanup.none,
                           AbiCleanup.none,
                           AbiCleanup.none,
                           AbiCleanup.uint 32],
      returns := [],
      body := Stmt.block
                [Stmt.skip,
                 Stmt.skip,
                 Stmt.skip,
                 Stmt.skip,
                 Stmt.skip,
                 Stmt.skip,
                 Stmt.skip,
                 Stmt.skip,
                 Stmt.skip,
                 Stmt.skip,
                 Stmt.skip,
                 Stmt.skip,
                 Stmt.assign
                   (LValue.var "_callbackGasLimit")
                   (Expr.castOp
                     (CastKind.uintCleanup)
                     32
                     (Expr.var "_callbackGasLimit")),
                 Stmt.block
                   [Stmt.assign
                      (LValue.immutable "callbackGasLimit")
                      (Expr.castOp
                        (CastKind.uintCleanup)
                        32
                        (Expr.var "_callbackGasLimit")),
                    Stmt.assign
                      (LValue.immutable "feed")
                      (Expr.caller),
                    Stmt.assign
                      (LValue.immutable "sponsor")
                      (Expr.var "_sponsor"),
                    Stmt.assign
                      (LValue.immutable "openOracle")
                      (Expr.var "_openOracle"),
                    Stmt.assign
                      (LValue.immutable "collateralToken")
                      (Expr.var "_collateralToken"),
                    Stmt.assign
                      (LValue.immutable "reputationToken")
                      (Expr.var "_reputationToken")]],
      dispatchId? := none } => true
  | _ => false

theorem constructor_source (fn : FunctionDef) (valid : constructorCheck fn=true) :
    fn=constructor := by
  unfold constructorCheck at valid
  split at valid
  · rfl
  · contradiction

def start : FunctionDef :=
  { name := "start",
    selector? := some 4260369541,
    payable := true,
    params := [{ name := "parameters",
                 ty := Ty.tuple
                         [Ty.uint256,
                          Ty.uint256,
                          Ty.address,
                          Ty.uint256,
                          Ty.uint256,
                          Ty.address,
                          Ty.uint256,
                          Ty.uint256,
                          Ty.uint256,
                          Ty.address,
                          Ty.uint256,
                          Ty.address,
                          Ty.uint256,
                          Ty.uint256,
                          Ty.uint256,
                          Ty.uint256,
                          Ty.address,
                          Ty.uint256,
                          Ty.uint256,
                          Ty.uint256],
                 isStorageRef := false }],
    paramAbiCleanups := [AbiCleanup.tuple
                           [AbiCleanup.uint 128,
                            AbiCleanup.uint 128,
                            AbiCleanup.none,
                            AbiCleanup.uint 48,
                            AbiCleanup.uint 48,
                            AbiCleanup.none,
                            AbiCleanup.uint 48,
                            AbiCleanup.uint 48,
                            AbiCleanup.uint 128,
                            AbiCleanup.none,
                            AbiCleanup.uint 96,
                            AbiCleanup.none,
                            AbiCleanup.uint 24,
                            AbiCleanup.uint 24,
                            AbiCleanup.uint 24,
                            AbiCleanup.uint 16,
                            AbiCleanup.none,
                            AbiCleanup.uint 32,
                            AbiCleanup.uint 24,
                            AbiCleanup.uint 8]],
    returns := [{ name := "_ret0", ty := Ty.uint256, isStorageRef := false }],
    body := Stmt.block
              [Stmt.skip,
               Stmt.skip,
               Stmt.block
                 [Stmt.requireStmt
                    (Expr.binary
                      (BinaryOp.boolAnd)
                      (Expr.binary
                        (BinaryOp.eq)
                        (Expr.caller)
                        (Expr.immutable "feed"))
                      (Expr.binary
                        (BinaryOp.eq)
                        (Expr.castOp
                          (CastKind.uintCleanup)
                          256
                          (Expr.storageRead
                            (StorageReadMode.ref)
                            "reportId"
                            []))
                        (Expr.word 0)))
                    (some "Report escrow already started"),
                  Stmt.block
                    [Stmt.varDecl
                       (Ty.address)
                       "_ic_arg_0"
                       (some (Expr.immutable "collateralToken")),
                     Stmt.varDecl
                       (Ty.address)
                       "_ic_arg_1"
                       (some (Expr.immutable "openOracle")),
                     Stmt.varDecl
                       (Ty.uint256)
                       "_ic_arg_2"
                       (some (Expr.castOp
                          (CastKind.uintCleanup)
                          256
                          (Expr.index
                            (Expr.var "parameters")
                            (Expr.word 0)))),
                     Stmt.captureReturn
                       []
                       (Stmt.internalCall
                         []
                         "__internal___library_SafeERC20Ops_safeApprove(address,address,uint256)#[SolidCore.Solidity.Ty.user { segments := [\"IERC20_1\"] },\n SolidCore.Solidity.Ty.address false,\n SolidCore.Solidity.Ty.uint 256]"
                         [Expr.var "_ic_arg_0",
                          Expr.var "_ic_arg_1",
                          Expr.var "_ic_arg_2"])],
                  Stmt.varDecl (Ty.bool) "_sol_hoist_0" none,
                  Stmt.tryExternalCall
                    (.call)
                    (Expr.immutable "reputationToken")
                    (Expr.encode
                      (EncodeKind.withSelector)
                      (some (Expr.word 157198259))
                      []
                      [Ty.address, Ty.uint256]
                      [Expr.immutable "openOracle",
                       Expr.castOp
                         (CastKind.uintCast)
                         128
                         (Expr.index
                           (Expr.var "parameters")
                           (Expr.word 1))])
                    (Expr.word 0)
                    none
                    false
                    false
                    [{ name := "__ext0", ty := Ty.bool, isStorageRef := false }]
                    [AbiCleanup.none]
                    (Stmt.assign
                      (LValue.var "_sol_hoist_0")
                      (Expr.var "__ext0"))
                    [],
                  Stmt.requireStmt
                    (Expr.var "_sol_hoist_0")
                    (some "Oracle REP approval failed"),
                  Stmt.tryExternalCall
                    (.call)
                    (Expr.immutable "openOracle")
                    (Expr.encode
                      (EncodeKind.withSelector)
                      (some (Expr.word 2328697050))
                      []
                      [Ty.tuple
                         [Ty.uint256,
                          Ty.uint256,
                          Ty.address,
                          Ty.uint256,
                          Ty.uint256,
                          Ty.address,
                          Ty.uint256,
                          Ty.uint256,
                          Ty.uint256,
                          Ty.address,
                          Ty.uint256,
                          Ty.address,
                          Ty.uint256,
                          Ty.uint256,
                          Ty.uint256,
                          Ty.uint256,
                          Ty.address,
                          Ty.uint256,
                          Ty.uint256,
                          Ty.uint256],
                       Ty.bool,
                       Ty.bool,
                       Ty.tuple
                         [Ty.uint256,
                          Ty.uint256,
                          Ty.uint256,
                          Ty.uint256]]
                      [Expr.var "parameters",
                       Expr.word 0,
                       Expr.word 0,
                       Expr.tuple
                         [Expr.word 0,
                          Expr.word 0,
                          Expr.word 0,
                          Expr.word 0]])
                    (Expr.callValue)
                    none
                    false
                    false
                    [{ name := "__ext0", ty := Ty.uint256, isStorageRef := false }]
                    [AbiCleanup.uint 256]
                    (Stmt.assign
                      (LValue.storage "reportId")
                      (Expr.castOp
                        (CastKind.uintCleanup)
                        256
                        (Expr.var "__ext0")))
                    [],
                  Stmt.returnValues
                    [Expr.castOp
                       (CastKind.uintCleanup)
                       256
                       (Expr.storageRead
                         (StorageReadMode.ref)
                         "reportId"
                         [])]]],
    dispatchId? := none }

def startCheck (fn : FunctionDef) : Bool :=
  match fn with
  | { name := "start",
      selector? := some 4260369541,
      payable := true,
      params := [{ name := "parameters",
                   ty := Ty.tuple
                           [Ty.uint256,
                            Ty.uint256,
                            Ty.address,
                            Ty.uint256,
                            Ty.uint256,
                            Ty.address,
                            Ty.uint256,
                            Ty.uint256,
                            Ty.uint256,
                            Ty.address,
                            Ty.uint256,
                            Ty.address,
                            Ty.uint256,
                            Ty.uint256,
                            Ty.uint256,
                            Ty.uint256,
                            Ty.address,
                            Ty.uint256,
                            Ty.uint256,
                            Ty.uint256],
                   isStorageRef := false }],
      paramAbiCleanups := [AbiCleanup.tuple
                             [AbiCleanup.uint 128,
                              AbiCleanup.uint 128,
                              AbiCleanup.none,
                              AbiCleanup.uint 48,
                              AbiCleanup.uint 48,
                              AbiCleanup.none,
                              AbiCleanup.uint 48,
                              AbiCleanup.uint 48,
                              AbiCleanup.uint 128,
                              AbiCleanup.none,
                              AbiCleanup.uint 96,
                              AbiCleanup.none,
                              AbiCleanup.uint 24,
                              AbiCleanup.uint 24,
                              AbiCleanup.uint 24,
                              AbiCleanup.uint 16,
                              AbiCleanup.none,
                              AbiCleanup.uint 32,
                              AbiCleanup.uint 24,
                              AbiCleanup.uint 8]],
      returns := [{ name := "_ret0", ty := Ty.uint256, isStorageRef := false }],
      body := Stmt.block
                [Stmt.skip,
                 Stmt.skip,
                 Stmt.block
                   [Stmt.requireStmt
                      (Expr.binary
                        (BinaryOp.boolAnd)
                        (Expr.binary
                          (BinaryOp.eq)
                          (Expr.caller)
                          (Expr.immutable "feed"))
                        (Expr.binary
                          (BinaryOp.eq)
                          (Expr.castOp
                            (CastKind.uintCleanup)
                            256
                            (Expr.storageRead
                              (StorageReadMode.ref)
                              "reportId"
                              []))
                          (Expr.word 0)))
                      (some "Report escrow already started"),
                    Stmt.block
                      [Stmt.varDecl
                         (Ty.address)
                         "_ic_arg_0"
                         (some (Expr.immutable "collateralToken")),
                       Stmt.varDecl
                         (Ty.address)
                         "_ic_arg_1"
                         (some (Expr.immutable "openOracle")),
                       Stmt.varDecl
                         (Ty.uint256)
                         "_ic_arg_2"
                         (some (Expr.castOp
                            (CastKind.uintCleanup)
                            256
                            (Expr.index
                              (Expr.var "parameters")
                              (Expr.word 0)))),
                       Stmt.captureReturn
                         []
                         (Stmt.internalCall
                           []
                           "__internal___library_SafeERC20Ops_safeApprove(address,address,uint256)#[SolidCore.Solidity.Ty.user { segments := [\"IERC20_1\"] },\n SolidCore.Solidity.Ty.address false,\n SolidCore.Solidity.Ty.uint 256]"
                           [Expr.var "_ic_arg_0",
                            Expr.var "_ic_arg_1",
                            Expr.var "_ic_arg_2"])],
                    Stmt.varDecl (Ty.bool) "_sol_hoist_0" none,
                    Stmt.tryExternalCall
                      (.call)
                      (Expr.immutable "reputationToken")
                      (Expr.encode
                        (EncodeKind.withSelector)
                        (some (Expr.word 157198259))
                        []
                        [Ty.address, Ty.uint256]
                        [Expr.immutable "openOracle",
                         Expr.castOp
                           (CastKind.uintCast)
                           128
                           (Expr.index
                             (Expr.var "parameters")
                             (Expr.word 1))])
                      (Expr.word 0)
                      none
                      false
                      false
                      [{ name := "__ext0", ty := Ty.bool, isStorageRef := false }]
                      [AbiCleanup.none]
                      (Stmt.assign
                        (LValue.var "_sol_hoist_0")
                        (Expr.var "__ext0"))
                      [],
                    Stmt.requireStmt
                      (Expr.var "_sol_hoist_0")
                      (some "Oracle REP approval failed"),
                    Stmt.tryExternalCall
                      (.call)
                      (Expr.immutable "openOracle")
                      (Expr.encode
                        (EncodeKind.withSelector)
                        (some (Expr.word 2328697050))
                        []
                        [Ty.tuple
                           [Ty.uint256,
                            Ty.uint256,
                            Ty.address,
                            Ty.uint256,
                            Ty.uint256,
                            Ty.address,
                            Ty.uint256,
                            Ty.uint256,
                            Ty.uint256,
                            Ty.address,
                            Ty.uint256,
                            Ty.address,
                            Ty.uint256,
                            Ty.uint256,
                            Ty.uint256,
                            Ty.uint256,
                            Ty.address,
                            Ty.uint256,
                            Ty.uint256,
                            Ty.uint256],
                         Ty.bool,
                         Ty.bool,
                         Ty.tuple
                           [Ty.uint256,
                            Ty.uint256,
                            Ty.uint256,
                            Ty.uint256]]
                        [Expr.var "parameters",
                         Expr.word 0,
                         Expr.word 0,
                         Expr.tuple
                           [Expr.word 0,
                            Expr.word 0,
                            Expr.word 0,
                            Expr.word 0]])
                      (Expr.callValue)
                      none
                      false
                      false
                      [{ name := "__ext0", ty := Ty.uint256, isStorageRef := false }]
                      [AbiCleanup.uint 256]
                      (Stmt.assign
                        (LValue.storage "reportId")
                        (Expr.castOp
                          (CastKind.uintCleanup)
                          256
                          (Expr.var "__ext0")))
                      [],
                    Stmt.returnValues
                      [Expr.castOp
                         (CastKind.uintCleanup)
                         256
                         (Expr.storageRead
                           (StorageReadMode.ref)
                           "reportId"
                           [])]]],
      dispatchId? := none } => true
  | _ => false

theorem start_source (fn : FunctionDef) (valid : startCheck fn=true) :
    fn=start := by
  unfold startCheck at valid
  split at valid
  · rfl
  · contradiction
end EscrowProduction

namespace EscrowProduction

private theorem bindPure {α β : Type} (a : α) (f : α → SolI β) :
    (pure a >>= f)=f a := rfl
private theorem caughtPure {α : Type} (a : α) :
    (pure a : SolI α).caught=pure (.ok a) := rfl

theorem immutable_assignment (n : Nat) (t : FunctionTable) (c : Context) (r : Runtime)
    (name : String) (expr : Expr) (value : Value) (after : Runtime)
    (rhs : Expr.eval c r expr=pure (value,r))
    (stored : r.storeImmutableField c name value=.ok after) :
    Stmt.eval (n+1) t c r (.assign (.immutable name) expr)=pure (.normal after) := by
  have resolve : (LValue.immutable name).resolveWithRuntime c r=pure (.immutable name,r) := rfl
  rw [Stmt.eval]
  simp only [LValue.wantsMemoryRefRhs,Bool.false_eq_true,ite_false,rhs,caughtPure,bindPure,resolve]
  simp only [ResolvedLValue.asStoragePath?,ResolvedLValue.write,ite_self,stored]

/-- Construction permission, actual field layout and coercion are the complete
immutable-store obligations; the resulting state is the interpreter's store. -/
theorem immutable_store (c : Context) (r : Runtime) (name : String) (ty : Ty) (value : Value)
    (construction : c.construction=true)
    (field : c.immutableField? name=some ⟨name,ty⟩)
    (coerce : ty.coerceValue? value=some value) :
    r.storeImmutableField c name value=.ok {r with state:=r.state.storeImmutable name value} := by
  simp [Runtime.storeImmutableField,construction,field,coerce,Bind.bind,Except.bind]
  rfl

def initialized (r : Runtime) (feed sponsor oracle collateral rep gas : Nat) : Runtime :=
  let first := r.state.storeImmutable "callbackGasLimit" (.word gas)
  let second := first.storeImmutable "feed" (.word feed)
  let third := second.storeImmutable "sponsor" (.word sponsor)
  let fourth := third.storeImmutable "openOracle" (.word oracle)
  let fifth := fourth.storeImmutable "collateralToken" (.word collateral)
  {r with state:=fifth.storeImmutable "reputationToken" (.word rep)}

/-- The six constructor writes initialize the actual immutable map, including
callback gas and msg.sender. Existing unrelated immutable entries are retained. -/
theorem initialized_fields (r : Runtime) (feed sponsor oracle collateral rep gas : Nat) :
    (initialized r feed sponsor oracle collateral rep gas).state.immutable? "callbackGasLimit"=some (.word gas) ∧
    (initialized r feed sponsor oracle collateral rep gas).state.immutable? "feed"=some (.word feed) ∧
    (initialized r feed sponsor oracle collateral rep gas).state.immutable? "sponsor"=some (.word sponsor) ∧
    (initialized r feed sponsor oracle collateral rep gas).state.immutable? "openOracle"=some (.word oracle) ∧
    (initialized r feed sponsor oracle collateral rep gas).state.immutable? "collateralToken"=some (.word collateral) ∧
    (initialized r feed sponsor oracle collateral rep gas).state.immutable? "reputationToken"=some (.word rep) := by
  simp only [initialized,State.immutable?,State.storeImmutable,ImmutableMap.lookup?,ImmutableMap.insertLoop]
  repeat' rw [Std.HashMap.get?_insert]
  exact ⟨rfl,rfl,rfl,rfl,rfl,rfl⟩

private theorem state_lookup (r : Runtime) (state : State) (name : String) :
    ({r with state}).lookupLocal? name=r.lookupLocal? name := rfl

private theorem immutable_local (n : Nat) (t : FunctionTable) (c : Context) (r : Runtime)
    (name source : String) (value : Nat) (construction : c.construction=true)
    (field : c.immutableField? name=some ⟨name,.address⟩)
    (read : r.lookupLocal? source=some (.word value)) :
    Stmt.eval (n+1) t c r (.assign (.immutable name) (.var source))=
      pure (.normal {r with state:=r.state.storeImmutable name (.word value)}) :=
  immutable_assignment n t c r name (.var source) (.word value) _
    (Inv32Guards.readWord 1 c r source value read)
    (immutable_store c r name .address (.word value) construction field rfl)

/-- Actual constructor execution from its bound scalar arguments. Layout and
construction permission remain explicit; all cleanups and six writes execute. -/
theorem constructor_run (fn : FunctionDef) (valid : constructorCheck fn=true)
    (n : Nat) (t : FunctionTable) (c : Context) (r : Runtime) (rows : ScriptedResponder)
    (sponsor oracle collateral rep gas : Nat) (gasFit : gas<2^32)
    (construction : c.construction=true)
    (callbackGasLimitRead : r.lookupLocal? "_callbackGasLimit"=some (.word gas))
    (sponsorRead : r.lookupLocal? "_sponsor"=some (.word sponsor))
    (openOracleRead : r.lookupLocal? "_openOracle"=some (.word oracle))
    (collateralTokenRead : r.lookupLocal? "_collateralToken"=some (.word collateral))
    (reputationTokenRead : r.lookupLocal? "_reputationToken"=some (.word rep))
    (callbackGasLimitField : c.immutableField? "callbackGasLimit"=some ⟨"callbackGasLimit",.uint256⟩)
    (feedField : c.immutableField? "feed"=some ⟨"feed",.address⟩)
    (sponsorField : c.immutableField? "sponsor"=some ⟨"sponsor",.address⟩)
    (openOracleField : c.immutableField? "openOracle"=some ⟨"openOracle",.address⟩)
    (collateralTokenField : c.immutableField? "collateralToken"=some ⟨"collateralToken",.address⟩)
    (reputationTokenField : c.immutableField? "reputationToken"=some ⟨"reputationToken",.address⟩)
    : (Stmt.eval (n+3) t c r fn.body).runWith rows=
      .ok (.normal (initialized r c.sender sponsor oracle collateral rep gas)) := by
  rw [constructor_source fn valid]
  let outer := r.pushScope
  let inner := outer.pushScope
  have gasRead : outer.lookupLocal? "_callbackGasLimit"=some (.word gas) := by
    simpa [outer,lookup_push_scope] using callbackGasLimitRead
  have assigned : outer.assignLocal? "_callbackGasLimit" (.word gas)=some outer := by
    simp only [Runtime.assignLocal?,gasRead,Value.coerceLike?]
    rw [locals_assign_same _ _ _ gasRead]
  have cleanup := Inv32Assign.scalarCast (n+1) t c outer outer "_callbackGasLimit" gas gas
    .uintCleanup 32 (.var "_callbackGasLimit") gasRead
    (Inv48.RequestFields.cleanup32_local c outer _ gas gasFit gasRead) assigned
  let r1 := {inner with state:=inner.state.storeImmutable "callbackGasLimit" (.word gas)}
  have keep1 (name : String) : r1.lookupLocal? name=inner.lookupLocal? name :=
    state_lookup inner (inner.state.storeImmutable "callbackGasLimit" (.word gas)) name
  have rhs0 : Expr.eval c inner (.castOp .uintCleanup 32 (.var "_callbackGasLimit"))=pure (.word gas,inner) := by
    apply Inv48.RequestFields.cleanup32_local _ _ _ _ gasFit
    simpa [inner,outer,lookup_push_scope] using callbackGasLimitRead
  have store0 : inner.storeImmutableField c "callbackGasLimit" (.word gas)=.ok r1 :=
    immutable_store c inner "callbackGasLimit" .uint256 (.word gas) construction callbackGasLimitField rfl
  have step0 := immutable_assignment n t c inner "callbackGasLimit" (.castOp .uintCleanup 32 (.var "_callbackGasLimit")) (.word gas) r1 rhs0 store0
  let r2 := {r1 with state:=r1.state.storeImmutable "feed" (.word c.sender)}
  have keep2 (name : String) : r2.lookupLocal? name=inner.lookupLocal? name :=
    (state_lookup r1 (r1.state.storeImmutable "feed" (.word c.sender)) name).trans (keep1 name)
  have rhs1 : Expr.eval c r1 (.caller)=pure (.word c.sender,r1) := by
    rfl
  have store1 : r1.storeImmutableField c "feed" (.word c.sender)=.ok r2 :=
    immutable_store c r1 "feed" .address (.word c.sender) construction feedField rfl
  have step1 := immutable_assignment n t c r1 "feed" (.caller) (.word c.sender) r2 rhs1 store1
  let r3 := {r2 with state:=r2.state.storeImmutable "sponsor" (.word sponsor)}
  have keep3 (name : String) : r3.lookupLocal? name=inner.lookupLocal? name :=
    (state_lookup r2 (r2.state.storeImmutable "sponsor" (.word sponsor)) name).trans (keep2 name)
  have read2 : r2.lookupLocal? "_sponsor"=some (.word sponsor) :=
    (keep2 "_sponsor").trans (by simpa only [inner,outer,lookup_push_scope] using sponsorRead)
  have step2 : Stmt.eval (n+1) t c r2 (.assign (.immutable "sponsor") (.var "_sponsor"))=
      pure (.normal r3) :=
    immutable_local n t c r2 "sponsor" "_sponsor" sponsor construction sponsorField read2
  let r4 := {r3 with state:=r3.state.storeImmutable "openOracle" (.word oracle)}
  have keep4 (name : String) : r4.lookupLocal? name=inner.lookupLocal? name :=
    (state_lookup r3 (r3.state.storeImmutable "openOracle" (.word oracle)) name).trans (keep3 name)
  have read3 : r3.lookupLocal? "_openOracle"=some (.word oracle) :=
    (keep3 "_openOracle").trans (by simpa only [inner,outer,lookup_push_scope] using openOracleRead)
  have step3 : Stmt.eval (n+1) t c r3 (.assign (.immutable "openOracle") (.var "_openOracle"))=
      pure (.normal r4) :=
    immutable_local n t c r3 "openOracle" "_openOracle" oracle construction openOracleField read3
  let r5 := {r4 with state:=r4.state.storeImmutable "collateralToken" (.word collateral)}
  have keep5 (name : String) : r5.lookupLocal? name=inner.lookupLocal? name :=
    (state_lookup r4 (r4.state.storeImmutable "collateralToken" (.word collateral)) name).trans (keep4 name)
  have read4 : r4.lookupLocal? "_collateralToken"=some (.word collateral) :=
    (keep4 "_collateralToken").trans (by simpa only [inner,outer,lookup_push_scope] using collateralTokenRead)
  have step4 : Stmt.eval (n+1) t c r4 (.assign (.immutable "collateralToken") (.var "_collateralToken"))=
      pure (.normal r5) :=
    immutable_local n t c r4 "collateralToken" "_collateralToken" collateral construction collateralTokenField read4
  let r6 := {r5 with state:=r5.state.storeImmutable "reputationToken" (.word rep)}
  have keep6 (name : String) : r6.lookupLocal? name=inner.lookupLocal? name :=
    (state_lookup r5 (r5.state.storeImmutable "reputationToken" (.word rep)) name).trans (keep5 name)
  have read5 : r5.lookupLocal? "_reputationToken"=some (.word rep) :=
    (keep5 "_reputationToken").trans (by simpa only [inner,outer,lookup_push_scope] using reputationTokenRead)
  have step5 : Stmt.eval (n+1) t c r5 (.assign (.immutable "reputationToken") (.var "_reputationToken"))=
      pure (.normal r6) :=
    immutable_local n t c r5 "reputationToken" "_reputationToken" rep construction reputationTokenField read5
  have exit : r6.popScope.popScope=initialized r c.sender sponsor oracle collateral rep gas := by
    simp only [r6,r5,r4,r3,r2,r1,inner,outer,Runtime.popScope,Runtime.pushScope,initialized]
    rfl
  rw [← exit]
  apply Inv48.CurrentAggregateBody.blockRun (n+2) t c r rows _ (.normal r6.popScope)
  apply Inv48.CurrentAggregateBody.seqRun _ _ _ _ _ _ _ _ _ (by rw [Stmt.eval]; rfl)
  apply Inv48.CurrentAggregateBody.seqRun _ _ _ _ _ _ _ _ _ (by rw [Stmt.eval]; rfl)
  apply Inv48.CurrentAggregateBody.seqRun _ _ _ _ _ _ _ _ _ (by rw [Stmt.eval]; rfl)
  apply Inv48.CurrentAggregateBody.seqRun _ _ _ _ _ _ _ _ _ (by rw [Stmt.eval]; rfl)
  apply Inv48.CurrentAggregateBody.seqRun _ _ _ _ _ _ _ _ _ (by rw [Stmt.eval]; rfl)
  apply Inv48.CurrentAggregateBody.seqRun _ _ _ _ _ _ _ _ _ (by rw [Stmt.eval]; rfl)
  apply Inv48.CurrentAggregateBody.seqRun _ _ _ _ _ _ _ _ _ (by rw [Stmt.eval]; rfl)
  apply Inv48.CurrentAggregateBody.seqRun _ _ _ _ _ _ _ _ _ (by rw [Stmt.eval]; rfl)
  apply Inv48.CurrentAggregateBody.seqRun _ _ _ _ _ _ _ _ _ (by rw [Stmt.eval]; rfl)
  apply Inv48.CurrentAggregateBody.seqRun _ _ _ _ _ _ _ _ _ (by rw [Stmt.eval]; rfl)
  apply Inv48.CurrentAggregateBody.seqRun _ _ _ _ _ _ _ _ _ (by rw [Stmt.eval]; rfl)
  apply Inv48.CurrentAggregateBody.seqRun _ _ _ _ _ _ _ _ _ (by rw [Stmt.eval]; rfl)
  apply Inv48.CurrentAggregateBody.seqRun _ _ _ _ _ _ _ _ _ (by rw [cleanup]; rfl)
  apply Inv48.CurrentAggregateBody.seqRun
  · apply Inv48.CurrentAggregateBody.blockRun (n+1) t c outer rows _ (.normal r6)
    apply Inv48.CurrentAggregateBody.seqRun _ _ _ _ _ _ _ _ _ (by rw [step0]; rfl)
    apply Inv48.CurrentAggregateBody.seqRun _ _ _ _ _ _ _ _ _ (by rw [step1]; rfl)
    apply Inv48.CurrentAggregateBody.seqRun _ _ _ _ _ _ _ _ _ (by rw [step2]; rfl)
    apply Inv48.CurrentAggregateBody.seqRun _ _ _ _ _ _ _ _ _ (by rw [step3]; rfl)
    apply Inv48.CurrentAggregateBody.seqRun _ _ _ _ _ _ _ _ _ (by rw [step4]; rfl)
    apply Inv48.CurrentAggregateBody.seqRun _ _ _ _ _ _ _ _ _ (by rw [step5]; rfl)
    rw [Stmt.evalList]
    rfl
  · rw [Stmt.evalList]
    rfl

end EscrowProduction

namespace EscrowProduction

/-- The actual ordered callee stages, including both approval boundaries. -/
def startStages : List Stmt :=
  match start.body with
  | .block [_,_,.block stages] => stages
  | _ => []

def reportTarget : Expr :=
  match (startStages[5]? : Option Stmt) with
  | some (.tryExternalCall _ target _ _ _ _ _ _ _ _ _) => target
  | _ => .word 0

def reportData : Expr :=
  match (startStages[5]? : Option Stmt) with
  | some (.tryExternalCall _ _ data _ _ _ _ _ _ _ _) => data
  | _ => .word 0

def reportStatement (target data : Expr) : Stmt :=
  .tryExternalCall .call target data .callValue none false false
    [⟨"__ext0",.uint256,false⟩] [.uint 256]
    (.assign (.storage "reportId") (.castOp .uintCleanup 256 (.var "__ext0"))) []

theorem start_report_source : startStages[5]?=some (reportStatement reportTarget reportData) := rfl

def reportReply (c : Context) (r : Runtime) (oracle : Nat) (bytes : List Byte) (out : CallResponse) : Runtime :=
  ({r with state:=adoptWorld out.postWorld c r.state}).recordExternalInteraction
    (.lowLevelCall (decodeCallResponse out .call oracle bytes c.value none))

/-- The oracle reply is decoded and written by the actual report success
handler. Token approval semantics and the oracle's own ledger update remain
external obligations; no final reportId is assumed. -/
theorem report_run (n : Nat) (t : FunctionTable) (c : Context) (r : Runtime)
    (oracle reportId : Nat) (rows : ScriptedResponder) (out : CallResponse)
    (target data : Expr) (bytes : List Byte)
    (encoded : data.evalWithRuntimeByContext c r=.ok (.bytes bytes,r))
    (clean : bytes.map normByte=bytes)
    (read : target.evalWithRuntimeByContext c r=.ok (.word oracle,r))
    (idFit : reportId<R) (oracleFit : oracle<R) (valueFit : c.value<R)
    (away : wordEq oracle c.self=false) (ok : out.success=true)
    (answer : rows.answerCall? (snapshotWorld c r.state)
      (buildCallRequest c .call oracle bytes c.value none)=some out)
    (decoded : abiDecodeValuesExcept? [.uint256]
      ((byteArrayToBytes out.returnData).map normByte)=.ok [.word reportId])
    (after : Runtime)
    (stored : Runtime.storeStorageFieldWithDeepClear c
      ((reportReply c r oracle bytes out).withFrame [("__ext0",.word reportId)]) "reportId" (.word reportId)=.ok after) :
    (Stmt.eval (n+2) t c r (reportStatement target data)).runWith rows=.ok (.normal after.popScope) := by
  let inner := (reportReply c r oracle bytes out).withFrame [("__ext0",.word reportId)]
  have rhs : Expr.eval c inner (.castOp .uintCleanup 256 (.var "__ext0"))=pure (.word reportId,inner) :=
    Inv32Guards.clean _ _ _ _ _ idFit (Inv32Guards.readWord _ _ _ _ _ rfl)
  have resolve : (LValue.storage "reportId").resolveWithRuntime c inner=pure (.storageField "reportId",inner) := rfl
  have write : Stmt.eval (n+1) t c inner
      (.assign (.storage "reportId") (.castOp .uintCleanup 256 (.var "__ext0")))=pure (.normal after) := by
    rw [Stmt.eval]
    simp only [LValue.wantsMemoryRefRhs,Bool.false_eq_true,ite_false,rhs,caughtPure,bindPure,resolve]
    simp only [ResolvedLValue.write]
    rw [show inner.storeStorageFieldWithDeepClear c "reportId" (.word reportId)=.ok after from stored]
  have value : Expr.callValue.evalWithRuntimeByContext c r=.ok (.word c.value,r) := rfl
  unfold reportStatement
  rw [Stmt.eval]
  simp only [read,value,encoded,Value.expectWord,Value.asBytes?,
    show SolidCore.Solidity.Shared.norm oracle=oracle from Nat.mod_eq_of_lt oracleFit,
    clean,show SolidCore.Solidity.Shared.norm c.value=c.value from Nat.mod_eq_of_lt valueFit,
    selfDispatchKindOk,away,Bool.false_and,Bool.not_false,Bool.and_false,Bool.false_or,Bool.false_eq_true,ite_false]
  unfold selfDispatchCall
  simp only [selfDispatchKindOk,away,Bool.and_false,Bool.false_eq_true,ite_false]
  unfold emitLowLevelCall
  simp only [Bind.bind,Interaction.bind,SolI.runWith,answer]
  have success : (decodeCallResponse out .call oracle bytes c.value none).success=true := ok
  have ret : abiDecodeValuesExcept? [.uint256]
      ((decodeCallResponse out .call oracle bytes c.value none).output.map normByte)=.ok [.word reportId] := decoded
  simp only [success,ite_true,List.map_cons,List.map_nil,ret]
  have accept : AbiCleanups.acceptOrUnspecified [.uint 256] [.word reportId]=true := by
    simp [AbiCleanups.acceptOrUnspecified,AbiCleanups.accept,AbiCleanup.accepts,SolidCore.Solidity.Shared.norm]
    exact decide_eq_true (Nat.mod_lt reportId (by decide : 0<SolidCore.Solidity.Shared.wordModulus))
  have frame : BindingDecl.bindArgs? [⟨"__ext0",.uint256,false⟩] [.word reportId]=some [("__ext0",.word reportId)] := rfl
  simp only [accept,ite_true,frame]
  change SolI.runWith rows (Stmt.eval (n+1) t c inner
    (.assign (.storage "reportId") (.castOp .uintCleanup 256 (.var "__ext0"))) >>= fun result =>
      pure (result.mapRuntime Runtime.popScope))=_
  rw [write]
  rfl

end EscrowProduction

namespace EscrowProduction

private theorem bindAssoc {α β γ : Type} (x : SolI α) (f : α → SolI β) (g : β → SolI γ) :
    ((x >>= f) >>= g)=(x >>= fun a => f a >>= g) := Interaction.bind_assoc x f g

private theorem seqAppendRun (fuel : Nat) (t : FunctionTable) (c : Context) (r next : Runtime)
    (rows : ScriptedResponder) (a b : List Stmt)
    (run : (Stmt.evalList fuel t c r a).runWith rows=.ok (.normal next)) :
    (Stmt.evalList fuel t c r (a++b)).runWith rows=(Stmt.evalList fuel t c next b).runWith rows := by
  have general (r : Runtime) (a : List Stmt) :
      Stmt.evalList fuel t c r (a++b)=(do
        match ← Stmt.evalList fuel t c r a with
        | .normal r' => Stmt.evalList fuel t c r' b
        | result => pure result) := by
    induction a generalizing r with
    | nil => simp only [List.nil_append,Stmt.evalList,bindPure]
    | cons x xs ih =>
      simp only [List.cons_append,Stmt.evalList]
      rw [bindAssoc]
      congr 1
      funext result
      cases result <;> simp only [bindPure]
      exact ih _
  rw [general,Inv48.CurrentAggregateBody.runWithBind,run]
  rfl

def startReturn : Stmt :=
  .returnValues [.castOp .uintCleanup 256 (.storageRead .ref "reportId" [])]

/-- The gate, collateral approval, REP approval and its require execute as the
actual prefix. The report handler and return then use that prefix's post-state.
This exposes, rather than replaces, the remaining approval-helper obligations. -/
theorem start_run (fn : FunctionDef) (valid : startCheck fn=true)
    (n : Nat) (t : FunctionTable) (c : Context) (r before after : Runtime)
    (rows : ScriptedResponder) (reportId : Nat) (fit : reportId<R)
    (prelude : (Stmt.evalList (n+2) t c r.pushScope.pushScope (startStages.take 5)).runWith rows=
      .ok (.normal before))
    (report : (Stmt.eval (n+2) t c before (reportStatement reportTarget reportData)).runWith rows=
      .ok (.normal after))
    (read : after.loadStorageField c "reportId"=.ok (.word reportId)) :
    (Stmt.eval (n+4) t c r fn.body).runWith rows=
      .ok (.returned after.popScope.popScope [.word reportId]) := by
  have loaded : Expr.eval c after (.storageRead .ref "reportId" [])=pure (.word reportId,after) := by
    unfold Expr.eval
    rw [Expr.evalFuel]
    simp only [read]
    rfl
  have cleaned : Expr.eval c after (.castOp .uintCleanup 256 (.storageRead .ref "reportId" []))=
      pure (.word reportId,after) := Inv32Guards.clean _ _ _ _ _ fit loaded
  have returnValues : Expr.evalReturnList c after
      [.castOp .uintCleanup 256 (.storageRead .ref "reportId" [])]=pure ([.word reportId],after) := by
    change (Expr.eval c after (.castOp .uintCleanup 256 (.storageRead .ref "reportId" [])) >>=
      fun value => pure ([value.1],value.2))=_
    rw [cleaned]
    rfl
  have returned : (Stmt.eval (n+2) t c after startReturn).runWith rows=
      .ok (.returned after [.word reportId]) := by
    change (Stmt.eval (n+2) t c after
      (.returnValues [.castOp .uintCleanup 256 (.storageRead .ref "reportId" [])])).runWith rows=_
    rw [Stmt.eval]
    dsimp only
    rw [returnValues]
    rfl
  have inner : (Stmt.evalList (n+2) t c r.pushScope.pushScope startStages).runWith rows=
      .ok (.returned after [.word reportId]) := by
    have shape : startStages=startStages.take 5 ++ [reportStatement reportTarget reportData,startReturn] := rfl
    rw [shape,seqAppendRun _ _ _ _ _ _ _ _ prelude]
    apply Inv48.CurrentAggregateBody.seqRun _ _ _ _ _ _ _ _ _ report
    rw [Stmt.evalList,Inv48.CurrentAggregateBody.runWithBind,returned]
    rfl
  rw [start_source fn valid]
  change (Stmt.eval (n+4) t c r (.block [.skip,.skip,.block startStages])).runWith rows=_
  apply Inv48.CurrentAggregateBody.blockRun (n+3) t c r rows _ (.returned after.popScope [.word reportId])
  apply Inv48.CurrentAggregateBody.seqRun _ _ _ _ _ _ _ _ _ (by rw [Stmt.eval]; rfl)
  apply Inv48.CurrentAggregateBody.seqRun _ _ _ _ _ _ _ _ _ (by rw [Stmt.eval]; rfl)
  have innerBlock := Inv48.CurrentAggregateBody.blockRun (n+2) t c r.pushScope rows startStages _ inner
  rw [Stmt.evalList,Inv48.CurrentAggregateBody.runWithBind,innerBlock]
  rfl

end EscrowProduction

namespace EscrowProduction

def constructorLayout (c : Context) : Bool :=
  match c.immutableField? "callbackGasLimit",c.immutableField? "feed",c.immutableField? "sponsor",
      c.immutableField? "openOracle",c.immutableField? "collateralToken",c.immutableField? "reputationToken" with
  | some ⟨"callbackGasLimit",.uint256⟩,some ⟨"feed",.address⟩,some ⟨"sponsor",.address⟩,
      some ⟨"openOracle",.address⟩,some ⟨"collateralToken",.address⟩,some ⟨"reputationToken",.address⟩ => true
  | _,_,_,_,_,_ => false

theorem constructor_layout (c : Context) (valid : constructorLayout c=true) :
    c.immutableField? "callbackGasLimit"=some ⟨"callbackGasLimit",.uint256⟩ ∧
    c.immutableField? "feed"=some ⟨"feed",.address⟩ ∧
    c.immutableField? "sponsor"=some ⟨"sponsor",.address⟩ ∧
    c.immutableField? "openOracle"=some ⟨"openOracle",.address⟩ ∧
    c.immutableField? "collateralToken"=some ⟨"collateralToken",.address⟩ ∧
    c.immutableField? "reputationToken"=some ⟨"reputationToken",.address⟩ := by
  unfold constructorLayout at valid
  split at valid
  · exact ⟨by assumption,by assumption,by assumption,by assumption,by assumption,by assumption⟩
  · contradiction

end EscrowProduction

namespace EscrowProduction

/-- A return-free callee prefix must finish normally before the returning
suffix can run; this recovers executions, rather than assuming approvals. -/
private theorem returnedPrefix (fuel t c r) (prelude suffix : List Stmt) (trace final values)
    (free : prelude.all escrowNoReturn=true)
    (run : ExecutesOK (Stmt.evalList fuel t c r (prelude ++ suffix)) trace (.returned final values)) :
    ∃ before first later, trace=first ++ later ∧ Ordered fuel t c r prelude first before ∧
      ExecutesOK (Stmt.evalList fuel t c before suffix) later (.returned final values) := by
  induction prelude generalizing r trace with
  | nil => exact ⟨r,[],trace,rfl,.nil _,run⟩
  | cons stmt rest ih =>
    simp only [List.all_cons,Bool.and_eq_true] at free
    rw [List.cons_append,Stmt.evalList] at run
    obtain ⟨result,first,later,split,step,tail⟩ := normal_bind _ _ _ _ run
    cases result with
    | normal mid =>
      obtain ⟨before,a,b,partition,prior,last⟩ := ih mid later free.2 tail
      exact ⟨before,first ++ a,b,by rw [split,partition,List.append_assoc],.cons step prior,last⟩
    | returned mid raw => exact False.elim (escrow_never_returns fuel t c r stmt first mid raw free.1 step)
    | _ => cases tail

private theorem singleReturned (fuel t c r stmt trace final values)
    (run : ExecutesOK (Stmt.evalList fuel t c r [stmt]) trace (.returned final values)) :
    ExecutesOK (Stmt.eval fuel t c r stmt) trace (.returned final values) := by
  rw [Stmt.evalList] at run
  obtain ⟨result,first,later,split,step,tail⟩ := normal_bind _ _ _ _ run
  cases result with
  | normal mid => simp only [Stmt.evalList] at tail; cases tail
  | returned mid raw =>
    cases tail
    simp only [List.append_nil] at split
    subst trace
    exact step
  | _ => cases tail

/-- Both approval stages and the oracle report are normal subexecutions of
this exact returned start invocation. The storage return is retained as its
actual suffix, and both surrounding scope exits are explicit. -/
theorem start_observed (fn : FunctionDef) (valid : startCheck fn=true)
    (n t c r trace final values)
    (run : ExecutesOK (Stmt.eval (n+4) t c r fn.body) trace (.returned final values)) :
    ∃ (outer inner before : Runtime) (first later : Interaction.Transcript),
      final=outer.popScope ∧ outer=inner.popScope ∧ trace=first ++ later ∧
      Ordered (n+2) t c r.pushScope.pushScope (startStages.take 6) first before ∧
      ExecutesOK (Stmt.eval (n+2) t c before startReturn) later (.returned inner values) := by
  rw [start_source fn valid] at run
  obtain ⟨outer,exit,body⟩ := block_returned (n+3) t c r _ trace final values run
  obtain ⟨before,first,later,split,skips,tail⟩ := returnedPrefix (n+3) t c r.pushScope
    [.skip,.skip] [.block startStages] trace outer values (by simp [escrowNoReturn]) body
  cases skips with
  | cons skip rest =>
    rw [Stmt.eval] at skip
    cases skip
    cases rest with
    | cons skip rest =>
      rw [Stmt.eval] at skip
      cases skip
      cases rest
      simp only [List.nil_append] at split
      subst later
      have block := singleReturned (n+3) t c r.pushScope (.block startStages) trace outer values tail
      obtain ⟨inner,innerExit,stages⟩ := block_returned (n+2) t c r.pushScope startStages trace outer values block
      have shape : startStages=startStages.take 6 ++ [startReturn] := rfl
      rw [shape] at stages
      obtain ⟨before,first,later,split,prior,last⟩ := returnedPrefix (n+2) t c r.pushScope.pushScope
        (startStages.take 6) [startReturn] trace inner values (by simp [startStages,start,escrowNoReturn]) stages
      exact ⟨outer,inner,before,first,later,exit,innerExit,split,prior,
        singleReturned (n+2) t c before startReturn later inner values last⟩

end EscrowProduction

theorem escrow_production_start_observed : type_of% EscrowProduction.start_observed :=
  EscrowProduction.start_observed

namespace EscrowProduction

def reportField : StorageField :=
  {name:="reportId",slot:=0,ty?:=some .uint256,layout?:=some (.scalar .uint256)}

def reportStored (r : Runtime) (reportId : Nat) : Runtime :=
  {r with state:=r.state.storeSlot 0 reportId}

/-- The actual scalar reportId field writes slot zero and reads that same
value back. Layout is explicit; no successful store or final-value premise is
required when instantiating the oracle report handler. -/
theorem report_storage (c : Context) (r : Runtime) (reportId : Nat) (fit : reportId<R)
    (layout : c.storageField? "reportId"=some reportField) :
    r.storeStorageFieldWithDeepClear c "reportId" (.word reportId)=.ok (reportStored r reportId) ∧
    (reportStored r reportId).loadStorageField c "reportId"=.ok (.word reportId) := by
  have materialized : r.storageMaterializedValue (.word reportId)=.ok (.word reportId) := by
    simp [Runtime.storageMaterializedValue,Runtime.derefMemoryValueDeep,Runtime.derefMemoryValueWithFuel]
  have normalized : SolidCore.Solidity.Shared.norm reportId=reportId := Nat.mod_eq_of_lt fit
  constructor
  · simp [Runtime.storeStorageFieldWithDeepClear,layout,reportField,materialized,
      Runtime.storeStorageField,coerceStorageWordAs,Value.forceAbiLazy,Ty.coerceValue?,
      Value.asStorageWord?,State.storeFieldWord,StorageField.isPacked,State.storeFieldSlot,
      reportStored,normalized,Bind.bind,Except.bind]
  · simp [Runtime.loadStorageField,layout,reportField,reportStored,StorageField.storageValueFromWord?,
      Ty.storageValueFromWord?,State.loadFieldWord,StorageField.isPacked,State.loadFieldSlot,
      State.loadSlot,State.storeSlot,StorageMap.lookup?,StorageMap.insertLoop,normalized,
      ]

end EscrowProduction

namespace EscrowProduction

def reportLayout (c : Context) : Bool :=
  match c.storageField? "reportId" with
  | some { name := "reportId", slot := 0, ty? := some .uint256, layout? := some (.scalar .uint256),
           transient := false, packedOffset := 0, packedBytes := 32, packedSigned := false } => true
  | _ => false

theorem report_layout (c : Context) (valid : reportLayout c=true) :
    c.storageField? "reportId"=some reportField := by
  unfold reportLayout at valid
  split at valid
  · assumption
  · contradiction

end EscrowProduction

theorem escrow_production_report_layout : type_of% EscrowProduction.report_layout :=
  EscrowProduction.report_layout

theorem escrow_production_report_storage : type_of% EscrowProduction.report_storage :=
  EscrowProduction.report_storage

theorem escrow_production_immutable_layout : type_of% EscrowProduction.constructor_layout :=
  EscrowProduction.constructor_layout

theorem escrow_production_immutable_assignment : type_of% EscrowProduction.immutable_assignment := EscrowProduction.immutable_assignment

theorem escrow_production_immutable_store : type_of% EscrowProduction.immutable_store := EscrowProduction.immutable_store

theorem escrow_production_initialized_fields : type_of% EscrowProduction.initialized_fields := EscrowProduction.initialized_fields

theorem escrow_production_constructor_run : type_of% EscrowProduction.constructor_run := EscrowProduction.constructor_run

theorem escrow_production_report_run : type_of% EscrowProduction.report_run := EscrowProduction.report_run

theorem escrow_production_start_run : type_of% EscrowProduction.start_run := EscrowProduction.start_run

theorem escrow_production_constructor_source : type_of% EscrowProduction.constructor_source :=
  EscrowProduction.constructor_source

theorem escrow_production_start_source : type_of% EscrowProduction.start_source :=
  EscrowProduction.start_source

end Inv48.NormalCapture
#print axioms Inv48.NormalCapture.quote_enter_localized
#print axioms Inv48.NormalCapture.prefix_call_finished
#print axioms Inv48.NormalCapture.escrow_block_finished
#print axioms Inv48.NormalCapture.quote_to_escrow_finished
#print axioms Inv48.NormalCapture.finished_escrow_entry

#print axioms Inv48.NormalCapture.quote_body_allocation

#print axioms Inv48.NormalCapture.allocation_source
#eval do
  match SolidCore.Solidity.TypeCheck.CheckedInput.contract
      SolidCore.Solidity.Target77_2.importedSourceUnit "SharedPoolPriceFeed" with
  | .error _ => IO.println (reprStr "FAIL quote allocation translation")
  | .ok model => match model.core.table.lookup? Inv48.MainExecution.quoteKey with
    | none => IO.println (reprStr "FAIL quote allocation lookup")
    | some fn => do
      IO.println (reprStr (if Inv48.NormalCapture.allocationSite fn.body then
        "CURRENT_QUOTE_ALLOCATION_PASS" else "FAIL quote allocation prelude"))
      IO.println (reprStr (if Inv48.NormalCapture.haltMaxSite fn.body then
        "CURRENT_QUOTE_HALT_MAX_PASS" else "FAIL quote halt maximum"))
      IO.println (reprStr (if Inv48.NormalCapture.feeSite fn.body then
        "CURRENT_QUOTE_FEE_TAIL_PASS" else "FAIL quote fee tail"))
      match model.core.table.lookup? Inv48.RequestExecution.escrowKey with
      | none => IO.println (reprStr "FAIL escrow stage lookup")
      | some escrow => do
        IO.println (reprStr (if Inv48.NormalCapture.escrowCompositionSite escrow.body &&
            Inv48.NormalCapture.escrowNoReturn escrow.body then "CURRENT_ESCROW_STAGES_PASS"
            else "FAIL escrow stage composition"))
        IO.println (reprStr (if Inv48.NormalCapture.escrowCreateSite escrow.body &&
            Inv48.NormalCapture.escrowPullSite escrow.body && Inv48.NormalCapture.escrowRepSite escrow.body &&
            Inv48.NormalCapture.escrowStartSite escrow.body then "CURRENT_ESCROW_EFFECT_SITES_PASS"
            else "FAIL escrow effect source sites"))

#print axioms Inv48.NormalCapture.quote_then_escrow_finished
#print axioms Inv48.NormalCapture.request_quote_escrow_finished

#print axioms Inv48.NormalCapture.request_quote_allocation

#print axioms Inv48.NormalCapture.quote_fee_write
#print axioms Inv48.NormalCapture.quote_fee_assignment
#print axioms Inv48.NormalCapture.quote_fee_helper_return
#print axioms Inv48.NormalCapture.quote_fee_scope_exit

#print axioms Inv48.NormalCapture.fee_source

#print axioms Inv48.NormalCapture.quote_fee_observed
#print axioms Inv48.NormalCapture.finished_escrow_normal

#print axioms Inv48.NormalCapture.quote_fee_tail_completed

#print axioms Inv48.NormalCapture.quote_width_from_cell

#print axioms Inv48.NormalCapture.quote_bounty_width
#print axioms Inv48.NormalCapture.quote_funding_widths

#print axioms Inv48.NormalCapture.finished_escrow_stages

#print axioms Inv48.NormalCapture.quote_fee_two_scopes
#print axioms Inv48.NormalCapture.escrow_composition_source

#print axioms Inv48.NormalCapture.quote_terminal_completed
#print axioms Inv48.NormalCapture.quote_terminal_escrow_join

#print axioms Inv48.NormalCapture.escrow_never_returns
#print axioms Inv48.NormalCapture.escrow_finish_refines_normal

#print axioms Inv48.NormalCapture.quote_field_write
#print axioms Inv48.NormalCapture.quote_field_assignment

#print axioms Inv48.NormalCapture.quote_halt_max

#print axioms Inv48.NormalCapture.quote_halt_terminal

#print axioms Inv48.NormalCapture.halt_max_source
#print axioms Inv48.NormalCapture.quote_halt_observed

#print axioms Inv48.NormalCapture.escrow_create_source

#print axioms Inv48.NormalCapture.escrow_pull_source

#print axioms Inv48.NormalCapture.escrow_rep_source

#print axioms Inv48.NormalCapture.escrow_start_source

#print axioms Inv48.NormalCapture.escrow_stage_observed
#print axioms Inv48.NormalCapture.escrow_effects_observed

#print axioms Inv48.NormalCapture.finished_escrow_effects

#print axioms Inv48.NormalCapture.quote_scalar_return_frame

#print axioms Inv48.NormalCapture.quote_word_assignment_frame

#print axioms Inv48.NormalCapture.quote_pop_scope_frame

#print axioms Inv48.NormalCapture.quote_scalar_hoist_exit

#print axioms Inv48.NormalCapture.quote_rounded_hoist_frame

#print axioms Inv48.NormalCapture.quote_floor_hoist_frame

#print axioms Inv48.NormalCapture.quote_ceil_hoist_frame

#print axioms Inv48.NormalCapture.quote_aggregate_hoist_frame

#print axioms Inv48.NormalCapture.quote_aggregate_base_frame

#print axioms Inv48.NormalCapture.quote_scalar_hoist_value

#print axioms Inv48.NormalCapture.quote_rounded_hoist_complete

#print axioms Inv48.NormalCapture.quote_floor_hoist_complete

#print axioms Inv48.NormalCapture.quote_ceil_hoist_complete

#print axioms Inv48.NormalCapture.quote_scalar_hoist_locals

#print axioms Inv48.NormalCapture.quote_minimum_call_cell

#print axioms Inv48.NormalCapture.quote_floor_halt_write

#print axioms Inv48.NormalCapture.quote_aggregate_hoist_complete

#print axioms Inv48.NormalCapture.escrow_creation_tree

#print axioms Inv48.NormalCapture.escrow_creation_success

#print axioms Inv48.NormalCapture.quote_minimum_call_complete

#print axioms Inv48.NormalCapture.quote_minimum_hoist_complete

#print axioms Inv48.NormalCapture.quote_body_allocation_inputs

#print axioms Inv48.NormalCapture.quote_allocated_minimum

#print axioms Inv48.NormalCapture.quote_clean_declaration
#print axioms Inv48.NormalCapture.quote_ceil_hoist_canonical

#print axioms Inv48.NormalCapture.quote_pre_halt

#print axioms Inv48.NormalCapture.quote_priority_source
#print axioms Inv48.NormalCapture.quote_priority_body_frame

#print axioms Inv48.NormalCapture.quote_pre_halt_terminal

#print axioms Inv48.NormalCapture.escrow_creation_arguments
#print axioms Inv48.NormalCapture.escrow_creation_source_tree

#eval match SolidCore.Solidity.TypeCheck.CheckedInput.contract
    SolidCore.Solidity.Target77_2.importedSourceUnit "SharedPoolPriceFeed" with
  | .error _ => "FAIL priority getter translation"
  | .ok model => match model.core.table.lookup? Inv48.NormalCapture.PriorityFee.key with
    | none => "FAIL priority getter registration"
    | some fn => if Inv48.NormalCapture.PriorityFee.bodyCheck fn then "CURRENT_PRIORITY_FEE_BODY_PASS"
        else "FAIL priority getter body"


#print axioms Inv48.NormalCapture.escrow_constructor_encoding
#print axioms Inv48.NormalCapture.escrow_creation_encoded_tree

#print axioms Inv48.NormalCapture.escrow_creation_responded

#print axioms Inv48.NormalCapture.quote_priority_hoist

#print axioms Inv48.NormalCapture.quote_allocated_minimum_suffix
#print axioms Inv48.NormalCapture.quote_settlement_fee_sum
#print axioms Inv48.NormalCapture.quote_settlement_fee_floor
#print axioms Inv48.NormalCapture.quote_settlement_fee_source
#print axioms Inv48.NormalCapture.quote_settlement_fee_body
#print axioms Inv48.NormalCapture.quote_settlement_fee_priority_body
#eval do
  match SolidCore.Solidity.TypeCheck.CheckedInput.contract
      SolidCore.Solidity.Target77_2.importedSourceUnit "SharedPoolPriceFeed" with
  | .error _ => IO.println (reprStr "FAIL settlement fee translation")
  | .ok model => match model.core.table.lookup? Inv48.NormalCapture.feeKey with
    | none => IO.println (reprStr "FAIL settlement fee lookup")
    | some fn => IO.println (reprStr (if Inv48.NormalCapture.SettlementFee.bodyCheck fn then
        "CURRENT_SETTLEMENT_FEE_BODY_PASS" else "FAIL settlement fee source body"))

#print axioms Inv48.NormalCapture.quote_minimum_guard

#print axioms Inv48.NormalCapture.quote_funding_middle
#print axioms Inv48.NormalCapture.quote_funding_pre_halt

#print axioms Inv48.NormalCapture.quote_settlement_fee_tail

#print axioms Inv48.NormalCapture.quote_allocated_minimum_transport

#print axioms Inv48.NormalCapture.quote_minimum_guard_transport

#print axioms Inv48.NormalCapture.quote_rounded_hoist_operands

#print axioms Inv48.NormalCapture.quote_funding_middle_canonical

#print axioms Inv48.NormalCapture.quote_minimum_pair_bounded

#print axioms Inv48.NormalCapture.quote_minimum_whole_bounded

#print axioms Inv48.NormalCapture.quote_minimum_call_bounded

#print axioms Inv48.NormalCapture.quote_minimum_hoist_bounded

#print axioms Inv48.NormalCapture.quote_allocated_minimum_bounded

#print axioms Inv48.NormalCapture.quote_funding_pre_halt_canonical

#print axioms Inv48.NormalCapture.quote_allocated_funding_pre_halt

#print axioms Inv48.NormalCapture.quote_settlement_fee_priority_tail
#print axioms Inv48.NormalCapture.quote_halt_guards_priority_tail
#print axioms Inv48.NormalCapture.quote_allocated_funding_priority_terminal
#print axioms Inv48.NormalCapture.escrow_successive_stages
#print axioms Inv48.NormalCapture.escrow_start_responded
#print axioms Inv48.NormalCapture.escrow_start_response_world
#print axioms Inv48.NormalCapture.escrow_callee_response_worlds
#print axioms Inv48.NormalCapture.escrow_successive_ledger
#print axioms Inv48.NormalCapture.escrow_successive_funding
#print axioms Inv48.NormalCapture.escrow_production_immutable_layout
#print axioms Inv48.NormalCapture.escrow_production_immutable_assignment
#print axioms Inv48.NormalCapture.escrow_production_immutable_store
#print axioms Inv48.NormalCapture.escrow_production_initialized_fields
#print axioms Inv48.NormalCapture.escrow_production_constructor_run
#print axioms Inv48.NormalCapture.escrow_production_report_run
#print axioms Inv48.NormalCapture.escrow_production_report_storage
#print axioms Inv48.NormalCapture.escrow_production_report_layout
#print axioms Inv48.NormalCapture.escrow_production_start_run
#print axioms Inv48.NormalCapture.escrow_production_start_observed

#print axioms Inv48.NormalCapture.escrow_production_constructor_source
#print axioms Inv48.NormalCapture.escrow_production_start_source
#eval do
  match SolidCore.Solidity.TypeCheck.CheckedInput.contract
      SolidCore.Solidity.Target77_2.importedSourceUnit "SharedPoolReportEscrow" with
  | .error _ => IO.println (reprStr "FAIL production escrow translation")
  | .ok model =>
    IO.println (reprStr (if Inv48.NormalCapture.EscrowProduction.constructorLayout model.core.context then
      "CURRENT_ESCROW_PRODUCTION_IMMUTABLE_LAYOUT_PASS" else "FAIL production escrow immutable layout"))
    IO.println (reprStr (if Inv48.NormalCapture.EscrowProduction.reportLayout model.core.context then
      "CURRENT_ESCROW_PRODUCTION_REPORT_LAYOUT_PASS" else "FAIL production escrow report layout"))
    match model.program.constructorFunctionFor? model.decl with
    | none => IO.println (reprStr "FAIL production escrow constructor lookup")
    | some fn => IO.println (reprStr (if Inv48.NormalCapture.EscrowProduction.constructorCheck fn then
        "CURRENT_ESCROW_PRODUCTION_CONSTRUCTOR_PASS" else "FAIL production escrow constructor source"))
    match model.core.functions.find? (fun (fn : FunctionDef) => fn.name == "start") with
    | none => IO.println (reprStr "FAIL production escrow start lookup")
    | some fn => IO.println (reprStr (if Inv48.NormalCapture.EscrowProduction.startCheck fn then
        "CURRENT_ESCROW_PRODUCTION_START_PASS" else "FAIL production escrow start source"))

import Inv48RequestFields
open SolidCore.Solidity.Source EvmCompiler.Simulation Inv32Division
namespace Inv48.RequestTransport
open Inv48.MainExecution Inv48.RequestFields Inv48.RequestExecution
set_option maxRecDepth 262144
set_option maxHeartbeats 20000000

/-- Reference return assignment aliases the returned cell. It cannot allocate
or mutate that cell, and every other caller binding is retained. -/
theorem assign_reference (r after : Runtime) (target : String) (old id : Nat)
    (prior : r.lookupLocal? target=some (.memoryRef old))
    (assigned : r.assignNamedValuesRef? [target] [.memoryRef id]=some after) :
    after.lookupLocal? target=some (.memoryRef id) ∧
      after.memory=r.memory ∧ after.nextMemory=r.nextMemory ∧
      after.nextMemoryByte=r.nextMemoryByte ∧
      ∀ other, other≠target → after.lookupLocal? other=r.lookupLocal? other := by
  simp only [Runtime.assignNamedValuesRef?,Runtime.assignLocalRefAware?,
    Runtime.assignLocal?,prior,Runtime.assignLocalRaw?] at assigned
  cases found : LocalEnv.assign? r.locals target (.memoryRef id) with
  | none => simp [found] at assigned
  | some changed =>
    simp only [found,Option.some.injEq] at assigned
    subst after
    refine ⟨locals_assign_lookup _ _ _ _ found,rfl,rfl,rfl,?_⟩
    intro other different
    exact locals_assign_other _ _ _ _ _ different found

/-- The actual named-return epilogue keeps the callee's quote allocation, restores
saved caller locals and points the return slot at that exact cell. -/
theorem quote_return (fn : InternalFunction) (caller callee after : Runtime)
    (old id a rep halt fee : Nat) (trace : Interaction.Transcript)
    (returns : fn.returns=[⟨"quote",quoteType,false⟩])
    (destination : caller.lookupLocal? "_ret__quoteReportFunding_0"=some (.memoryRef old))
    (named : callee.lookupLocal? "quote"=some (.memoryRef id))
    (cell : callee.loadMemory? id=some (quoteTuple a rep halt fee))
    (run : Interaction.Executes (internalCallFinish fn ["_ret__quoteReportFunding_0"] caller.locals
      (.normal callee)) trace (.ok (.normal after))) :
    after.lookupLocal? "_ret__quoteReportFunding_0"=some (.memoryRef id) ∧
      after.loadMemory? id=some (quoteTuple a rep halt fee) ∧
      after.nextMemory=callee.nextMemory ∧ after.nextMemoryByte=callee.nextMemoryByte ∧
      ∀ other, other≠"_ret__quoteReportFunding_0" → after.lookupLocal? other=caller.lookupLocal? other := by
  have collected : collectReturnBindingsRef fn.returns callee=.ok [.memoryRef id] := by
    simp [returns,collectReturnBindingsRef,collectReturnBindingsRef.collect,named,Bind.bind,Except.bind]
  simp only [internalCallFinish,collected] at run
  obtain ⟨_,assigned⟩ := assign_normal_writeback _ _ _ _ _ rfl run
  obtain ⟨binding,memory,frontier,bytes,locals⟩ := assign_reference
    {callee with locals:=caller.locals} after "_ret__quoteReportFunding_0" old id destination assigned
  refine ⟨binding,?_,frontier,bytes,locals⟩
  unfold Runtime.loadMemory? at *
  rw [memory]
  exact cell

/-- The lowered reference copy writes the returned pointer into the enclosing
hoist. Scope exit removes the temporary frame, retaining that same pointer. -/
theorem reference_copy (n t c r after target source old id trace)
    (targetRead : r.lookupLocal? target=some (.memoryRef old))
    (sourceRead : r.lookupLocal? source=some (.memoryRef id))
    (missing : topLookup r target=none)
    (run : Interaction.Executes (Stmt.eval (n+1) t c r
      (.assign (.var target) (.var source))) trace (.ok (.normal after))) :
    after.popScope.lookupLocal? target=some (.memoryRef id) ∧
      after.memory=r.memory ∧ after.nextMemory=r.nextMemory ∧
      after.nextMemoryByte=r.nextMemoryByte := by
  have actual : Stmt.eval (n+1) t c r (.assign (.var target) (.var source))=
      match r.assignLocalRaw? target (.memoryRef id) with
      | some updated => pure (.normal updated)
      | none => pure (Result.reverted r .typeMismatch) := by
    simp only [Stmt.eval,Runtime.lookupMemoryRef?,targetRead,sourceRead]
    rfl
  rw [actual] at run
  cases assigned : r.assignLocalRaw? target (.memoryRef id) with
  | none => rw [assigned] at run; cases run
  | some updated =>
    rw [assigned] at run
    cases run
    simp only [Runtime.assignLocalRaw?] at assigned
    cases found : LocalEnv.assign? r.locals target (.memoryRef id) with
    | none => simp [found] at assigned
    | some changed =>
      simp only [found,Option.some.injEq] at assigned
      subst after
      refine ⟨?_,rfl,rfl,rfl⟩
      cases shape : r.locals with
      | nil => simp [shape,LocalEnv.assign?] at found
      | cons frame rest =>
        exact assign_pop_scope _ _ _ _ _ _ shape
          (frame_assign_none _ _ _ (by simpa [topLookup,shape] using missing)) found

/-- The memory declaration aliases its source reference without allocation. -/
theorem quote_alias (n t c r id)
    (binding : r.lookupLocal? "_sol_hoist_0"=some (.memoryRef id)) :
    Stmt.eval (n+1) t c r (.memoryVarDecl quoteType "quote" (some (.var "_sol_hoist_0")))=
      pure (.normal (r.declareLocal "quote" (.memoryRef id))) := by
  simp [Stmt.eval,Expr.memoryRefOrValue,Expr.memoryRefOrValueFuel,
    Runtime.lookupMemoryRef?,binding,SolI.caught]
  rfl

/-- The two intervening declarations and escrow call are one actual ordered
suffix. Escrow reads the precise cell returned by the quote, with no copied
or independently supplied funding tuple. -/
theorem quote_to_escrow (n t c r suffix trace after id a rep halt fee bounty gas)
    (ha : a<R) (hr : rep<R) (hh : halt<R) (hb : bounty<R) (hg : gas<2^32)
    (binding : r.lookupLocal? "_sol_hoist_0"=some (.memoryRef id))
    (cell : r.loadMemory? id=some (quoteTuple a rep halt fee))
    (B : r.lookupLocal? "bountyAttoEth"=some (.word bounty))
    (G : r.lookupLocal? "callbackGasLimit"=some (.word gas))
    (run : Ordered (n+3) t c r [
      .memoryVarDecl quoteType "quote" (some (.var "_sol_hoist_0")),
      .varDecl .address "escrow" none,escrowBlock suffix] trace after) :
    NumericCallee n t c escrowKey [.word c.sender,.word a,.word rep,.word halt,.word bounty,.word gas] := by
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
  apply escrow_block_arguments n t c
    ((r.declareLocal "quote" (.memoryRef id)).declareLocal "escrow" (.word 0))
    suffix _ after id a rep halt fee bounty gas ha hr hh hb hg
  · simp [lookup_declare_other,lookup_declare_self]
  · exact cell
  · simpa [lookup_declare_other] using B
  · simpa [lookup_declare_other] using G
  · exact call

def requestParams : List BindingDecl := [⟨"proposedRepPerEthPrice",.uint256,false⟩,
  ⟨"requestedInitialAttoWeth",.uint256,false⟩,⟨"bountyAttoEth",.uint256,false⟩,
  ⟨"callbackGasLimit",.uint256,false⟩]

/-- The numerically entered private request binds its source parameter names.
The saved frame and all memory/world components are the actual caller's. -/
theorem request_entry (fn : InternalFunction) (caller entered : Runtime) (saved : LocalEnv)
    (p supplied bounty gas : Nat)
    (params : fn.params=requestParams)
    (entry : internalCallEnter? fn [.word p,.word supplied,.word bounty,.word gas] caller=some (entered,saved)) :
    entered.lookupLocal? "proposedRepPerEthPrice"=some (.word p) ∧
      entered.lookupLocal? "requestedInitialAttoWeth"=some (.word supplied) ∧
      entered.lookupLocal? "bountyAttoEth"=some (.word bounty) ∧
      entered.lookupLocal? "callbackGasLimit"=some (.word gas) ∧
      saved=caller.locals ∧ entered.memory=caller.memory := by
  simp [internalCallEnter?,InternalFunction.initialFrame?,params,requestParams,
    BindingDecl.bindArgsRef?,BindingDecl.bindArgRef?,BindingDecl.bindArg?,Ty.coerceValue?] at entry
  obtain ⟨same,rfl⟩ := entry
  subst entered
  simp [Runtime.lookupLocal?,LocalEnv.lookup?,Frame.lookup?]

/-- Numeric public extraction and private parameter binding concern one and
 the same entered body, rather than a second independent request execution. -/
theorem numeric_request_entry (n t c p supplied bounty gas)
    (params : ∀ fn, t.lookup? requestKey=some fn → fn.params=requestParams)
    (actual : NumericCallee n t c requestKey [.word p,.word supplied,.word bounty,.word gas]) :
    ∃ (fn : InternalFunction) (entered : Runtime) (result : Result) (trace : Interaction.Transcript),
      t.lookup? requestKey=some fn ∧
      entered.lookupLocal? "proposedRepPerEthPrice"=some (.word p) ∧
      entered.lookupLocal? "requestedInitialAttoWeth"=some (.word supplied) ∧
      entered.lookupLocal? "bountyAttoEth"=some (.word bounty) ∧
      entered.lookupLocal? "callbackGasLimit"=some (.word gas) ∧
      Interaction.Executes (Stmt.eval n t {c with checked:=true} entered fn.body) trace (.ok result) := by
  obtain ⟨fn,caller,entered,saved,result,trace,found,entry,body⟩ := actual
  obtain ⟨P,S,B,G,_,_⟩ := request_entry fn caller entered saved p supplied bounty gas (params fn found) entry
  exact ⟨fn,entered,result,trace,found,P,S,B,G,body⟩

/-- Reassigning an existing binding its own value leaves the frame intact. -/
theorem frame_assign_same (frame : Frame) (name : String) (value : Value)
    (read : Frame.lookup? frame name=some value) :
    Frame.assign? frame name value=some frame := by
  induction frame with
  | nil => simp [Frame.lookup?] at read
  | cons pair rest ih =>
    obtain ⟨key,old⟩ := pair
    by_cases same : name=key
    · subst key
      simp [Frame.lookup?] at read
      subst old
      simp [Frame.assign?]
    · simp [Frame.lookup?,Ne.symm same] at read
      simp [Frame.assign?,Ne.symm same,ih read]

theorem locals_assign_same (locals : LocalEnv) (name : String) (value : Value)
    (read : LocalEnv.lookup? locals name=some value) :
    LocalEnv.assign? locals name value=some locals := by
  induction locals with
  | nil => simp [LocalEnv.lookup?] at read
  | cons frame rest ih =>
    cases first : Frame.lookup? frame name with
    | some found =>
      simp only [LocalEnv.lookup?,first,Option.some.injEq] at read
      subst found
      simp [LocalEnv.assign?,frame_assign_same _ _ _ first]
    | none =>
      simp only [LocalEnv.lookup?,first] at read
      simp [LocalEnv.assign?,frame_assign_none _ _ _ first,ih read]

/-- The source parameter cleanup is an identity on the complete runtime when
its actual source word fits. This preserves all three source scalars together. -/
theorem source_cleanup (n t c r name value)
    (fit : value<R) (read : r.lookupLocal? name=some (.word value)) :
    Stmt.eval (n+1) t c r (parameterCleanup name)=pure (.normal r) := by
  have assigned : r.assignLocal? name (.word value)=some r := by
    simp only [Runtime.assignLocal?,read,Value.coerceLike?]
    rw [locals_assign_same _ _ _ read]
  exact Inv32FloorFastPath.cleanParamExec n t c r name value fit read assigned

/-- Both public routes execute this same scalar cleanup prefix at entry. -/
theorem source_prefix (n t c r trace after p supplied bounty)
    (hp : p<R) (hs : supplied<R) (hb : bounty<R)
    (P : r.lookupLocal? "proposedRepPerEthPrice"=some (.word p))
    (S : r.lookupLocal? "requestedInitialAttoWeth"=some (.word supplied))
    (B : r.lookupLocal? "bountyAttoEth"=some (.word bounty))
    (run : Ordered (n+1) t c r [parameterCleanup "proposedRepPerEthPrice",
      parameterCleanup "requestedInitialAttoWeth",parameterCleanup "bountyAttoEth"] trace after) :
    after=r ∧ trace=[] := by
  obtain ⟨r0,_,_,split0,first,tail⟩ := ordered_head _ _ _ _ _ _ _ _ run
  rw [source_cleanup n t c r _ p hp P] at first
  cases first
  obtain ⟨r1,_,_,split1,second,tail⟩ := ordered_head _ _ _ _ _ _ _ _ tail
  rw [source_cleanup n t c r _ supplied hs S] at second
  cases second
  obtain ⟨r2,_,_,split2,third,tail⟩ := ordered_head _ _ _ _ _ _ _ _ tail
  rw [source_cleanup n t c r _ bounty hb B] at third
  cases third
  cases tail
  simp_all

def transportSite (body : Stmt) : Bool :=
  match atPath body [5,4,5],atPath body [5,5],atPath body [5,6] with
  | some (.assign (.var "_sol_hoist_0") (.var "_ret__quoteReportFunding_0")),
    some (.memoryVarDecl (.tuple [.uint256,.uint256,.uint256,.uint256]) "quote" (some (.var "_sol_hoist_0"))),
    some (.varDecl .address "escrow" none) => true
  | _,_,_ => false

theorem transport_source (body : Stmt) (valid : transportSite body=true) :
    atPath body [5,4,5]=some (.assign (.var "_sol_hoist_0") (.var "_ret__quoteReportFunding_0")) ∧
      atPath body [5,5]=some (.memoryVarDecl quoteType "quote" (some (.var "_sol_hoist_0"))) ∧
      atPath body [5,6]=some (.varDecl .address "escrow" none) := by
  unfold transportSite at valid
  split at valid
  · exact ⟨by assumption,by assumption,by assumption⟩
  · contradiction

/-- The private quote receives the three source scalar bindings from its
numeric call entry, while retaining the caller's memory and saved frame. -/
theorem quote_entry (fn : InternalFunction) (caller entered : Runtime) (saved : LocalEnv)
    (p supplied bounty : Nat)
    (params : fn.params=requestParams.take 3)
    (entry : internalCallEnter? fn [.word p,.word supplied,.word bounty] caller=some (entered,saved)) :
    entered.lookupLocal? "proposedRepPerEthPrice"=some (.word p) ∧
      entered.lookupLocal? "requestedInitialAttoWeth"=some (.word supplied) ∧
      entered.lookupLocal? "bountyAttoEth"=some (.word bounty) ∧
      saved=caller.locals ∧ entered.memory=caller.memory := by
  simp [internalCallEnter?,InternalFunction.initialFrame?,params,requestParams,
    BindingDecl.bindArgsRef?,BindingDecl.bindArgRef?,BindingDecl.bindArg?,Ty.coerceValue?] at entry
  obtain ⟨same,rfl⟩ := entry
  subst entered
  simp [Runtime.lookupLocal?,LocalEnv.lookup?,Frame.lookup?]

def operationsGasCond : Expr := .binary .le
  (.castOp .uintCleanup 256 (.var "callbackGas"))
  (.ternary (.word 1) (.word 10000000) (.word 10000000))

/-- The actual operations guard supplies the uint32 fit needed by the later
request cast. It is not assumed as a checkpoint-local width premise. -/
theorem operations_gas_guard (n t c r trace after gas)
    (fit : gas<R) (read : r.lookupLocal? "callbackGas"=some (.word gas))
    (run : Interaction.Executes (Stmt.eval (n+1) t c r
      (.requireStmt operationsGasCond (some "Callback gas exceeds limit"))) trace (.ok (.normal after))) :
    gas≤10000000 ∧ gas<2^32 := by
  have expression : Expr.eval c r operationsGasCond=
      pure (.word (boolWord (decide (gas≤10000000))),r) := by
    change Expr.evalFuel 8 c r (.binary .le
      (.castOp .uintCleanup 256 (.var "callbackGas"))
      (.ternary (.word 1) (.word 10000000) (.word 10000000)))=_
    apply Inv32Eval.binary 7 _ _ _ (by intro h; cases h) (by intro h; cases h) _ _ (.word gas) (.word 10000000)
    · exact Inv32Guards.clean _ _ _ _ _ fit (Inv32Guards.readWord _ _ _ _ _ read)
    · rfl
    · have val (v : Nat) (h : v<R) :
          (SolidCore.Solidity.Shared.toEvmWord v).val.val=v := by
        change (v%R)%R=v
        simp [Nat.mod_eq_of_lt h]
      have truth : (SolidCore.Solidity.Shared.toEvmWord gas >
          SolidCore.Solidity.Shared.toEvmWord 10000000) ↔ 10000000<gas := by
        change (SolidCore.Solidity.Shared.toEvmWord 10000000).val.val <
          (SolidCore.Solidity.Shared.toEvmWord gas).val.val ↔ _
        rw [val _ (by decide),val _ fit]
      simp [BinaryOp.apply,BinaryOp.applyWord,Value.forceAbiLazy,
        BinaryOp.preservesFixedBytesWidth,SolidCore.Solidity.Shared.gtWord,
        SolidCore.Solidity.Shared.liftEvmBinary,EvmYul.UInt256.gt,
        Bool.toUInt256,Bind.bind,Except.bind,Functor.map,Except.map]
      split <;> rename_i cmp
      · have denied : ¬ gas≤10000000 := by have := truth.mp cmp; omega
        simp [wordTruthy,boolWord,denied]
        decide
      · have allowed : gas≤10000000 := by
          by_contra denied
          exact cmp (truth.mpr (by omega))
        simp [wordTruthy,boolWord,allowed]
        rfl
  have actual := require_normal _ _ _ _ _ _ _ _ _ _ expression run
  have bound : gas≤10000000 := of_decide_eq_true actual
  exact ⟨bound,lt_of_le_of_lt bound (by decide)⟩

def gasGetterKey := "__internal_getSettlementCallbackGasLimit()#[]"
def gasConstant : Expr := .castOp .uintCleanup 256 (.castOp .uintCast 256
  (.ternary (.word 1) (.word 4000000) (.word 4000000)))
def gasGetterBody : Stmt := .block [.skip,.block [.returnValues [
  .castOp .uintCast 32 (.ternary (.word 1) gasConstant gasConstant)]]]

/-- The registered callback getter computes the concrete source constant.
There is no responder or getter-result premise. -/
theorem gas_getter_body (n t c r) :
    Stmt.eval (n+3) t c r gasGetterBody=pure (.returned r [.word 4000000]) := by
  cases checked : c.checked <;>
    simp only [Stmt.eval,Stmt.evalList,gasGetterBody,gasConstant,
      Expr.evalReturnList,Expr.listEvalFuel,Expr.evalReturnListFuel,Expr.evalReturnValue,
      Expr.eval,Expr.orderFuel,Expr.evalFuel,uintCleanup?,uintCast?,checked,
      Runtime.pushScope,CurrentClone.bindPure,SolI.caught]
  all_goals rfl

def gasGetterCheck (fn : InternalFunction) : Bool :=
  match fn.params,fn.returns,fn.body with
  | [],[⟨"_ret0",.uint256,false⟩],.block [.skip,.block [.returnValues [
      .castOp .uintCast 32 (.ternary (.word 1)
        (.castOp .uintCleanup 256 (.castOp .uintCast 256 (.ternary (.word 1) (.word 4000000) (.word 4000000))))
        (.castOp .uintCleanup 256 (.castOp .uintCast 256 (.ternary (.word 1) (.word 4000000) (.word 4000000)))))]]] => true
  | _,_,_ => false

theorem gas_getter_source (fn : InternalFunction) (valid : gasGetterCheck fn=true) :
    fn.params=[] ∧ fn.returns=[⟨"_ret0",.uint256,false⟩] ∧ fn.body=gasGetterBody := by
  unfold gasGetterCheck at valid
  split at valid
  · exact ⟨by assumption,by assumption,by assumption⟩
  · contradiction

def requestSignature (fn : InternalFunction) : Bool :=
  match fn.params with
  | [⟨"proposedRepPerEthPrice",.uint256,false⟩,⟨"requestedInitialAttoWeth",.uint256,false⟩,
      ⟨"bountyAttoEth",.uint256,false⟩,⟨"callbackGasLimit",.uint256,false⟩] => true
  | _ => false

theorem request_signature (fn : InternalFunction) (valid : requestSignature fn=true) :
    fn.params=requestParams := by
  unfold requestSignature at valid
  split at valid
  · assumption
  · contradiction

def operationsGasSite (body : Stmt) : Bool :=
  match atPath body [5,10] with
  | some (.requireStmt (.binary .le (.castOp .uintCleanup 256 (.var "callbackGas"))
      (.ternary (.word 1) (.word 10000000) (.word 10000000))) (some "Callback gas exceeds limit")) => true
  | _ => false

theorem operations_gas_source (body : Stmt) (valid : operationsGasSite body=true) :
    atPath body [5,10]=some (.requireStmt operationsGasCond (some "Callback gas exceeds limit")) := by
  unfold operationsGasSite at valid
  split at valid
  · assumption
  · contradiction

/-- The actual getter call, including isolated frame and return coercion,
reduces to assignment of the source constant in the restored caller. -/
theorem gas_getter_call (fn : InternalFunction) (n t c r targets)
    (found : t.lookup? gasGetterKey=some fn) (valid : gasGetterCheck fn=true) :
    Stmt.eval (n+4) t c r (.internalCall targets gasGetterKey [])=
      internalCallAssign r targets [.word 4000000] := by
  obtain ⟨params,returns,body⟩ := gas_getter_source fn valid
  let entered := Inv48.CurrentCollateralMinimum.entered r
  have entry : internalCallEnter? fn [] r=some (entered,r.locals) := by
    simp [internalCallEnter?,InternalFunction.initialFrame?,InternalFunction.returnDefaultBindings,
      params,returns,BindingDecl.bindArgsRef?,BindingDecl.defaultBinding,Ty.defaultValue,
      entered,Inv48.CurrentCollateralMinimum.entered,Inv48.CurrentGetters.entry,Runtime.withFrame]
  rw [Stmt.eval]
  change (match t.lookup? gasGetterKey with
    | none => pure (Result.reverted r .typeMismatch)
    | some f => match internalCallEnter? f [] r with
      | none => pure (Result.reverted r .typeMismatch)
      | some (inner,saved) => Stmt.eval (n+3) t {c with checked:=true} inner f.body >>= internalCallFinish f targets saved)=_
  simp only [found,entry,body,gas_getter_body,CurrentClone.bindPure]
  simp [internalCallFinish,returns,coerceReturnBindingsRef,coerceReturnBindingsRef.coerce,
    Runtime.derefMemoryValueDeep,Runtime.derefMemoryValueWithFuel,Ty.coerceValue?,Bind.bind,Except.bind]
  rfl

/-- Quote named-return collection, caller restoration, hoist writeback, scope exit and
escrow argument evaluation use one returned cell. Source bounty/gas provenance
and the unshadowed outer-hoist shape remain explicit until prefix recovery. -/
theorem quote_return_to_escrow (fn : InternalFunction) (n : Nat) (t : FunctionTable) (c : Context)
    (caller callee returned copied after : Runtime)
    (suffix : List Stmt) (old hoist id a rep halt fee bounty gas : Nat)
    (returnTrace copyTrace escrowTrace : Interaction.Transcript)
    (ha : a<R) (hr : rep<R) (hh : halt<R) (hb : bounty<R) (hg : gas<2^32)
    (returns : fn.returns=[⟨"quote",quoteType,false⟩])
    (destination : caller.lookupLocal? "_ret__quoteReportFunding_0"=some (.memoryRef old))
    (named : callee.lookupLocal? "quote"=some (.memoryRef id))
    (cell : callee.loadMemory? id=some (quoteTuple a rep halt fee))
    (finish : Interaction.Executes (internalCallFinish fn ["_ret__quoteReportFunding_0"] caller.locals
      (.normal callee)) returnTrace (.ok (.normal returned)))
    (target : returned.lookupLocal? "_sol_hoist_0"=some (.memoryRef hoist))
    (missing : topLookup returned "_sol_hoist_0"=none)
    (copy : Interaction.Executes (Stmt.eval (n+3) t c returned
      (.assign (.var "_sol_hoist_0") (.var "_ret__quoteReportFunding_0"))) copyTrace (.ok (.normal copied)))
    (B : copied.popScope.lookupLocal? "bountyAttoEth"=some (.word bounty))
    (G : copied.popScope.lookupLocal? "callbackGasLimit"=some (.word gas))
    (escrow : Ordered (n+3) t c copied.popScope [
      .memoryVarDecl quoteType "quote" (some (.var "_sol_hoist_0")),
      .varDecl .address "escrow" none,escrowBlock suffix] escrowTrace after) :
    NumericCallee n t c escrowKey [.word c.sender,.word a,.word rep,.word halt,.word bounty,.word gas] := by
  obtain ⟨binding,returnedCell,_,_,_⟩ := quote_return fn caller callee returned old id a rep halt fee
    returnTrace returns destination named cell finish
  obtain ⟨hoistBinding,memory,_,_⟩ := reference_copy (n+2) t c returned copied
    "_sol_hoist_0" "_ret__quoteReportFunding_0" hoist id copyTrace target binding missing copy
  have actualCell : copied.popScope.loadMemory? id=some (quoteTuple a rep halt fee) := by
    change copied.loadMemory? id=_
    unfold Runtime.loadMemory? at *
    rw [memory]
    exact returnedCell
  exact quote_to_escrow n t c copied.popScope suffix escrowTrace after id a rep halt fee bounty gas
    ha hr hh hb hg hoistBinding actualCell B G escrow

def sourcePrefixSite (body : Stmt) : Bool :=
  match body with
  | .block (.assign (.var "proposedRepPerEthPrice") (.castOp .uintCleanup 256 (.var "proposedRepPerEthPrice")) ::
      .assign (.var "requestedInitialAttoWeth") (.castOp .uintCleanup 256 (.var "requestedInitialAttoWeth")) ::
      .assign (.var "bountyAttoEth") (.castOp .uintCleanup 256 (.var "bountyAttoEth")) :: _) => true
  | _ => false

theorem source_prefix_source (body : Stmt) (valid : sourcePrefixSite body=true) :
    ∃ rest, body=.block ([parameterCleanup "proposedRepPerEthPrice",
      parameterCleanup "requestedInitialAttoWeth",parameterCleanup "bountyAttoEth"] ++ rest) := by
  unfold sourcePrefixSite at valid
  split at valid
  · exact ⟨_,rfl⟩
  · contradiction

def gasRet := "_ret_getSettlementCallbackGasLimit_0"
def gasHoist := Inv48.MinimumScalars.scalarHoist gasRet "_sol_hoist_0" gasGetterKey

/-- The actual public-route getter wrapper writes its constant through the
captured return slot and enclosing hoist, preserving the caller's other locals. -/
theorem gas_hoist (fn : InternalFunction) (n : Nat) (t : FunctionTable) (c : Context) (r : Runtime)
    (found : t.lookup? gasGetterKey=some fn) (valid : gasGetterCheck fn=true) :
    Stmt.eval (n+6) t c (r.declareLocal "_sol_hoist_0" (.word 0)) gasHoist=
      pure (.normal (r.declareLocal "_sol_hoist_0" (.word 4000000))) := by
  let base := (r.declareLocal "_sol_hoist_0" (.word 0)).pushScope
  let src := base.declareLocal gasRet (.word 0)
  let got := base.declareLocal gasRet (.word 4000000)
  let done := (r.declareLocal "_sol_hoist_0" (.word 4000000)).pushScope.declareLocal gasRet (.word 4000000)
  have D : Stmt.eval (n+5) t c base (.varDecl .uint256 gasRet none)=pure (.normal src) := by
    rw [Stmt.eval];dsimp only;rw [Ty.defaultValue]
  have write : src.assignLocal? gasRet (.word 4000000)=some got := by
    simp [src,got,base,gasRet,Runtime.assignLocal?,Runtime.lookupLocal?,Runtime.declareLocal,
      Runtime.pushScope,LocalEnv.declare,LocalEnv.lookup?,LocalEnv.assign?,Frame.lookup?,Frame.assign?,Value.coerceLike?]
  have C := Inv32Hoist.takeReturn (n+4) t c src got gasRet gasGetterKey [] 4000000
    (gas_getter_call fn n t c src [gasRet] found valid) write
  have P := Inv32Temps.copy (n+4) t c got done "_sol_hoist_0" gasRet 0 4000000
    (by simp [got,base,gasRet,lookup_declare_other,lookup_declare_self,lookup_push_scope])
    (lookup_declare_self _ _ _)
    (by cases shape : r.locals <;> simp [got,done,base,gasRet,Runtime.declareLocal,Runtime.pushScope,
      Runtime.assignLocal?,Runtime.lookupLocal?,LocalEnv.declare,LocalEnv.lookup?,LocalEnv.assign?,
      Frame.lookup?,Frame.assign?,Value.coerceLike?,shape])
  exact Inv32Hoist.block (n+5) t c _ done _
    ((Inv32FloorStart.seqStep _ _ _ _ _ _ _ D).trans
      ((Inv32FloorStart.seqStep _ _ _ _ _ _ _ C).trans
        ((Inv32FloorStart.seqStep _ _ _ _ _ _ [] P).trans (by rw [Stmt.evalList]))))

def plainGasPrefix : List Stmt := [
  .varDecl .uint256 "_sol_hoist_0" none,gasHoist,
  .varDecl .uint256 "#view42607" (some (.castOp .uintCleanup 32 (.var "_sol_hoist_0"))),
  .varDecl .uint256 "_sol_hoist_0" none]
def plainReady (r : Runtime) :=
  ((r.declareLocal "_sol_hoist_0" (.word 4000000)).declareLocal "#view42607" (.word 4000000)).declareLocal "_sol_hoist_0" (.word 0)

/-- The plain route's actual pre-request prefix preserves every source scalar
and derives its callback local from the constant getter, without an environment. -/
theorem plain_gas_prefix (fn : InternalFunction) (n t c r trace after)
    (found : t.lookup? gasGetterKey=some fn) (valid : gasGetterCheck fn=true)
    (run : Ordered (n+6) t c r plainGasPrefix trace after) : after=plainReady r := by
  obtain ⟨r0,_,_,_,decl0,tail⟩ := ordered_head _ _ _ _ _ _ _ _ run
  rw [Stmt.eval] at decl0
  dsimp only at decl0
  rw [Ty.defaultValue] at decl0
  cases decl0
  obtain ⟨r1,_,_,_,getter,tail⟩ := ordered_head _ _ _ _ _ _ _ _ tail
  rw [gas_hoist fn n t c r found valid] at getter
  cases getter
  obtain ⟨r2,_,_,_,decl2,tail⟩ := ordered_head _ _ _ _ _ _ _ _ tail
  rw [Inv32Hoist.declEval (n+5) t c _ "#view42607" .uint256 _ 4000000
    (cleanup32_local c _ "_sol_hoist_0" 4000000 (by decide) (lookup_declare_self _ _ _)) rfl] at decl2
  cases decl2
  obtain ⟨r3,_,_,_,decl3,tail⟩ := ordered_head _ _ _ _ _ _ _ _ tail
  rw [Stmt.eval] at decl3
  dsimp only at decl3
  rw [Ty.defaultValue] at decl3
  cases decl3
  cases tail
  rfl

/-- A single normal prefix and request block preserve the original funding
inputs and feed the actual private request with derived callback gas. -/
theorem plain_request_numeric (fn : InternalFunction) (n t c r suffix trace after p supplied bounty)
    (found : t.lookup? gasGetterKey=some fn) (valid : gasGetterCheck fn=true)
    (hp : p<R) (hs : supplied<R) (hb : bounty<R)
    (P : r.lookupLocal? "proposedRepPerEthPrice"=some (.word p))
    (S : r.lookupLocal? "requestedInitialAttoWeth"=some (.word supplied))
    (B : r.lookupLocal? "bountyAttoEth"=some (.word bounty))
    (run : Ordered (n+6) t c r (plainGasPrefix ++ [publicBlock false suffix]) trace after) :
    NumericCallee (n+3) t c requestKey [.word p,.word supplied,.word bounty,.word 4000000] := by
  obtain ⟨before,_,_,_,prior,tail⟩ := ordered_split _ _ _ _ _ _ _ _ run
  have same := plain_gas_prefix fn n t c r _ before found valid prior
  subst before
  obtain ⟨last,_,_,_,call,tail⟩ := ordered_head _ _ _ _ _ _ _ _ tail
  cases tail
  apply public_block_arguments false (n+3) t c (plainReady r) suffix _ after p supplied bounty 4000000 hp hs hb (by decide)
  · simpa [plainReady,lookup_declare_other] using P
  · simpa [plainReady,lookup_declare_other] using S
  · simpa [plainReady,lookup_declare_other] using B
  · simp [gasSource,plainReady,lookup_declare_other,lookup_declare_self]
  · exact call

def sourceCleanups : List Stmt := [parameterCleanup "proposedRepPerEthPrice",
  parameterCleanup "requestedInitialAttoWeth",parameterCleanup "bountyAttoEth"]
def plainBody (callBlock : Stmt) (later : List Stmt) (refund : Stmt) : Stmt :=
  .block (sourceCleanups ++ [.skip,.block [.block (plainGasPrefix ++ callBlock :: later),refund]])

/-- The complete plain public route preserves the entry source scalars through
all cleanups, enclosing scopes and getter statements before entering request. -/
theorem plain_route_numeric (fn : InternalFunction) (n t c r suffix later refund trace after p supplied bounty)
    (found : t.lookup? gasGetterKey=some fn) (valid : gasGetterCheck fn=true)
    (hp : p<R) (hs : supplied<R) (hb : bounty<R)
    (P : r.lookupLocal? "proposedRepPerEthPrice"=some (.word p))
    (S : r.lookupLocal? "requestedInitialAttoWeth"=some (.word supplied))
    (B : r.lookupLocal? "bountyAttoEth"=some (.word bounty))
    (run : Interaction.Executes (Stmt.eval (n+9) t c r
      (plainBody (publicBlock false suffix) later refund)) trace (.ok (.normal after))) :
    NumericCallee (n+3) t c requestKey [.word p,.word supplied,.word bounty,.word 4000000] := by
  obtain ⟨inner,_,ordered⟩ := block_ordered _ _ _ _ _ _ _ run
  obtain ⟨cleaned,_,_,_,cleanups,tail⟩ := ordered_split _ _ _ _ _ _ _ _ ordered
  obtain ⟨same,_⟩ := source_prefix (n+7) t c r.pushScope _ cleaned p supplied bounty hp hs hb
    ((lookup_push_scope _ _).trans P) ((lookup_push_scope _ _).trans S)
    ((lookup_push_scope _ _).trans B) cleanups
  subst cleaned
  obtain ⟨skipped,_,_,_,skipRun,tail⟩ := ordered_head _ _ _ _ _ _ _ _ tail
  rw [Stmt.eval] at skipRun
  cases skipRun
  obtain ⟨nested,_,_,_,nestedRun,_⟩ := ordered_head _ _ _ _ _ _ _ _ tail
  obtain ⟨nestedInner,_,nestedOrder⟩ := block_ordered _ _ _ _ _ _ _ nestedRun
  obtain ⟨requested,_,_,_,requestRun,_⟩ := ordered_head _ _ _ _ _ _ _ _ nestedOrder
  obtain ⟨requestInner,_,requestOrder⟩ := block_ordered _ _ _ _ _ _ _ requestRun
  change Ordered (n+6) t c r.pushScope.pushScope.pushScope
    ((plainGasPrefix ++ [publicBlock false suffix]) ++ later) _ requestInner at requestOrder
  obtain ⟨before,_,_,_,prior,_⟩ := ordered_split _ _ _ _ _ _ _ _ requestOrder
  exact plain_request_numeric fn n t c r.pushScope.pushScope.pushScope suffix _ before p supplied bounty
    found valid hp hs hb
    ((lookup_push_scope _ _).trans ((lookup_push_scope _ _).trans ((lookup_push_scope _ _).trans P)))
    ((lookup_push_scope _ _).trans ((lookup_push_scope _ _).trans ((lookup_push_scope _ _).trans S)))
    ((lookup_push_scope _ _).trans ((lookup_push_scope _ _).trans ((lookup_push_scope _ _).trans B))) prior

def plainSkeletonSite (body : Stmt) : Bool :=
  match body with
  | .block [
      .assign (.var "proposedRepPerEthPrice") (.castOp .uintCleanup 256 (.var "proposedRepPerEthPrice")),
      .assign (.var "requestedInitialAttoWeth") (.castOp .uintCleanup 256 (.var "requestedInitialAttoWeth")),
      .assign (.var "bountyAttoEth") (.castOp .uintCleanup 256 (.var "bountyAttoEth")),
      .skip,.block [.block (
        .varDecl .uint256 "_sol_hoist_0" none ::
        .block [.varDecl .uint256 "_ret_getSettlementCallbackGasLimit_0" none,
          .captureReturn ["_ret_getSettlementCallbackGasLimit_0"]
            (.internalCall ["_ret_getSettlementCallbackGasLimit_0"] "__internal_getSettlementCallbackGasLimit()#[]" []),
          .assign (.var "_sol_hoist_0") (.var "_ret_getSettlementCallbackGasLimit_0")] ::
        .varDecl .uint256 "#view42607" (some (.castOp .uintCleanup 32 (.var "_sol_hoist_0"))) ::
        .varDecl .uint256 "_sol_hoist_0" none :: _call :: _later),_refund]] => true
  | _ => false

theorem plain_skeleton_source (body : Stmt) (valid : plainSkeletonSite body=true) :
    ∃ callBlock later refund, body=plainBody callBlock later refund := by
  unfold plainSkeletonSite at valid
  split at valid
  · exact ⟨_,_,_,rfl⟩
  · contradiction

/-- Source authentication connects the complete plain-route shape to the
already authenticated exact public request declarations and captured call. -/
theorem plain_route_source (body : Stmt) (skeleton : plainSkeletonSite body=true)
    (site : publicSite false body=true) :
    ∃ suffix later refund, body=plainBody (publicBlock false suffix) later refund := by
  obtain ⟨callBlock,later,refund,same⟩ := plain_skeleton_source body skeleton
  obtain ⟨suffix,selected⟩ := public_source false body site
  subst body
  have found : callBlock=publicBlock false suffix := by
    simpa [publicBlockPath,plainBody,sourceCleanups,plainGasPrefix,atPath] using selected
  subst callBlock
  exact ⟨suffix,later,refund,rfl⟩

/-- The authenticated complete plain route feeds its original entry values
and the computed callback constant into the actual private request's parameter
frame and body. No checkpoint-local funding or callback read is assumed. -/
theorem plain_source_request (getter requestFn : InternalFunction) (n t c r body trace after p supplied bounty)
    (getterFound : t.lookup? gasGetterKey=some getter) (getterValid : gasGetterCheck getter=true)
    (requestFound : t.lookup? requestKey=some requestFn) (requestValid : requestSignature requestFn=true)
    (skeleton : plainSkeletonSite body=true) (site : publicSite false body=true)
    (hp : p<R) (hs : supplied<R) (hb : bounty<R)
    (P : r.lookupLocal? "proposedRepPerEthPrice"=some (.word p))
    (S : r.lookupLocal? "requestedInitialAttoWeth"=some (.word supplied))
    (B : r.lookupLocal? "bountyAttoEth"=some (.word bounty))
    (run : Interaction.Executes (Stmt.eval (n+9) t c r body) trace (.ok (.normal after))) :
    ∃ (entered : Runtime) (result : Result) (requestTrace : Interaction.Transcript),
      entered.lookupLocal? "proposedRepPerEthPrice"=some (.word p) ∧
      entered.lookupLocal? "requestedInitialAttoWeth"=some (.word supplied) ∧
      entered.lookupLocal? "bountyAttoEth"=some (.word bounty) ∧
      entered.lookupLocal? "callbackGasLimit"=some (.word 4000000) ∧
      Interaction.Executes (Stmt.eval (n+3) t {c with checked:=true} entered requestFn.body)
        requestTrace (.ok result) := by
  obtain ⟨suffix,later,refund,same⟩ := plain_route_source body skeleton site
  subst body
  have actual := plain_route_numeric getter n t c r suffix later refund trace after p supplied bounty
    getterFound getterValid hp hs hb P S B run
  obtain ⟨fn,entered,result,requestTrace,found,P,S,B,G,requestRun⟩ :=
    numeric_request_entry (n+3) t c p supplied bounty 4000000 (by
      intro fn found
      have same := Option.some.inj (found.symm.trans requestFound)
      subst fn
      exact request_signature requestFn requestValid) actual
  have same := Option.some.inj (found.symm.trans requestFound)
  subst fn
  exact ⟨entered,result,requestTrace,P,S,B,G,requestRun⟩

def operationsCallback : Expr := .castOp .uintCleanup 256 (.castOp .uintCleanup 256
  (.binary .add (.castOp .uintCleanup 256 (.castOp .uintCast 256 (.var "_sol_hoist_0")))
    (.castOp .uintCleanup 256 (.var "_sol_hoist_1"))))

/-- The callback addition uses the actual getter result and the uint32 batch
budget. The sum fits uint256 independently of the later ten-million guard. -/
theorem operations_callback_eval (c : Context) (r : Runtime) (budget : Nat)
    (fit : budget<2^32)
    (getter : r.lookupLocal? "_sol_hoist_0"=some (.word 4000000))
    (batch : r.lookupLocal? "_sol_hoist_1"=some (.word budget)) :
    Expr.eval c r operationsCallback=pure (.word (4000000+budget),r) := by
  have wide : budget<R := lt_trans fit (by decide)
  have sum : 4000000+budget<R := by
    have bound : 2^32+4000000<R := by decide
    omega
  unfold Expr.eval operationsCallback
  apply Inv32Guards.clean _ _ _ _ _ sum
  apply Inv32Guards.clean _ _ _ _ _ sum
  apply Inv32Eval.binary _ _ _ .add (by intro h; cases h) (by intro h; cases h)
  · exact Inv48.MinimumMax.cast_local c r "_sol_hoist_0" 4000000 (by decide) getter
  · exact Inv32Guards.clean _ _ _ _ _ wide (Inv32Guards.readWord _ _ _ _ _ batch)
  · exact Inv48.CurrentCollateralMinimum.addValue c.checked 4000000 budget (by decide) wide sum

def operationsCallbackPrefix : List Stmt := [
  .varDecl .uint256 "_sol_hoist_0" none,gasHoist,
  .varDecl .uint256 "callbackGas" (some operationsCallback),
  .requireStmt operationsGasCond (some "Callback gas exceeds limit"),
  .varDecl .uint256 "_sol_hoist_0" none]

def operationsReady (r : Runtime) (budget : Nat) :=
  ((r.declareLocal "_sol_hoist_0" (.word 4000000)).declareLocal "callbackGas"
    (.word (4000000+budget))).declareLocal "_sol_hoist_0" (.word 0)

/-- The getter, addition and successful guard are from one ordered prefix.
The resulting callback and its uint32 fit are derived, not checkpoint premises. -/
theorem operations_callback_prefix (fn : InternalFunction) (n t c r trace after budget)
    (found : t.lookup? gasGetterKey=some fn) (valid : gasGetterCheck fn=true)
    (fit : budget<2^32) (batch : r.lookupLocal? "_sol_hoist_1"=some (.word budget))
    (run : Ordered (n+6) t c r operationsCallbackPrefix trace after) :
    after=operationsReady r budget ∧ 4000000+budget≤10000000 ∧ 4000000+budget<2^32 := by
  obtain ⟨r0,_,_,_,decl0,tail⟩ := ordered_head _ _ _ _ _ _ _ _ run
  rw [Stmt.eval] at decl0
  dsimp only at decl0
  rw [Ty.defaultValue] at decl0
  cases decl0
  obtain ⟨r1,_,_,_,getter,tail⟩ := ordered_head _ _ _ _ _ _ _ _ tail
  rw [gas_hoist fn n t c r found valid] at getter
  cases getter
  obtain ⟨r2,_,_,_,decl2,tail⟩ := ordered_head _ _ _ _ _ _ _ _ tail
  rw [Inv32Hoist.declEval (n+5) t c _ "callbackGas" .uint256 _ (4000000+budget)
    (operations_callback_eval c _ budget fit (lookup_declare_self _ _ _)
      (by simpa [lookup_declare_other] using batch)) rfl] at decl2
  cases decl2
  obtain ⟨r3,_,_,_,guard,tail⟩ := ordered_head _ _ _ _ _ _ _ _ tail
  have wide : 4000000+budget<R := by
    have bound : 2^32+4000000<R := by decide
    omega
  obtain ⟨bound,width⟩ := operations_gas_guard (n+5) t c _ _ r3 (4000000+budget)
    wide (lookup_declare_self _ _ _) guard
  have expression : Expr.eval c
      ((r.declareLocal "_sol_hoist_0" (.word 4000000)).declareLocal "callbackGas" (.word (4000000+budget)))
      operationsGasCond = pure (.word 1,
      ((r.declareLocal "_sol_hoist_0" (.word 4000000)).declareLocal "callbackGas" (.word (4000000+budget)))) := by
    change Expr.evalFuel 8 c _ _=_
    apply Inv32Eval.binary 7 _ _ _ (by intro h; cases h) (by intro h; cases h) _ _ (.word (4000000+budget)) (.word 10000000)
    · exact Inv32Guards.clean _ _ _ _ _ wide (Inv32Guards.readWord _ _ _ _ _ (lookup_declare_self _ _ _))
    · rfl
    · have cmp := Inv32WideGuards.leWord (4000000+budget) 10000000 wide (by decide)
      have same : BinaryOp.apply c.checked .le (.word (4000000+budget)) (.word 10000000)=
          BinaryOp.apply false .le (.word (4000000+budget)) (.word 10000000) := by
        cases c.checked <;> rfl
      rw [same]
      simpa [bound] using cmp
  rw [Stmt.eval] at guard
  dsimp only at guard
  rw [expression] at guard
  cases guard
  obtain ⟨r4,_,_,_,decl4,tail⟩ := ordered_head _ _ _ _ _ _ _ _ tail
  rw [Stmt.eval] at decl4
  dsimp only at decl4
  rw [Ty.defaultValue] at decl4
  cases decl4
  cases tail
  exact ⟨rfl,bound,width⟩

/-- The operations request receives the derived sum from the very same getter,
addition and guard prefix. Earlier batch loading and loop remain separate. -/
theorem operations_callback_request (fn : InternalFunction) (n t c r suffix trace after p supplied bounty budget)
    (found : t.lookup? gasGetterKey=some fn) (valid : gasGetterCheck fn=true)
    (hp : p<R) (hs : supplied<R) (hb : bounty<R) (fit : budget<2^32)
    (P : r.lookupLocal? "proposedRepPerEthPrice"=some (.word p))
    (S : r.lookupLocal? "requestedInitialAttoWeth"=some (.word supplied))
    (B : r.lookupLocal? "bountyAttoEth"=some (.word bounty))
    (batch : r.lookupLocal? "_sol_hoist_1"=some (.word budget))
    (run : Ordered (n+6) t c r (operationsCallbackPrefix ++ [publicBlock true suffix]) trace after) :
    NumericCallee (n+3) t c requestKey [.word p,.word supplied,.word bounty,.word (4000000+budget)] ∧
      4000000+budget≤10000000 := by
  obtain ⟨before,_,_,_,prior,tail⟩ := ordered_split _ _ _ _ _ _ _ _ run
  obtain ⟨same,bound,width⟩ := operations_callback_prefix fn n t c r _ before budget found valid fit batch prior
  subst before
  obtain ⟨last,_,_,_,call,tail⟩ := ordered_head _ _ _ _ _ _ _ _ tail
  cases tail
  refine ⟨?_,bound⟩
  apply public_block_arguments true (n+3) t c (operationsReady r budget) suffix _ after p supplied bounty (4000000+budget) hp hs hb width
  · simpa [operationsReady,lookup_declare_other] using P
  · simpa [operationsReady,lookup_declare_other] using S
  · simpa [operationsReady,lookup_declare_other] using B
  · simp [gasSource,operationsReady,lookup_declare_other,lookup_declare_self]
  · exact call

/-- Authenticate the contiguous operations callback suffix in the checked
model, retaining the preceding guards and loop rather than replacing them. -/
def operationsCallbackSite (body : Stmt) : Bool :=
  match atPath body [5] with
  | some (.block rows) => match (rows.drop 7).take 5 with
    | [.varDecl .uint256 "_sol_hoist_0" none,
       .block [.varDecl .uint256 "_ret_getSettlementCallbackGasLimit_0" none,
         .captureReturn ["_ret_getSettlementCallbackGasLimit_0"]
           (.internalCall ["_ret_getSettlementCallbackGasLimit_0"] "__internal_getSettlementCallbackGasLimit()#[]" []),
         .assign (.var "_sol_hoist_0") (.var "_ret_getSettlementCallbackGasLimit_0")],
       .varDecl .uint256 "callbackGas" (some (.castOp .uintCleanup 256 (.castOp .uintCleanup 256
         (.binary .add (.castOp .uintCleanup 256 (.castOp .uintCast 256 (.var "_sol_hoist_0")))
           (.castOp .uintCleanup 256 (.var "_sol_hoist_1")))))),
       .requireStmt (.binary .le (.castOp .uintCleanup 256 (.var "callbackGas"))
         (.ternary (.word 1) (.word 10000000) (.word 10000000))) (some "Callback gas exceeds limit"),
       .varDecl .uint256 "_sol_hoist_0" none] => true
    | _ => false
  | _ => false

theorem operations_callback_source (body : Stmt) (valid : operationsCallbackSite body=true) :
    ∃ rows, atPath body [5]=some (.block rows) ∧
      (rows.drop 7).take 5=operationsCallbackPrefix := by
  unfold operationsCallbackSite at valid
  split at valid
  · split at valid
    · exact ⟨_,by assumption,by assumption⟩
    · contradiction
  · contradiction

end Inv48.RequestTransport
#print axioms Inv48.RequestTransport.assign_reference
#print axioms Inv48.RequestTransport.quote_return

#print axioms Inv48.RequestTransport.reference_copy
#print axioms Inv48.RequestTransport.quote_alias
#print axioms Inv48.RequestTransport.quote_to_escrow

#print axioms Inv48.RequestTransport.request_entry
#print axioms Inv48.RequestTransport.numeric_request_entry

#print axioms Inv48.RequestTransport.frame_assign_same
#print axioms Inv48.RequestTransport.locals_assign_same
#print axioms Inv48.RequestTransport.source_cleanup
#print axioms Inv48.RequestTransport.source_prefix

#print axioms Inv48.RequestTransport.transport_source

#print axioms Inv48.RequestTransport.quote_entry

#print axioms Inv48.RequestTransport.operations_gas_guard

#print axioms Inv48.RequestTransport.gas_getter_body

#print axioms Inv48.RequestTransport.gas_getter_source
#print axioms Inv48.RequestTransport.request_signature
#print axioms Inv48.RequestTransport.operations_gas_source

#print axioms Inv48.RequestTransport.gas_getter_call

#print axioms Inv48.RequestTransport.quote_return_to_escrow

#print axioms Inv48.RequestTransport.source_prefix_source

#print axioms Inv48.RequestTransport.gas_hoist

#print axioms Inv48.RequestTransport.plain_gas_prefix
#print axioms Inv48.RequestTransport.plain_request_numeric

#print axioms Inv48.RequestTransport.plain_route_numeric

#print axioms Inv48.RequestTransport.plain_skeleton_source
#print axioms Inv48.RequestTransport.plain_route_source

#print axioms Inv48.RequestTransport.plain_source_request

#print axioms Inv48.RequestTransport.operations_callback_eval
#print axioms Inv48.RequestTransport.operations_callback_prefix
#print axioms Inv48.RequestTransport.operations_callback_request

#print axioms Inv48.RequestTransport.operations_callback_source

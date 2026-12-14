import Inv48RequestNumeric
open SolidCore.Solidity.Source EvmCompiler.Simulation Inv32Division
namespace Inv48.RequestFields
open Inv48.MainExecution Inv48.RequestArguments Inv48.RequestExecution Inv48.RequestNumeric
set_option maxRecDepth 262144
set_option maxHeartbeats 20000000

/-- Read one funding amount from the actual allocated quote cell. -/
theorem quote_field (c : Context) (r : Runtime) (id a rep halt fee index value : Nat)
    (binding : r.lookupLocal? "quote"=some (.memoryRef id))
    (cell : r.loadMemory? id=some (quoteTuple a rep halt fee))
    (field : (index=0 ∧ value=a) ∨ (index=1 ∧ value=rep) ∨ (index=2 ∧ value=halt))
    (fit : value<R) :
    Expr.eval c r (.castOp .uintCleanup 256 (.index (.var "quote") (.word index)))=
      pure (.word value,r) := by
  rcases field with ⟨rfl,rfl⟩ | ⟨rfl,rfl⟩ | ⟨rfl,rfl⟩
  all_goals
    have clean := Inv32Guards.cleanupWord c.checked _ fit
    simp [Expr.eval,Expr.orderFuel,Expr.evalFuel,
      Expr.hasStorageRoot,Expr.hasStorageRefRoot,Runtime.lookupStorageBase?,
      binding,Runtime.derefMemoryValue,cell,quoteTuple,Expr.evalListFuel,
      Bind.bind,Pure.pure,Interaction.pure,
      normWord,SolidCore.Solidity.Shared.norm,SolidCore.Solidity.Shared.wordModulus,
      EvmYul.UInt256.size,liftM,MonadLiftT.monadLift,MonadLift.monadLift,SolI.ofExcept]
    unfold_current_quote_index
    simp [Value.expectWord,Runtime.derefMemoryValue,Value.index?,
      SolidCore.Solidity.Shared.norm,SolidCore.Solidity.Shared.wordModulus,
      EvmYul.UInt256.size,listGet?]
    rw [clean]
    rfl

def gasSource (operations : Bool) : String := if operations then "callbackGas" else "#view42607"
def gasExpr (operations : Bool) : Expr := if operations then
  .castOp .uintCast 32 (.castOp .uintCleanup 256 (.castOp .uintCast 256 (.var "callbackGas")))
  else .castOp .uintCleanup 32 (.var "#view42607")

private theorem cleanup32_word (checked : Bool) (value : Nat) (fit : value<2^32) :
    uintCleanup? checked 32 (.word value)=.ok (.word value) := by
  have wide : value<R := lt_trans fit (by decide)
  have norm : SolidCore.Solidity.Shared.norm value=value := Nat.mod_eq_of_lt wide
  change value<4294967296 at fit
  simp [uintCleanup?,uintCast?,Value.forceAbiLazy,Value.asStorageWord?,norm,
    Nat.mod_eq_of_lt fit,Nat.not_le_of_gt fit,Bind.bind,Except.bind]

theorem cleanup32_local (c : Context) (r : Runtime) (name : String) (value : Nat)
    (fit : value<2^32) (read : r.lookupLocal? name=some (.word value)) :
    Expr.eval c r (.castOp .uintCleanup 32 (.var name))=pure (.word value,r) := by
  change Expr.evalFuel 3 c r (.castOp .uintCleanup 32 (.var name))=_
  rw [Expr.evalFuel,Inv32Guards.readWord 1 c r name value read]
  simp only [Inv48.CurrentClone.bindPure,cleanup32_word c.checked value fit]
  rfl

/-- The callback gas comes from the source callback local on each public route. -/
theorem gas_read (operations : Bool) (c : Context) (r : Runtime) (gas : Nat)
    (fit : gas<2^32) (read : r.lookupLocal? (gasSource operations)=some (.word gas)) :
    Expr.eval c r (gasExpr operations)=pure (.word gas,r) := by
  cases operations with
  | false => exact cleanup32_local c r "#view42607" gas fit read
  | true =>
    have wide : gas<R := lt_trans fit (by decide)
    have inner := Inv48.MinimumMax.cast_local c r "callbackGas" gas wide read
    change Expr.evalFuel 5 c r (.castOp .uintCast 32
      (.castOp .uintCleanup 256 (.castOp .uintCast 256 (.var "callbackGas"))))=_
    rw [Expr.evalFuel,show Expr.evalFuel 4 c r (.castOp .uintCleanup 256
      (.castOp .uintCast 256 (.var "callbackGas")))=pure (.word gas,r) from inner]
    have cast : uintCast? 32 (.word gas)=.ok (.word gas) := by
      change gas<4294967296 at fit
      simp [uintCast?,Value.forceAbiLazy,Value.asStorageWord?,SolidCore.Solidity.Shared.norm,
        show gas%SolidCore.Solidity.Shared.wordModulus=gas from Nat.mod_eq_of_lt wide,
        Nat.mod_eq_of_lt fit,Bind.bind,Except.bind]
    simp only [Inv48.CurrentClone.bindPure,cast]
    rfl

def publicPrefix (operations : Bool) : List Stmt := quoteDeclarations ++ [
  .varDecl .uint256 "_ic_arg_3" (some (gasExpr operations)),
  .varDecl .uint256 "_ret__requestPrice_0" none]

/-- Public request words are derived from the source scalars and callback gas
before the private request call is entered. -/
theorem public_prefix_words (operations : Bool) (n t c r trace after p supplied bounty gas)
    (hp : p<R) (hs : supplied<R) (hb : bounty<R) (hg : gas<2^32)
    (P : r.lookupLocal? "proposedRepPerEthPrice"=some (.word p))
    (S : r.lookupLocal? "requestedInitialAttoWeth"=some (.word supplied))
    (B : r.lookupLocal? "bountyAttoEth"=some (.word bounty))
    (G : r.lookupLocal? (gasSource operations)=some (.word gas))
    (run : Ordered (n+1) t c r (publicPrefix operations) trace after) :
    Expr.evalRefArgList c after args4.value=pure ([.word p,.word supplied,.word bounty,.word gas],after) := by
  obtain ⟨declared,_,_,_,declarations,tail⟩ := ordered_split _ _ _ _ _ _ _ _ run
  obtain ⟨same,_⟩ := quote_declarations n _ _ _ _ _ _ _ _ hp hs hb P S B declarations
  subst declared
  obtain ⟨next,_,_,_,gasDecl,tail⟩ := ordered_head _ _ _ _ _ _ _ _ tail
  have gasBinding : (quoteCaller r p supplied bounty).lookupLocal? (gasSource operations)=some (.word gas) := by
    cases operations <;> simpa [quoteCaller,gasSource,lookup_declare_other] using G
  rw [Inv32Hoist.declEval n t c _ "_ic_arg_3" .uint256 _ gas (gas_read operations c _ gas hg gasBinding) rfl] at gasDecl
  cases gasDecl
  obtain ⟨last,_,_,_,retDecl,tail⟩ := ordered_head _ _ _ _ _ _ _ _ tail
  rw [Stmt.eval] at retDecl
  dsimp only at retDecl
  rw [Ty.defaultValue] at retDecl
  cases retDecl
  cases tail
  apply words4 <;> simp [quoteCaller,lookup_declare_other,lookup_declare_self]


def escrowPrefix : List Stmt := [
  .varDecl .address "_ic_arg_0" (some .caller),
  .varDecl .uint256 "_ic_arg_1" (some (.castOp .uintCleanup 256 (.index (.var "quote") (.word 0)))),
  .varDecl .uint256 "_ic_arg_2" (some (.castOp .uintCleanup 256 (.index (.var "quote") (.word 1)))),
  .varDecl .uint256 "_ic_arg_3" (some (.castOp .uintCleanup 256 (.index (.var "quote") (.word 2)))),
  .varDecl .uint256 "_ic_arg_4" (some (.castOp .uintCleanup 256 (.var "bountyAttoEth"))),
  .varDecl .uint256 "_ic_arg_5" (some (.castOp .uintCleanup 32 (.var "callbackGasLimit"))),
  .varDecl .uint256 "_ret__createReportEscrow_0" none,
  .varDecl .address "_ret__createReportEscrow_1" none]

/-- The actual escrow declarations read sponsor from the context and funding
amounts from the original quote cell, retaining their own declaration runtime. -/
theorem escrow_prefix_words (n t c r trace after id a rep halt fee bounty gas)
    (ha : a<R) (hr : rep<R) (hh : halt<R) (hb : bounty<R) (hg : gas<2^32)
    (binding : r.lookupLocal? "quote"=some (.memoryRef id))
    (cell : r.loadMemory? id=some (quoteTuple a rep halt fee))
    (B : r.lookupLocal? "bountyAttoEth"=some (.word bounty))
    (G : r.lookupLocal? "callbackGasLimit"=some (.word gas))
    (run : Ordered (n+1) t c r escrowPrefix trace after) :
    Expr.evalRefArgList c after args6.value=
      pure ([.word c.sender,.word a,.word rep,.word halt,.word bounty,.word gas],after) := by
  let s1 := r.declareLocal "_ic_arg_0" (.word c.sender)
  let s2 := s1.declareLocal "_ic_arg_1" (.word a)
  let s3 := s2.declareLocal "_ic_arg_2" (.word rep)
  let s4 := s3.declareLocal "_ic_arg_3" (.word halt)
  let s5 := s4.declareLocal "_ic_arg_4" (.word bounty)
  obtain ⟨r0,_,_,_,decl0,tail⟩ := ordered_head _ _ _ _ _ _ _ _ run
  have first : Stmt.eval (n+1) t c r (.varDecl .address "_ic_arg_0" (some .caller))=pure (.normal s1) := by
    apply Inv32Hoist.declEval
    rfl
    rfl
  rw [first] at decl0
  cases decl0
  obtain ⟨r1,_,_,_,decl1,tail⟩ := ordered_head _ _ _ _ _ _ _ _ tail
  have q1 : s1.lookupLocal? "quote"=some (.memoryRef id) := by
    simpa [s1,lookup_declare_other] using binding
  rw [Inv32Hoist.declEval n t c s1 "_ic_arg_1" .uint256 _ a
    (quote_field c s1 id a rep halt fee 0 a q1 cell (Or.inl ⟨rfl,rfl⟩) ha) rfl] at decl1
  cases decl1
  obtain ⟨r2,_,_,_,decl2,tail⟩ := ordered_head _ _ _ _ _ _ _ _ tail
  have q2 : s2.lookupLocal? "quote"=some (.memoryRef id) := by
    simpa [s2,lookup_declare_other] using q1
  rw [Inv32Hoist.declEval n t c s2 "_ic_arg_2" .uint256 _ rep
    (quote_field c s2 id a rep halt fee 1 rep q2 cell (Or.inr (Or.inl ⟨rfl,rfl⟩)) hr) rfl] at decl2
  cases decl2
  obtain ⟨r3,_,_,_,decl3,tail⟩ := ordered_head _ _ _ _ _ _ _ _ tail
  have q3 : s3.lookupLocal? "quote"=some (.memoryRef id) := by
    simpa [s3,lookup_declare_other] using q2
  rw [Inv32Hoist.declEval n t c s3 "_ic_arg_3" .uint256 _ halt
    (quote_field c s3 id a rep halt fee 2 halt q3 cell (Or.inr (Or.inr ⟨rfl,rfl⟩)) hh) rfl] at decl3
  cases decl3
  obtain ⟨r4,_,_,_,decl4,tail⟩ := ordered_head _ _ _ _ _ _ _ _ tail
  have bountyRead : s4.lookupLocal? "bountyAttoEth"=some (.word bounty) := by
    simpa [s4,s3,s2,s1,lookup_declare_other] using B
  rw [Inv32Hoist.declEval n t c s4 "_ic_arg_4" .uint256 _ bounty
    (minimum_clean_local c s4 "bountyAttoEth" bounty hb bountyRead) rfl] at decl4
  cases decl4
  obtain ⟨r5,_,_,_,decl5,tail⟩ := ordered_head _ _ _ _ _ _ _ _ tail
  have gasRead : s5.lookupLocal? "callbackGasLimit"=some (.word gas) := by
    simpa [s5,s4,s3,s2,s1,lookup_declare_other] using G
  rw [Inv32Hoist.declEval n t c s5 "_ic_arg_5" .uint256 _ gas
    (cleanup32_local c s5 "callbackGasLimit" gas hg gasRead) rfl] at decl5
  cases decl5
  obtain ⟨r6,_,_,_,decl6,tail⟩ := ordered_head _ _ _ _ _ _ _ _ tail
  rw [Stmt.eval] at decl6
  dsimp only at decl6
  rw [Ty.defaultValue] at decl6
  cases decl6
  obtain ⟨r7,_,_,_,decl7,tail⟩ := ordered_head _ _ _ _ _ _ _ _ tail
  rw [Stmt.eval] at decl7
  dsimp only at decl7
  rw [Ty.defaultValue] at decl7
  cases decl7
  cases tail
  apply words6 <;> simp [s5,s4,s3,s2,s1,lookup_declare_other,lookup_declare_self]

def NumericCallee (fuel : Nat) (t : FunctionTable) (c : Context) (key : String) (values : List Value) : Prop :=
  ∃ (fn : InternalFunction) (caller entered : Runtime) (saved : LocalEnv) (result : Result)
    (bodyTrace : Interaction.Transcript), t.lookup? key=some fn ∧
    internalCallEnter? fn values caller=some (entered,saved) ∧
    Interaction.Executes (Stmt.eval fuel t {c with checked:=true} entered fn.body) bodyTrace (.ok result)

/-- Prefix declarations and the following callee use one actual block run. -/
theorem prefix_call (n t c r declarations suffix targets key arguments expected trace after)
    (prefixWords : ∀ caller checkpoint,
      Ordered (n+2) t c r.pushScope declarations checkpoint caller →
        Expr.evalRefArgList c caller arguments=pure (expected,caller))
    (run : Interaction.Executes (Stmt.eval (n+3) t c r
      (.block (declarations ++ .captureReturn targets (.internalCall targets key arguments) :: suffix)))
      trace (.ok (.normal after))) : NumericCallee n t c key expected := by
  obtain ⟨inner,_,ordered⟩ := block_ordered _ _ _ _ _ _ _ run
  obtain ⟨caller,checkpoint,_,_,prior,tail⟩ := ordered_split _ _ _ _ _ _ _ _ ordered
  obtain ⟨returned,_,_,_,captured,_⟩ := ordered_head _ _ _ _ _ _ _ _ tail
  have actual := captured_call_normal n _ _ _ _ _ _ _ _ captured
  obtain ⟨fn,values,evaluated,entered,saved,result,a,b,d,found,entry,_,reads,body,_⟩ :=
    internal_call_outcomes n _ _ _ _ _ _ _ _ actual
  obtain ⟨args,runtime,_⟩ := argument_readback _ _ _ _ _ _ _ (prefixWords caller checkpoint prior) reads
  subst values
  subst evaluated
  exact ⟨fn,caller,entered,saved,result,b,found,entry,body⟩

def publicBlock (operations : Bool) (suffix : List Stmt) : Stmt :=
  .block (publicPrefix operations ++ .captureReturn ["_ret__requestPrice_0"]
    (.internalCall ["_ret__requestPrice_0"] requestKey args4.value) :: suffix)

def escrowBlock (suffix : List Stmt) : Stmt :=
  .block (escrowPrefix ++ .captureReturn ["_ret__createReportEscrow_0","_ret__createReportEscrow_1"]
    (.internalCall ["_ret__createReportEscrow_0","_ret__createReportEscrow_1"] escrowKey args6.value) :: suffix)

theorem public_block_arguments (operations : Bool) (n t c r suffix trace after p supplied bounty gas)
    (hp : p<R) (hs : supplied<R) (hb : bounty<R) (hg : gas<2^32)
    (P : r.lookupLocal? "proposedRepPerEthPrice"=some (.word p))
    (S : r.lookupLocal? "requestedInitialAttoWeth"=some (.word supplied))
    (B : r.lookupLocal? "bountyAttoEth"=some (.word bounty))
    (G : r.lookupLocal? (gasSource operations)=some (.word gas))
    (run : Interaction.Executes (Stmt.eval (n+3) t c r (publicBlock operations suffix)) trace (.ok (.normal after))) :
    NumericCallee n t c requestKey [.word p,.word supplied,.word bounty,.word gas] := by
  apply prefix_call n t c r _ _ _ _ _ _ trace after _ run
  intro caller checkpoint prior
  exact public_prefix_words operations (n+1) t c r.pushScope checkpoint caller p supplied bounty gas hp hs hb hg
    ((lookup_push_scope _ _).trans P) ((lookup_push_scope _ _).trans S)
    ((lookup_push_scope _ _).trans B) ((lookup_push_scope _ _).trans G) prior

theorem escrow_block_arguments (n t c r suffix trace after id a rep halt fee bounty gas)
    (ha : a<R) (hr : rep<R) (hh : halt<R) (hb : bounty<R) (hg : gas<2^32)
    (binding : r.lookupLocal? "quote"=some (.memoryRef id))
    (cell : r.loadMemory? id=some (quoteTuple a rep halt fee))
    (B : r.lookupLocal? "bountyAttoEth"=some (.word bounty))
    (G : r.lookupLocal? "callbackGasLimit"=some (.word gas))
    (run : Interaction.Executes (Stmt.eval (n+3) t c r (escrowBlock suffix)) trace (.ok (.normal after))) :
    NumericCallee n t c escrowKey [.word c.sender,.word a,.word rep,.word halt,.word bounty,.word gas] := by
  apply prefix_call n t c r _ _ _ _ _ _ trace after _ run
  intro caller checkpoint prior
  exact escrow_prefix_words (n+1) t c r.pushScope checkpoint caller id a rep halt fee bounty gas ha hr hh hb hg
    ((lookup_push_scope _ _).trans binding) cell ((lookup_push_scope _ _).trans B)
    ((lookup_push_scope _ _).trans G) prior

def publicBlockPath (operations : Bool) : List Nat := if operations then [5,12] else [4,0,4]
def publicSite (operations : Bool) (body : Stmt) : Bool :=
  match operations,atPath body (publicBlockPath operations) with
  | false,some (.block (
      .varDecl .uint256 "_ic_arg_0" (some (.castOp .uintCleanup 256 (.var "proposedRepPerEthPrice"))) ::
      .varDecl .uint256 "_ic_arg_1" (some (.castOp .uintCleanup 256 (.var "requestedInitialAttoWeth"))) ::
      .varDecl .uint256 "_ic_arg_2" (some (.castOp .uintCleanup 256 (.var "bountyAttoEth"))) ::
      .varDecl .uint256 "_ic_arg_3" (some (.castOp .uintCleanup 32 (.var "#view42607"))) ::
      .varDecl .uint256 "_ret__requestPrice_0" none ::
      .captureReturn ["_ret__requestPrice_0"] (.internalCall ["_ret__requestPrice_0"] "__internal__requestPrice(uint256,uint256,uint256,uint32)#[SolidCore.Solidity.Ty.uint 256,\n SolidCore.Solidity.Ty.uint 256,\n SolidCore.Solidity.Ty.uint 256,\n SolidCore.Solidity.Ty.uint 32]"
        [.var "_ic_arg_0",.var "_ic_arg_1",.var "_ic_arg_2",.var "_ic_arg_3"]) :: _)) => true
  | true,some (.block (
      .varDecl .uint256 "_ic_arg_0" (some (.castOp .uintCleanup 256 (.var "proposedRepPerEthPrice"))) ::
      .varDecl .uint256 "_ic_arg_1" (some (.castOp .uintCleanup 256 (.var "requestedInitialAttoWeth"))) ::
      .varDecl .uint256 "_ic_arg_2" (some (.castOp .uintCleanup 256 (.var "bountyAttoEth"))) ::
      .varDecl .uint256 "_ic_arg_3" (some (.castOp .uintCast 32 (.castOp .uintCleanup 256 (.castOp .uintCast 256 (.var "callbackGas"))))) ::
      .varDecl .uint256 "_ret__requestPrice_0" none ::
      .captureReturn ["_ret__requestPrice_0"] (.internalCall ["_ret__requestPrice_0"] "__internal__requestPrice(uint256,uint256,uint256,uint32)#[SolidCore.Solidity.Ty.uint 256,\n SolidCore.Solidity.Ty.uint 256,\n SolidCore.Solidity.Ty.uint 256,\n SolidCore.Solidity.Ty.uint 32]"
        [.var "_ic_arg_0",.var "_ic_arg_1",.var "_ic_arg_2",.var "_ic_arg_3"]) :: _)) => true
  | _,_ => false

theorem public_source (operations : Bool) (body : Stmt) (valid : publicSite operations body=true) :
    ∃ suffix, atPath body (publicBlockPath operations)=some (publicBlock operations suffix) := by
  cases operations <;> unfold publicSite at valid <;> split at valid
  all_goals first | exact ⟨_,by assumption⟩ | contradiction

def escrowSite (body : Stmt) : Bool :=
  match atPath body [5,7] with
  | some (.block (
      .varDecl .address "_ic_arg_0" (some .caller) ::
      .varDecl .uint256 "_ic_arg_1" (some (.castOp .uintCleanup 256 (.index (.var "quote") (.word 0)))) ::
      .varDecl .uint256 "_ic_arg_2" (some (.castOp .uintCleanup 256 (.index (.var "quote") (.word 1)))) ::
      .varDecl .uint256 "_ic_arg_3" (some (.castOp .uintCleanup 256 (.index (.var "quote") (.word 2)))) ::
      .varDecl .uint256 "_ic_arg_4" (some (.castOp .uintCleanup 256 (.var "bountyAttoEth"))) ::
      .varDecl .uint256 "_ic_arg_5" (some (.castOp .uintCleanup 32 (.var "callbackGasLimit"))) ::
      .varDecl .uint256 "_ret__createReportEscrow_0" none ::
      .varDecl .address "_ret__createReportEscrow_1" none ::
      .captureReturn ["_ret__createReportEscrow_0","_ret__createReportEscrow_1"]
        (.internalCall ["_ret__createReportEscrow_0","_ret__createReportEscrow_1"] "__internal__createReportEscrow(address,uint256,uint256,uint256,uint256,uint32)#[SolidCore.Solidity.Ty.address false,\n SolidCore.Solidity.Ty.uint 256,\n SolidCore.Solidity.Ty.uint 256,\n SolidCore.Solidity.Ty.uint 256,\n SolidCore.Solidity.Ty.uint 256,\n SolidCore.Solidity.Ty.uint 32]"
          [.var "_ic_arg_0",.var "_ic_arg_1",.var "_ic_arg_2",.var "_ic_arg_3",.var "_ic_arg_4",.var "_ic_arg_5"]) :: _)) => true
  | _ => false

theorem escrow_source (body : Stmt) (valid : escrowSite body=true) :
    ∃ suffix, atPath body [5,7]=some (escrowBlock suffix) := by
  unfold escrowSite at valid
  split at valid
  · exact ⟨_,by assumption⟩
  · contradiction

/-- The public source scalars feed the private request at its actual checkpoint. -/
theorem public_numeric (operations : Bool) (n t c r body trace after)
    (valid : publicSite operations body=true)
    (run : Interaction.Executes (Stmt.eval (n+(publicBlockPath operations).length+3) t c r body)
      trace (.ok (.normal after))) :
    ∃ (before : Runtime), ∀ p supplied bounty gas,
      p<R → supplied<R → bounty<R → gas<2^32 →
      before.lookupLocal? "proposedRepPerEthPrice"=some (.word p) →
      before.lookupLocal? "requestedInitialAttoWeth"=some (.word supplied) →
      before.lookupLocal? "bountyAttoEth"=some (.word bounty) →
      before.lookupLocal? (gasSource operations)=some (.word gas) →
      NumericCallee n t c requestKey [.word p,.word supplied,.word bounty,.word gas] := by
  obtain ⟨suffix,site⟩ := public_source operations body valid
  obtain ⟨fuel,before,after,_,checkpoint,_,enough,_,block⟩ := path_normal (publicBlockPath operations) _ _ _ _ _ _ _ _ site run
  have fuelEq : fuel=n+3 := by omega
  subst fuel
  exact ⟨before,fun p supplied bounty gas hp hs hb hg P S B G =>
    public_block_arguments operations n t c before suffix checkpoint after p supplied bounty gas hp hs hb hg P S B G block⟩

/-- The private request supplies the escrow's funding words from its quote cell. -/
theorem escrow_numeric (n t c r body trace after)
    (valid : escrowSite body=true)
    (run : Interaction.Executes (Stmt.eval (n+5) t c r body) trace (.ok (.normal after))) :
    ∃ (before : Runtime), ∀ id a rep halt fee bounty gas,
      a<R → rep<R → halt<R → bounty<R → gas<2^32 →
      before.lookupLocal? "quote"=some (.memoryRef id) →
      before.loadMemory? id=some (quoteTuple a rep halt fee) →
      before.lookupLocal? "bountyAttoEth"=some (.word bounty) →
      before.lookupLocal? "callbackGasLimit"=some (.word gas) →
      NumericCallee n t c escrowKey [.word c.sender,.word a,.word rep,.word halt,.word bounty,.word gas] := by
  obtain ⟨suffix,site⟩ := escrow_source body valid
  obtain ⟨fuel,before,after,_,checkpoint,_,enough,_,block⟩ := path_normal [5,7] _ _ _ _ _ _ _ _ site run
  have fuelEq : fuel=n+3 := by simp only [List.length_cons,List.length_nil] at enough; omega
  subst fuel
  exact ⟨before,fun id a rep halt fee bounty gas ha hr hh hb hg Q M B G =>
    escrow_block_arguments n t c before suffix checkpoint after id a rep halt fee bounty gas ha hr hh hb hg Q M B G block⟩

end Inv48.RequestFields
#print axioms Inv48.RequestFields.quote_field
#print axioms Inv48.RequestFields.gas_read

#print axioms Inv48.RequestFields.public_prefix_words

#print axioms Inv48.RequestFields.cleanup32_local
#print axioms Inv48.RequestFields.escrow_prefix_words

#print axioms Inv48.RequestFields.prefix_call
#print axioms Inv48.RequestFields.public_block_arguments
#print axioms Inv48.RequestFields.escrow_block_arguments

#print axioms Inv48.RequestFields.public_source
#print axioms Inv48.RequestFields.escrow_source
#print axioms Inv48.RequestFields.public_numeric
#print axioms Inv48.RequestFields.escrow_numeric

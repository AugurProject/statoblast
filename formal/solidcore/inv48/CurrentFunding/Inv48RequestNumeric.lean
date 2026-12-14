import Inv48RequestArguments
open SolidCore.Solidity.Source EvmCompiler.Simulation Inv32Division
namespace Inv48.RequestNumeric
open Inv48.MainExecution Inv48.RequestArguments Inv48.RequestExecution
set_option maxRecDepth 262144
set_option maxHeartbeats 20000000

def quoteDeclarations : List Stmt := [
  .varDecl .uint256 "_ic_arg_0" (some (.castOp .uintCleanup 256 (.var "proposedRepPerEthPrice"))),
  .varDecl .uint256 "_ic_arg_1" (some (.castOp .uintCleanup 256 (.var "requestedInitialAttoWeth"))),
  .varDecl .uint256 "_ic_arg_2" (some (.castOp .uintCleanup 256 (.var "bountyAttoEth")))]

def quoteCaller (r : Runtime) (p supplied bounty : Nat) :=
  r.declareLocal "_ic_arg_0" (.word p) |>.declareLocal "_ic_arg_1" (.word supplied)
    |>.declareLocal "_ic_arg_2" (.word bounty)

/-- The quote arguments are derived from the source scalar declarations at
this actual checkpoint, rather than assumptions about temporary argument locals. -/
theorem quote_declarations (n t c r trace after p supplied bounty)
    (hp : p<R) (hs : supplied<R) (hb : bounty<R)
    (P : r.lookupLocal? "proposedRepPerEthPrice"=some (.word p))
    (S : r.lookupLocal? "requestedInitialAttoWeth"=some (.word supplied))
    (B : r.lookupLocal? "bountyAttoEth"=some (.word bounty))
    (run : Ordered (n+1) t c r quoteDeclarations trace after) :
    after=quoteCaller r p supplied bounty ∧
      Expr.evalRefArgList c after args3.value=pure ([.word p,.word supplied,.word bounty],after) := by
  obtain ⟨r0,_,_,_,decl0,tail⟩ := ordered_head _ _ _ _ _ _ _ _ run
  have first : Stmt.eval (n+1) t c r (.varDecl .uint256 "_ic_arg_0" (some (.castOp .uintCleanup 256 (.var "proposedRepPerEthPrice"))))=
      pure (.normal (r.declareLocal "_ic_arg_0" (.word p))) := by
    apply Inv32Hoist.declEval
    exact Inv32Guards.clean _ _ _ _ _ hp (Inv32Guards.readWord _ _ _ _ _ P)
    rfl
  rw [first] at decl0
  cases decl0
  obtain ⟨r1,_,_,_,decl1,tail⟩ := ordered_head _ _ _ _ _ _ _ _ tail
  have second : Stmt.eval (n+1) t c (r.declareLocal "_ic_arg_0" (.word p)) (.varDecl .uint256 "_ic_arg_1" (some (.castOp .uintCleanup 256 (.var "requestedInitialAttoWeth"))))=
      pure (.normal ((r.declareLocal "_ic_arg_0" (.word p)).declareLocal "_ic_arg_1" (.word supplied))) := by
    apply Inv32Hoist.declEval
    apply Inv32Guards.clean _ _ _ _ _ hs
    exact Inv32Guards.readWord _ _ _ _ _ ((lookup_declare_other _ _ _ _ (by decide)).trans S)
    rfl
  rw [second] at decl1
  cases decl1
  obtain ⟨r2,_,_,_,decl2,tail⟩ := ordered_head _ _ _ _ _ _ _ _ tail
  have third : Stmt.eval (n+1) t c
      ((r.declareLocal "_ic_arg_0" (.word p)).declareLocal "_ic_arg_1" (.word supplied)) (.varDecl .uint256 "_ic_arg_2" (some (.castOp .uintCleanup 256 (.var "bountyAttoEth"))))=
      pure (.normal (quoteCaller r p supplied bounty)) := by
    apply Inv32Hoist.declEval
    apply Inv32Guards.clean _ _ _ _ _ hb
    exact Inv32Guards.readWord _ _ _ _ _ ((lookup_declare_other _ _ _ _ (by decide)).trans
      ((lookup_declare_other _ _ _ _ (by decide)).trans B))
    rfl
  rw [third] at decl2
  cases decl2
  cases tail
  refine ⟨rfl,words3 c _ p supplied bounty ?_ ?_ ?_⟩ <;>
    simp [quoteCaller,lookup_declare_other,lookup_declare_self]

def quoteBlock (suffix : List Stmt) : Stmt := .block (quoteDeclarations ++ [
  .memoryVarDecl quoteType "_ret__quoteReportFunding_0" none,
  .captureReturn ["_ret__quoteReportFunding_0"]
    (.internalCall ["_ret__quoteReportFunding_0"] quoteKey args3.value)] ++ suffix)

/-- Exact source declaration and call site for the private quote. -/
def quoteBlockSite (body : Stmt) : Bool :=
  match atPath body [5,4] with
  | some (.block (
      .varDecl .uint256 "_ic_arg_0" (some (.castOp .uintCleanup 256 (.var "proposedRepPerEthPrice"))) ::
      .varDecl .uint256 "_ic_arg_1" (some (.castOp .uintCleanup 256 (.var "requestedInitialAttoWeth"))) ::
      .varDecl .uint256 "_ic_arg_2" (some (.castOp .uintCleanup 256 (.var "bountyAttoEth"))) ::
      .memoryVarDecl (.tuple [.uint256,.uint256,.uint256,.uint256]) "_ret__quoteReportFunding_0" none ::
      .captureReturn ["_ret__quoteReportFunding_0"] (.internalCall ["_ret__quoteReportFunding_0"]
        "__internal__quoteReportFunding(uint256,uint256,uint256)#[SolidCore.Solidity.Ty.uint 256, SolidCore.Solidity.Ty.uint 256, SolidCore.Solidity.Ty.uint 256]"
        [.var "_ic_arg_0",.var "_ic_arg_1",.var "_ic_arg_2"]) :: _)) => true
  | _ => false

theorem quote_block_source (body : Stmt) (valid : quoteBlockSite body=true) :
    ∃ suffix, atPath body [5,4]=some (quoteBlock suffix) := by
  unfold quoteBlockSite at valid
  split at valid
  · exact ⟨_,by assumption⟩
  · contradiction

def quoteAllocated (r : Runtime) :=
  (r.allocMemory (quoteTuple 0 0 0 0)).1.declareLocal "_ret__quoteReportFunding_0" (.memoryRef r.nextMemory)

private theorem quote_allocation (n t c r) :
    Stmt.eval (n+1) t c r (.memoryVarDecl quoteType "_ret__quoteReportFunding_0" none)=
      pure (.normal (quoteAllocated r)) := by
  simp [Stmt.eval,Runtime.declareMemoryLocal,quoteType,Ty.defaultValue,Ty.coerceValue?,
    quoteTuple,quoteAllocated]
  rfl

private theorem quote_allocated_lookup (r : Runtime) (other : String)
    (different : other≠"_ret__quoteReportFunding_0") :
    (quoteAllocated r).lookupLocal? other=r.lookupLocal? other := by
  rw [quoteAllocated,lookup_declare_other _ _ _ _ different]
  rfl

/-- The declarations and the quote callee belong to the same block run.
Argument evaluation fixes the actual entered values and keeps its runtime. -/
theorem quote_block_arguments (n t c r suffix trace after p supplied bounty)
    (hp : p<R) (hs : supplied<R) (hb : bounty<R)
    (P : r.lookupLocal? "proposedRepPerEthPrice"=some (.word p))
    (S : r.lookupLocal? "requestedInitialAttoWeth"=some (.word supplied))
    (B : r.lookupLocal? "bountyAttoEth"=some (.word bounty))
    (run : Interaction.Executes (Stmt.eval (n+3) t c r (quoteBlock suffix)) trace (.ok (.normal after))) :
    ∃ (fn : InternalFunction) (caller entered : Runtime) (saved : LocalEnv) (result : Result)
      (bodyTrace : Interaction.Transcript),
      t.lookup? quoteKey=some fn ∧
      internalCallEnter? fn [.word p,.word supplied,.word bounty] caller=some (entered,saved) ∧
      Interaction.Executes (Stmt.eval n t {c with checked:=true} entered fn.body) bodyTrace (.ok result) := by
  obtain ⟨inner,exit,ordered⟩ := block_ordered _ _ _ _ _ _ _ run
  change Ordered (n+2) t c r.pushScope
    (quoteDeclarations ++ (.memoryVarDecl quoteType "_ret__quoteReportFunding_0" none ::
      .captureReturn ["_ret__quoteReportFunding_0"]
        (.internalCall ["_ret__quoteReportFunding_0"] quoteKey args3.value) :: suffix)) _ inner at ordered
  obtain ⟨declared,_,_,_,declarations,tail⟩ := ordered_split _ _ _ _ _ _ _ _ ordered
  obtain ⟨same,words⟩ := quote_declarations (n+1) _ _ _ _ _ _ _ _ hp hs hb
    ((lookup_push_scope _ _).trans P) ((lookup_push_scope _ _).trans S) ((lookup_push_scope _ _).trans B) declarations
  subst declared
  obtain ⟨caller,_,_,_,decl,tail⟩ := ordered_head _ _ _ _ _ _ _ _ tail
  rw [quote_allocation] at decl
  cases decl
  obtain ⟨returned,_,_,_,captured,tail⟩ := ordered_head _ _ _ _ _ _ _ _ tail
  have actual := captured_call_normal n _ _ _ _ _ _ _ _ captured
  obtain ⟨fn,arguments,evaluated,entered,saved,result,a,b,d,found,entry,split,reads,body,finish⟩ :=
    internal_call_outcomes n _ _ _ _ _ _ _ _ actual
  have expected : Expr.evalRefArgList c
      (quoteAllocated (quoteCaller r.pushScope p supplied bounty))
      args3.value=pure ([.word p,.word supplied,.word bounty],
        quoteAllocated (quoteCaller r.pushScope p supplied bounty)) := by
    apply words3 <;> rw [quote_allocated_lookup _ _ (by decide)] <;>
      simp [quoteCaller,lookup_declare_other,lookup_declare_self]
  obtain ⟨args,runtime,empty⟩ := argument_readback _ _ _ _ _ _ _ expected reads
  subst arguments
  subst evaluated
  exact ⟨fn,_,entered,saved,result,b,found,entry,body⟩

/-- The private request supplies the numeric quote call from its actual block
checkpoint. The source equality authenticates the lowered declaration prefix. -/
theorem request_quote_numeric (n t c r body trace after)
    (valid : quoteBlockSite body=true)
    (run : Interaction.Executes (Stmt.eval (n+5) t c r body) trace (.ok (.normal after))) :
    ∃ (before : Runtime), ∀ p supplied bounty,
      p<R → supplied<R → bounty<R →
      before.lookupLocal? "proposedRepPerEthPrice"=some (.word p) →
      before.lookupLocal? "requestedInitialAttoWeth"=some (.word supplied) →
      before.lookupLocal? "bountyAttoEth"=some (.word bounty) →
      ∃ (fn : InternalFunction) (caller entered : Runtime) (saved : LocalEnv) (result : Result)
        (bodyTrace : Interaction.Transcript),
        t.lookup? quoteKey=some fn ∧
        internalCallEnter? fn [.word p,.word supplied,.word bounty] caller=some (entered,saved) ∧
        Interaction.Executes (Stmt.eval n t {c with checked:=true} entered fn.body) bodyTrace (.ok result) := by
  obtain ⟨suffix,site⟩ := quote_block_source body valid
  obtain ⟨fuel,before,_,_,checkpoint,_,enough,_,block⟩ := path_normal [5,4] _ _ _ _ _ _ _ _ site run
  have fuelEq : fuel=n+3 := by simp only [List.length_cons,List.length_nil] at enough; omega
  subst fuel
  exact ⟨before,fun p supplied bounty hp hs hb P S B =>
    quote_block_arguments n t c before suffix checkpoint _ p supplied bounty hp hs hb P S B block⟩

end Inv48.RequestNumeric
#print axioms Inv48.RequestNumeric.quote_declarations

#print axioms Inv48.RequestNumeric.quote_block_arguments
#print axioms Inv48.RequestNumeric.request_quote_numeric

#print axioms Inv48.RequestNumeric.quote_block_source

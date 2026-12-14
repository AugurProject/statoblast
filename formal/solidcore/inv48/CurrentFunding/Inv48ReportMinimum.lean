import Inv48MinimumScalars
open SolidCore.Solidity SolidCore.Solidity.Source EvmCompiler.Simulation Inv32Division Inv32Shapes
namespace Inv48.CurrentReportMinimum
open Inv08 CurrentClone CurrentGetters
open CurrentAggregateBody (Links hoist hoistRun poolValue seqRun blockRun seqAppend runWithBind)
set_option maxRecDepth 65536
set_option maxHeartbeats 6000000
abbrev poolView := "#view42399"
def key := CurrentCollateralMinimum.collateralKey
def wire : List Source.Byte := wordToBytesBE selectorBytes 1288540435
def data : Source.Expr := .encode .withSelector (some (.word 1288540435)) [] [] []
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
  | .tryExternalCall .staticcall (.var "#view42399")
      (.encode .withSelector (some (.word 1288540435)) [] [] [])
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

#eval match SolidCore.Solidity.TypeCheck.CheckedInput.contract
    SolidCore.Solidity.Target77_2.importedSourceUnit "SharedPoolPriceFeed" with
  | .error _ => "FAIL collateral getter translation"
  | .ok model => match model.core.table.lookup? key with
    | none => "FAIL collateral getter registration"
    | some fn => if bodyCheck fn then "CURRENT_REPORT_MINIMUM_BODY_PASS"
        else "FAIL collateral getter body"

end Inv48.CurrentReportMinimum
#print axioms Inv48.CurrentReportMinimum.prefixRun
#print axioms Inv48.CurrentReportMinimum.calldata
#print axioms Inv48.CurrentReportMinimum.bodyRun
#print axioms Inv48.CurrentReportMinimum.body_sound

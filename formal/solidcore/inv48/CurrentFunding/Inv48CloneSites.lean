import Inv48AggregateBody
import Inv48MainSourceBoundary
open SolidCore.Solidity.Source
namespace Inv48.CurrentCloneSites
open Inv08.MainClone CurrentClone CurrentGetters
def wordCheck (fn : InternalFunction) : Bool :=
  match fn.params,fn.returns with
  | [⟨"index",.uint256,false⟩,⟨"count",.uint256,false⟩],[⟨"value",.uint256,false⟩] => Inv08.MainClone.body.test fn.body
  | _,_ => false

theorem word_sound (fn : InternalFunction) (valid : wordCheck fn=true) :
    fn.params=[⟨"index",.uint256,false⟩,⟨"count",.uint256,false⟩] ∧
    fn.returns=[⟨"value",.uint256,false⟩] ∧ fn.body=Inv08.MainClone.body.value := by
  unfold wordCheck at valid
  split at valid
  · exact ⟨by assumption,by assumption,Inv08.MainClone.body.sound _ valid⟩
  · contradiction

def boundCheck (fn : InternalFunction) : Bool :=
  match fn.params,fn.returns with
  | [⟨"index",.uint256,false⟩,⟨"count",.uint256,false⟩],[⟨"_ret0",.address,false⟩] => CurrentBound.body.test fn.body
  | _,_ => false

theorem bound_sound (fn : InternalFunction) (valid : boundCheck fn=true) :
    fn.params=[⟨"index",.uint256,false⟩,⟨"count",.uint256,false⟩] ∧
    fn.returns=[⟨"_ret0",.address,false⟩] ∧ fn.body=CurrentBound.body.value := by
  unfold boundCheck at valid
  split at valid
  · exact ⟨by assumption,by assumption,CurrentBound.body.sound _ valid⟩
  · contradiction

def universeCheck (fn : InternalFunction) : Bool :=
  match fn.params,fn.returns with
  | [],[⟨"_ret0",.uint256,false⟩] => universeBody.test fn.body
  | _,_ => false

theorem universe_sound (fn : InternalFunction) (valid : universeCheck fn=true) :
    fn.params=[] ∧ fn.returns=[⟨"_ret0",.uint256,false⟩] ∧ fn.body=universeBody.value := by
  unfold universeCheck at valid
  split at valid
  · exact ⟨by assumption,by assumption,universeBody.sound _ valid⟩
  · contradiction

def poolCheck (fn : InternalFunction) : Bool :=
  match fn.params,fn.returns with
  | [],[⟨"_ret0",.address,false⟩] => poolBody.test fn.body
  | _,_ => false

theorem pool_sound (fn : InternalFunction) (valid : poolCheck fn=true) :
    fn.params=[] ∧ fn.returns=[⟨"_ret0",.address,false⟩] ∧ fn.body=poolBody.value := by
  unfold poolCheck at valid
  split at valid
  · exact ⟨by assumption,by assumption,poolBody.sound _ valid⟩
  · contradiction

open Inv32Shapes Inv03.Bodies in
def hoistPattern (ty : Pattern Ty) (ret key : String) := block [
  Stmt_varDecl ty (lit ret) Option_none,
  Stmt_captureReturn (seq [lit ret]) (Stmt_internalCall (seq [lit ret]) (lit key) List_nil),
  assign CurrentGetters.tmp (varP ret)]

def oraclePattern : Inv32Shapes.Pattern Stmt := ⟨
  CurrentAggregate.readWord (.var CurrentAggregateBody.poolView) CurrentAggregate.oracleData,
  fun
  | .tryExternalCall .staticcall (.var "#view42410")
      (.encode .withSelector (some (.word 2603245787)) [] [.uint256] [.castOp .uintCast 248 (.var "#view42413")])
      (.word 0) none false false [⟨"__ext0",.uint256,false⟩] [.uint 256]
      (.assign (.var "_sol_hoist_0") (.castOp .uintCleanup 256 (.var "__ext0"))) [] => true
  | _ => false,
  by intro v h;split at h <;> first | rfl | contradiction⟩

open Inv32Shapes Inv03.Bodies in
def aggregatePattern := block [Stmt_skip,block [block [
  Stmt_varDecl addressTy (lit CurrentGetters.tmp) Option_none,
  hoistPattern addressTy CurrentAggregateBody.poolRet poolKey,
  Stmt_varDecl addressTy (lit CurrentAggregateBody.poolView) (Option_some (varP CurrentGetters.tmp)),
  decl CurrentGetters.tmp Option_none,hoistPattern Ty_uint256 CurrentAggregateBody.universeRet universeKey,
  decl CurrentAggregateBody.universeView (Option_some (Expr_castOp CastKind_uintCleanup (lit 248) (varP CurrentGetters.tmp))),
  decl CurrentGetters.tmp Option_none,oraclePattern,ret (wvar CurrentGetters.tmp)]]]

def aggregateCheck (fn : InternalFunction) : Bool :=
  match fn.params,fn.returns with
  | [],[⟨"_ret0",.uint256,false⟩] => aggregatePattern.test fn.body
  | _,_ => false

theorem aggregate_sound (fn : InternalFunction) (valid : aggregateCheck fn=true) :
    fn.params=[] ∧ fn.returns=[⟨"_ret0",.uint256,false⟩] ∧ fn.body=CurrentAggregateBody.body := by
  unfold aggregateCheck at valid
  split at valid
  · exact ⟨by assumption,by assumption,aggregatePattern.sound _ valid⟩
  · contradiction

#eval match SolidCore.Solidity.TypeCheck.CheckedInput.contract
    SolidCore.Solidity.Target77_2.importedSourceUnit "SharedPoolPriceFeed" with
  | .error _ => "FAIL clone translation"
  | .ok model => match model.core.table.lookup? wordKey,model.core.table.lookup? CurrentBound.key,
      model.core.table.lookup? universeKey,model.core.table.lookup? poolKey,
      model.core.table.lookup? CurrentAggregateBody.key with
    | some w,some b,some u,some p,some a =>
      if wordCheck w && boundCheck b && universeCheck u && poolCheck p && aggregateCheck a then "CURRENT_CLONE_GETTERS_PASS"
      else "FAIL clone getter bodies"
    | _,_,_,_,_ => "FAIL clone getter registration"
end Inv48.CurrentCloneSites

#print axioms Inv48.CurrentCloneSites.word_sound

#print axioms Inv48.CurrentCloneSites.bound_sound

#print axioms Inv48.CurrentCloneSites.universe_sound

#print axioms Inv48.CurrentCloneSites.pool_sound

#print axioms Inv48.CurrentCloneSites.aggregate_sound

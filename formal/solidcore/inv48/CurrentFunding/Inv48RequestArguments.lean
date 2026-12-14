import Inv48ScalarTransport
open SolidCore.Solidity.Source EvmCompiler.Simulation Inv32Shapes
namespace Inv48.RequestArguments
open Inv48.MainExecution Inv48.RequestExecution Inv03.Bodies Inv48.CurrentCloneSites
set_option maxRecDepth 65536
set_option maxHeartbeats 6000000

def args3 := seq [varP "_ic_arg_0",varP "_ic_arg_1",varP "_ic_arg_2"]
def args4 := seq [varP "_ic_arg_0",varP "_ic_arg_1",varP "_ic_arg_2",varP "_ic_arg_3"]
def args6 := seq [varP "_ic_arg_0",varP "_ic_arg_1",varP "_ic_arg_2",varP "_ic_arg_3",varP "_ic_arg_4",varP "_ic_arg_5"]

def argumentSite (body : Stmt) (path : List Nat) (key : String) (args : Pattern (List Expr)) : Bool :=
  capturedSite body path key && match atPath body path with
  | some (.captureReturn _ (.internalCall _ _ actual)) => args.test actual
  | _ => false

theorem argument_site_sound (body path key args) (valid : argumentSite body path key args=true) :
    ∃ targets, targets.isEmpty=false ∧
      atPath body path=some (.captureReturn targets (.internalCall targets key args.value)) := by
  obtain ⟨captured,arguments⟩ := (by simpa only [argumentSite,Bool.and_eq_true] using valid)
  obtain ⟨targets,actual,nonempty,source⟩ := captured_source body path key captured
  change (match atPath body path with
    | some (.captureReturn _ (.internalCall _ _ actual)) => args.test actual
    | _ => false)=true at arguments
  rw [source] at arguments
  have same := args.sound actual arguments
  subst actual
  exact ⟨targets,nonempty,source⟩

/-- Actual argument evaluation retains its own runtime and transcript. A pure
word read fixes both, rather than only naming the source expressions. -/
theorem argument_readback (c : Context) (caller evaluated : Runtime) (args : List Expr)
    (actual expected : List Value) (trace : Interaction.Transcript)
    (pureRead : Expr.evalRefArgList c caller args=pure (expected,caller))
    (run : Interaction.Executes (Expr.evalRefArgList c caller args).caught trace
      (.ok (.ok (actual,evaluated)))) :
    actual=expected ∧ evaluated=caller ∧ trace=[] := by
  rw [pureRead] at run
  cases run
  exact ⟨rfl,rfl,rfl⟩

theorem words3 (ctx : Context) (r : Runtime) (a b c : Nat)
    (r0 : r.lookupLocal? "_ic_arg_0"=some (.word a))
    (r1 : r.lookupLocal? "_ic_arg_1"=some (.word b))
    (r2 : r.lookupLocal? "_ic_arg_2"=some (.word c))
    : Expr.evalRefArgList ctx r args3.value=pure ([.word a,.word b,.word c],r) := by
  change Expr.evalRefArgListFuel 4 ctx r [.var "_ic_arg_0",.var "_ic_arg_1",.var "_ic_arg_2"]=_
  simp only [Expr.evalRefArgListFuel,
    Inv32ProductCall.wordArg _ _ _ _ r0,Inv32ProductCall.wordArg _ _ _ _ r1,Inv32ProductCall.wordArg _ _ _ _ r2,CurrentClone.bindPure]

theorem words4 (ctx : Context) (r : Runtime) (a b c d : Nat)
    (r0 : r.lookupLocal? "_ic_arg_0"=some (.word a))
    (r1 : r.lookupLocal? "_ic_arg_1"=some (.word b))
    (r2 : r.lookupLocal? "_ic_arg_2"=some (.word c))
    (r3 : r.lookupLocal? "_ic_arg_3"=some (.word d))
    : Expr.evalRefArgList ctx r args4.value=pure ([.word a,.word b,.word c,.word d],r) := by
  change Expr.evalRefArgListFuel 5 ctx r [.var "_ic_arg_0",.var "_ic_arg_1",.var "_ic_arg_2",.var "_ic_arg_3"]=_
  simp only [Expr.evalRefArgListFuel,
    Inv32ProductCall.wordArg _ _ _ _ r0,Inv32ProductCall.wordArg _ _ _ _ r1,Inv32ProductCall.wordArg _ _ _ _ r2,Inv32ProductCall.wordArg _ _ _ _ r3,CurrentClone.bindPure]

theorem words6 (ctx : Context) (r : Runtime) (a b c d e f : Nat)
    (r0 : r.lookupLocal? "_ic_arg_0"=some (.word a))
    (r1 : r.lookupLocal? "_ic_arg_1"=some (.word b))
    (r2 : r.lookupLocal? "_ic_arg_2"=some (.word c))
    (r3 : r.lookupLocal? "_ic_arg_3"=some (.word d))
    (r4 : r.lookupLocal? "_ic_arg_4"=some (.word e))
    (r5 : r.lookupLocal? "_ic_arg_5"=some (.word f))
    : Expr.evalRefArgList ctx r args6.value=pure ([.word a,.word b,.word c,.word d,.word e,.word f],r) := by
  change Expr.evalRefArgListFuel 7 ctx r [.var "_ic_arg_0",.var "_ic_arg_1",.var "_ic_arg_2",.var "_ic_arg_3",.var "_ic_arg_4",.var "_ic_arg_5"]=_
  simp only [Expr.evalRefArgListFuel,
    Inv32ProductCall.wordArg _ _ _ _ r0,Inv32ProductCall.wordArg _ _ _ _ r1,Inv32ProductCall.wordArg _ _ _ _ r2,Inv32ProductCall.wordArg _ _ _ _ r3,Inv32ProductCall.wordArg _ _ _ _ r4,Inv32ProductCall.wordArg _ _ _ _ r5,CurrentClone.bindPure]

/-- The selected argument vector and all actual execution witnesses come
from the same enclosing request run. The readback implication can be applied
using words3, words4 or words6 at the recovered caller. -/
theorem observed_arguments (fuel table context body path key trace args)
    (valid : argumentSite body path key args=true)
    (observed : ObservedCallee fuel table context body path key trace) :
    ∃ (targets : List String) (fn : InternalFunction)
      (caller evaluated entered : Runtime) (saved : LocalEnv) (result : Result)
      (arguments : List Value) (argumentTrace bodyTrace : Interaction.Transcript),
      atPath body path=some (.captureReturn targets (.internalCall targets key args.value)) ∧
      table.lookup? key=some fn ∧
      Interaction.Executes (Expr.evalRefArgList context caller args.value).caught
        argumentTrace (.ok (.ok (arguments,evaluated))) ∧
      internalCallEnter? fn arguments evaluated=some (entered,saved) ∧
      Interaction.Executes (Stmt.eval fuel table {context with checked:=true} entered fn.body)
        bodyTrace (.ok result) ∧
      (∀ expected, Expr.evalRefArgList context caller args.value=pure (expected,caller) →
        arguments=expected ∧ evaluated=caller ∧ argumentTrace=[]) := by
  obtain ⟨targets,sourceArgs,fn,caller,after,evaluated,entered,callee,saved,result,arguments,values,
    first,argumentTrace,bodyTrace,later,nonempty,site,found,split,reads,entry,actual,returned,assigned⟩ := observed
  obtain ⟨canonical,_,source⟩ := argument_site_sound body path key args valid
  rw [source] at site
  cases site
  exact ⟨targets,fn,caller,evaluated,entered,saved,result,arguments,argumentTrace,bodyTrace,
    source,found,reads,entry,actual,fun expected pureRead => argument_readback _ _ _ _ _ _ _ pureRead reads⟩

#eval match SolidCore.Solidity.TypeCheck.CheckedInput.contract
    SolidCore.Solidity.Target77_2.importedSourceUnit "SharedPoolPriceFeed" with
  | .error _ => "FAIL request argument translation"
  | .ok model => match model.core.functions.find? (fun (fn : FunctionDef) => fn.name=="requestSecurityPoolPrice"),
      model.core.functions.find? (fun (fn : FunctionDef) => fn.name=="requestSecurityPoolPriceWithOperations"),
      model.core.table.lookup? requestKey with
    | some plain,some operations,some request =>
      if argumentSite plain.body (publicPath false) requestKey args4 &&
          argumentSite operations.body (publicPath true) requestKey args4 &&
          argumentSite request.body quotePath quoteKey args3 && argumentSite request.body escrowPath escrowKey args6
        then "CURRENT_REQUEST_ARGUMENTS_PASS" else "FAIL request arguments"
    | _,_,_ => "FAIL request argument registrations"

end Inv48.RequestArguments
#print axioms Inv48.RequestArguments.argument_site_sound
#print axioms Inv48.RequestArguments.argument_readback
#print axioms Inv48.RequestArguments.words3
#print axioms Inv48.RequestArguments.words4
#print axioms Inv48.RequestArguments.words6
#print axioms Inv48.RequestArguments.observed_arguments

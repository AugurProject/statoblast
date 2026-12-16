import Inv48MinimumMax
open SolidCore.Solidity.Source EvmCompiler.Simulation
namespace Inv48.RequestExecution
open Inv48.MainExecution
set_option maxRecDepth 65536
set_option maxHeartbeats 4000000

/-- A captured internal call with actual scalar or reference destinations.
The argument expressions stay source data until their actual execution is read. -/
def capturedSite (body : Stmt) (path : List Nat) (key : String) : Bool :=
  match atPath body path with
  | some (.captureReturn (ret :: rest) (.internalCall targets observed _args)) =>
      (ret :: rest)==targets && observed==key
  | _ => false

theorem captured_source (body path key) (valid : capturedSite body path key=true) :
    ∃ targets args, targets.isEmpty=false ∧
      atPath body path=some (.captureReturn targets (.internalCall targets key args)) := by
  unfold capturedSite at valid
  split at valid
  · rename_i ret rest targets observed args found
    simp only [Bool.and_eq_true,beq_iff_eq] at valid
    obtain ⟨same,linked⟩ := valid
    subst targets
    subst observed
    exact ⟨ret :: rest,args,rfl,found⟩
  · contradiction

/-- A callee observed inside one enclosing successful execution. Argument
reads keep their actual evaluated runtime and transcript. The body keeps its
entered frame; the epilogue keeps coercion, saved locals and reference writeback. -/
def ObservedCallee (fuel : Nat) (table : FunctionTable) (context : Context)
    (body : Stmt) (path : List Nat) (key : String) (trace : Interaction.Transcript) : Prop :=
  ∃ (targets : List String) (args : List Expr) (fn : InternalFunction)
    (caller after evaluated entered callee : Runtime) (saved : LocalEnv) (result : Result)
    (arguments values : List Value) (first argumentTrace bodyTrace later : Interaction.Transcript),
    targets.isEmpty=false ∧
    atPath body path=some (.captureReturn targets (.internalCall targets key args)) ∧
    table.lookup? key=some fn ∧
    trace=first ++ ((argumentTrace ++ bodyTrace) ++ later) ∧
    Interaction.Executes (Expr.evalRefArgList context caller args).caught
      argumentTrace (.ok (.ok (arguments,evaluated))) ∧
    internalCallEnter? fn arguments evaluated=some (entered,saved) ∧
    Interaction.Executes (Stmt.eval fuel table {context with checked := true} entered fn.body)
      bodyTrace (.ok result) ∧
    CalleeReturn fn result callee values ∧
    ({callee with locals := saved} : Runtime).assignNamedValuesRef? targets values=some after

theorem captured_observed_body (n table context runtime body path key trace final)
    (sites : capturedSite body path key=true)
    (run : Interaction.Executes (Stmt.eval (n+path.length+4) table context runtime body)
      trace (.ok (.normal final))) : ObservedCallee (n+2) table context body path key trace := by
  obtain ⟨targets,args,nonempty,site⟩ := captured_source _ _ _ sites
  obtain ⟨fuel,caller,after,first,checkpoint,later,enough,split,selected⟩ :=
    path_normal path _ _ _ _ _ _ _ _ site run
  have fuelEq : fuel=n+4 := by omega
  subst fuel
  have call := captured_call_normal (n+2) _ _ _ _ _ _ _ _ selected
  obtain ⟨fn,arguments,evaluated,entered,saved,result,argumentTrace,bodyTrace,finishTrace,
    found,entry,partition,reads,actual,finish⟩ := internal_call_outcomes (n+2) _ _ _ _ _ _ _ _ call
  obtain ⟨callee,values,returned,empty,assigned⟩ := finish_normal_writeback _ _ _ _ _ _ nonempty finish
  subst finishTrace
  refine ⟨targets,args,fn,caller,after,evaluated,entered,callee,saved,result,arguments,values,
    first,argumentTrace,bodyTrace,later,nonempty,site,found,?_,reads,entry,actual,returned,assigned⟩
  rw [split,partition,List.append_nil]

/-- Actual lowered public and private request sites of the pinned feed. -/
def requestKey := "__internal__requestPrice(uint256,uint256,uint256,uint32)#[SolidCore.Solidity.Ty.uint 256,\n SolidCore.Solidity.Ty.uint 256,\n SolidCore.Solidity.Ty.uint 256,\n SolidCore.Solidity.Ty.uint 32]"
def escrowKey := "__internal__createReportEscrow(address,uint256,uint256,uint256,uint256,uint32)#[SolidCore.Solidity.Ty.address false,\n SolidCore.Solidity.Ty.uint 256,\n SolidCore.Solidity.Ty.uint 256,\n SolidCore.Solidity.Ty.uint 256,\n SolidCore.Solidity.Ty.uint 256,\n SolidCore.Solidity.Ty.uint 32]"
def publicPath (operations : Bool) : List Nat := if operations then [5,12,5] else [4,0,4,5]
def quotePath : List Nat := [5,4,4]
def escrowPath : List Nat := [5,7,8]

/-- Both public routes yield the actual private request execution. This does
not replace the argument read or its evaluated world with a source fixture. -/
theorem public_request_body (operations n table context runtime body trace final)
    (sites : capturedSite body (publicPath operations) requestKey=true)
    (run : Interaction.Executes (Stmt.eval (n+(publicPath operations).length+4) table context runtime body)
      trace (.ok (.normal final))) :
    ObservedCallee (n+2) table context body (publicPath operations) requestKey trace :=
  captured_observed_body _ _ _ _ _ _ _ _ _ sites run

/-- Quote and escrow extraction share the same actual private request run.
Each callee retains its own argument/body transcript and runtime. -/
theorem request_quote_and_escrow (n table context runtime body trace final)
    (quoteSites : capturedSite body quotePath quoteKey=true)
    (escrowSites : capturedSite body escrowPath escrowKey=true)
    (run : Interaction.Executes (Stmt.eval (n+7) table context runtime body)
      trace (.ok (.normal final))) :
    ObservedCallee (n+2) table context body quotePath quoteKey trace ∧
      ObservedCallee (n+2) table context body escrowPath escrowKey trace :=
  ⟨captured_observed_body _ _ _ _ _ _ _ _ _ quoteSites run,
    captured_observed_body _ _ _ _ _ _ _ _ _ escrowSites run⟩

#print axioms captured_source
#print axioms captured_observed_body
#print axioms public_request_body
#print axioms request_quote_and_escrow

#eval match SolidCore.Solidity.TypeCheck.CheckedInput.contract
    SolidCore.Solidity.Target77_2.importedSourceUnit "SharedPoolPriceFeed" with
  | .error _ => "FAIL request translation"
  | .ok model => match model.core.functions.find? (fun (fn : FunctionDef) => fn.name=="requestSecurityPoolPrice"),
      model.core.functions.find? (fun (fn : FunctionDef) => fn.name=="requestSecurityPoolPriceWithOperations"),
      model.core.table.lookup? requestKey with
    | some plain,some operations,some request =>
      if capturedSite plain.body (publicPath false) requestKey &&
          capturedSite operations.body (publicPath true) requestKey &&
          capturedSite request.body quotePath quoteKey && capturedSite request.body escrowPath escrowKey
        then "CURRENT_REQUEST_CALLS_PASS" else "FAIL request call sites"
    | _,_,_ => "FAIL request registrations"

end Inv48.RequestExecution

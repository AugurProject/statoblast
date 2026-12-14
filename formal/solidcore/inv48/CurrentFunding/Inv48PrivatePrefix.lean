import Inv48PrivateBounty
open SolidCore.Solidity.Source EvmCompiler.Simulation Inv32Division
namespace Inv48.PrivatePrefix
open Inv48.MainExecution Inv48.PrivateFrame Inv48.OperationsPrefix
open Inv48.RequestTransport Inv48.RequestFields Inv48.RequestNumeric Inv48.RequestExecution
set_option maxRecDepth 262144
set_option maxHeartbeats 12000000

def Inputs (r : Runtime) (p supplied bounty gas : Nat) : Prop :=
  r.lookupLocal? "proposedRepPerEthPrice"=some (.word p) ∧
  r.lookupLocal? "requestedInitialAttoWeth"=some (.word supplied) ∧
  r.lookupLocal? "bountyAttoEth"=some (.word bounty) ∧
  r.lookupLocal? "callbackGasLimit"=some (.word gas)

theorem gas_cleanup (n t c r gas) (fit : gas<2^32)
    (read : r.lookupLocal? "callbackGasLimit"=some (.word gas)) :
    Stmt.eval (n+1) t c r
      (.assign (.var "callbackGasLimit") (.castOp .uintCleanup 32 (.var "callbackGasLimit")))=
      pure (.normal r) := by
  apply Inv32Assign.scalarCast n t c r r "callbackGasLimit" gas gas .uintCleanup 32
    (.var "callbackGasLimit") read (cleanup32_local c r _ gas fit read)
  simp only [Runtime.assignLocal?,read,Value.coerceLike?]
  rw [locals_assign_same _ _ _ read]

theorem entry_prefix (n t c r trace after p supplied bounty gas)
    (hp : p<R) (hs : supplied<R) (hb : bounty<R) (hg : gas<2^32)
    (inputs : Inputs r p supplied bounty gas)
    (run : Ordered (n+1) t c r entryRows trace after) : after=r := by
  change Ordered (n+1) t c r (sourceCleanups ++ [
    .assign (.var "callbackGasLimit") (.castOp .uintCleanup 32 (.var "callbackGasLimit")),.skip]) trace after at run
  obtain ⟨mid,_,_,_,prior,rest⟩ := ordered_split _ _ _ _ _ _ _ _ run
  obtain ⟨same,_⟩ := source_prefix n t c r _ mid p supplied bounty hp hs hb
    inputs.1 inputs.2.1 inputs.2.2.1 prior
  subst mid
  obtain ⟨cleaned,_,_,_,clean,rest⟩ := ordered_head _ _ _ _ _ _ _ _ rest
  rw [gas_cleanup n t c r gas hg inputs.2.2.2] at clean
  cases clean
  obtain ⟨skipped,_,_,_,skip,last⟩ := ordered_head _ _ _ _ _ _ _ _ rest
  rw [Stmt.eval] at skip
  cases skip
  cases last
  rfl

theorem valueFrozen (c : Context) (r : Runtime) : Frozen r (Expr.eval c r .callValue) := by
  exact ⟨.ok _,rfl⟩

theorem eth_guard (n t c r trace after)
    (run : ExecutesOK (Stmt.eval (n+1) t c r
      (.requireStmt (.binary .ge (.castOp .uintCleanup 256 .callValue)
        (.castOp .uintCleanup 256 (.var "bountyAttoEth")))
        (some "Not enough ETH for oracle bounty"))) trace (.normal after)) : after=r := by
  rw [Stmt.eval] at run
  dsimp only at run
  have safe : Frozen r (Expr.eval c r (.binary .ge (.castOp .uintCleanup 256 .callValue)
      (.castOp .uintCleanup 256 (.var "bountyAttoEth")))) := by
    have leftSafe : Frozen r (Expr.evalFuel 5 c r (.castOp .uintCleanup 256 .callValue)) := by
      rw [Expr.evalFuel]
      apply frozenBind r _ _ (show Frozen r (Expr.evalFuel 4 c r .callValue) from ⟨.ok _,rfl⟩)
      intro v
      exact frozenLift r _ _ (fun a => ⟨.ok a,rfl⟩)
    change Frozen r (Expr.evalFuel 6 c r (.binary .ge _ _))
    rw [Expr.evalFuel]
    apply frozenBind r _ _ ((readFuel 5 c).1 _ (.cast _ _ (.var _)) r)
    intro b
    dsimp only
    apply frozenBind r _ _ leftSafe
    intro a
    dsimp only
    exact frozenLift r _ _ (fun v => ⟨.ok v,rfl⟩)
    all_goals intro h; cases h
  obtain ⟨result,eq⟩ := safe
  cases result with
  | error err => rw [eq] at run; cases err <;> cases run
  | ok v =>
    have caught : (Expr.eval c r (.binary .ge (.castOp .uintCleanup 256 .callValue)
        (.castOp .uintCleanup 256 (.var "bountyAttoEth")))).caught=pure (.ok (v,r)) := by rw [eq];rfl
    rw [caught] at run
    change ExecutesOK (match v.expectWord with
      | .ok word => if wordTruthy word then (pure (Result.normal r) : SolI Result)
        else pure (Result.reverted r (RevertData.error "Not enough ETH for oracle bounty"))
      | .error err => pure (Result.reverted r err)) trace (Result.normal after) at run
    cases value : v.expectWord with
    | error err => rw [value] at run; have h := pureResult _ _ _ run; cases h.2
    | ok word =>
      rw [value] at run
      dsimp only at run
      split at run
      · have h := pureResult _ _ _ run; cases h.2; rfl
      · have h := pureResult _ _ _ run; cases h.2

def hoistAllocated (r : Runtime) :=
  (r.allocMemory (quoteTuple 0 0 0 0)).1.declareLocal hoist (.memoryRef r.nextMemory)

theorem hoist_allocation (n t c r) :
    Stmt.eval (n+1) t c r (.memoryVarDecl quoteType hoist none)=pure (.normal (hoistAllocated r)) := by
  simp [Stmt.eval,Runtime.declareMemoryLocal,quoteType,Ty.defaultValue,Ty.coerceValue?,
    quoteTuple,hoistAllocated]
  rfl

/-- All four original request parameters survive the actual reporting window,
minimum settlement bounty, ETH guard and quote-hoist allocation in this run. -/
theorem guards_inputs (n t c r trace after p supplied bounty gas)
    (inputs : Inputs r p supplied bounty gas)
    (run : Ordered (n+5) t c r prefixRows trace after) : Inputs after p supplied bounty gas := by
  obtain ⟨reported,_,_,_,report,rest⟩ := ordered_head _ _ _ _ _ _ _ _ run
  have reportedLocals := reportingFrame (n+1) t c r reported _ report
  obtain ⟨checked,_,_,_,bountyRun,rest⟩ := ordered_head _ _ _ _ _ _ _ _ rest
  have checkedLocals := bountyFrame n t c reported checked _ bountyRun
  obtain ⟨paid,_,_,_,ethRun,rest⟩ := ordered_head _ _ _ _ _ _ _ _ rest
  have paidEq := eth_guard (n+4) t c checked _ paid ethRun
  subst paid
  obtain ⟨allocated,_,_,_,allocation,last⟩ := ordered_head _ _ _ _ _ _ _ _ rest
  change ExecutesOK (Stmt.eval (n+5) t c checked (.memoryVarDecl quoteType hoist none)) _ (.normal allocated) at allocation
  rw [hoist_allocation (n+4)] at allocation
  cases allocation
  cases last
  have retained : Inputs checked p supplied bounty gas := by
    simpa only [Inputs,Runtime.lookupLocal?,checkedLocals,reportedLocals] using inputs
  change Inputs (checked.declareLocal hoist (.memoryRef checked.nextMemory)) p supplied bounty gas
  simpa [Inputs,hoist,lookup_declare_other] using retained

end Inv48.PrivatePrefix
#print axioms Inv48.PrivatePrefix.gas_cleanup
#print axioms Inv48.PrivatePrefix.entry_prefix
#print axioms Inv48.PrivatePrefix.valueFrozen
#print axioms Inv48.PrivatePrefix.eth_guard
#print axioms Inv48.PrivatePrefix.hoist_allocation
#print axioms Inv48.PrivatePrefix.guards_inputs

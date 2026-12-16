import Inv48MinimumJoined
import Inv48SuccessfulRounded
open SolidCore.Solidity.Source EvmCompiler.Simulation Inv32Division Inv32Shapes
namespace Inv48.Catalogue
open Inv48.MainExecution Inv48.CurrentLiquidation Inv48.MinimumJoined
set_option maxRecDepth 262144
set_option maxHeartbeats 20000000

/-- The catalogue names the minimum quote, not the collateral supplied by the
user. This equivalence proves feasibility and leastness over all natural numbers. -/
theorem least_minimum (c r p : Nat) (positive : 0<p) :
    c≤Inv48.minimum c r p ∧ r*10^18≤Inv48.minimum c r p*p ∧
    ∀ a, c≤a → r*10^18≤a*p → Inv48.minimum c r p≤a := by
  obtain ⟨floor,backed⟩ := (Inv48.sufficient c r p _ positive).mp (Nat.le_refl _)
  exact ⟨floor,backed,fun a hc hr => (Inv48.sufficient c r p a positive).mpr ⟨hc,hr⟩⟩

/-- Separately rounded initial REP is calculated from supplied collateral,
which may exceed the minimum. Its leastness is independent of minimum pricing. -/
theorem supplied_rep (c r p supplied : Nat) (positive : 0<p)
    (enough : Inv48.minimum c r p≤supplied) :
    r≤Inv03.ceilQuot (supplied*p) (10^18) ∧
    (∀ amount, Inv03.ceilQuot (supplied*p) (10^18)≤amount ↔ supplied*p≤amount*10^18) := by
  have backing := ((Inv48.sufficient c r p supplied positive).mp enough).2
  have rounded := (Inv48.initialRep supplied p _).mp (Nat.le_refl _)
  exact ⟨Nat.le_of_mul_le_mul_right (Nat.le_trans backing rounded) (by decide),
    fun amount => Inv48.initialRep supplied p amount⟩

/-- Actual minimum-body execution yields positive price and nonzero rounded
liquidation before the environment-dependent result. Environment is deliberately
quantified: existence and identification of its oracle worlds are not assumed
silently. Successful arithmetic also derives the REP-side uint256 bound. -/
theorem minimum_execution (t : FunctionTable)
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
        Inv48.QuoteFrontier.Preserves runtime final ∧
        Inv03.ceilQuot (Inv48.MinimumDerived.repValue env*10^18) p<R ∧
        (∀ a, Inv48.minimum (Inv48.MinimumDerived.collateralValue env)
          (Inv48.MinimumDerived.repValue env) p≤a ↔
          Inv48.MinimumDerived.collateralValue env≤a ∧
          Inv48.MinimumDerived.repValue env*10^18≤a*p) ∧
        (∀ q, p≤q → Inv48.minimum (Inv48.MinimumDerived.collateralValue env)
          (Inv48.MinimumDerived.repValue env) q≤
          Inv48.minimum (Inv48.MinimumDerived.collateralValue env) (Inv48.MinimumDerived.repValue env) p) := by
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
  obtain ⟨value,frame⟩ := Inv48.MinimumDerived.pair_arithmetic_return (n+22) t c r middle arithmetic before inner rows
    first second suffixTrace terminalTrace p raw env links rejectionLinks maxLinked fit positive price
    collateral rep suffix terminal
  have pre : Inv48.QuoteFrontier.Preserves runtime r := by
    apply Inv48.QuoteFrontier.of_memory
    · exact preMemory.trans memory
    · exact le_of_eq (preFrontier.trans frontier).symm
    · exact le_of_eq (preBytes.trans bytes).symm
  obtain ⟨collateralRead,repRead,guardedPrice,_⟩ := Inv48.MinimumDerived.pair_result
    (n+22) t c r middle arithmetic rows first second p env price collateral rep
  obtain ⟨_,bound,_,_,_⟩ := Inv48.MinimumScalars.arithmetic_value (n+87) t c arithmetic
    suffixTrace before (Inv48.MinimumDerived.collateralValue env) (Inv48.MinimumDerived.repValue env) p
    links rejectionLinks maxLinked (Inv48.MinimumDerived.collateral_fits env)
    (Inv48.CurrentRepMinimum.ceilingFits _ env.rep.fit) fit positive collateralRead repRead guardedPrice suffix
  refine ⟨value,?_,lt_of_le_of_lt (Nat.le_max_right _ _) bound,
    (fun a => Inv48.sufficient _ _ _ a positive),
    (fun q rise => Inv48.monotonePrice _ _ _ q positive rise)⟩
  rw [exit]
  have complete := Inv48.QuoteFrontier.trans _ _ _ pre frame
  exact ⟨complete.frontier,complete.byteFrontier,complete.cells⟩


/-- The actual quote ceiling call returns the separately rounded value. All
operand identities and links remain visible in this inherited execution type. -/
theorem initial_rep_execution : type_of% Inv48.MainExecution.successful_ceiling_call :=
  Inv48.MainExecution.successful_ceiling_call

/-- The two zero-price guards really revert at their exact statement,
with the supplied production reason string; no successful-outcome premise. -/
theorem zero_guard_reverts (n t c r name message)
    (read : r.lookupLocal? name=some (.word 0)) :
    Stmt.eval (n+1) t c r
      (.requireStmt (.binary .ne (.castOp .uintCleanup 256 (.var name)) (.word 0)) (some message))=
      pure (.reverted r (RevertData.error message)) := by
  rw [Stmt.eval]
  dsimp only
  rw [minimum_nonzero_read c r name 0 (by decide) read]
  rfl

/-- The REP-side ceil bound, rather than a wrapped uint256 value, controls
rejection in the linked production rounded arithmetic call. -/
theorem rep_bound_reverts (t : FunctionTable) (links : MathLinked t)
    (rejectionLinks : Inv32Rejection.Links t) (n : Nat) (c : Context) (r : Runtime)
    (a b den mode : String) (targets : List String) (rep price : Nat)
    (repFit : rep<R) (priceFit : price<R) (positive : 0<price)
    (over : R≤Inv03.ceilQuot (rep*10^18) price)
    (X : r.lookupLocal? a=some (.word rep))
    (Y : r.lookupLocal? b=some (.word (10^18)))
    (D : r.lookupLocal? den=some (.word price))
    (U : r.lookupLocal? mode=some (.word 1)) :
    ∃ next err, Stmt.eval (n+33) t c r
      (.internalCall targets Inv32Bodies.Ceil.key [.var a,.var b,.var den,.var mode])=
      pure (.reverted next err) := by
  apply roundedCallOverflow t links rejectionLinks n c r a b den mode targets rep (10^18) price true
    repFit (by decide) priceFit positive
  · rwa [RoundedMulDiv.roundedCeil _ _ _ positive]
  · exact X
  · exact Y
  · exact D
  · exact U

#print axioms zero_guard_reverts
#print axioms rep_bound_reverts
#print axioms least_minimum
#print axioms supplied_rep
#print axioms minimum_execution
#print axioms initial_rep_execution
end Inv48.Catalogue

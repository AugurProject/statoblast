import RoundedMulDiv
import Inv48PinnedExecution

open SolidCore.Solidity.Source EvmCompiler.Simulation
namespace Inv48.MainExecution
set_option maxRecDepth 65536
set_option maxHeartbeats 20000000

/-- All five links include complete executable bodies and parameter/return metadata. -/
def MathLinked (table : FunctionTable) : Prop :=
  Inv32Internal.ProductLinked table ∧ Inv32FloorCall.FloorLinked table ∧
  Inv32Library.LinkAt table Inv32Bodies.RoundsUp.key
    [.word "rounding"] [.flag "_ret0"] Inv32Bodies.RoundsUp.body ∧
  Inv32Library.LinkAt table Inv32Bodies.ToUint.key
    [.flag "b"] [.word "u"] Inv32Bodies.ToUint.body ∧
  Inv32Library.LinkAt table Inv32Bodies.Ceil.key
    [.word "x", .word "y", .word "denominator", .word "rounding"]
    [.word "_ret0"] Inv32Bodies.Ceil.body

def mathSites (table : FunctionTable) : Bool :=
  Inv32Internal.linked? table Inv32Bodies.Mul512.key ["a", "b"] ["high", "low"]
    Inv32Bodies.Mul512.shape &&
  Inv32Internal.linked? table Inv32Bodies.Floor.key ["x", "y", "denominator"] ["result"]
    Inv32Bodies.Floor.shape &&
  (Inv32Library.metadataAt table Inv32Bodies.RoundsUp.key ==
    some ([.word "rounding"], [.flag "_ret0"])) &&
  Inv32Bodies.RoundsUp.shape.test ((table.lookup? Inv32Bodies.RoundsUp.key).map InternalFunction.body |>.getD .skip) &&
  (Inv32Library.metadataAt table Inv32Bodies.ToUint.key == some ([.flag "b"], [.word "u"])) &&
  Inv32Bodies.ToUint.shape.test ((table.lookup? Inv32Bodies.ToUint.key).map InternalFunction.body |>.getD .skip) &&
  (Inv32Library.metadataAt table Inv32Bodies.Ceil.key ==
    some ([.word "x", .word "y", .word "denominator", .word "rounding"], [.word "_ret0"])) &&
  Inv32Bodies.Ceil.shape.test ((table.lookup? Inv32Bodies.Ceil.key).map InternalFunction.body |>.getD .skip)

theorem checked_body (table : FunctionTable) (key : String) (ps rs)
    (shape : Inv32Shapes.Pattern Stmt)
    (metadata : Inv32Library.metadataAt table key = some (ps, rs))
    (body : shape.test ((table.lookup? key).map InternalFunction.body |>.getD .skip) = true) :
    Inv32Library.LinkAt table key ps rs shape.value := by
  apply Inv32Library.linkAt _ _ _ _ _ metadata
  cases found : table.lookup? key with
  | none => simp [Inv32Library.metadataAt, found] at metadata
  | some fn =>
    simp only [found, Option.map_some, Option.getD_some] at body
    simpa only [found, Option.map_some] using congrArg some (shape.sound _ body)

theorem math_sites_sound (table : FunctionTable) (valid : mathSites table = true) : MathLinked table := by
  unfold mathSites at valid
  simp only [Bool.and_eq_true, beq_iff_eq] at valid
  obtain ⟨⟨⟨⟨⟨⟨⟨product, floor⟩, roundsMetadata⟩, roundsBody⟩, uintMetadata⟩, uintBody⟩,
    ceilMetadata⟩, ceilBody⟩ := valid
  exact ⟨Inv32Internal.linkedOfCheck _ _ _ _ _ product,
    Inv32Internal.linkedOfCheck _ _ _ _ _ floor,
    checked_body _ _ _ _ _ roundsMetadata roundsBody,
    checked_body _ _ _ _ _ uintMetadata uintBody,
    checked_body _ _ _ _ _ ceilMetadata ceilBody⟩

/-- Numeric semantics of the exact production call and verified Ceil ordinal.
The fit and local-read premises remain explicit execution obligations. -/
theorem ceiling_call (n table context runtime x y)
    (links : MathLinked table) (hx : x < Inv32Division.R) (hy : y < Inv32Division.R)
    (fits : Inv03.ceilQuot (x*y) (10^18) < Inv32Division.R)
    (X : runtime.lookupLocal? "_ic_arg_0" = some (.word x))
    (Y : runtime.lookupLocal? "_ic_arg_1" = some (.word y))
    (D : runtime.lookupLocal? "_ic_arg_2" = some (.word (10^18)))
    (U : runtime.lookupLocal? "_ic_arg_3" = some (.word 1)) :
    Stmt.eval (n+18) table context runtime
      (.internalCall pinnedTargets pinnedMathKey pinnedArguments) =
      internalCallAssign runtime pinnedTargets [.word (Inv03.ceilQuot (x*y) (10^18))] := by
  obtain ⟨product, floor, rounds, uint, rounded⟩ := links
  have equal := RoundedMulDiv.roundedCeil x y (10^18) (by decide)
  have fit : RoundedMulDiv.rounded x y (10^18) true < Inv32Division.R := by
    rwa [equal]
  simpa only [pinnedTargets, pinnedMathKey, pinnedArguments, Inv32Bodies.Ceil.key, equal] using
    RoundedMulDiv.roundedCall product floor rounds uint rounded n context runtime
      "_ic_arg_0" "_ic_arg_1" "_ic_arg_2" "_ic_arg_3" pinnedTargets x y (10^18) true
      hx hy (by decide) (by decide) fit X Y D U

/-- Specialization to the table returned for the pinned generated feed, rather
than an arbitrary table. Translation and link authentication remain explicit;
an executable marker is not promoted to a kernel proof of either equality. -/
theorem generated_ceiling_call (model : SolidCore.Solidity.TypeCheck.CheckedContract)
    (generated : SolidCore.Solidity.TypeCheck.CheckedInput.contract
      SolidCore.Solidity.Target77_2.importedSourceUnit "SharedPoolPriceFeed" = .ok model)
    (valid : mathSites model.core.table = true) (n context runtime x y)
    (hx : x < Inv32Division.R) (hy : y < Inv32Division.R)
    (fits : Inv03.ceilQuot (x*y) (10^18) < Inv32Division.R)
    (X : runtime.lookupLocal? "_ic_arg_0" = some (.word x))
    (Y : runtime.lookupLocal? "_ic_arg_1" = some (.word y))
    (D : runtime.lookupLocal? "_ic_arg_2" = some (.word (10^18)))
    (U : runtime.lookupLocal? "_ic_arg_3" = some (.word 1)) :
    SolidCore.Solidity.TypeCheck.CheckedInput.contract
      SolidCore.Solidity.Target77_2.importedSourceUnit "SharedPoolPriceFeed" = .ok model ∧
    Stmt.eval (n+18) model.core.table context runtime
      (.internalCall pinnedTargets pinnedMathKey pinnedArguments) =
      internalCallAssign runtime pinnedTargets [.word (Inv03.ceilQuot (x*y) (10^18))] := by
  exact ⟨generated, ceiling_call _ _ _ _ _ _ (math_sites_sound _ valid) hx hy fits X Y D U⟩

theorem ceiling_observed (n table context runtime x y trace after)
    (links : MathLinked table) (hx : x < Inv32Division.R) (hy : y < Inv32Division.R)
    (fits : Inv03.ceilQuot (x*y) (10^18) < Inv32Division.R)
    (X : runtime.lookupLocal? "_ic_arg_0" = some (.word x))
    (Y : runtime.lookupLocal? "_ic_arg_1" = some (.word y))
    (D : runtime.lookupLocal? "_ic_arg_2" = some (.word (10^18)))
    (U : runtime.lookupLocal? "_ic_arg_3" = some (.word 1))
    (run : Interaction.Executes (Stmt.eval (n+18) table context runtime
      (.internalCall pinnedTargets pinnedMathKey pinnedArguments)) trace (.ok (.normal after))) :
    trace = [] ∧ runtime.assignNamedValuesRef? pinnedTargets
      [.word (Inv03.ceilQuot (x*y) (10^18))] = some after := by
  rw [ceiling_call _ _ _ _ _ _ links hx hy fits X Y D U] at run
  exact assign_normal_writeback _ _ _ _ _ rfl run

structure CeilingCheckpoint (n : Nat) (table : FunctionTable) (context : Context)
    (trace : Interaction.Transcript) where
  before : Runtime
  after : Runtime
  first : Interaction.Transcript
  checkpoint : Interaction.Transcript
  later : Interaction.Transcript
  split : trace = first ++ (checkpoint ++ later)
  run : Interaction.Executes (Stmt.eval (n+18) table context before
    (.internalCall pinnedTargets pinnedMathKey pinnedArguments)) checkpoint (.ok (.normal after))

noncomputable def recoverCeiling (n table context runtime body trace final)
    (sites : currentSites body = true)
    (run : Interaction.Executes (Stmt.eval (n+22) table context runtime body)
      trace (.ok (.normal final))) : CeilingCheckpoint n table context trace :=
  Classical.choice (show Nonempty (CeilingCheckpoint n table context trace) from by
    obtain ⟨before, after, first, checkpoint, later, split, call⟩ :=
      quote_muldiv_call (n+17) table context runtime body trace final
        pinnedTargets pinnedMathKey pinnedArguments (pinned_call_site body sites) run
    exact ⟨⟨before, after, first, checkpoint, later, split, call⟩⟩)

/-- The arithmetic theorem is applied to the call recovered from this quote
execution. Only its concrete local reads and output-fit bound remain premises. -/
theorem quote_ceiling_checkpoint (n table context runtime body trace final x y)
    (sites : currentSites body = true)
    (run : Interaction.Executes (Stmt.eval (n+22) table context runtime body)
      trace (.ok (.normal final)))
    (links : MathLinked table) (hx : x < Inv32Division.R) (hy : y < Inv32Division.R)
    (fits : Inv03.ceilQuot (x*y) (10^18) < Inv32Division.R)
    (X : (recoverCeiling n table context runtime body trace final sites run).before.lookupLocal?
      "_ic_arg_0" = some (.word x))
    (Y : (recoverCeiling n table context runtime body trace final sites run).before.lookupLocal?
      "_ic_arg_1" = some (.word y))
    (D : (recoverCeiling n table context runtime body trace final sites run).before.lookupLocal?
      "_ic_arg_2" = some (.word (10^18)))
    (U : (recoverCeiling n table context runtime body trace final sites run).before.lookupLocal?
      "_ic_arg_3" = some (.word 1)) :
    let call := recoverCeiling n table context runtime body trace final sites run
    call.checkpoint = [] ∧ call.before.assignNamedValuesRef? pinnedTargets
      [.word (Inv03.ceilQuot (x*y) (10^18))] = some call.after := by
  exact ceiling_observed _ _ _ _ _ _ _ _ links hx hy fits X Y D U
    (recoverCeiling n table context runtime body trace final sites run).run

#eval match SolidCore.Solidity.TypeCheck.CheckedInput.contract
    SolidCore.Solidity.Target77_2.importedSourceUnit "SharedPoolPriceFeed" with
  | .error _ => "FAIL production Math translation"
  | .ok model => if mathSites model.core.table then "CURRENT_MATH_SITES_PASS"
      else "FAIL production Math links"

#print axioms math_sites_sound
#print axioms checked_body
#print axioms generated_ceiling_call
#print axioms ceiling_call
#print axioms quote_ceiling_checkpoint
#print axioms ceiling_observed
end Inv48.MainExecution

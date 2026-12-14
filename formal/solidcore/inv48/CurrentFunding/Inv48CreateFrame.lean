import Inv48NormalEvidence
open SolidCore.Solidity.Source EvmCompiler.Simulation
namespace Inv48.CreateFrame
open Inv48.MainExecution Inv48.PrivateFrame Inv48.OperationsPrefix Inv48.NormalCapture
set_option maxHeartbeats 1500000
set_option maxRecDepth 131072

theorem frozenHead (n : Nat) (c : Context) (r : Runtime) (head : Expr) (rest : List Expr)
    (first : Frozen r (Expr.evalFuel n c r head))
    (later : Frozen r (Expr.evalListFuel n c r rest)) :
    Frozen r (Expr.evalListFuel (n+1) c r (head::rest)) := by
  rw [Expr.evalListFuel]
  apply frozenBind _ _ _ first
  intro value
  apply frozenBind _ _ _ later
  intro values
  exact ⟨.ok (value::values),rfl⟩

def arguments : Expr := .encode .plain none []
  [.address,.address,.address,.address,.uint256]
  [.var "sponsor",.immutable "openOracle",.var "collateral",.var "rep",.var "callbackGasLimit"]

/-- Evaluating the constructor arguments cannot change the caller.
Missing or ill-typed bindings may still cause a revert. -/
theorem encode (c : Context) (r : Runtime) :
    Frozen r (Expr.evalFuel 14 c r arguments) := by
  unfold arguments
  rw [Expr.evalFuel]
  apply frozenBind
  · apply frozenHead _ _ _ _ _
    · exact (varFrozen c r "sponsor")
    apply frozenHead _ _ _ _ _
    · exact (immutableFrozen c r "openOracle")
    apply frozenHead _ _ _ _ _
    · exact (varFrozen c r "collateral")
    apply frozenHead _ _ _ _ _
    · exact (varFrozen c r "rep")
    apply frozenHead _ _ _ _ _
    · exact (varFrozen c r "callbackGasLimit")
    exact ⟨.ok [],rfl⟩
  intro values
  simp only [Inv48.CurrentClone.bindPure]
  apply frozenLift
  intro args
  split
  · exact ⟨.ok _,rfl⟩
  · exact ⟨.error (.revert .typeMismatch),rfl⟩

theorem create (c : Context) (r after : Runtime) (value : Value) (trace : Interaction.Transcript)
    (run : ExecutesOK (Expr.evalFuel 15 c r
      (.contractCreate "SharedPoolReportEscrow" arguments (.word 0) none true)) trace (value,after)) :
    ∃ word, value=.word word ∧ after.locals=r.locals := by
  obtain ⟨result,encoded⟩ := encode c r
  rw [Expr.evalFuel] at run
  have zero : (liftM (Value.word 0).expectWord : SolI Word)=pure 0 := rfl
  have raw : isRawCreateName "SharedPoolReportEscrow"=false := by decide
  have empty : Expr.evalFuel 14 c r (.word 0)=pure (.word 0,r) := rfl
  simp only [raw,Bool.false_eq_true,ite_false,Inv48.CurrentClone.bindPure,empty,zero,encoded] at run
  cases result with
  | error err => cases run
  | ok data =>
    simp only [Inv48.CurrentClone.bindPure] at run
    cases bytes : data.asBytes? with
    | none => rw [bytes] at run; cases run
    | some args =>
      rw [bytes] at run
      simp only at run
      unfold emitContractCreation at run
      cases run with
      | request answer rest =>
        simp only [Interaction.bind] at rest
        split at rest
        · have eq := (pureResult _ _ _ rest).2
          cases eq
          exact ⟨_,rfl,rfl⟩
        · cases rest

end Inv48.CreateFrame
#print axioms Inv48.CreateFrame.frozenHead
#print axioms Inv48.CreateFrame.encode
#print axioms Inv48.CreateFrame.create

namespace Inv48.EscrowBindings
open Inv48.PrivatePrefix
def namedReturns : List BindingDecl := [⟨"id",.uint256,false⟩,⟨"escrow",.address,false⟩]

def returnsCheck (fn : InternalFunction) : Bool :=
  match fn.returns with
  | [⟨"id",.uint256,false⟩,⟨"escrow",.address,false⟩] => true
  | _ => false

theorem scalar_entry (fn : InternalFunction) (caller entered : Runtime) (saved : LocalEnv)
    (sponsor weth rep halt bounty gas : Nat) (params : fn.params=escrowParams)
    (returns : returnsCheck fn=true)
    (entry : internalCallEnter? fn [.word sponsor,.word weth,.word rep,.word halt,.word bounty,.word gas]
      caller=some (entered,saved)) :
    entered.lookupLocal? "escrow"=some (.word 0) := by
  have named : fn.returns=namedReturns := by
    unfold returnsCheck at returns
    split at returns
    · assumption
    · contradiction
  simp [internalCallEnter?,InternalFunction.initialFrame?,params,escrowParams,
    BindingDecl.bindArgsRef?,BindingDecl.bindArgRef?,BindingDecl.bindArg?,Ty.coerceValue?] at entry
  obtain ⟨same,rfl⟩ := entry
  subst entered
  simp [Runtime.lookupLocal?,LocalEnv.lookup?,Frame.lookup?,InternalFunction.returnDefaultBindings,
    named,namedReturns,BindingDecl.defaultBinding,Ty.defaultValue]

end Inv48.EscrowBindings

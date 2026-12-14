import Inv48PublicRejection
open SolidCore.Solidity.Source EvmCompiler.Simulation Inv32Division
namespace Inv48.EscrowBindings
open Inv48.PublicRejection Inv48.MainExecution Inv48.PrivateFrame Inv48.PrivatePrefix
open Inv48.RequestExecution Inv48.RequestFields Inv48.OperationsPrefix
set_option maxRecDepth 262144
set_option maxHeartbeats 6000000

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

/-- Recover both untouched arguments from the actual getter frame, even
when both getter wrappers use the same local temporary. -/
theorem arguments (n : Nat) (t : FunctionTable) (c : Context)
    (r final : Runtime) (sponsor gas : Nat) (trace : Interaction.Transcript)
    (sender : r.lookupLocal? "sponsor"=some (.word sponsor))
    (limit : r.lookupLocal? "callbackGasLimit"=some (.word gas))
    (run : Ordered (n+3) t c r.pushScope escrowGetterRows trace final) :
    final.lookupLocal? "sponsor"=some (.word sponsor) ∧
    final.lookupLocal? "callbackGasLimit"=some (.word gas) := by
  obtain ⟨a,bt,aft,_,decl,rest⟩ := ordered_head _ _ _ _ _ _ _ _ run
  have aeq := defaultNormal (n+2) t c r.pushScope a .address hoist bt decl
  have ashape : a.locals=[(hoist,.word 0)]::r.locals := by
    rw [aeq]; simp [Runtime.declareLocal,Runtime.pushScope,LocalEnv.declare,Ty.defaultValue]
  obtain ⟨b,bt,aft,_,call,rest⟩ := ordered_head _ _ _ _ _ _ _ _ rest
  obtain ⟨bv,bs⟩ := scalarBlock n t c a b .address "_ret_reputationToken_0"
    "__internal_reputationToken()#[]" [] [] r.locals (by rw [Ty.defaultValue]) (by decide) ashape bt call
  obtain ⟨d,bt,aft,_,decl,rest⟩ := ordered_head _ _ _ _ _ _ _ _ rest
  obtain ⟨dv,_,deq⟩ := declarationNormal (n+2) t c b d .address "rep"
    (.var hoist) (varFrozen c b _) bt decl
  obtain ⟨e,bt,aft,_,decl,rest⟩ := ordered_head _ _ _ _ _ _ _ _ rest
  have eeq := defaultNormal (n+2) t c d e .address hoist bt decl
  have eshape : e.locals=[(hoist,.word 0),("rep",dv),(hoist,bv)]::r.locals := by
    rw [eeq,deq]; simp only [Runtime.declareLocal,LocalEnv.declare,bs,Ty.defaultValue]
  obtain ⟨f,bt,aft,_,call,rest⟩ := ordered_head _ _ _ _ _ _ _ _ rest
  obtain ⟨fv,fs⟩ := scalarBlock n t c e f .address "_ret_collateralToken_0"
    "__internal_collateralToken()#[]" [] [("rep",dv),(hoist,bv)] r.locals (by rw [Ty.defaultValue])
    (by decide) eshape bt call
  obtain ⟨g,bt,aft,_,decl,last⟩ := ordered_head _ _ _ _ _ _ _ _ rest
  obtain ⟨gv,_,geq⟩ := declarationNormal (n+2) t c f g .address "collateral"
    (.var hoist) (varFrozen c f _) bt decl
  cases last
  simpa [geq,Runtime.declareLocal,LocalEnv.declare,Runtime.lookupLocal?,fs,
    LocalEnv.lookup?,Frame.lookup?,hoist,↓reduceIte] using And.intro sender limit

/-- Instantiates the common creation premise for either callback budget.
Only the immutable and the two external address results remain as bindings. -/
theorem creation (n : Nat) (t : FunctionTable) (c : Context)
    (fn : InternalFunction) (caller entered : Runtime) (saved : LocalEnv)
    (supplied price halt bounty gas : Nat) (params : fn.params=escrowParams)
    (returns : returnsCheck fn=true) (senderFit : c.sender < 2^160) (gasFit : gas < 2^32)
    (entry : internalCallEnter? fn [.word c.sender,.word supplied,
      .word (Inv03.ceilQuot (supplied*price) (10^18)),.word halt,.word bounty,.word gas]
      caller=some (entered,saved))
    (addresses : ∀ before first,
      Ordered (n+4) t c entered.pushScope.pushScope escrowGetterRows first before →
      ∃ oracle collateral rep,
        before.loadImmutableField c "openOracle"=.ok (.word oracle) ∧
        before.lookupLocal? "collateral"=some (.word collateral) ∧
        before.lookupLocal? "rep"=some (.word rep) ∧
        oracle<2^160 ∧ collateral<2^160 ∧ rep<2^160) :
    EscrowCreationEnvironment n t c entered := by
  have slot := scalar_entry fn caller entered saved _ _ _ _ _ _ params returns entry
  obtain ⟨S,_,_,_,_,G,_,_⟩ := escrow_entry fn caller entered saved _ _ _ _ _ _ params entry
  apply escrow_creation_environment_from_bindings n t c entered 0 slot
  intro before first getters
  obtain ⟨oracle,collateral,rep,O,C,P,OF,CF,PF⟩ := addresses before first getters
  obtain ⟨sender,limit⟩ := arguments (n+1) t c entered.pushScope before c.sender gas first
    (by simpa only [lookup_push_scope] using S) (by simpa only [lookup_push_scope] using G) getters
  exact ⟨c.sender,oracle,collateral,rep,gas,sender,O,C,P,limit,senderFit,OF,CF,PF,
    Nat.lt_trans gasFit (by decide)⟩

end Inv48.EscrowBindings
#print axioms Inv48.EscrowBindings.scalar_entry
#print axioms Inv48.EscrowBindings.arguments
#print axioms Inv48.EscrowBindings.creation

#eval match SolidCore.Solidity.TypeCheck.CheckedInput.contract
    SolidCore.Solidity.Target77_2.importedSourceUnit "SharedPoolPriceFeed" with
  | .error _ => "FAIL escrow return translation"
  | .ok model => match model.core.table.lookup? Inv48.RequestExecution.escrowKey with
    | none => "FAIL escrow function"
    | some fn => if Inv48.EscrowBindings.returnsCheck fn && Inv48.PrivatePrefix.escrowSignature fn
      then "CURRENT_ESCROW_RETURNS_PASS" else "FAIL escrow signature"

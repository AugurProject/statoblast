import Inv48PrivateExternal
open SolidCore.Solidity.Source EvmCompiler.Simulation
namespace Inv48.PrivatePrefix
open Inv48.MainExecution Inv48.PrivateFrame Inv48.OperationsPrefix
set_option maxRecDepth 262144
set_option maxHeartbeats 12000000

def reportingData : Expr := .encode .withSelector (some (.word 3365542311)) []
  [.uint256] [.castOp .uintCast 248 (.var "#view42887")]
def controllerData : Expr := .encode .withSelector (some (.word 2540063334)) [] [] []

theorem controllerDataFrozen (c : Context) (r : Runtime) : Frozen r (Expr.eval c r controllerData) := by
  exact ⟨.ok _,rfl⟩

private theorem pb {α β : Type} (a : α) (k : α → SolI β) : pure a >>= k = k a := rfl
private theorem assoc {α β γ : Type} (tree : SolI α) (f : α → SolI β) (g : β → SolI γ) :
    ((tree >>= f) >>= g) = (tree >>= fun x => f x >>= g) := Interaction.bind_assoc tree f g

theorem reportingDataFrozen (c : Context) (r : Runtime) : Frozen r (Expr.eval c r reportingData) := by
  change Frozen r (Expr.eval c r (.encode .withSelector (some (.word 3365542311)) []
    [.uint256] [.castOp .uintCast 248 (.var "#view42887")]))
  unfold Expr.eval
  simp only [Expr.orderFuel]
  rw [Expr.evalFuel]
  simp only [Expr.listEvalFuel,Expr.orderFuel]
  rw [Expr.evalListFuel,Expr.evalFuel]
  simp only [pb]
  rw [assoc]
  rw [Expr.evalListFuel]
  rw [assoc]
  change Frozen r (Expr.eval c r (.castOp .uintCast 248 (.var "#view42887")) >>= _)
  apply frozenBind r _ _ (castVarFrozen c r "#view42887")
  intro value
  simp only [pb]
  rw [Expr.evalListFuel]
  simp only [pb]
  change Frozen r (do
    let selector ← (Value.word (normWord 3365542311)).expectWord
    let values ← r.materializeForValueUseList c [value]
    match abiEncodeValues? [.uint256] values with
    | some bytes => pure (Value.bytes (wordToBytesBE selectorBytes selector ++ bytes),r)
    | none => throw (SolidityFailure.revert .typeMismatch))
  apply frozenLift r _ _
  intro selector
  apply frozenLift r _ _
  intro values
  cases abiEncodeValues? [.uint256] values with
  | none => exact ⟨.error (.revert .typeMismatch),rfl⟩
  | some bytes => exact ⟨.ok _,rfl⟩

/-- The actual two getters and two external calls may change state and
allocate memory. Every normal path restores the complete incoming local frame. -/
theorem reportingFrame (n : Nat) (t : FunctionTable) (c : Context)
    (r final : Runtime) (trace : Interaction.Transcript)
    (run : ExecutesOK (Stmt.eval (n+4) t c r reportingGuard) trace (.normal final)) :
    final.locals=r.locals := by
  obtain ⟨inner,body,pop⟩ := blockNormal (n+3) t c r final reportingRows trace run
  have s0 : r.pushScope.locals=[]::r.locals := rfl
  obtain ⟨r1,b0,a0,_,run0,body⟩ := sequenceNormal (n+3) t c r.pushScope inner _ _ _ body
  have d0 := defaultNormal (n+2) t c r.pushScope r1 .address "_sol_hoist_0" b0 run0
  have s1 : r1.locals=[("_sol_hoist_0",.word 0)]::r.locals := by
    rw [d0]; simp [Runtime.declareLocal,Runtime.pushScope,LocalEnv.declare,Ty.defaultValue]
  obtain ⟨r2,b1,a1,_,run1,body⟩ := sequenceNormal (n+3) t c r1 inner _ _ _ body
  obtain ⟨v1,s2⟩ := scalarBlock n t c r1 r2 .address "_ret_securityPool_0" "__internal_securityPool()#[]" [] [] r.locals (by rw [Ty.defaultValue]) (by decide) s1 b1 run1
  obtain ⟨r3,b2,a2,_,run2,body⟩ := sequenceNormal (n+3) t c r2 inner _ _ _ body
  obtain ⟨v2,_,d2⟩ := declarationNormal (n+2) t c r2 r3 .address "#view42882" (.var "_sol_hoist_0") (varFrozen c r2 "_sol_hoist_0") b2 run2
  have s3 : r3.locals=[("#view42882",v2),(hoist,v1)]::r.locals := by
    rw [d2]; simp only [Runtime.declareLocal,s2,LocalEnv.declare]
  obtain ⟨r4,b3,a3,_,run3,body⟩ := sequenceNormal (n+3) t c r3 inner _ _ _ body
  have d3 := defaultNormal (n+2) t c r3 r4 .address "_sol_hoist_0" b3 run3
  have s4 : r4.locals=[("_sol_hoist_0",.word 0),("#view42882",v2),(hoist,v1)]::r.locals := by
    rw [d3]; simp only [Runtime.declareLocal,s3,LocalEnv.declare,Ty.defaultValue]
  obtain ⟨r5,b4,a4,_,run4,body⟩ := sequenceNormal (n+3) t c r4 inner _ _ _ body
  obtain ⟨v4,s5⟩ := externalLocals .address (.var "#view42882") controllerData (n+1) t c r4 r5 [("#view42882",v2),(hoist,v1)] r.locals s4 b4 (varFrozen c r4 _) (controllerDataFrozen c r4) run4
  obtain ⟨r6,b5,a5,_,run5,body⟩ := sequenceNormal (n+3) t c r5 inner _ _ _ body
  obtain ⟨v5,_,d5⟩ := declarationNormal (n+2) t c r5 r6 .address "#view42884" (.var "_sol_hoist_0") (varFrozen c r5 "_sol_hoist_0") b5 run5
  have s6 : r6.locals=[("#view42884",v5),(hoist,v4),("#view42882",v2),(hoist,v1)]::r.locals := by
    rw [d5]; simp only [Runtime.declareLocal,s5,LocalEnv.declare]
  obtain ⟨r7,b6,a6,_,run6,body⟩ := sequenceNormal (n+3) t c r6 inner _ _ _ body
  have d6 := defaultNormal (n+2) t c r6 r7 .uint256 "_sol_hoist_0" b6 run6
  have s7 : r7.locals=[("_sol_hoist_0",.word 0),("#view42884",v5),(hoist,v4),("#view42882",v2),(hoist,v1)]::r.locals := by
    rw [d6]; simp only [Runtime.declareLocal,s6,LocalEnv.declare,Ty.defaultValue]
  obtain ⟨r8,b7,a7,_,run7,body⟩ := sequenceNormal (n+3) t c r7 inner _ _ _ body
  obtain ⟨v7,s8⟩ := scalarBlock n t c r7 r8 .uint256 "_ret_universeId_0" "__internal_universeId()#[]" [] [("#view42884",v5),(hoist,v4),("#view42882",v2),(hoist,v1)] r.locals (by rw [Ty.defaultValue]) (by decide) s7 b7 run7
  obtain ⟨r9,b8,a8,_,run8,body⟩ := sequenceNormal (n+3) t c r8 inner _ _ _ body
  obtain ⟨v8,_,d8⟩ := declarationNormal (n+2) t c r8 r9 .uint256 "#view42887" (.castOp .uintCleanup 248 (.var "_sol_hoist_0")) (cleanupVarFrozen c r8 "_sol_hoist_0" 248) b8 run8
  have s9 : r9.locals=[("#view42887",v8),(hoist,v7),("#view42884",v5),(hoist,v4),("#view42882",v2),(hoist,v1)]::r.locals := by
    rw [d8]; simp only [Runtime.declareLocal,s8,LocalEnv.declare]
  obtain ⟨r10,b9,a9,_,run9,body⟩ := sequenceNormal (n+3) t c r9 inner _ _ _ body
  have d9 := defaultNormal (n+2) t c r9 r10 .bool "_sol_hoist_0" b9 run9
  have s10 : r10.locals=[("_sol_hoist_0",.word 0),("#view42887",v8),(hoist,v7),("#view42884",v5),(hoist,v4),("#view42882",v2),(hoist,v1)]::r.locals := by
    rw [d9]; simp only [Runtime.declareLocal,s9,LocalEnv.declare,Ty.defaultValue]
  obtain ⟨r11,b10,a10,_,run10,body⟩ := sequenceNormal (n+3) t c r10 inner _ _ _ body
  obtain ⟨v10,s11⟩ := externalLocals .bool (.var "#view42884") reportingData (n+1) t c r10 r11 [("#view42887",v8),(hoist,v7),("#view42884",v5),(hoist,v4),("#view42882",v2),(hoist,v1)] r.locals s10 b10 (varFrozen c r10 _) (reportingDataFrozen c r10) run10
  obtain ⟨r12,b11,a11,_,run11,body⟩ := sequenceNormal (n+3) t c r11 inner _ _ _ body
  obtain ⟨v11,_,d11⟩ := declarationNormal (n+2) t c r11 r12 .bool "#view42888" (.var "_sol_hoist_0") (varFrozen c r11 "_sol_hoist_0") b11 run11
  have s12 : r12.locals=[("#view42888",v11),(hoist,v10),("#view42887",v8),(hoist,v7),("#view42884",v5),(hoist,v4),("#view42882",v2),(hoist,v1)]::r.locals := by
    rw [d11]; simp only [Runtime.declareLocal,s11,LocalEnv.declare]
  obtain ⟨r13,b12,a12,_,run12,body⟩ := sequenceNormal (n+3) t c r12 inner _ _ _ body
  have endEq := requireRuntime (n+3) t c (.var "#view42888") _ (.var _) r12 r13 b12 run12
  have s13 : r13.locals=[("#view42888",v11),(hoist,v10),("#view42887",v8),(hoist,v7),("#view42884",v5),(hoist,v4),("#view42882",v2),(hoist,v1)]::r.locals := by rw [endEq,s12]
  rw [Stmt.evalList] at body
  have endEq := (pureResult _ _ _ body).2
  cases endEq
  rw [pop]
  simp only [Runtime.popScope,s13,List.drop_succ_cons,List.drop_zero]

end Inv48.PrivatePrefix

#print axioms Inv48.PrivatePrefix.controllerDataFrozen
#print axioms Inv48.PrivatePrefix.reportingDataFrozen
#print axioms Inv48.PrivatePrefix.reportingFrame

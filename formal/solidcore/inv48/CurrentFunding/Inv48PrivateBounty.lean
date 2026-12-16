import Inv48PrivateReporting
open SolidCore.Solidity.Source EvmCompiler.Simulation
namespace Inv48.PrivatePrefix
open Inv48.MainExecution Inv48.PrivateFrame Inv48.OperationsPrefix
set_option maxRecDepth 262144
set_option maxHeartbeats 12000000

def bountyRet := "_ret__minimumSettlementBounty_0"
def bountyKey := "__internal__minimumSettlementBounty(uint256)#[SolidCore.Solidity.Ty.uint 256]"
def bountyInner : Stmt := (bountyRows[1]?).getD .skip

theorem bountyInnerFrame (n : Nat) (t : FunctionTable) (c : Context)
    (r final : Runtime) (rest : LocalEnv) (trace : Interaction.Transcript)
    (shape : r.locals=[(hoist,.word 0)]::rest)
    (run : ExecutesOK (Stmt.eval (n+4) t c r bountyInner) trace (.normal final)) :
    ∃ value, final.locals=[(hoist,value)]::rest := by
  obtain ⟨inner,body,pop⟩ := blockNormal (n+3) t c r final _ trace run
  obtain ⟨a,bt,aft,_,arg,body⟩ := sequenceNormal (n+3) t c r.pushScope inner _ _ trace body
  obtain ⟨av,_,aeq⟩ := declarationNormal (n+2) t c r.pushScope a .uint256 "_ic_arg_0"
    (.castOp .uintCleanup 256 (.var "callbackGasLimit"))
    (cleanupVarFrozen c r.pushScope "callbackGasLimit" 256) bt arg
  obtain ⟨b,bt,aft,_,decl,body⟩ := sequenceNormal (n+3) t c a inner _ _ aft body
  have beq := defaultNormal (n+2) t c a b .uint256 bountyRet bt decl
  have bs : b.locals=[(bountyRet,.word 0),("_ic_arg_0",av)]::[(hoist,.word 0)]::rest := by
    rw [beq,aeq]
    simp only [Runtime.declareLocal,Runtime.pushScope,LocalEnv.declare,shape,Ty.defaultValue]
  obtain ⟨d,bt,aft,_,call,body⟩ := sequenceNormal (n+3) t c b inner _ _ aft body
  obtain ⟨v,ds⟩ := capturedScalar (n+1) t c b d bountyKey bountyRet ["_ic_arg_0"]
    [("_ic_arg_0",av)] _ bs bt call
  rw [singleList] at body
  obtain ⟨value,write⟩ := assignVar (n+2) t c d inner hoist bountyRet 0
    (by simp [Runtime.lookupLocal?,ds,LocalEnv.lookup?,Frame.lookup?,hoist,bountyRet]) aft body
  obtain ⟨out,ieq⟩ := assignSecond d inner hoist 0 [(bountyRet,v),("_ic_arg_0",av)] [] rest
    (by simp [Frame.lookup?,hoist,bountyRet]) ds value write
  exact ⟨out,by simp only [pop,Runtime.popScope,ieq,List.drop_succ_cons,List.drop_zero]⟩

/-- The minimum-settlement-bounty callee is the one actually invoked here.
Its saved-frame restoration and the generated copy remove all temporary locals. -/
theorem bountyFrame (n : Nat) (t : FunctionTable) (c : Context)
    (r final : Runtime) (trace : Interaction.Transcript)
    (run : ExecutesOK (Stmt.eval (n+5) t c r bountyGuard) trace (.normal final)) :
    final.locals=r.locals := by
  obtain ⟨inner,body,pop⟩ := blockNormal (n+4) t c r final bountyRows trace run
  obtain ⟨a,bt,aft,_,decl,body⟩ := sequenceNormal (n+4) t c r.pushScope inner _ _ trace body
  have aeq := defaultNormal (n+3) t c r.pushScope a .uint256 hoist bt decl
  have ashape : a.locals=[(hoist,.word 0)]::r.locals := by
    rw [aeq]; simp [Runtime.declareLocal,Runtime.pushScope,LocalEnv.declare,Ty.defaultValue]
  obtain ⟨b,bt,aft,_,call,body⟩ := sequenceNormal (n+4) t c a inner _ _ aft body
  obtain ⟨bv,bs⟩ := bountyInnerFrame n t c a b r.locals bt ashape call
  obtain ⟨d,bt,aft,_,view,body⟩ := sequenceNormal (n+4) t c b inner _ _ aft body
  obtain ⟨dv,_,deq⟩ := declarationNormal (n+3) t c b d .uint256 "#view42896"
    (.castOp .uintCleanup 256 (.var hoist)) (cleanupVarFrozen c b hoist 256) bt view
  obtain ⟨e,bt,aft,_,guard,body⟩ := sequenceNormal (n+4) t c d inner _ _ aft body
  have eq := requireRuntime (n+4) t c
    (.binary .ge (.castOp .uintCleanup 256 (.var "bountyAttoEth"))
      (.castOp .uintCleanup 256 (.var "#view42896"))) _
    (.binary .ge (by intro h; cases h) (by intro h; cases h)
      (.cast _ _ (.var _)) (.cast _ _ (.var _))) d e bt guard
  rw [Stmt.evalList] at body
  have last := (pureResult _ _ _ body).2
  cases last
  simp only [pop,Runtime.popScope,eq,deq,Runtime.declareLocal,bs,LocalEnv.declare,
    List.drop_succ_cons,List.drop_zero]

end Inv48.PrivatePrefix
#print axioms Inv48.PrivatePrefix.bountyInnerFrame
#print axioms Inv48.PrivatePrefix.bountyFrame

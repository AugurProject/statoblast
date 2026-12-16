import Rep039OwnerCaller
import Rep039CleanParameters
open SolidCore.Solidity SolidCore.Solidity.Source Inv32Division
namespace Rep039.Ownership
open Inv39

def initParams : List BindingDecl := [⟨"universeId_",.uint256,false⟩,⟨"totalTheoreticalSupplyAttoRep_",.uint256,false⟩,⟨"repNumber_",.uint256,false⟩]
def initFrame (key cap number : Nat) : Frame := [("universeId_",.word key),("totalTheoreticalSupplyAttoRep_",.word cap),("repNumber_",.word number)]
def initBody (tail : Source.Stmt) : Source.Stmt :=
  .block [Rep039.Auth.clean 248 "universeId_",Rep039.Auth.clean 256 "totalTheoreticalSupplyAttoRep_",Rep039.Auth.clean 256 "repNumber_",
    .block [.block [authorityGuard,.captureReturn [] tail]]]
def readInit : Source.Stmt → Option Source.Stmt
  | .block [.assign (.var "universeId_") (.castOp .uintCleanup 248 (.var "universeId_")),
      .assign (.var "totalTheoreticalSupplyAttoRep_") (.castOp .uintCleanup 256 (.var "totalTheoreticalSupplyAttoRep_")),
      .assign (.var "repNumber_") (.castOp .uintCleanup 256 (.var "repNumber_")),
      .block [.block [.requireStmt (.binary .eq .caller (.immutable "zoltar")) (some "ReputationToken caller must be the Zoltar contract"),.captureReturn [] tail]]]=>some tail
  | _=>none
private def certifiesInit (f : FunctionDef) : Bool := match f.params,f.returns,readInit f.body with
  | [⟨"universeId_",.uint256,false⟩,⟨"totalTheoreticalSupplyAttoRep_",.uint256,false⟩,⟨"repNumber_",.uint256,false⟩],[],some _=>true
  | _,_,_=>false
private theorem initEvidence : ((model.core.findFunctionByName? "initialize").map certifiesInit)=some true := by native_decide

theorem initLinked : ∃ f,model.core.findFunctionByName? "initialize"=some f ∧ f.params=initParams ∧ f.returns=[] ∧
    ∃ tail,f.body=initBody tail := by
  have evidence := initEvidence
  cases found : model.core.findFunctionByName? "initialize" with
  | none=>simp [found] at evidence
  | some f=>
    simp only [found,Option.map_some,Option.some.injEq] at evidence
    unfold certifiesInit at evidence
    split at evidence
    · rename_i tail params returns matched
      refine ⟨f,rfl,params,returns,tail,?_⟩
      unfold readInit at matched
      split at matched <;> simp_all [initBody, Rep039.Auth.clean, authorityGuard, authorityCheck]
    · contradiction
end Rep039.Ownership

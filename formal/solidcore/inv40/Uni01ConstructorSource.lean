import Uni04Models
import Uni02Storage
open SolidCore.Solidity.Source Inv32Division
set_option maxRecDepth 8192
set_option maxHeartbeats 4000000
namespace Uni01.Genesis

def constructorOption := Uni04.model.program.constructorFunctionFor? Uni04.model.decl
private theorem present : constructorOption.isSome=true := by native_decide
def constructor := constructorOption.get present

def clean (name : String) : Expr := .castOp .uintCleanup 256 (.var name)
def thresholdGuard : Stmt := .requireStmt (.binary .gt (clean "_forkThresholdDivisor") (.word 1))
  (some "Zoltar fork threshold divisor must be greater than one")
def burnGuard : Stmt := .requireStmt (.binary .ge (clean "_forkBurnDivisor")
  (.ternary (.word 1) (.word 5) (.word 5)))
  (some "Zoltar fork burn divisor must be at least five")
def codeGuard (name message : String) : Stmt := .requireStmt
  (.binary .ne (.castOp .uintCleanup 256 (.length (.envBytesLookup .accountCode (.var name)))) (.word 0))
  (some message)
def initialization : List Stmt := [
  .assign (.immutable "zoltarQuestionData") (.var "_zoltarQuestionData"),
  .assign (.immutable "genesisReputationToken") (.var "_genesisReputationToken"),
  .assign (.immutable "forkThresholdDivisor") (clean "_forkThresholdDivisor"),
  .assign (.immutable "forkBurnDivisor") (clean "_forkBurnDivisor"),
  .assign (.storageIndex "universes" (.word 0))
    (.tuple [.word 0,.word 0,.word 0,.var "_genesisReputationToken",.castOp .uintCast 248 (.word 0)])]
def supplyQuery : Stmt := .tryExternalCall .staticcall (.var "_genesisReputationToken")
  (.encode .withSelector (some (.word 596456848)) [] [] []) (.word 0) none false false
  [⟨"__ext0",.uint256,false⟩] [.uint 256]
  (.assign (.var "_sol_hoist_0") (clean "__ext0")) []
def supplyMaximum : Expr := .ternary (.word 1)
  (.castOp .uintCast 88 (.word 11000000000000000000000000))
  (.castOp .uintCast 88 (.word 11000000000000000000000000))
def suffix : List Stmt := [
  .varDecl .uint256 "_sol_hoist_0" none,supplyQuery,
  .varDecl .uint256 "genesisSupply" (some (clean "_sol_hoist_0")),
  .requireStmt (.binary .ne (clean "genesisSupply") (.word 0))
    (some "Genesis REP missing supply: theoretical supply must be non-zero"),
  .requireStmt (.binary .le (clean "genesisSupply") supplyMaximum)
    (some "Genesis REP exceeds maximum supply"),
  .emitEvent "UniverseInitialized" [.word 0,.word 0,.word 0,.word 0,
    .var "_genesisReputationToken",.word 0,.var "genesisSupply"]]
def program : Stmt := .block (List.replicate 13 .skip ++ [
  .assign (.var "_forkThresholdDivisor") (clean "_forkThresholdDivisor"),
  .assign (.var "_forkBurnDivisor") (clean "_forkBurnDivisor"),
  .block ([thresholdGuard,burnGuard,
    codeGuard "_genesisReputationToken" "Genesis REP token address must contain code",
    codeGuard "_zoltarQuestionData" "Question data address must contain code"] ++ initialization ++ suffix)])

private def matchesProgram : Stmt → Bool
  | .block [
    .skip,
    .skip,
    .skip,
    .skip,
    .skip,
    .skip,
    .skip,
    .skip,
    .skip,
    .skip,
    .skip,
    .skip,
    .skip,
    .assign (.var "_forkThresholdDivisor") (.castOp .uintCleanup 256 (.var "_forkThresholdDivisor")),
    .assign (.var "_forkBurnDivisor") (.castOp .uintCleanup 256 (.var "_forkBurnDivisor")),
    .block [
      .requireStmt (.binary .gt (.castOp .uintCleanup 256 (.var "_forkThresholdDivisor")) (.word 1)) (some "Zoltar fork threshold divisor must be greater than one"),
      .requireStmt (.binary .ge (.castOp .uintCleanup 256 (.var "_forkBurnDivisor")) (.ternary (.word 1) (.word 5) (.word 5))) (some "Zoltar fork burn divisor must be at least five"),
      .requireStmt (.binary .ne (.castOp .uintCleanup 256 (.length (.envBytesLookup .accountCode (.var "_genesisReputationToken")))) (.word 0)) (some "Genesis REP token address must contain code"),
      .requireStmt (.binary .ne (.castOp .uintCleanup 256 (.length (.envBytesLookup .accountCode (.var "_zoltarQuestionData")))) (.word 0)) (some "Question data address must contain code"),
      .assign (.immutable "zoltarQuestionData") (.var "_zoltarQuestionData"),
      .assign (.immutable "genesisReputationToken") (.var "_genesisReputationToken"),
      .assign (.immutable "forkThresholdDivisor") (.castOp .uintCleanup 256 (.var "_forkThresholdDivisor")),
      .assign (.immutable "forkBurnDivisor") (.castOp .uintCleanup 256 (.var "_forkBurnDivisor")),
      .assign (.storageIndex "universes" (.word 0)) (.tuple [.word 0,.word 0,.word 0,.var "_genesisReputationToken",.castOp .uintCast 248 (.word 0)]),
      .varDecl .uint256 "_sol_hoist_0" none,
      .tryExternalCall .staticcall (.var "_genesisReputationToken") (.encode .withSelector (some (.word 596456848)) [] [] []) (.word 0) none false false [⟨"__ext0",.uint256,false⟩] [.uint 256] (.assign (.var "_sol_hoist_0") (.castOp .uintCleanup 256 (.var "__ext0"))) [],
      .varDecl .uint256 "genesisSupply" (some (.castOp .uintCleanup 256 (.var "_sol_hoist_0"))),
      .requireStmt (.binary .ne (.castOp .uintCleanup 256 (.var "genesisSupply")) (.word 0)) (some "Genesis REP missing supply: theoretical supply must be non-zero"),
      .requireStmt (.binary .le (.castOp .uintCleanup 256 (.var "genesisSupply")) (.ternary (.word 1) (.castOp .uintCast 88 (.word 11000000000000000000000000)) (.castOp .uintCast 88 (.word 11000000000000000000000000)))) (some "Genesis REP exceeds maximum supply"),
      .emitEvent "UniverseInitialized" [.word 0,.word 0,.word 0,.word 0,.var "_genesisReputationToken",.word 0,.var "genesisSupply"]]] => true
  | _ => false

private theorem matchesProgramSound (body : Stmt) (h : matchesProgram body=true) : body=program := by
  unfold matchesProgram at h
  split at h
  · rfl
  · contradiction

/-- Exact source-linked constructor, including code guards, all immutable writes,
    the five-field genesis write, the supply STATICCALL and the final event.
    This is syntax correspondence, not a successful-construction theorem. -/
theorem constructorProgram : constructor.body=program :=
  matchesProgramSound _ (by native_decide)

private def matchesParameters : List BindingDecl → Bool
  | [⟨"_zoltarQuestionData",.address,false⟩,⟨"_genesisReputationToken",.address,false⟩,
    ⟨"_forkThresholdDivisor",.uint256,false⟩,⟨"_forkBurnDivisor",.uint256,false⟩] => true
  | _ => false

theorem constructorParameters : constructor.params=[⟨"_zoltarQuestionData",.address,false⟩,⟨"_genesisReputationToken",.address,false⟩,
    ⟨"_forkThresholdDivisor",.uint256,false⟩,⟨"_forkBurnDivisor",.uint256,false⟩] := by
  have h : matchesParameters constructor.params=true := by native_decide
  generalize constructor.params=ps at *
  unfold matchesParameters at h
  split at h
  · rfl
  · contradiction

theorem constructorFound : constructorOption=some constructor := by
  exact (Option.some_get present).symm

end Uni01.Genesis

open Lean in
run_cmd
  for name in #[``Uni01.Genesis.constructorProgram,``Uni01.Genesis.constructorParameters,
      ``Uni01.Genesis.constructorFound] do
    for dep in ← collectAxioms name do
      unless #[``propext,``Classical.choice,``Quot.sound].contains dep ||
          (dep.components.contains `_native && dep.components.contains `native_decide &&
            match (← getEnv).find? dep with
            | some (.axiomInfo info) => info.type.isAppOfArity ``Eq 3 &&
                info.type.getArg! 0 == .const ``Bool [] && info.type.getArg! 2 == .const ``Bool.true []
            | _ => false) do
        throwError "Unexpected constructor-source axiom {dep}"
#print axioms Uni01.Genesis.constructorProgram

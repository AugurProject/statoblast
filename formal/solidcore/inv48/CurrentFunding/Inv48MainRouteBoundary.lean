import Inv48MainSourceBoundary
open SolidCore.Solidity
namespace Inv48.MainSourceBoundary
set_option maxRecDepth 65536
set_option maxHeartbeats 20000000

def requestArguments : Option Stmt → Option (List Arg)
  | some (.expr (.assign _ .assign (.call (.ident "_requestPrice") args))) => some args
  | _ => none

def nestedStatements : Option Stmt → List Stmt
  | some (.block body) => body
  | _ => []

def fundingInputs : List Arg :=
  [.positional (.ident "proposedRepPerEthPrice"),
   .positional (.ident "requestedInitialAttoWeth"),
   .positional (.ident "bountyAttoEth")]

theorem plain_request_arguments :
    requestArguments ((nestedStatements (statements "requestSecurityPoolPrice")[0]?)[1]?) =
      some (fundingInputs ++ [.positional (.ident "#view42607")]) := by rfl

theorem operations_request_arguments :
    requestArguments (statements "requestSecurityPoolPriceWithOperations")[8]? =
      some (fundingInputs ++ [.positional (.call (.typeName (.uint 32))
        [.positional (.ident "callbackGas")])]) := by rfl

theorem both_routes_same_funding_inputs :
    (requestArguments ((nestedStatements (statements "requestSecurityPoolPrice")[0]?)[1]?)).map (·.take 3) = some fundingInputs ∧
    (requestArguments (statements "requestSecurityPoolPriceWithOperations")[8]?).map (·.take 3) = some fundingInputs := by
  constructor <;> rfl

#print axioms plain_request_arguments
#print axioms operations_request_arguments
#print axioms both_routes_same_funding_inputs
end Inv48.MainSourceBoundary

namespace Inv48.MainSourceBoundary

def widthGuard (operand : Expr) (bits : Nat) (message : String) : Stmt :=
  .expr (.call (.ident "require")
    [.positional (.binary .le operand (.member (.typeName (.uint bits)) "max")),
     .positional (.literal (.string message))])

theorem quote_width_guards :
    ((statements "_quoteReportFunding").drop 7).take 4 =
      [widthGuard (.member (.ident "quote") "collateralAmount") 128 "WETH report exceeds uint128",
       widthGuard (.member (.ident "quote") "repAttoRep") 128 "REP report exceeds uint128",
       widthGuard (.member (.ident "quote") "haltAttoEth") 128 "Oracle escalation halt amount exceeds uint128 maximum",
       widthGuard (.ident "bountyAttoEth") 96 "Oracle settler reward exceeds uint96 maximum"] := by rfl

theorem quote_minimum_guard :
    (statements "_quoteReportFunding")[0]? = some (.block
      [.varDecl [{name := some "#view42986", ty := some (.uint 256), location := none}]
        (some (.call (.ident "minimumToken1ReportAttoEthForPrice")
          [.positional (.ident "proposedRepPerEthPrice")])),
       .expr (.call (.ident "require")
         [.positional (.binary .ge (.ident "requestedInitialAttoWeth") (.ident "#view42986")),
          .positional (.literal (.string "Report funding below minimum"))])]) := by rfl

#print axioms quote_width_guards
#print axioms quote_minimum_guard
end Inv48.MainSourceBoundary

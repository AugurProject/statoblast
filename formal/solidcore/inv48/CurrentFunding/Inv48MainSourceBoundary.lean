import Inv48Generated
open SolidCore.Solidity
namespace Inv48.MainSourceBoundary
set_option maxRecDepth 65536
set_option maxHeartbeats 20000000

def function (name : String) : Option FunctionDecl :=
  Target77_2.importedContract.items.findSome? fun item =>
    match item with
    | .function fn => if fn.name = some name then some fn else none
    | _ => none

def statements (name : String) : List Stmt :=
  match (function name).bind (·.body) with
  | some (.block body) => body
  | _ => []

theorem helper_private :
    (function "_createReportEscrow").bind (·.visibility) = some .private_ := by rfl

theorem historical_external_helper_absent : function "createReportEscrow" = none := by rfl

theorem collateral_assignment : (statements "_quoteReportFunding")[1]? =
    some (.expr (.assign (.member (.ident "quote") "collateralAmount") .assign
      (.ident "requestedInitialAttoWeth"))) := by rfl

theorem rep_assignment : (statements "_quoteReportFunding")[2]? =
    some (.expr (.assign (.member (.ident "quote") "repAttoRep") .assign
      (.call (.member (.typeName (.user {segments := ["Math"]})) "mulDiv")
        [.positional (.member (.ident "quote") "collateralAmount"),
         .positional (.ident "proposedRepPerEthPrice"),
         .positional (.member (.typeName (.user {segments := ["SecurityPoolUtils"]})) "PRICE_PRECISION"),
         .positional (.member (.typeName (.user {segments := ["Math", "Rounding"]})) "Ceil")]))) := by rfl

theorem plain_external :
    (function "requestSecurityPoolPrice").bind (·.visibility) = some .external_ := by rfl

theorem operations_external :
    (function "requestSecurityPoolPriceWithOperations").bind (·.visibility) = some .external_ := by rfl

theorem request_private :
    (function "_requestPrice").bind (·.visibility) = some .private_ := by rfl

theorem quote_private :
    (function "_quoteReportFunding").bind (·.visibility) = some .private_ := by rfl

theorem helper_operands : (statements "_requestPrice")[5]? =
    some (.expr (.assign (.tuple [.value (.ident "reportId"), .value (.ident "escrow")]) .assign
      (.call (.ident "_createReportEscrow")
        [.positional (.member (.ident "msg") "sender"),
         .positional (.member (.ident "quote") "collateralAmount"),
         .positional (.member (.ident "quote") "repAttoRep"),
         .positional (.member (.ident "quote") "haltAttoEth"),
         .positional (.ident "bountyAttoEth"), .positional (.ident "callbackGasLimit")]))) := by rfl

theorem transfer_operands : (statements "_createReportEscrow")[4]? =
    some (.expr (.call (.ident "require")
      [.positional (.call (.member (.ident "rep") "transferFrom")
        [.positional (.ident "sponsor"),
         .positional (.call (.typeName (.address false)) [.positional (.ident "escrow")]),
         .positional (.ident "repAmount")]),
       .positional (.literal (.string "REP transfer for initial report failed"))])) := by rfl

#print axioms helper_operands
#print axioms transfer_operands
#print axioms plain_external
#print axioms operations_external
#print axioms request_private
#print axioms quote_private
#print axioms helper_private
#print axioms historical_external_helper_absent
#print axioms collateral_assignment
#print axioms rep_assignment
end Inv48.MainSourceBoundary

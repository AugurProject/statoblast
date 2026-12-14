import Inv48OperationsRoute
import Inv48PrivateFlow
import Inv48NormalCapture
open SolidCore.Solidity.Source
open Inv48.RequestExecution Inv48.RequestNumeric Inv48.RequestFields
set_option maxRecDepth 262144
set_option maxHeartbeats 20000000

/- Authenticate the declaration shapes in the same pinned checked model. -/
#eval do
  match SolidCore.Solidity.TypeCheck.CheckedInput.contract
      SolidCore.Solidity.Target77_2.importedSourceUnit "SharedPoolPriceFeed" with
  | .error _ => IO.println (reprStr "FAIL numeric request translation")
  | .ok model => match model.core.functions.find? (fun (fn : FunctionDef) => fn.name=="requestSecurityPoolPrice"),
      model.core.functions.find? (fun (fn : FunctionDef) => fn.name=="requestSecurityPoolPriceWithOperations"),
      model.core.table.lookup? requestKey with
    | some plain,some operations,some request =>
      if quoteBlockSite request.body && publicSite false plain.body &&
          publicSite true operations.body && escrowSite request.body then
        IO.println (reprStr "CURRENT_REQUEST_NUMERIC_QUOTE_PASS")
        IO.println (reprStr "CURRENT_REQUEST_FUNDING_FIELDS_PASS")
      else IO.println (reprStr "FAIL numeric request declarations")
    | _,_,_ => IO.println (reprStr "FAIL numeric request registrations")

/- The same pinned checked model authenticates the scalar signatures, entry
cleanups, return-copy/alias nodes, constant getter and operations gas guard. -/
#eval do
  match SolidCore.Solidity.TypeCheck.CheckedInput.contract
      SolidCore.Solidity.Target77_2.importedSourceUnit "SharedPoolPriceFeed" with
  | .error _ => IO.println (reprStr "FAIL request transport translation")
  | .ok model => match model.core.functions.find? (fun (fn : FunctionDef) => fn.name=="requestSecurityPoolPrice"),
      model.core.functions.find? (fun (fn : FunctionDef) => fn.name=="requestSecurityPoolPriceWithOperations"),
      model.core.table.lookup? requestKey,model.core.table.lookup? Inv48.RequestTransport.gasGetterKey with
    | some plain,some operations,some request,some getter =>
      if Inv48.RequestTransport.plainSkeletonSite plain.body &&
          Inv48.RequestTransport.transportSite request.body &&
          Inv48.RequestTransport.requestSignature request &&
          Inv48.RequestTransport.sourcePrefixSite plain.body &&
          Inv48.RequestTransport.sourcePrefixSite operations.body &&
          Inv48.RequestTransport.sourcePrefixSite request.body &&
          Inv48.RequestTransport.gasGetterCheck getter &&
          Inv48.RequestTransport.operationsGasSite operations.body then
        IO.println (reprStr "CURRENT_REQUEST_TRANSPORT_PASS")
      else IO.println (reprStr "FAIL request transport shapes")
    | _,_,_,_ => IO.println (reprStr "FAIL request transport registrations")

/- Independent fail-closed authentication for the contiguous callback suffix. -/
#eval do
  match SolidCore.Solidity.TypeCheck.CheckedInput.contract
      SolidCore.Solidity.Target77_2.importedSourceUnit "SharedPoolPriceFeed" with
  | .error _ => IO.println (reprStr "FAIL operations callback translation")
  | .ok model => match model.core.functions.find? (fun (fn : FunctionDef) => fn.name=="requestSecurityPoolPriceWithOperations") with
    | some operations =>
      if Inv48.RequestTransport.operationsCallbackSite operations.body then
        IO.println (reprStr "CURRENT_OPERATIONS_CALLBACK_PASS")
      else IO.println (reprStr "FAIL operations callback shape")
    | none => IO.println (reprStr "FAIL operations callback registration")

/- The loop and every preceding guard are checked independently of the
already authenticated callback suffix, against the same pinned model. -/
#eval do
  match SolidCore.Solidity.TypeCheck.CheckedInput.contract
      SolidCore.Solidity.Target77_2.importedSourceUnit "SharedPoolPriceFeed" with
  | .error _ => IO.println (reprStr "FAIL operations prefix translation")
  | .ok model => match model.core.functions.find? (fun (fn : FunctionDef) => fn.name=="requestSecurityPoolPriceWithOperations") with
    | some operations =>
      if Inv48.OperationsPrefix.validationSite operations.body &&
          Inv48.OperationsPrefix.operationsSkeletonSite operations.body then
        IO.println (reprStr "CURRENT_OPERATIONS_PREFIX_PASS")
      else IO.println (reprStr "FAIL operations prefix shape")
    | none => IO.println (reprStr "FAIL operations prefix registration")

/- Authenticate the full private pre-quote prefix, exact quote return copy and
quote signature against the unchanged pinned checked model. -/
#eval do
  match SolidCore.Solidity.TypeCheck.CheckedInput.contract
      SolidCore.Solidity.Target77_2.importedSourceUnit "SharedPoolPriceFeed" with
  | .error _ => IO.println (reprStr "FAIL private prefix translation")
  | .ok model => match model.core.table.lookup? requestKey,model.core.table.lookup? Inv48.MainExecution.quoteKey,
      model.core.table.lookup? escrowKey with
    | some request,some quote,some escrow => do
      if Inv48.PrivatePrefix.prefixSite request.body &&
          Inv48.PrivatePrefix.quoteCopySite request.body &&
          Inv48.PrivatePrefix.quoteSignature quote && Inv48.PrivatePrefix.escrowSignature escrow &&
          Inv48.RequestTransport.transportSite request.body && escrowSite request.body then
        IO.println (reprStr "CURRENT_PRIVATE_PREFIX_FLOW_PASS")
      else IO.println (reprStr "FAIL private prefix flow shape")
      if Inv48.NormalCapture.noReturn request.body && Inv48.NormalCapture.noReturn quote.body then
        IO.println (reprStr "CURRENT_PRIVATE_NORMAL_CAPTURE_PASS")
      else IO.println (reprStr "FAIL normal capture grammar")
    | _,_,_ => IO.println (reprStr "FAIL private prefix flow registration")

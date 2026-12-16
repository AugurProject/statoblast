import Inv48PrivateFrame
open SolidCore.Solidity.Source EvmCompiler.Simulation
namespace Inv48.PrivatePrefix
open Inv48.MainExecution Inv48.PrivateFrame Inv48.OperationsPrefix
set_option maxRecDepth 262144
set_option maxHeartbeats 12000000

def entryRows : List Stmt := [
Stmt.assign
       (LValue.var "proposedRepPerEthPrice")
       (Expr.castOp
         (CastKind.uintCleanup)
         256
         (Expr.var "proposedRepPerEthPrice")),
Stmt.assign
       (LValue.var "requestedInitialAttoWeth")
       (Expr.castOp
         (CastKind.uintCleanup)
         256
         (Expr.var "requestedInitialAttoWeth")),
Stmt.assign
       (LValue.var "bountyAttoEth")
       (Expr.castOp
         (CastKind.uintCleanup)
         256
         (Expr.var "bountyAttoEth")),
Stmt.assign
       (LValue.var "callbackGasLimit")
       (Expr.castOp
         (CastKind.uintCleanup)
         32
         (Expr.var "callbackGasLimit")),
Stmt.skip]

def prefixRows : List Stmt := [
Stmt.block
          [Stmt.varDecl (Ty.address) "_sol_hoist_0" none,
           Stmt.block
             [Stmt.varDecl (Ty.address) "_ret_securityPool_0" none,
              Stmt.captureReturn
                ["_ret_securityPool_0"]
                (Stmt.internalCall ["_ret_securityPool_0"] "__internal_securityPool()#[]" []),
              Stmt.assign
                (LValue.var "_sol_hoist_0")
                (Expr.var "_ret_securityPool_0")],
           Stmt.varDecl
             (Ty.address)
             "#view42882"
             (some (Expr.var "_sol_hoist_0")),
           Stmt.varDecl (Ty.address) "_sol_hoist_0" none,
           Stmt.tryExternalCall
             (SolidCore.Solidity.Shared.Call.ExternalCallKind.staticcall)
             (Expr.var "#view42882")
             (Expr.encode
               (EncodeKind.withSelector)
               (some (Expr.word 2540063334))
               []
               []
               [])
             (Expr.word 0)
             none
             false
             false
             [{ name := "__ext0", ty := Ty.address, isStorageRef := false }]
             [AbiCleanup.none]
             (Stmt.assign
               (LValue.var "_sol_hoist_0")
               (Expr.var "__ext0"))
             [],
           Stmt.varDecl
             (Ty.address)
             "#view42884"
             (some (Expr.var "_sol_hoist_0")),
           Stmt.varDecl (Ty.uint256) "_sol_hoist_0" none,
           Stmt.block
             [Stmt.varDecl (Ty.uint256) "_ret_universeId_0" none,
              Stmt.captureReturn
                ["_ret_universeId_0"]
                (Stmt.internalCall ["_ret_universeId_0"] "__internal_universeId()#[]" []),
              Stmt.assign
                (LValue.var "_sol_hoist_0")
                (Expr.var "_ret_universeId_0")],
           Stmt.varDecl
             (Ty.uint256)
             "#view42887"
             (some (Expr.castOp
                (CastKind.uintCleanup)
                248
                (Expr.var "_sol_hoist_0"))),
           Stmt.varDecl (Ty.bool) "_sol_hoist_0" none,
           Stmt.tryExternalCall
             (SolidCore.Solidity.Shared.Call.ExternalCallKind.staticcall)
             (Expr.var "#view42884")
             (Expr.encode
               (EncodeKind.withSelector)
               (some (Expr.word 3365542311))
               []
               [Ty.uint256]
               [Expr.castOp
                  (CastKind.uintCast)
                  248
                  (Expr.var "#view42887")])
             (Expr.word 0)
             none
             false
             false
             [{ name := "__ext0", ty := Ty.bool, isStorageRef := false }]
             [AbiCleanup.none]
             (Stmt.assign
               (LValue.var "_sol_hoist_0")
               (Expr.var "__ext0"))
             [],
           Stmt.varDecl
             (Ty.bool)
             "#view42888"
             (some (Expr.var "_sol_hoist_0")),
           Stmt.requireStmt
             (Expr.var "#view42888")
             (some "Security pool reporting window closed")],
Stmt.block
          [Stmt.varDecl (Ty.uint256) "_sol_hoist_0" none,
           Stmt.block
             [Stmt.varDecl
                (Ty.uint256)
                "_ic_arg_0"
                (some (Expr.castOp
                   (CastKind.uintCleanup)
                   256
                   (Expr.var "callbackGasLimit"))),
              Stmt.varDecl
                (Ty.uint256)
                "_ret__minimumSettlementBounty_0"
                none,
              Stmt.captureReturn
                ["_ret__minimumSettlementBounty_0"]
                (Stmt.internalCall
                  ["_ret__minimumSettlementBounty_0"]
                  "__internal__minimumSettlementBounty(uint256)#[SolidCore.Solidity.Ty.uint 256]"
                  [Expr.var "_ic_arg_0"]),
              Stmt.assign
                (LValue.var "_sol_hoist_0")
                (Expr.var "_ret__minimumSettlementBounty_0")],
           Stmt.varDecl
             (Ty.uint256)
             "#view42896"
             (some (Expr.castOp
                (CastKind.uintCleanup)
                256
                (Expr.var "_sol_hoist_0"))),
           Stmt.requireStmt
             (Expr.binary
               (BinaryOp.ge)
               (Expr.castOp
                 (CastKind.uintCleanup)
                 256
                 (Expr.var "bountyAttoEth"))
               (Expr.castOp
                 (CastKind.uintCleanup)
                 256
                 (Expr.var "#view42896")))
             (some "Oracle bounty too small")],
Stmt.requireStmt
          (Expr.binary
            (BinaryOp.ge)
            (Expr.castOp
              (CastKind.uintCleanup)
              256
              (Expr.callValue))
            (Expr.castOp
              (CastKind.uintCleanup)
              256
              (Expr.var "bountyAttoEth")))
          (some "Not enough ETH for oracle bounty"),
Stmt.memoryVarDecl
          (Ty.tuple
            [Ty.uint256,
             Ty.uint256,
             Ty.uint256,
             Ty.uint256])
          "_sol_hoist_0"
          none]

def reportingRows : List Stmt := [
Stmt.varDecl (Ty.address) "_sol_hoist_0" none,
Stmt.block
             [Stmt.varDecl (Ty.address) "_ret_securityPool_0" none,
              Stmt.captureReturn
                ["_ret_securityPool_0"]
                (Stmt.internalCall ["_ret_securityPool_0"] "__internal_securityPool()#[]" []),
              Stmt.assign
                (LValue.var "_sol_hoist_0")
                (Expr.var "_ret_securityPool_0")],
Stmt.varDecl
             (Ty.address)
             "#view42882"
             (some (Expr.var "_sol_hoist_0")),
Stmt.varDecl (Ty.address) "_sol_hoist_0" none,
Stmt.tryExternalCall
             (SolidCore.Solidity.Shared.Call.ExternalCallKind.staticcall)
             (Expr.var "#view42882")
             (Expr.encode
               (EncodeKind.withSelector)
               (some (Expr.word 2540063334))
               []
               []
               [])
             (Expr.word 0)
             none
             false
             false
             [{ name := "__ext0", ty := Ty.address, isStorageRef := false }]
             [AbiCleanup.none]
             (Stmt.assign
               (LValue.var "_sol_hoist_0")
               (Expr.var "__ext0"))
             [],
Stmt.varDecl
             (Ty.address)
             "#view42884"
             (some (Expr.var "_sol_hoist_0")),
Stmt.varDecl (Ty.uint256) "_sol_hoist_0" none,
Stmt.block
             [Stmt.varDecl (Ty.uint256) "_ret_universeId_0" none,
              Stmt.captureReturn
                ["_ret_universeId_0"]
                (Stmt.internalCall ["_ret_universeId_0"] "__internal_universeId()#[]" []),
              Stmt.assign
                (LValue.var "_sol_hoist_0")
                (Expr.var "_ret_universeId_0")],
Stmt.varDecl
             (Ty.uint256)
             "#view42887"
             (some (Expr.castOp
                (CastKind.uintCleanup)
                248
                (Expr.var "_sol_hoist_0"))),
Stmt.varDecl (Ty.bool) "_sol_hoist_0" none,
Stmt.tryExternalCall
             (SolidCore.Solidity.Shared.Call.ExternalCallKind.staticcall)
             (Expr.var "#view42884")
             (Expr.encode
               (EncodeKind.withSelector)
               (some (Expr.word 3365542311))
               []
               [Ty.uint256]
               [Expr.castOp
                  (CastKind.uintCast)
                  248
                  (Expr.var "#view42887")])
             (Expr.word 0)
             none
             false
             false
             [{ name := "__ext0", ty := Ty.bool, isStorageRef := false }]
             [AbiCleanup.none]
             (Stmt.assign
               (LValue.var "_sol_hoist_0")
               (Expr.var "__ext0"))
             [],
Stmt.varDecl
             (Ty.bool)
             "#view42888"
             (some (Expr.var "_sol_hoist_0")),
Stmt.requireStmt
             (Expr.var "#view42888")
             (some "Security pool reporting window closed")]
def bountyRows : List Stmt := [
Stmt.varDecl (Ty.uint256) "_sol_hoist_0" none,
Stmt.block
             [Stmt.varDecl
                (Ty.uint256)
                "_ic_arg_0"
                (some (Expr.castOp
                   (CastKind.uintCleanup)
                   256
                   (Expr.var "callbackGasLimit"))),
              Stmt.varDecl
                (Ty.uint256)
                "_ret__minimumSettlementBounty_0"
                none,
              Stmt.captureReturn
                ["_ret__minimumSettlementBounty_0"]
                (Stmt.internalCall
                  ["_ret__minimumSettlementBounty_0"]
                  "__internal__minimumSettlementBounty(uint256)#[SolidCore.Solidity.Ty.uint 256]"
                  [Expr.var "_ic_arg_0"]),
              Stmt.assign
                (LValue.var "_sol_hoist_0")
                (Expr.var "_ret__minimumSettlementBounty_0")],
Stmt.varDecl
             (Ty.uint256)
             "#view42896"
             (some (Expr.castOp
                (CastKind.uintCleanup)
                256
                (Expr.var "_sol_hoist_0"))),
Stmt.requireStmt
             (Expr.binary
               (BinaryOp.ge)
               (Expr.castOp
                 (CastKind.uintCleanup)
                 256
                 (Expr.var "bountyAttoEth"))
               (Expr.castOp
                 (CastKind.uintCleanup)
                 256
                 (Expr.var "#view42896")))
             (some "Oracle bounty too small")]
def reportingGuard : Stmt := .block reportingRows
def bountyGuard : Stmt := .block bountyRows

def prefixSite (body : Stmt) : Bool := match body with
  | .block (Stmt.assign
       (LValue.var "proposedRepPerEthPrice")
       (Expr.castOp
         (CastKind.uintCleanup)
         256
         (Expr.var "proposedRepPerEthPrice")) ::
Stmt.assign
       (LValue.var "requestedInitialAttoWeth")
       (Expr.castOp
         (CastKind.uintCleanup)
         256
         (Expr.var "requestedInitialAttoWeth")) ::
Stmt.assign
       (LValue.var "bountyAttoEth")
       (Expr.castOp
         (CastKind.uintCleanup)
         256
         (Expr.var "bountyAttoEth")) ::
Stmt.assign
       (LValue.var "callbackGasLimit")
       (Expr.castOp
         (CastKind.uintCleanup)
         32
         (Expr.var "callbackGasLimit")) ::
Stmt.skip ::
.block (Stmt.block
          [Stmt.varDecl (Ty.address) "_sol_hoist_0" none,
           Stmt.block
             [Stmt.varDecl (Ty.address) "_ret_securityPool_0" none,
              Stmt.captureReturn
                ["_ret_securityPool_0"]
                (Stmt.internalCall ["_ret_securityPool_0"] "__internal_securityPool()#[]" []),
              Stmt.assign
                (LValue.var "_sol_hoist_0")
                (Expr.var "_ret_securityPool_0")],
           Stmt.varDecl
             (Ty.address)
             "#view42882"
             (some (Expr.var "_sol_hoist_0")),
           Stmt.varDecl (Ty.address) "_sol_hoist_0" none,
           Stmt.tryExternalCall
             (SolidCore.Solidity.Shared.Call.ExternalCallKind.staticcall)
             (Expr.var "#view42882")
             (Expr.encode
               (EncodeKind.withSelector)
               (some (Expr.word 2540063334))
               []
               []
               [])
             (Expr.word 0)
             none
             false
             false
             [{ name := "__ext0", ty := Ty.address, isStorageRef := false }]
             [AbiCleanup.none]
             (Stmt.assign
               (LValue.var "_sol_hoist_0")
               (Expr.var "__ext0"))
             [],
           Stmt.varDecl
             (Ty.address)
             "#view42884"
             (some (Expr.var "_sol_hoist_0")),
           Stmt.varDecl (Ty.uint256) "_sol_hoist_0" none,
           Stmt.block
             [Stmt.varDecl (Ty.uint256) "_ret_universeId_0" none,
              Stmt.captureReturn
                ["_ret_universeId_0"]
                (Stmt.internalCall ["_ret_universeId_0"] "__internal_universeId()#[]" []),
              Stmt.assign
                (LValue.var "_sol_hoist_0")
                (Expr.var "_ret_universeId_0")],
           Stmt.varDecl
             (Ty.uint256)
             "#view42887"
             (some (Expr.castOp
                (CastKind.uintCleanup)
                248
                (Expr.var "_sol_hoist_0"))),
           Stmt.varDecl (Ty.bool) "_sol_hoist_0" none,
           Stmt.tryExternalCall
             (SolidCore.Solidity.Shared.Call.ExternalCallKind.staticcall)
             (Expr.var "#view42884")
             (Expr.encode
               (EncodeKind.withSelector)
               (some (Expr.word 3365542311))
               []
               [Ty.uint256]
               [Expr.castOp
                  (CastKind.uintCast)
                  248
                  (Expr.var "#view42887")])
             (Expr.word 0)
             none
             false
             false
             [{ name := "__ext0", ty := Ty.bool, isStorageRef := false }]
             [AbiCleanup.none]
             (Stmt.assign
               (LValue.var "_sol_hoist_0")
               (Expr.var "__ext0"))
             [],
           Stmt.varDecl
             (Ty.bool)
             "#view42888"
             (some (Expr.var "_sol_hoist_0")),
           Stmt.requireStmt
             (Expr.var "#view42888")
             (some "Security pool reporting window closed")] ::
Stmt.block
          [Stmt.varDecl (Ty.uint256) "_sol_hoist_0" none,
           Stmt.block
             [Stmt.varDecl
                (Ty.uint256)
                "_ic_arg_0"
                (some (Expr.castOp
                   (CastKind.uintCleanup)
                   256
                   (Expr.var "callbackGasLimit"))),
              Stmt.varDecl
                (Ty.uint256)
                "_ret__minimumSettlementBounty_0"
                none,
              Stmt.captureReturn
                ["_ret__minimumSettlementBounty_0"]
                (Stmt.internalCall
                  ["_ret__minimumSettlementBounty_0"]
                  "__internal__minimumSettlementBounty(uint256)#[SolidCore.Solidity.Ty.uint 256]"
                  [Expr.var "_ic_arg_0"]),
              Stmt.assign
                (LValue.var "_sol_hoist_0")
                (Expr.var "_ret__minimumSettlementBounty_0")],
           Stmt.varDecl
             (Ty.uint256)
             "#view42896"
             (some (Expr.castOp
                (CastKind.uintCleanup)
                256
                (Expr.var "_sol_hoist_0"))),
           Stmt.requireStmt
             (Expr.binary
               (BinaryOp.ge)
               (Expr.castOp
                 (CastKind.uintCleanup)
                 256
                 (Expr.var "bountyAttoEth"))
               (Expr.castOp
                 (CastKind.uintCleanup)
                 256
                 (Expr.var "#view42896")))
             (some "Oracle bounty too small")] ::
Stmt.requireStmt
          (Expr.binary
            (BinaryOp.ge)
            (Expr.castOp
              (CastKind.uintCleanup)
              256
              (Expr.callValue))
            (Expr.castOp
              (CastKind.uintCleanup)
              256
              (Expr.var "bountyAttoEth")))
          (some "Not enough ETH for oracle bounty") ::
Stmt.memoryVarDecl
          (Ty.tuple
            [Ty.uint256,
             Ty.uint256,
             Ty.uint256,
             Ty.uint256])
          "_sol_hoist_0"
          none :: _suffix) :: _tail) => true
  | _ => false

theorem prefix_source (body : Stmt) (valid : prefixSite body=true) :
    ∃ suffix tail, body=.block (entryRows ++ [.block (prefixRows ++ suffix)] ++ tail) := by
  unfold prefixSite at valid
  split at valid
  · rename_i original suffix tail
    exact ⟨suffix,tail,rfl⟩
  · contradiction

end Inv48.PrivatePrefix
#print axioms Inv48.PrivatePrefix.prefix_source

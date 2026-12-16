import Rep039DelegateWf
open SolidCore.Solidity SolidCore.Solidity.Source Inv32Division
namespace Rep039.StorageWords
open Inv39

theorem afterFromWf (s : State) (src value : Nat) (wf : StorageMap.WF s.storage) :
    StorageMap.WF (ERC20.afterFrom s src value).storage := by
  unfold ERC20.afterFrom
  split <;> exact wfStore _ _ _ wf

theorem afterToWf (s : State) (dst value : Nat) (wf : StorageMap.WF s.storage) :
    StorageMap.WF (ERC20.afterTo s dst value).storage := by
  unfold ERC20.afterTo
  split <;> exact wfStore _ _ _ wf
end Rep039.StorageWords

namespace History8310

/-- SecurityPoolCommitmentIndex._retirementStatus after the batch check.
The 'available' subtraction is guarded by the queue comparison. -/
def ready (imports healthy : Bool) (capacity demand ahead reduction : Nat) : Bool :=
  if imports then false
  else if capacity < demand then false
  else if capacity-demand < ahead then false
  else if healthy && decide (capacity-demand-ahead < reduction) then false
  else true

/-- At the same accepted price a healthy position contributes its retained
part. Repricing can add capacity, but cannot take away a healthy retained part.
The demand argument must be the live demand the ledger supplies at retirement. -/
theorem retirement (imports healthy : Bool) (other current retained demand ahead repriced : Nat)
    (reduction : retained < current)
    (preserved : healthy = true → retained ≤ repriced)
    (serve : ready imports healthy (other + if healthy then current else 0)
      demand ahead (current-retained) = true) :
    demand+ahead ≤ other+repriced ∧
    (healthy = true → other+current-(current-retained) = other+retained) := by
  cases imports <;> cases healthy <;> simp [ready] at * <;> omega

/-- Per-child accounting. A mint is charged against the remaining global
credit cap. A burn does not replenish that credit. A transfer between
distinct holders preserves the sum, and a self-transfer is a stutter. -/
inductive Ledger (cap : Nat) : List Nat → Nat → Nat → Nat → Prop
  | start (balances : List Nat) (empty : balances.sum = 0) : Ledger cap balances 0 0 cap
  | mint {xs ys issued supply theoretical balance amount}
      (prior : Ledger cap (xs ++ balance::ys) issued supply theoretical)
      (credit : issued + amount ≤ cap) :
      Ledger cap (xs ++ (balance+amount)::ys) (issued+amount) (supply+amount) theoretical
  | burn {xs ys issued supply theoretical balance amount}
      (prior : Ledger cap (xs ++ balance::ys) issued supply theoretical)
      (enough : amount ≤ balance) :
      Ledger cap (xs ++ (balance-amount)::ys) issued (supply-amount) (theoretical-amount)
  | move {xs ys zs issued supply theoretical a b x y}
      (prior : Ledger cap (xs ++ a::(ys ++ b::zs)) issued supply theoretical)
      (conserve : a+b = x+y) :
      Ledger cap (xs ++ x::(ys ++ y::zs)) issued supply theoretical

theorem coherent {cap balances issued supply theoretical}
    (run : Ledger cap balances issued supply theoretical) :
    balances.sum = supply ∧ supply ≤ theoretical ∧ theoretical ≤ cap ∧
    issued ≤ cap ∧ supply+cap = theoretical+issued := by
  induction run <;> (try simp only [List.sum_append,List.sum_cons] at *) <;> omega

/-- Cumulative issuance is a different quantity from outstanding supply. -/
theorem afterBurn : Ledger 19 [18] 19 18 18 ∧ [18].sum ≠ 19 := by
  have mint := Ledger.mint (xs:=[]) (ys:=[]) (balance:=0) (amount:=19)
    (Ledger.start (cap:=19) [0] rfl) (by decide)
  exact ⟨Ledger.burn (xs:=[]) (ys:=[]) (balance:=19) (amount:=1) mint (by decide),by decide⟩

end History8310
#print axioms History8310.retirement
#print axioms History8310.coherent
#print axioms History8310.afterBurn

import History8310

namespace History8310

/-- One child, projected across all migrators. Each row tracks the parent's
migration limit and cumulative issuance for this child. Other children have
independent issuance columns. The parent quantity is theoretical supply. -/
abbrev Credits := List (Nat × Nat)

def limits (rows : Credits) := (rows.map Prod.fst).sum
def issuedTo (rows : Credits) := (rows.map Prod.snd).sum

/-- Birth uses the net initiator credit and remaining parent supply. A new
account can be inserted with zero credit. A deposit consumes parent supply.
Only the caller's own per-child limit guards a split. -/
inductive Family (cap : Nat) : Nat → Credits → List Nat → Nat → Nat → Prop
  | birth (parent net : Nat) (balances : List Nat) (snapshot : parent + net = cap)
      (empty : balances.sum = 0) : Family cap parent [(net,0)] balances 0 cap
  | register {parent rows balances supply theoretical}
      (prior : Family cap parent rows balances supply theoretical) :
      Family cap parent ((0,0)::rows) balances supply theoretical
  | deposit {parent xs ys limit minted balances supply theoretical amount}
      (prior : Family cap parent (xs ++ (limit,minted)::ys) balances supply theoretical)
      (burn : amount ≤ parent) :
      Family cap (parent-amount) (xs ++ (limit+amount,minted)::ys) balances supply theoretical
  | split {parent xs ys limit minted before after balance supply theoretical amount}
      (prior : Family cap parent (xs ++ (limit,minted)::ys) (before ++ balance::after) supply theoretical)
      (room : minted + amount ≤ limit) :
      Family cap parent (xs ++ (limit,minted+amount)::ys) (before ++ (balance+amount)::after)
        (supply+amount) theoretical
  | burn {parent rows xs ys balance supply theoretical amount}
      (prior : Family cap parent rows (xs ++ balance::ys) supply theoretical)
      (enough : amount ≤ balance) :
      Family cap parent rows (xs ++ (balance-amount)::ys) (supply-amount) (theoretical-amount)
  | move {parent rows xs ys zs supply theoretical a b x y}
      (prior : Family cap parent rows (xs ++ a::(ys ++ b::zs)) supply theoretical)
      (conserve : a+b = x+y) :
      Family cap parent rows (xs ++ x::(ys ++ y::zs)) supply theoretical

private theorem sum_bound {rows : Credits} (ok : ∀ row ∈ rows, row.2 ≤ row.1) :
    issuedTo rows ≤ limits rows := by
  induction rows with
  | nil => exact Nat.le_refl 0
  | cons row rest ih =>
    simp only [List.forall_mem_cons] at ok
    exact Nat.add_le_add ok.1 (ih ok.2)

theorem family_budget {cap parent rows balances supply theoretical}
    (run : Family cap parent rows balances supply theoretical) :
    parent + limits rows = cap ∧ ∀ row ∈ rows, row.2 ≤ row.1 := by
  induction run with
  | birth parent net balances snapshot empty => simp [limits, snapshot]
  | register _ ih => simpa [limits] using ih
  | deposit _ burn ih =>
    simp only [limits, List.map_append, List.map_cons, List.sum_append, List.sum_cons,
      List.forall_mem_append, List.forall_mem_cons] at ih ⊢
    exact ⟨by omega, ih.2.1, by omega, ih.2.2.2⟩
  | split _ room ih =>
    simp only [limits, List.map_append, List.map_cons, List.sum_append, List.sum_cons,
      List.forall_mem_append, List.forall_mem_cons] at ih ⊢
    exact ⟨ih.1, ih.2.1, room, ih.2.2.2⟩
  | burn _ _ ih => exact ih
  | move _ _ ih => exact ih

/-- No global mint guard is assumed in Family. Derive the Ledger guard
from conservation of the parent budget and each migrator's local guard. -/
theorem backed_ledger {cap parent rows balances supply theoretical}
    (run : Family cap parent rows balances supply theoretical) :
    Ledger cap balances (issuedTo rows) supply theoretical := by
  have bound : issuedTo rows ≤ cap := by
    obtain ⟨budget,ok⟩ := family_budget run
    have := sum_bound ok
    omega
  induction run with
  | birth _ _ _ _ empty => exact .start _ empty
  | register _ ih =>
    simp only [issuedTo, List.map_cons, List.sum_cons, Nat.zero_add] at bound ⊢
    exact ih bound
  | deposit _ _ ih =>
    simp only [issuedTo, List.map_append, List.map_cons] at ih bound ⊢
    exact ih bound
  | split _ room ih =>
    simp only [issuedTo, List.map_append, List.map_cons, List.sum_append, List.sum_cons] at ih bound ⊢
    rw [show ∀ x y z w : Nat, x + (y + z + w) = x + (y+w) + z from by intros; omega]
    exact .mint (ih (by omega)) (by omega)
  | burn _ enough ih => exact .burn (ih bound) enough
  | move _ conserve ih => exact .move (ih bound) conserve

theorem child_supply {cap parent rows balances supply theoretical}
    (run : Family cap parent rows balances supply theoretical) :
    balances.sum = supply ∧ supply ≤ theoretical ∧ theoretical ≤ cap ∧
    issuedTo rows + parent ≤ cap ∧ supply + cap = theoretical + issuedTo rows := by
  obtain ⟨budget,ok⟩ := family_budget run
  have := sum_bound ok
  obtain ⟨a,b,c,_,e⟩ := coherent (backed_ledger run)
  exact ⟨a,b,c,by omega,e⟩

end History8310
#print axioms History8310.family_budget
#print axioms History8310.backed_ledger
#print axioms History8310.child_supply

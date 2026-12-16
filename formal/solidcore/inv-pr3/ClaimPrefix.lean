import Cohort

namespace Inv22Current

/-- Appending later claims leaves the entire earlier payment list intact,
even if fresh fees arrive and the denominator changes in the suffix. -/
theorem payment_prefix (start : Cohort) (early later : List (Nat × Nat)) :
    run start (early ++ later) =
      let first := run start early
      let rest := run first.1 later
      (rest.1, first.2 ++ rest.2) := by
  induction early generalizing start with
  | nil => simp [run]
  | cons head tail ih =>
    obtain ⟨lots,fees⟩ := head
    simp only [List.cons_append,run,ih]

/-- At every prefix, already paid fees, the unpaid ledger balance and fees
still at the index account for all earnings through that checkpoint. -/
theorem checkpoint_total (lots pending : Nat) (installed : 0 < lots)
    (events : List (Nat × Nat)) (positive : ∀ e ∈ events, 0 < e.1)
    (fits : (events.map Prod.fst).sum ≤ lots) :
    let result := run (install lots) events
    result.2.sum + result.1.unallocated + pending = (events.map Prod.snd).sum + pending := by
  have covers := install_covers lots
  obtain ⟨_,_,_,paid,_⟩ := run_covers lots events (install lots) 0 covers
    (Nat.le_refl _) installed positive fits
  simpa only [install,Nat.zero_add] using congrArg (· + pending) paid

end Inv22Current
#print axioms Inv22Current.payment_prefix
#print axioms Inv22Current.checkpoint_total

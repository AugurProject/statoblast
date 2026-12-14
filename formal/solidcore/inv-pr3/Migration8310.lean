namespace Migration8310

/-- History of one initialized, collision-free parent slot. The constructor
and ensureChild write zero. A successful fork records a positive timestamp.
All other parent actions leave this pair alone. -/
inductive Forks : Nat → Nat → List (Nat × Nat) → Prop
  | start : Forks 0 0 []
  | record {time question events} (prior : Forks time question events)
      (fresh : time = 0) (now id : Nat) (positive : 0 < now) :
      Forks now id ((now,id)::events)

theorem unique {time question events} (run : Forks time question events) :
    (time = 0 ∧ question = 0 ∧ events = []) ∨ (0 < time ∧ events = [(time,question)]) := by
  induction run with
  | start => exact .inl ⟨rfl,rfl,rfl⟩
  | record _ fresh now id positive ih =>
    rcases ih with ⟨_,_,rfl⟩ | ⟨pos,_⟩
    · exact .inr ⟨positive,rfl⟩
    · omega

/-- Successful transitions for a fixed parent and migrator after the fork.
The index is the outcome under injective child IDs and an immutable question.
A pre-existing child has passed the same admission check at deployment. -/
inductive Book (valid : Nat → Prop) : Nat → Nat → (Nat → Nat) → (Nat → Prop) → Prop
  | start (burn credit : Nat) (net : credit ≤ burn) :
      Book valid burn credit (fun _ => 0) (fun _ => False)
  | add {burn credit minted existsAt} (prior : Book valid burn credit minted existsAt)
      (x : Nat) : Book valid (burn+x) (credit+x) minted existsAt
  | ensure {burn credit minted existsAt} (prior : Book valid burn credit minted existsAt)
      (child : Nat) (guard : existsAt child ∨ valid child) :
      Book valid burn credit minted (fun i => i = child ∨ existsAt i)
  | split {burn credit minted existsAt} (prior : Book valid burn credit minted existsAt)
      (child x : Nat) (created : existsAt child) (room : minted child+x ≤ credit) :
      Book valid burn credit (fun i => if i = child then minted i+x else minted i) existsAt

theorem limits {valid burn credit minted existsAt} (run : Book valid burn credit minted existsAt) :
    credit ≤ burn ∧ ∀ i, (existsAt i → valid i) ∧ minted i ≤ credit ∧ (0 < minted i → existsAt i) := by
  induction run with
  | start burn credit net => simp [net]
  | add _ x ih =>
    refine ⟨Nat.add_le_add_right ih.1 _,fun i => ?_⟩
    exact ⟨(ih.2 i).1,Nat.le_trans (ih.2 i).2.1 (Nat.le_add_right _ _),(ih.2 i).2.2⟩
  | ensure _ child guard ih =>
    refine ⟨ih.1,fun i => ⟨?_,(ih.2 i).2.1,fun h => .inr ((ih.2 i).2.2 h)⟩⟩
    rintro (rfl|old)
    · exact guard.elim (ih.2 i).1 id
    · exact (ih.2 i).1 old
  | split _ child x created room ih =>
    refine ⟨ih.1,fun i => ?_⟩
    by_cases same : i = child
    · subst i
      exact ⟨(ih.2 child).1,by simpa using room,fun _ => created⟩
    · simpa only [ite_eq_right same] using ih.2 i

theorem siblings {valid burn credit minted existsAt} (run : Book valid burn credit minted existsAt)
    (a b : Nat) (distinct : b ≠ a) (one : existsAt a) (two : existsAt b)
    (emptyA : minted a = 0) (emptyB : minted b = 0) (positive : 0 < credit) :
    ∃ next, Book valid burn credit next existsAt ∧ next a = credit ∧ next b = credit ∧
      credit < next a+credit := by
  have first := Book.split run a credit one (by simp [emptyA])
  have second := Book.split first b credit two (by simp [distinct,emptyB])
  exact ⟨_,second,by simp [Ne.symm distinct,emptyA],by simp [distinct,emptyB],
    by simp [Ne.symm distinct,emptyA,positive]⟩

end Migration8310
#print axioms Migration8310.unique
#print axioms Migration8310.limits
#print axioms Migration8310.siblings

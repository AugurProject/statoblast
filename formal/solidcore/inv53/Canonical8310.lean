namespace Inv53

/-- Logs in this relation have already undergone canonicalization. An
orphan may occur anywhere in the input, including between replacement
logs. Valid survivors keep their input order, including duplicates. -/
inductive Interleaved {α : Type} (orphan : α → Bool) : List α → List α → Prop
  | nil : Interleaved orphan [] []
  | keep {x xs ys} : orphan x = false → Interleaved orphan xs ys →
      Interleaved orphan (x::xs) (x::ys)
  | discard {x xs ys} : orphan x = true → Interleaved orphan xs ys →
      Interleaved orphan (x::xs) ys

/-- In replayZoltarEvents all validation, deduplication, discovery and
reduction follow the filter. Even a failing downstream result agrees. -/
theorem replacement {α β : Type} (canonicalize : α → α) (orphan : α → Bool)
    (downstream : List α → β) (mixed fresh : List α)
    (history : Interleaved orphan (mixed.map canonicalize) (fresh.map canonicalize)) :
    downstream ((mixed.map canonicalize).filter (fun x => !orphan x)) =
      downstream (fresh.map canonicalize) := by
  apply congrArg downstream
  generalize mixed.map canonicalize = xs at *
  generalize fresh.map canonicalize = ys at *
  induction history with
  | nil => rfl
  | keep valid _ ih => simp [valid,ih]
  | discard removed _ ih => simp [removed,ih]

/-- Local IDs are meaningful within the emitter's own table. -/
def put {α : Type} (table : Nat → Nat → Option α) (emitter id : Nat) (v : α) :=
  fun contract key => if contract = emitter ∧ key = id then some v else table contract key

theorem emitter_frame {α : Type} (table : Nat → Nat → Option α)
    (emitter other id : Nat) (v : α) (distinct : other ≠ emitter) :
    put table emitter id v emitter id = some v ∧
    put table emitter id v other = table other := by
  constructor
  · simp [put]
  · funext key
    simp [put,distinct]

end Inv53
#print axioms Inv53.replacement
#print axioms Inv53.emitter_frame

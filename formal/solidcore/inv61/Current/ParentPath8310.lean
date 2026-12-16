import IndexFees

namespace Inv61.IndexFees

/-- Node words read by the two traversals. The caller supplies the mapping
base calculation, so no injectivity of the mapping hash is assumed. -/
structure Storage where
  read : Nat → Nat
  base : Nat → Nat

def Storage.field (s : Storage) (id offset : Nat) :=
  s.read ((s.base id + offset) % 2^256)

def Storage.parent (s : Storage) (id : Nat) := s.field id 0
def Storage.left (s : Storage) (id : Nat) := s.field id 1
def Storage.right (s : Storage) (id : Nat) := s.field id 2
def Storage.commitment (s : Storage) (id : Nat) := s.field id 4
def Storage.pending (s : Storage) (id : Nat) := s.field id 5 % 2^128

/-- The nonzero-parent loop collects child IDs for preview and parent IDs
for touch. Consing records the order of the later reverse array scan. -/
def ascend (s : Storage) : Nat → Nat → List Nat → List Nat →
    Option (Nat × List Nat × List Nat)
  | 0, id, children, parents =>
      if s.parent id = 0 then some (id,children,parents) else none
  | fuel+1, id, children, parents =>
      if s.parent id = 0 then some (id,children,parents)
      else ascend s fuel (s.parent id) (id::children) (s.parent id::parents)

/-- A local representation along one position. No hypotheses about
off-path fees or parent pointers are needed for the read-only walk. -/
inductive Represents (s : Storage) : Nat → Tree → Nat → List Bool → Prop
  | leaf (id) : Represents s id (.leaf (s.pending id)) id []
  | branch {id child leaf side a b rest}
      (nonzero : id ≠ 0)
      (up : s.parent child = id)
      (edge : child = if side then s.left id else s.right id)
      (distinct : s.left id ≠ s.right id)
      (below : Represents s child (if side then a else b) leaf rest) :
      Represents s id (.branch (s.pending id) (s.commitment (s.left id))
        (s.commitment id) a b) leaf (side::rest)

def descend (s : Storage) : Nat → List Nat → Nat → Option Nat
  | id, [], incoming =>
      let total := incoming + s.pending id
      if 2^256 ≤ total then none else some total
  | id, child::rest, incoming =>
      let total := incoming + s.pending id
      let c := s.commitment id
      let left := total * s.commitment (s.left id) / c
      if 2^256 ≤ total ∨ c = 0 ∨ 2^256 ≤ left then none
      else if child = s.left id then descend s child rest left
      else if total < left then none else descend s child rest (total-left)

/-- Every returned pair is an actual edge visited in root-first order. -/
def edges (s : Storage) : Nat → List Nat → List Nat → List Bool → Prop
  | _, [], [], [] => True
  | id, child::cs, parent::ps, side::bs =>
      parent = id ∧ s.parent child = parent ∧ (child = s.left id ↔ side = true) ∧
      edges s child cs ps bs
  | _, _, _, _ => False

theorem walks {s : Storage} {id t leaf path} (rep : Represents s id t leaf path) :
    ∃ cs ps, edges s id cs ps path ∧
      (∀ extra xs ys, ascend s (extra + path.length) leaf xs ys =
        ascend s extra id (cs ++ xs) (ps ++ ys)) ∧
      ∀ incoming, descend s id cs incoming = checkedPreview t path incoming := by
  induction rep with
  | leaf id => exact ⟨[],[],trivial,by intros; rfl,by intro i; simp [descend,checkedPreview]⟩
  | @branch id child leaf side a b rest nonzero up edge distinct below ih =>
    obtain ⟨cs,ps,chain,climb,read⟩ := ih
    have choice : child = s.left id ↔ side = true := by
      cases side <;> simp_all [Ne.symm distinct]
    refine ⟨child::cs,id::ps,⟨rfl,up,choice,chain⟩,?_,?_⟩
    · intro extra xs ys
      rw [List.length_cons, ← Nat.add_assoc, Nat.add_right_comm extra rest.length 1, climb]
      simp [ascend,up,nonzero]
    · intro incoming
      cases side <;> simp [descend,checkedPreview,choice] <;> simp_all

def storagePreview (s : Storage) (leaf : Nat) : Option Nat := do
  let (root,children,_) ← ascend s 192 leaf [] []
  descend s root children 0

theorem storage_preview {s : Storage} {root t leaf path}
    (rep : Represents s root t leaf path) (top : s.parent root = 0)
    (depth : path.length ≤ 192) :
    storagePreview s leaf = checkedPreview t path 0 := by
  obtain ⟨cs,ps,_,climb,read⟩ := walks rep
  have reached := climb (192-path.length) [] []
  rw [Nat.sub_add_cancel depth,List.append_nil,List.append_nil] at reached
  have done : ∀ n, ascend s n root cs ps = some (root,cs,ps) := by
    intro n
    cases n <;> simp [ascend,top]
  simp [storagePreview,reached,done,read]

theorem storage_award {s : Storage} {root t leaf path after paid observed}
    (rep : Represents s root t leaf path) (top : s.parent root = 0)
    (depth : path.length ≤ 192) (read : storagePreview s leaf = some observed)
    (success : touch t path = some (after,paid)) (c : Inv22Current.Cohort) (lots : Nat) :
    Inv22Current.preview c observed lots = (Inv22Current.claim c lots paid).2 := by
  rw [storage_preview rep top depth] at read
  exact auction_preview_payment c lots t after path paid observed read success

end Inv61.IndexFees
#print axioms Inv61.IndexFees.walks
#print axioms Inv61.IndexFees.storage_preview
#print axioms Inv61.IndexFees.storage_award

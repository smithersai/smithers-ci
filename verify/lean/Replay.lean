import Std

namespace Replay

inductive Outcome where
  | miss
  | hit (different failed : Bool)

structure Flags where
  hit : Bool
  written : Bool
  blocked : Bool
  checked : Bool
  mismatch : Bool

def classify (parity writable : Bool) : Outcome → Flags
  | .miss => ⟨false, writable, !writable, false, false⟩
  | .hit different failed => ⟨true, false, false, parity, parity && (different || failed)⟩

structure Totals where
  hits : Nat
  misses : Nat
  writes : Nat
  blocked : Nat
  mismatches : Nat

def add (f : Flags) (t : Totals) : Totals :=
  ⟨t.hits + f.hit.toNat, t.misses + (!f.hit).toNat, t.writes + f.written.toNat,
   t.blocked + f.blocked.toNat, t.mismatches + f.mismatch.toNat⟩

def report (parity writable : Bool) (xs : List Outcome) :=
  xs.foldr (fun x => add (classify parity writable x)) ⟨0, 0, 0, 0, 0⟩

theorem accounting (parity writable : Bool) (xs : List Outcome) :
    let t := report parity writable xs
    t.hits + t.misses = xs.length ∧
    t.writes + t.blocked = t.misses ∧
    t.mismatches ≤ t.hits ∧
    (parity = false → t.mismatches = 0) := by
  induction xs with
  | nil => simp [report]
  | cons x xs ih =>
    simp only [report, List.foldr_cons] at *
    cases x with
    | miss => cases parity <;> cases writable <;> simp [add, classify, Bool.toNat] at * <;> omega
    | hit different failed =>
      cases parity <;> cases different <;> cases failed <;>
        simp [add, classify, Bool.toNat] at * <;> omega

-- The test consumes rows in parity, write policy, then outcome order.
def vectors : IO Unit := do
  for parity in [false, true] do
    for writable in [false, true] do
      for x in [Outcome.miss, .hit false false, .hit false true, .hit true false, .hit true true] do
        let f := classify parity writable x
        IO.println (String.join ([f.hit, f.written, f.blocked, f.checked, f.mismatch].map
          fun b => toString b.toNat))

end Replay

import Std

def writeAllowed (trusted elevated valid expired : Bool) :=
  trusted && elevated && valid && !expired

theorem community_read_only (trusted valid expired : Bool) :
    writeAllowed trusted false valid expired = false := by simp [writeAllowed]

theorem sandbox_can_write : writeAllowed true true true false = true := by decide

def exposure (pr target secret : Bool) := (pr || target) && secret

theorem privileged_trigger_flagged (pr target : Bool) (h : pr || target) :
    exposure pr target true = true := by simp [exposure, h]

-- Dependency ranks in PACKAGE.ts, checked against the declaration by the audit.
inductive Job where
  | leaf | audit | buildUi | ci
def rank : Job → Nat
  | .leaf => 0
  | .audit => 1
  | .buildUi => 2
  | .ci => 3

inductive Path : Job → Job → Prop where
  | edge {a b} : rank b < rank a → Path a b
  | more {a b c} : Path a b → rank c < rank b → Path a c

theorem descending {a b} (p : Path a b) : rank b < rank a := by
  induction p with
  | edge h => exact h
  | more _ h ih => exact Nat.lt_trans h ih

theorem acyclic (a : Job) : ¬ Path a a := fun p => Nat.lt_irrefl _ (descending p)

-- Abstract SHA as a function on canonical target and sorted file digest records.
abbrev Input := String × List (String × String)
def replay (hash : Input → String) (x : Input) (cached : Option String) :=
  cached == some (hash x)

theorem key_sound (hash : Input → String)
    (collisionFree : ∀ a b, hash a = hash b → a = b)
    (x y : Input) (hit : replay hash x (some (hash y)) = true) : y = x := by
  apply collisionFree
  simpa [replay] using hit

theorem warm_replay (hash : Input → String) (x : Input) :
    replay hash x (some (hash x)) = true := by simp [replay]

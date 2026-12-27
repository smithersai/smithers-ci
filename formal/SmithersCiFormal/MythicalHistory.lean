/-!
# Mythical History lifecycle invariants

Unbounded companion to `src/history/MythicalHistory.model.test.ts`. That test checks the
production class against these transition rules within small bounds. This file proves the
invariants for every finite intent sequence.

Real commits are natural numbers, already normalized. Epics, lanes, notes, ranks, and `seq` are
omitted. A refused intent leaves the history unchanged. The link to TypeScript is the test, not
extraction. Run `lake build SmithersCiFormal.MythicalHistory` from `formal/`.
-/

namespace SmithersCiFormal.MythicalHistory

inductive Phase where
  | planned | working | approved | landed
  deriving DecidableEq

structure Commit where
  phase : Phase
  folded : List Nat
  deriving DecidableEq

/-- Commits in plan order. -/
abbrev History := List Commit

inductive Intent where
  | plan
  | start (i : Nat)
  | note (i : Nat)
  | approve (i : Nat)
  | fold (i sha : Nat)

def update : History → Nat → (Commit → Commit) → History
  | [], _, _ => []
  | c :: cs, 0, f => f c :: cs
  | c :: cs, i + 1, f => c :: update cs i f

/-- `commit.start` and `commit.approve` refuse a landed commit. -/
def Commit.move (p : Phase) (c : Commit) : Commit :=
  if c.phase = .landed then c else { c with phase := p }

def Commit.land (sha : Nat) (c : Commit) : Commit := ⟨.landed, c.folded ++ [sha]⟩

/-- The `foldedShas` index, derived from the commits. -/
def seen (h : History) (sha : Nat) : Bool := h.any fun c => c.folded.contains sha

def step (h : History) : Intent → History
  | .plan => h ++ [⟨.planned, []⟩]
  | .start i => update h i (Commit.move .working)
  | .note _ => h
  | .approve i => update h i (Commit.move .approved)
  | .fold i sha => if seen h sha then h else update h i (Commit.land sha)

def run (intents : List Intent) : History := intents.foldl step []

/-- A commit is landed exactly when it holds a real commit. -/
def LandedIffFolded (h : History) : Prop :=
  ∀ (i : Nat) (c : Commit), h[i]? = some c → (c.phase = .landed ↔ c.folded ≠ [])

/-- No real commit is folded twice, across commits or inside one. -/
def FoldedOnce (h : History) : Prop :=
  (∀ (i j : Nat) (a b : Commit) (sha : Nat),
    h[i]? = some a → h[j]? = some b → sha ∈ a.folded → sha ∈ b.folded → i = j) ∧
  ∀ (i : Nat) (c : Commit), h[i]? = some c → c.folded.Nodup

theorem get_update (h : History) (i : Nat) (f : Commit → Commit) (j : Nat) :
    (update h i f)[j]? = if i = j then h[j]?.map f else h[j]? := by
  induction h generalizing i j with
  | nil => simp [update]
  | cons c cs ih => cases i <;> cases j <;> simp [update, ih]

theorem get_update_cases {h : History} {i j : Nat} {f : Commit → Commit} {c : Commit}
    (hc : (update h i f)[j]? = some c) :
    h[j]? = some c ∨ (i = j ∧ ∃ d, h[j]? = some d ∧ c = f d) := by
  rw [get_update] at hc
  split at hc
  · next e =>
    cases hd : h[j]? with
    | none => simp [hd] at hc
    | some d => simp [hd] at hc; exact .inr ⟨e, d, rfl, hc.symm⟩
  · exact .inl hc

theorem get_append_cases {h : History} {x c : Commit} {j : Nat}
    (hc : (h ++ [x])[j]? = some c) : h[j]? = some c ∨ c = x := by
  rw [List.getElem?_append] at hc
  split at hc
  · exact .inl hc
  · exact .inr (by simpa using List.mem_of_getElem? hc)

theorem not_seen {h : History} {sha : Nat} (hs : ¬ seen h sha = true) {i : Nat} {c : Commit}
    (hc : h[i]? = some c) : sha ∉ c.folded := by
  intro hm
  apply hs
  simp only [seen, List.any_eq_true]
  exact ⟨c, List.mem_of_getElem? hc, by simpa using hm⟩

theorem step_landedIffFolded {h : History} (hi : LandedIffFolded h) (a : Intent) :
    LandedIffFolded (step h a) := by
  have move : ∀ i p, p ≠ Phase.landed → LandedIffFolded (update h i (Commit.move p)) := by
    intro i p hp j c hc
    rcases get_update_cases hc with old | ⟨_, d, hd, rfl⟩
    · exact hi j c old
    · have := hi j d hd
      unfold Commit.move
      split
      · exact this
      · next hn => simpa [hp, hn] using this
  cases a with
  | plan =>
    intro j c hc
    rcases get_append_cases hc with old | rfl
    · exact hi j c old
    · simp
  | start i => exact move i _ (by decide)
  | note i => exact hi
  | approve i => exact move i _ (by decide)
  | fold i sha =>
    simp only [step]
    split
    · exact hi
    · intro j c hc
      rcases get_update_cases hc with old | ⟨_, d, _, rfl⟩
      · exact hi j c old
      · simp [Commit.land]

theorem step_foldedOnce {h : History} (hi : FoldedOnce h) (a : Intent) :
    FoldedOnce (step h a) := by
  have move : ∀ i p, FoldedOnce (update h i (Commit.move p)) := by
    intro i p
    have back : ∀ {j : Nat} {c : Commit}, (update h i (Commit.move p))[j]? = some c →
        ∃ d : Commit, h[j]? = some d ∧ c.folded = d.folded := by
      intro j c hc
      rcases get_update_cases hc with old | ⟨_, d, hd, rfl⟩
      · exact ⟨c, old, rfl⟩
      · exact ⟨d, hd, by unfold Commit.move; split <;> rfl⟩
    constructor
    · intro j k a b sha ha hb ma mb
      obtain ⟨a', ha', ea⟩ := back ha
      obtain ⟨b', hb', eb⟩ := back hb
      exact hi.1 j k a' b' sha ha' hb' (ea ▸ ma) (eb ▸ mb)
    · intro j c hc
      obtain ⟨d, hd, e⟩ := back hc
      rw [e]; exact hi.2 j d hd
  cases a with
  | plan =>
    constructor
    · intro j k a b sha ha hb ma mb
      rcases get_append_cases ha with oa | rfl
      · rcases get_append_cases hb with ob | rfl
        · exact hi.1 j k a b sha oa ob ma mb
        · simp at mb
      · simp at ma
    · intro j c hc
      rcases get_append_cases hc with old | rfl
      · exact hi.2 j c old
      · simp
  | start i => exact move i _
  | note i => exact hi
  | approve i => exact move i _
  | fold i sha =>
    simp only [step]
    split
    · exact hi
    · next hs =>
      have back : ∀ {j : Nat} {c : Commit} {s : Nat},
          (update h i (Commit.land sha))[j]? = some c → s ∈ c.folded →
          (∃ d : Commit, h[j]? = some d ∧ s ∈ d.folded) ∨ (j = i ∧ s = sha) := by
        intro j c s hc hm
        rcases get_update_cases hc with old | ⟨e, d, hd, rfl⟩
        · exact .inl ⟨c, old, hm⟩
        · simp only [Commit.land, List.mem_append, List.mem_singleton] at hm
          rcases hm with hm | hm
          · exact .inl ⟨d, hd, hm⟩
          · exact .inr ⟨e.symm, hm⟩
      constructor
      · intro j k a b s ha hb ma mb
        rcases back ha ma with ⟨a', ha', ma'⟩ | ⟨ej, es⟩ <;>
          rcases back hb mb with ⟨b', hb', mb'⟩ | ⟨ek, et⟩
        · exact hi.1 j k a' b' s ha' hb' ma' mb'
        · subst et; exact absurd ma' (not_seen hs ha')
        · subst es; exact absurd mb' (not_seen hs hb')
        · exact ej.trans ek.symm
      · intro j c hc
        rcases get_update_cases hc with old | ⟨_, d, hd, rfl⟩
        · exact hi.2 j c old
        · have fresh := not_seen hs hd
          simp only [Commit.land]
          rw [List.nodup_append]
          refine ⟨hi.2 j d hd, by simp, ?_⟩
          intro x hx y hy e
          simp at hy
          exact fresh (hy ▸ e ▸ hx)

/-- Every history built by intents satisfies both invariants. -/
theorem reachable_invariants (intents : List Intent) :
    LandedIffFolded (run intents) ∧ FoldedOnce (run intents) := by
  have go : ∀ (as : List Intent) (h : History), LandedIffFolded h → FoldedOnce h →
      LandedIffFolded (as.foldl step h) ∧ FoldedOnce (as.foldl step h) := by
    intro as
    induction as with
    | nil => intro h h1 h2; exact ⟨h1, h2⟩
    | cons a as ih =>
      intro h h1 h2
      exact ih (step h a) (step_landedIffFolded h1 a) (step_foldedOnce h2 a)
  exact go intents [] (by intro i c hc; simp at hc)
    ⟨by intro i j a b s ha; simp at ha, by intro i c hc; simp at hc⟩

/-- Invalid transition: moving a landed commit to `working` without the guard breaks the invariant. -/
theorem reopen_breaks_invariant : ¬ LandedIffFolded
    (update (run [.plan, .fold 0 7]) 0 fun c => { c with phase := .working }) := by
  intro bad
  have := bad 0 ⟨.working, [7]⟩ (by decide)
  simp at this

/-- The real `commit.start` leaves the same landed commit alone. -/
theorem start_keeps_landed :
    step (run [.plan, .fold 0 7]) (.start 0) = run [.plan, .fold 0 7] := by decide

/-- An edit at an unknown index cannot allocate a new commit. -/
theorem update_missing (h : History) (i : Nat) (f : Commit → Commit)
    (missing : h[i]? = none) : update h i f = h := by
  induction h generalizing i with
  | nil => simp [update]
  | cons c cs ih =>
    cases i with
    | zero => simp at missing
    | succ i =>
      have tail : cs[i]? = none := by simpa using missing
      simp [update, ih i tail]

/-- Neither a fold nor a phase change shifts the plan's indices. -/
theorem update_length (h : History) (i : Nat) (f : Commit → Commit) :
    (update h i f).length = h.length := by
  induction h generalizing i with
  | nil => simp [update]
  | cons c cs ih => cases i <;> simp [update, ih]

/-- A replay of a known real commit is a no-op even at a different destination. -/
theorem refold_ignored (h : History) (i j sha : Nat) (c : Commit)
    (atIndex : h[i]? = some c) (member : sha ∈ c.folded) :
    step h (.fold j sha) = h := by
  by_cases known : seen h sha = true
  · simp [step, known]
  · exact False.elim (not_seen known atIndex member)

/-- A fresh fold appends to the existing sequence and leaves every other position alone. -/
theorem fresh_fold_local (h : History) (i sha : Nat) (c : Commit)
    (atIndex : h[i]? = some c) (fresh : seen h sha = false) :
    (step h (.fold i sha))[i]? = some ⟨.landed, c.folded ++ [sha]⟩ ∧
    ∀ j : Nat, i ≠ j → (step h (.fold i sha))[j]? = h[j]? := by
  constructor
  · simp [step, fresh, get_update, atIndex, Commit.land]
  · intro j different
    simp [step, fresh, get_update, different]

/-- Planning alone grows the history, including when a fold is refused. -/
theorem step_size (h : History) (a : Intent) :
    (step h a).length = h.length + (match a with | .plan => 1 | _ => 0) := by
  cases a with
  | fold i sha => by_cases known : seen h sha = true <;> simp [step, known, update_length]
  | _ => simp [step, update_length]

end SmithersCiFormal.MythicalHistory

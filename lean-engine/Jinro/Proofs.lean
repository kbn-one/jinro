import Jinro.Engine

/-!
# Properties of the engine

These are about `Jinro.Engine` itself — the definitions compiled into the wasm the web demo
runs — not about a translation of other code. Proofs are erased at compile time; they cost
nothing at run time.
-/

namespace Jinro

/-- Every action `liveActions` keeps has an actor that exists and is alive. -/
theorem mem_liveActions {v : Village} {s : Array Action} {a : Action}
    (h : a ∈ liveActions v s) : a.actor < v.roles.size ∧ isAlive v a.actor = true := by
  simp only [liveActions, isLiveAction, Array.mem_filter, Bool.and_eq_true,
    decide_eq_true_eq] at h
  exact h.2

/-- `processDay` records exactly the live actions as the new day. -/
theorem processDay_days (v : Village) (s : Array Action) :
    ∃ logs, (processDay v s).1.days = v.days.push ⟨liveActions v s, logs⟩ :=
  ⟨_, rfl⟩

/-- Dead creatures can neither act nor vote: every action of the day `processDay` adds has a
    living actor. -/
theorem dead_cannot_act (v : Village) (s : Array Action) (d : Day)
    (hd : (processDay v s).1.days.back? = some d) :
    ∀ a ∈ d.actions, a.actor < v.roles.size ∧ isAlive v a.actor = true := by
  obtain ⟨logs, h⟩ := processDay_days v s
  rw [h, Array.back?_push] at hd
  cases hd
  intro a ha
  exact mem_liveActions ha

/-- In-game death announcements never reveal a bite, a lovers' suicide or a hamster curse. -/
theorem publicDeathAction_hides (c : ActionType) :
    publicDeathAction c ≠ .bite ∧ publicDeathAction c ≠ .loversSuicide ∧
      publicDeathAction c ≠ .hamsterCurse := by
  cases c <;> decide

/-- Every role is on the team the rules say. -/
theorem teamOf_spec :
    teamOf .wolf = .wolves ∧ teamOf .madman = .wolves ∧ teamOf .lover = .lovers ∧
      teamOf .bitch = .lovers ∧ teamOf .villager = .villagers ∧ teamOf .hamster = .villagers :=
  by decide


/-! ## One day at a time -/

/-- `processDay` never changes who is who. -/
theorem processDay_roles (v : Village) (s : Array Action) :
    (processDay v s).1.roles = v.roles := rfl

/-- `processDay` appends exactly one day. -/
theorem processDay_days_size (v : Village) (s : Array Action) :
    (processDay v s).1.days.size = v.days.size + 1 := by
  obtain ⟨logs, h⟩ := processDay_days v s
  rw [h, Array.size_push]

/-- Adding a day never brings anyone back: whoever is alive afterwards was alive before. -/
theorem isAlive_of_push (v : Village) (d : Day) (c : Cid)
    (h : isAlive { v with days := v.days.push d } c = true) : isAlive v c = true := by
  simp only [isAlive, publicDeath, Array.findSome?_push, Option.isNone_iff_eq_none] at *
  cases hv : v.days.findSome? _ with
  | none => rfl
  | some x => rw [hv] at h; simp at h

/-- Nobody is revived by `processDay`. -/
theorem processDay_no_revive (v : Village) (s : Array Action) (c : Cid)
    (h : isAlive (processDay v s).1 c = true) : isAlive v c = true :=
  isAlive_of_push v _ c h

/-! ## Winning -/

/-- The base rules never name the hamsters; only the final override does. -/
theorem baseWinner_ne_hamsters (v : Village) : baseWinner v ≠ some .hamsters := by
  intro h
  unfold baseWinner at h
  repeat' (first | split at h | simp at h)

/-- The base rules never name the lovers either. -/
theorem baseWinner_ne_lovers (v : Village) : baseWinner v ≠ some .lovers := by
  intro h
  unfold baseWinner at h
  repeat' (first | split at h | simp at h)

/-- The lovers win only while a couple is alive. -/
theorem loversAlive_of_winner (v : Village) (h : winner v = some .lovers) :
    loversAlive v = true := by
  unfold winner at h
  cases hb : baseWinner v with
  | none => rw [hb] at h; simp at h
  | some t =>
    rw [hb] at h
    by_cases hl : loversAlive v = true
    · exact hl
    · by_cases ha : hamsterAlive v = true
      · simp [hl, ha] at h
      · simp [hl, ha] at h
        exact absurd (h ▸ hb) (baseWinner_ne_lovers v)

/-- The hamsters win only while a hamster is alive and no couple is. -/
theorem hamsterAlive_of_winner (v : Village) (h : winner v = some .hamsters) :
    hamsterAlive v = true ∧ loversAlive v = false := by
  unfold winner at h
  cases hb : baseWinner v with
  | none => rw [hb] at h; simp at h
  | some t =>
    rw [hb] at h
    by_cases hl : loversAlive v = true
    · simp [hl] at h
    · by_cases ha : hamsterAlive v = true
      · exact ⟨ha, by simpa using hl⟩
      · simp [hl, ha] at h
        exact absurd (h ▸ hb) (baseWinner_ne_hamsters v)

/-! ## Roles and judgements -/

/-- The madman is a human: never a wolf to the seer, the medium, the bite or the head count. -/
theorem madman_not_wolf (v : Village) (c : Cid) (h : v.roles[c]? = some .madman) :
    isWolf v c = false := by
  simp only [isWolf, h]
  rfl

/-- The seer is told "a wolf" of wolves only; of everyone else, the madman included, "not a
    wolf". -/
theorem divineResult_spec (v : Village) (c : Cid) :
    divineResult v c = if v.roles[c]? = some .wolf then .wolf else .nonWolf := by
  unfold divineResult isWolf
  cases v.roles[c]? with
  | none => rfl
  | some r => cases r <;> rfl

/-! ## Validation -/

theorem ActionType.eq_of_beq {a b : ActionType} (h : (a == b) = true) : a = b := by
  cases a <;> cases b <;> first | rfl | exact absurd h (by decide)

/-- An action that passes is one of the actor's available actions, aimed at one of its targets. -/
theorem actionError_none {v : Village} {a : Action} (h : actionError v a = none) :
    ∃ av ∈ availableActions v a.actor v.days.size, av.actionType = a.actionType ∧
      ∃ t, a.target = some t ∧ t ∈ av.targets := by
  unfold actionError at h
  split at h
  · simp at h
  · rename_i av hav
    split at h
    · simp at h
    · rename_i t ht
      split at h
      · rename_i hc
        exact ⟨av, Array.mem_of_find?_eq_some hav, ActionType.eq_of_beq (by simpa using Array.find?_some hav),
          t, ht, by simpa using hc⟩
      · simp at h

/-- Nothing is processed unless every action is valid: when `processDayChecked` answers, it
    answers what `processDay` does, and no action was refused. -/
theorem processDayChecked_ok {v : Village} {s : Array Action} {r : Village × DayResult}
    (h : processDayChecked v s = .ok r) : firstInvalid v s = none ∧ r = processDay v s := by
  unfold processDayChecked at h
  split at h
  · simp at h
  · rename_i hn
    exact ⟨hn, by cases h; rfl⟩

/-! ## Who sees what -/

/-- In-game (before anyone wins), a creature sees a log only if it is public or addressed to it. -/
theorem canSee_in_game {l : Log} {c : Cid} (h : canSee l c false = true) :
    l.receivers = .all ∨ ∃ rs, l.receivers = .only rs ∧ c ∈ rs := by
  unfold canSee at h
  split at h
  · exact .inl ‹_›
  · simp at h
  · exact .inr ⟨_, ‹_›, by simpa using h⟩

/-- Every log reference in a creature's view points at a real log that creature may see. -/
theorem mem_visibleLogs {v : Village} {c : Cid} {go : Bool} {r : LogRef}
    (h : r ∈ visibleLogs v c go) :
    ∃ day l, v.days[r.day]? = some day ∧ day.logs[r.index]? = some l ∧ canSee l c go = true ∧
      (go = false → diedOn day c = true → isPrivate l = false) := by
  simp only [visibleLogs, Array.mem_flatMap, Array.mem_filterMap] at h
  obtain ⟨⟨day, d⟩, hd, ⟨l, i⟩, hl, hsome⟩ := h
  rw [Array.mem_zipIdx_iff_getElem?] at hd hl
  split at hsome
  · rename_i hc
    cases hsome
    simp only [Bool.and_eq_true, Bool.not_eq_true', Bool.and_eq_false_iff,
      Bool.not_eq_false'] at hc
    refine ⟨day, l, hd, hl, hc.1, fun hgo hdied => ?_⟩
    rcases hc.2 with h1 | h1
    · rcases h1 with h2 | h2
      · simp [hgo] at h2
      · simp [hdied] at h2
    · exact h1
  · cases hsome

/-- The dead learn nothing: in-game, nothing addressed to a creature on the day it died is in
    its view. -/
theorem dead_learn_nothing {v : Village} {c : Cid} {r : LogRef} (h : r ∈ visibleLogs v c false) :
    ∃ day l, v.days[r.day]? = some day ∧ day.logs[r.index]? = some l ∧
      (diedOn day c = true → isPrivate l = false) := by
  obtain ⟨day, l, hd, hl, _, hp⟩ := mem_visibleLogs h
  exact ⟨day, l, hd, hl, hp rfl⟩

/-- So, in-game, every log a creature is shown is public or addressed to it. -/
theorem visibleLogs_in_game {v : Village} {c : Cid} {r : LogRef} (h : r ∈ visibleLogs v c false) :
    ∃ day l, v.days[r.day]? = some day ∧ day.logs[r.index]? = some l ∧
      (l.receivers = .all ∨ ∃ rs, l.receivers = .only rs ∧ c ∈ rs) := by
  obtain ⟨day, l, hd, hl, hs, _⟩ := mem_visibleLogs h
  exact ⟨day, l, hd, hl, canSee_in_game hs⟩

end Jinro

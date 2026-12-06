/-!
# Smithers CI Formal Verification Specification

Machine-checked Lean 4 specification modeling:
1. `WorkflowInventory` untrusted pull-request trigger isolation (`src/ci/WorkflowInventory.ts`):
   - Untrusted triggers (`pull_request`, `pull_request_target`) must never grant
     privileged secrets (`SMITHERS_CACHE_WRITE_TOKEN`, `CLOUDFLARE_API_TOKEN`,
     `NPM_TOKEN`, `SMITHERS_CONTROL_SECRET`) or cache-write permissions.
   - Every `actions/checkout` step in every job must set `persist-credentials: false`.
   - Warm read-only cache access (`SMITHERS_CACHE_READ_TOKEN`) remains permitted on
     untrusted pull requests.
2. `ExecutionTrust` three-tier policy soundness (`src/trust/ExecutionTrust.ts`):
   - Untrusted triggers map to `untrusted:community`, which grants read-only cache
     hits while denying cache writes, trusted artifact writes, and gate satisfaction.
   - Any unverified or forged attestation downgrades fail-closed to `untrusted:community`.

Complete machine-checked proofs with no unproven placeholders and no custom postulates.
-/

namespace SmithersCiFormal

/-! ## 1. GitHub Actions Workflow Inventory Model -/

/-- GitHub Actions workflow trigger events modeled by `WorkflowInventory`. -/
inductive Trigger where
  | pullRequest
  | pullRequestTarget
  | push
  | workflowDispatch
  | schedule
  | release
  | other (name : String)
  deriving DecidableEq, Repr

/-- `pull_request` and `pull_request_target` execute untrusted PR contexts. -/
def Trigger.isUntrusted : Trigger → Bool
  | .pullRequest => true
  | .pullRequestTarget => true
  | .push => false
  | .workflowDispatch => false
  | .schedule => false
  | .release => false
  | .other _ => false

/-- Secret categories tracked by `WorkflowInventory.ts`. -/
inductive SecretKind where
  | cacheReadToken   -- `secrets.SMITHERS_CACHE_READ_TOKEN` (read-only cache hit)
  | cacheWriteToken  -- `secrets.SMITHERS_CACHE_WRITE_TOKEN`
  | deployToken      -- `secrets.CLOUDFLARE_API_TOKEN`
  | npmToken         -- `secrets.NPM_TOKEN`
  | controlSecret    -- `secrets.SMITHERS_CONTROL_SECRET`
  deriving DecidableEq, Repr

/-- Privileged secrets that must never be reachable from untrusted PR triggers. -/
def SecretKind.isPrivileged : SecretKind → Bool
  | .cacheReadToken => false
  | .cacheWriteToken => true
  | .deployToken => true
  | .npmToken => true
  | .controlSecret => true

/-- All four privileged secret kinds audited by `WorkflowInventory.ts`. -/
def allPrivilegedSecrets : List SecretKind :=
  [.cacheWriteToken, .deployToken, .npmToken, .controlSecret]

theorem secretKind_isPrivileged_iff_mem (sec : SecretKind) :
    sec.isPrivileged = true ↔ sec ∈ allPrivilegedSecrets := by
  cases sec <;> decide

theorem nonPrivileged_eq_cacheRead (sec : SecretKind) (h : sec.isPrivileged = false) :
    sec = .cacheReadToken := by
  cases sec <;> simp [SecretKind.isPrivileged] at h ⊢

/-- A single step inside a GitHub Actions job. -/
structure Step where
  isCheckout : Bool
  persistCredentials : Bool
  secrets : List SecretKind
  deriving DecidableEq, Repr

/-- A checkout step is safe iff it explicitly disables `persist-credentials`. -/
def Step.checkoutSafe (s : Step) : Bool :=
  !s.isCheckout || !s.persistCredentials

/-- A GitHub Actions job modeled for static security auditing. -/
structure Job where
  id : String
  steps : List Step
  cacheWriteGrant : Bool
  /-- Mirrors the fallback branch in `checkCheckoutPersistCredentials` when a job has no checkout step. -/
  explicitPersistCredentialsFalse : Bool := false
  deriving DecidableEq, Repr

/-- Exact mirror of `checkCheckoutPersistCredentials` in `src/ci/WorkflowInventory.ts`. -/
def Job.hasPersistCredentialsFalse (job : Job) : Bool :=
  if job.steps.any (·.isCheckout) then
    job.steps.all Step.checkoutSafe
  else
    job.explicitPersistCredentialsFalse

/-- True iff any step in `job` references secret `sec`. -/
def Job.usesSecret (job : Job) (sec : SecretKind) : Bool :=
  job.steps.any (fun s => s.secrets.contains sec)

/-- True iff `job` grants cache-write authority either directly or via `SMITHERS_CACHE_WRITE_TOKEN`. -/
def Job.grantsCacheWrite (job : Job) : Bool :=
  job.cacheWriteGrant || job.usesSecret .cacheWriteToken

/-- A parsed GitHub Actions workflow file. -/
structure Workflow where
  file : String
  triggers : List Trigger
  jobs : List Job
  deriving DecidableEq, Repr

/-- True iff any declared trigger in `w` handles untrusted pull requests. -/
def Workflow.handlesUntrustedPrs (w : Workflow) : Bool :=
  w.triggers.any Trigger.isUntrusted

/-- Security findings emitted by the static workflow auditor. -/
inductive SecurityFinding where
  | missingPersistCredentialsFalse (file jobId : String)
  | untrustedSecretExposure (file jobId : String) (secret : SecretKind)
  | untrustedCacheWriteGrant (file jobId : String)
  deriving DecidableEq, Repr

/-- Audit a single job under the enclosing workflow's trigger trust class. -/
def auditJob (file : String) (handlesUntrustedPrs : Bool) (job : Job) : List SecurityFinding :=
  let checkoutFindings :=
    if !job.hasPersistCredentialsFalse then
      [.missingPersistCredentialsFalse file job.id]
    else
      []
  let secretFindings :=
    if handlesUntrustedPrs then
      allPrivilegedSecrets.filterMap fun sec =>
        if job.usesSecret sec then
          some (.untrustedSecretExposure file job.id sec)
        else
          none
    else
      []
  let cacheWriteFindings :=
    if handlesUntrustedPrs && job.cacheWriteGrant then
      [.untrustedCacheWriteGrant file job.id]
    else
      []
  checkoutFindings ++ secretFindings ++ cacheWriteFindings

/-- Audit all jobs in a workflow file. -/
def auditWorkflow (w : Workflow) : List SecurityFinding :=
  w.jobs.flatMap (auditJob w.file w.handlesUntrustedPrs)

/-- Audit all workflows in `.github/workflows/`. -/
def auditRepo (repo : List Workflow) : List SecurityFinding :=
  repo.flatMap auditWorkflow

/-- Repository-wide untrusted-PR safety predicate (`totalSecurityFindings === 0`). -/
def untrustedSafe (repo : List Workflow) : Bool :=
  (auditRepo repo).isEmpty

/-! ## 2. Structural Decomposition Lemmas -/

theorem list_isEmpty_eq_true_iff {α : Type} (xs : List α) :
    xs.isEmpty = true ↔ xs = [] := by
  cases xs <;> simp

theorem list_append_eq_nil_iff {α : Type} (xs ys : List α) :
    xs ++ ys = [] ↔ xs = [] ∧ ys = [] := by
  cases xs <;> simp

theorem list_flatMap_eq_nil_iff {α β : Type} (xs : List α) (f : α → List β) :
    xs.flatMap f = [] ↔ ∀ x ∈ xs, f x = [] := by
  induction xs with
  | nil => simp
  | cons a tl ih =>
    simp [List.flatMap_cons, ih]

theorem untrustedSafe_iff_all_workflows (repo : List Workflow) :
    untrustedSafe repo = true ↔ ∀ w ∈ repo, auditWorkflow w = [] := by
  simp [untrustedSafe, auditRepo]

theorem auditWorkflow_nil_iff_all_jobs (w : Workflow) :
    auditWorkflow w = [] ↔ ∀ j ∈ w.jobs, auditJob w.file w.handlesUntrustedPrs j = [] := by
  simp [auditWorkflow]

theorem handlesUntrustedPrs_of_mem (w : Workflow) (t : Trigger)
    (ht : t ∈ w.triggers) (hu : t.isUntrusted = true) :
    w.handlesUntrustedPrs = true := by
  simp only [Workflow.handlesUntrustedPrs, List.any_eq_true]
  exact ⟨t, ht, hu⟩

theorem usesSecret_of_mem (job : Job) (s : Step) (sec : SecretKind)
    (hs : s ∈ job.steps) (hsec : sec ∈ s.secrets) :
    job.usesSecret sec = true := by
  simp only [Job.usesSecret, List.any_eq_true, List.contains_eq_mem, decide_eq_true_eq]
  exact ⟨s, hs, hsec⟩

private theorem filterMap_privileged_nil_iff (job : Job) (file : String) :
    (allPrivilegedSecrets.filterMap fun sec =>
      if job.usesSecret sec then some (SecurityFinding.untrustedSecretExposure file job.id sec) else none) = []
    ↔ ∀ sec ∈ allPrivilegedSecrets, job.usesSecret sec = false := by
  constructor
  · intro h sec hmem
    cases hval : job.usesSecret sec
    · rfl
    · have hfound : SecurityFinding.untrustedSecretExposure file job.id sec ∈
          (allPrivilegedSecrets.filterMap fun s =>
            if job.usesSecret s then some (SecurityFinding.untrustedSecretExposure file job.id s) else none) := by
        rw [List.mem_filterMap]
        exact ⟨sec, hmem, by simp [hval]⟩
      rw [h] at hfound
      cases hfound
  · intro hall
    simp [allPrivilegedSecrets,
      hall .cacheWriteToken (by decide),
      hall .deployToken (by decide),
      hall .npmToken (by decide),
      hall .controlSecret (by decide)]

theorem auditJob_nil_decompose (file : String) (handlesUntrustedPrs : Bool) (job : Job)
    (h : auditJob file handlesUntrustedPrs job = []) :
    job.hasPersistCredentialsFalse = true ∧
    (handlesUntrustedPrs = true →
      (∀ sec ∈ allPrivilegedSecrets, job.usesSecret sec = false) ∧
      job.cacheWriteGrant = false) := by
  unfold auditJob at h
  rw [list_append_eq_nil_iff, list_append_eq_nil_iff] at h
  rcases h with ⟨⟨hchk, hsec⟩, hcw⟩
  refine ⟨?_, ?_⟩
  · cases hp : job.hasPersistCredentialsFalse
    · simp [hp] at hchk
    · rfl
  · intro hu
    simp only [hu, ↓reduceIte, Bool.true_and] at hsec hcw
    refine ⟨(filterMap_privileged_nil_iff job file).mp hsec, ?_⟩
    cases hgrant : job.cacheWriteGrant
    · rfl
    · simp [hgrant] at hcw

/-! ## 3. Core Soundness Theorems -/

/--
**Theorem 1 (Privileged Secret Isolation on Untrusted Triggers):**
If `untrustedSafe repo = true`, then NO step in ANY job of ANY workflow triggered by
`pull_request` or `pull_request_target` may reference a privileged secret.
-/
theorem soundness_no_privileged_secret_on_untrusted_trigger
    (repo : List Workflow) (hsafe : untrustedSafe repo = true)
    (w : Workflow) (hw : w ∈ repo)
    (t : Trigger) (ht : t ∈ w.triggers) (hu : t.isUntrusted = true)
    (j : Job) (hj : j ∈ w.jobs)
    (s : Step) (hs : s ∈ j.steps)
    (sec : SecretKind) (hsec : sec ∈ s.secrets) :
    sec.isPrivileged = false := by
  have hwNil : auditWorkflow w = [] := (untrustedSafe_iff_all_workflows repo).mp hsafe w hw
  have hjNil : auditJob w.file w.handlesUntrustedPrs j = [] :=
    (auditWorkflow_nil_iff_all_jobs w).mp hwNil j hj
  have hHandles : w.handlesUntrustedPrs = true := handlesUntrustedPrs_of_mem w t ht hu
  have hDecomp := auditJob_nil_decompose w.file w.handlesUntrustedPrs j hjNil
  have hNoPriv := (hDecomp.2 hHandles).1
  cases hp : sec.isPrivileged
  · rfl
  · have hMemPriv : sec ∈ allPrivilegedSecrets := (secretKind_isPrivileged_iff_mem sec).mp hp
    have hUnused : j.usesSecret sec = false := hNoPriv sec hMemPriv
    have hUsed : j.usesSecret sec = true := usesSecret_of_mem j s sec hs hsec
    rw [hUsed] at hUnused
    cases hUnused

/-- Corollary: Every secret referenced on an untrusted PR workflow in a safe repo is strictly `cacheReadToken`. -/
theorem soundness_untrusted_secret_must_be_read_only
    (repo : List Workflow) (hsafe : untrustedSafe repo = true)
    (w : Workflow) (hw : w ∈ repo)
    (t : Trigger) (ht : t ∈ w.triggers) (hu : t.isUntrusted = true)
    (j : Job) (hj : j ∈ w.jobs)
    (s : Step) (hs : s ∈ j.steps)
    (sec : SecretKind) (hsec : sec ∈ s.secrets) :
    sec = .cacheReadToken := by
  apply nonPrivileged_eq_cacheRead
  exact soundness_no_privileged_secret_on_untrusted_trigger repo hsafe w hw t ht hu j hj s hs sec hsec

/--
**Theorem 2 (No Cache-Write Grant on Untrusted Triggers):**
If `untrustedSafe repo = true`, then NO job in ANY workflow triggered by an untrusted
PR event has either a direct `cacheWriteGrant` or access to `SMITHERS_CACHE_WRITE_TOKEN`.
-/
theorem soundness_no_cache_write_grant_on_untrusted_trigger
    (repo : List Workflow) (hsafe : untrustedSafe repo = true)
    (w : Workflow) (hw : w ∈ repo)
    (t : Trigger) (ht : t ∈ w.triggers) (hu : t.isUntrusted = true)
    (j : Job) (hj : j ∈ w.jobs) :
    j.cacheWriteGrant = false ∧ j.grantsCacheWrite = false := by
  have hwNil : auditWorkflow w = [] := (untrustedSafe_iff_all_workflows repo).mp hsafe w hw
  have hjNil : auditJob w.file w.handlesUntrustedPrs j = [] :=
    (auditWorkflow_nil_iff_all_jobs w).mp hwNil j hj
  have hHandles : w.handlesUntrustedPrs = true := handlesUntrustedPrs_of_mem w t ht hu
  have hDecomp := auditJob_nil_decompose w.file w.handlesUntrustedPrs j hjNil
  have hGrantFalse : j.cacheWriteGrant = false := (hDecomp.2 hHandles).2
  have hTokenFalse : j.usesSecret .cacheWriteToken = false :=
    (hDecomp.2 hHandles).1 .cacheWriteToken (by decide)
  exact ⟨hGrantFalse, by simp [Job.grantsCacheWrite, hGrantFalse, hTokenFalse]⟩

/--
**Theorem 3 (Universal `persist-credentials: false` on Checkout Steps):**
If `untrustedSafe repo = true`, then EVERY `actions/checkout` step across EVERY job
in EVERY workflow disables credential persistence (`persistCredentials = false`).
-/
theorem soundness_every_checkout_disables_persist_credentials
    (repo : List Workflow) (hsafe : untrustedSafe repo = true)
    (w : Workflow) (hw : w ∈ repo)
    (j : Job) (hj : j ∈ w.jobs)
    (s : Step) (hs : s ∈ j.steps) (hchk : s.isCheckout = true) :
    s.persistCredentials = false := by
  have hwNil : auditWorkflow w = [] := (untrustedSafe_iff_all_workflows repo).mp hsafe w hw
  have hjNil : auditJob w.file w.handlesUntrustedPrs j = [] :=
    (auditWorkflow_nil_iff_all_jobs w).mp hwNil j hj
  have hPersist : j.hasPersistCredentialsFalse = true :=
    (auditJob_nil_decompose w.file w.handlesUntrustedPrs j hjNil).1
  have hAnyCheckout : j.steps.any (·.isCheckout) = true := by
    rw [List.any_eq_true]
    exact ⟨s, hs, hchk⟩
  unfold Job.hasPersistCredentialsFalse at hPersist
  simp only [hAnyCheckout, ↓reduceIte, List.all_eq_true] at hPersist
  have hsSafe := hPersist s hs
  unfold Step.checkoutSafe at hsSafe
  simp [hchk] at hsSafe
  exact hsSafe

/-! ## 4. Completeness (Violation Detection) & Non-Vacuity Theorems -/

/-- Any privileged secret on an untrusted PR workflow causes `untrustedSafe` to return `false`. -/
theorem completeness_detects_privileged_secret
    (repo : List Workflow)
    (w : Workflow) (hw : w ∈ repo)
    (t : Trigger) (ht : t ∈ w.triggers) (hu : t.isUntrusted = true)
    (j : Job) (hj : j ∈ w.jobs)
    (s : Step) (hs : s ∈ j.steps)
    (sec : SecretKind) (hsec : sec ∈ s.secrets) (hpriv : sec.isPrivileged = true) :
    untrustedSafe repo = false := by
  cases h : untrustedSafe repo
  · rfl
  · have hfalse := soundness_no_privileged_secret_on_untrusted_trigger repo h w hw t ht hu j hj s hs sec hsec
    rw [hpriv] at hfalse
    cases hfalse

/-- Any direct cache-write grant on an untrusted PR workflow causes `untrustedSafe` to return `false`. -/
theorem completeness_detects_cache_write_grant
    (repo : List Workflow)
    (w : Workflow) (hw : w ∈ repo)
    (t : Trigger) (ht : t ∈ w.triggers) (hu : t.isUntrusted = true)
    (j : Job) (hj : j ∈ w.jobs) (hgrant : j.cacheWriteGrant = true) :
    untrustedSafe repo = false := by
  cases h : untrustedSafe repo
  · rfl
  · have hfalse := (soundness_no_cache_write_grant_on_untrusted_trigger repo h w hw t ht hu j hj).1
    rw [hgrant] at hfalse
    cases hfalse

/-- Any checkout step with `persistCredentials = true` causes `untrustedSafe` to return `false`. -/
theorem completeness_detects_checkout_persist_true
    (repo : List Workflow)
    (w : Workflow) (hw : w ∈ repo)
    (j : Job) (hj : j ∈ w.jobs)
    (s : Step) (hs : s ∈ j.steps) (hchk : s.isCheckout = true) (hpersist : s.persistCredentials = true) :
    untrustedSafe repo = false := by
  cases h : untrustedSafe repo
  · rfl
  · have hfalse := soundness_every_checkout_disables_persist_credentials repo h w hw j hj s hs hchk
    rw [hpersist] at hfalse
    cases hfalse

/-- Repository composition preserves untrusted-PR safety. -/
theorem untrustedSafe_append (r1 r2 : List Workflow) :
    untrustedSafe (r1 ++ r2) = (untrustedSafe r1 && untrustedSafe r2) := by
  simp only [untrustedSafe, auditRepo, List.flatMap_append]
  cases r1.flatMap auditWorkflow <;> cases r2.flatMap auditWorkflow <;> rfl

/-- Non-vacuity: an untrusted `pull_request` preview with `SMITHERS_CACHE_READ_TOKEN` and `persist-credentials: false` is accepted. -/
theorem untrusted_read_only_preview_permitted (file jobId : String) :
    auditWorkflow {
      file := file
      triggers := [.pullRequest]
      jobs := [{
        id := jobId
        cacheWriteGrant := false
        steps := [
          { isCheckout := true, persistCredentials := false, secrets := [] },
          { isCheckout := false, persistCredentials := false, secrets := [.cacheReadToken] }
        ]
      }]
    } = [] := by
  simp [auditWorkflow, auditJob, Workflow.handlesUntrustedPrs, Trigger.isUntrusted,
        Job.hasPersistCredentialsFalse, Step.checkoutSafe, allPrivilegedSecrets, Job.usesSecret]

/-! ## 5. Three-Tier Execution Trust Policy Soundness (`src/trust/ExecutionTrust.ts`) -/

/-- Three execution trust tiers enforced by Smithers CI. -/
inductive TrustTier where
  | trustedMaintainer
  | trustedSandbox
  | untrustedCommunity
  deriving DecidableEq, Repr

/-- Effective capability policy derived strictly from `TrustTier`. -/
structure ExecutionPolicy where
  allowCacheRead : Bool
  allowCacheWrite : Bool
  allowTrustedArtifactWrite : Bool
  canSatisfyGates : Bool
  deriving DecidableEq, Repr

/-- Exact mirror of `evaluateExecutionPolicy` in `src/trust/ExecutionTrust.ts`. -/
def evaluatePolicy : TrustTier → ExecutionPolicy
  | .trustedMaintainer => {
      allowCacheRead := true
      allowCacheWrite := true
      allowTrustedArtifactWrite := true
      canSatisfyGates := true
    }
  | .trustedSandbox => {
      allowCacheRead := true
      allowCacheWrite := true
      allowTrustedArtifactWrite := true
      canSatisfyGates := true
    }
  | .untrustedCommunity => {
      allowCacheRead := true
      allowCacheWrite := false
      allowTrustedArtifactWrite := false
      canSatisfyGates := false
    }

/-- Claim verification model: elevated tiers require a valid cryptographic attestation and allowlisted principal. -/
structure ExecutionClaim where
  claimedTier : TrustTier
  attestationValid : Bool
  principalAllowlisted : Bool
  deriving DecidableEq, Repr

/-- Fail-closed tier resolution matching `verifyExecutionTrust`. -/
def resolveEffectiveTier (c : ExecutionClaim) : TrustTier :=
  match c.claimedTier with
  | .untrustedCommunity => .untrustedCommunity
  | .trustedMaintainer =>
      if c.attestationValid && c.principalAllowlisted then .trustedMaintainer else .untrustedCommunity
  | .trustedSandbox =>
      if c.attestationValid && c.principalAllowlisted then .trustedSandbox else .untrustedCommunity

/-- Maps a GitHub trigger into its maximum unattested trust tier. -/
def triggerDefaultTier (t : Trigger) : TrustTier :=
  if t.isUntrusted then .untrustedCommunity else .trustedSandbox

theorem untrusted_policy_invariants :
    let p := evaluatePolicy .untrustedCommunity
    p.allowCacheRead = true ∧
    p.allowCacheWrite = false ∧
    p.allowTrustedArtifactWrite = false ∧
    p.canSatisfyGates = false := by
  decide

theorem invalid_attestation_always_downgrades (c : ExecutionClaim) (h : c.attestationValid = false) :
    resolveEffectiveTier c = .untrustedCommunity := by
  cases ct : c.claimedTier <;> simp [resolveEffectiveTier, ct, h]

theorem non_allowlisted_principal_always_downgrades (c : ExecutionClaim) (h : c.principalAllowlisted = false) :
    resolveEffectiveTier c = .untrustedCommunity := by
  cases ct : c.claimedTier <;> simp [resolveEffectiveTier, ct, h]

theorem invalid_attestation_blocks_cache_write_and_gates (c : ExecutionClaim) (h : c.attestationValid = false) :
    let p := evaluatePolicy (resolveEffectiveTier c)
    p.allowCacheWrite = false ∧ p.allowTrustedArtifactWrite = false ∧ p.canSatisfyGates = false := by
  rw [invalid_attestation_always_downgrades c h]
  decide

/--
**Theorem 4 (End-to-End Untrusted-PR Isolation):**
For any repository passing `untrustedSafe repo = true`, any workflow `w ∈ repo`
triggered by an untrusted PR event `t`, any job `j ∈ w.jobs`, and any step `s ∈ j.steps`:
1. Every checkout step disables `persist-credentials`.
2. Every secret referenced by `s` is restricted to read-only `SMITHERS_CACHE_READ_TOKEN`.
3. `j` holds no cache-write grant.
4. The runtime policy for `triggerDefaultTier t` permits warm cache reads while
   structurally denying cache writes, trusted artifact writes, and merge-gate clearance.
-/
theorem end_to_end_untrusted_pr_isolation
    (repo : List Workflow) (hsafe : untrustedSafe repo = true)
    (w : Workflow) (hw : w ∈ repo)
    (t : Trigger) (ht : t ∈ w.triggers) (hu : t.isUntrusted = true)
    (j : Job) (hj : j ∈ w.jobs)
    (s : Step) (hs : s ∈ j.steps) :
    (s.isCheckout = true → s.persistCredentials = false) ∧
    (∀ sec ∈ s.secrets, sec = .cacheReadToken) ∧
    j.grantsCacheWrite = false ∧
    (evaluatePolicy (triggerDefaultTier t)).allowCacheRead = true ∧
    (evaluatePolicy (triggerDefaultTier t)).allowCacheWrite = false ∧
    (evaluatePolicy (triggerDefaultTier t)).allowTrustedArtifactWrite = false ∧
    (evaluatePolicy (triggerDefaultTier t)).canSatisfyGates = false := by
  refine ⟨?_, ?_, ?_, ?_, ?_, ?_, ?_⟩
  · intro hchk
    exact soundness_every_checkout_disables_persist_credentials repo hsafe w hw j hj s hs hchk
  · intro sec hsec
    exact soundness_untrusted_secret_must_be_read_only repo hsafe w hw t ht hu j hj s hs sec hsec
  · exact (soundness_no_cache_write_grant_on_untrusted_trigger repo hsafe w hw t ht hu j hj).2
  · simp [triggerDefaultTier, hu, evaluatePolicy]
  · simp [triggerDefaultTier, hu, evaluatePolicy]
  · simp [triggerDefaultTier, hu, evaluatePolicy]
  · simp [triggerDefaultTier, hu, evaluatePolicy]

/-! ## 6. Concrete Repository Witnesses -/

/-- Exact abstract model of `smithersai/smithers-ci`'s two committed workflows. -/
def smithersCiRepoModel : List Workflow := [
  {
    file := "untrusted-pr-check.yml"
    triggers := [.pullRequest]
    jobs := [{
      id := "untrusted-preview"
      cacheWriteGrant := false
      steps := [
        { isCheckout := true, persistCredentials := false, secrets := [] },
        { isCheckout := false, persistCredentials := false, secrets := [.cacheReadToken] }
      ]
    }]
  },
  {
    file := "smithers-mirror-release.yml"
    triggers := [.push, .workflowDispatch]
    jobs := [
      {
        id := "trusted-audit-and-build"
        cacheWriteGrant := true
        steps := [
          { isCheckout := true, persistCredentials := false, secrets := [] },
          { isCheckout := false, persistCredentials := false,
            secrets := [.cacheReadToken, .cacheWriteToken, .controlSecret] }
        ]
      },
      {
        id := "publish-docs-and-factory"
        cacheWriteGrant := false
        steps := [
          { isCheckout := true, persistCredentials := false, secrets := [] },
          { isCheckout := false, persistCredentials := false, secrets := [.deployToken] }
        ]
      },
      {
        id := "publish-release"
        cacheWriteGrant := false
        steps := [
          { isCheckout := true, persistCredentials := false, secrets := [] },
          { isCheckout := false, persistCredentials := false, secrets := [.npmToken] }
        ]
      }
    ]
  }
]

theorem smithersCiRepoModel_is_safe : untrustedSafe smithersCiRepoModel = true := by
  decide

/-- Counterexample witness: exposing `cacheWriteToken` or persisting checkout credentials on a PR fails audit. -/
def leakyPrRepoModel : List Workflow := [
  {
    file := "leaky-pr.yml"
    triggers := [.pullRequestTarget]
    jobs := [{
      id := "leaky"
      cacheWriteGrant := true
      steps := [
        { isCheckout := true, persistCredentials := true, secrets := [] },
        { isCheckout := false, persistCredentials := false, secrets := [.cacheWriteToken, .deployToken] }
      ]
    }]
  }
]

theorem leakyPrRepoModel_is_rejected : untrustedSafe leakyPrRepoModel = false := by
  decide

end SmithersCiFormal

import type { Caption } from "../../../core/contracts";
import { VERBATIM_QUOTES } from "./commands";

/**
 * Newcomer-friendly narration captions for Lesson 5 (Tanzu foundation certificate rotation).
 * Every platform fact, lifetime, UI path, status value, and quote is strictly grounded in
 * docs/cert-rotation-facts.md.
 */
export const CERT_ROTATION_CAPTIONS = {
  // -------------------------------------------------------------------------
  // Scenario 1: What's expiring?
  // -------------------------------------------------------------------------
  s1InventoryOverview: (): Caption => ({
    title: "Installation Dashboard > Certificates",
    body:
      "The Certificates page lists Ops Manager and CredHub certificates with Type, Deployments, " +
      "Propagation, Rotation Status, Expiration Date (days left), Rotation Procedure, Location, " +
      "Configurable, and Auto Rotation. Review Pending Changes also displays when the next " +
      "non-configurable leaf certificate is to expire.",
    term: {
      word: "CA vs. Leaf",
      meaning:
        "A Certificate Authority (CA) signs leaf certificates. VMs trust the CA so they can verify each other's leaves.",
    },
  }),

  s1LifetimesAndHiddenCerts: (): Caption => ({
    title: "Documented certificate lifetimes (and what's not on the page)",
    body:
      "Documented lifetimes: Ops Manager root CA expires four years after creation; non-configurable " +
      "leaf certificates expire after two years; Ops Manager VM UI SSL certificate is valid for 365 days; " +
      "Ops Manager SAML certificate is valid for 730 days; Diego instance identity app certs last 24 h " +
      "(renewed automatically by the cell rep). BOSH agent mbus certs expire two years after VM creation " +
      "and are not included in the UI or API.",
    term: {
      word: "Certificate Duration Overrides",
      meaning:
        "Under BOSH Director > Director Config; can only lengthen certificates and must be set before a rotation.",
    },
  }),

  s1OmExpiringDefault3m: (): Caption => ({
    title: "om expiring-certificates uses a 3m default window",
    body:
      "Because the root CA has ~10 months left and leaves have ~8 months left, `om expiring-certificates` " +
      "prints `[✓] No certificates are expiring in 3m`. The 3-month period is the tool's default window " +
      "(no specific lead time is documented) — query the API with a wider window to plan ahead.",
  }),

  s1ApiAndMaestroCheck: (): Caption => ({
    title: "Checking wider expiry windows with the API and Maestro",
    body:
      "`GET /api/v0/deployed/certificates?expires_within=1y` accepts `d/w/m/y` windows, and " +
      "`GET /api/v1/deployed/certificates` adds `rotation_status`, `deployments`, `outdated_deployments`, " +
      "and `signs[]`. Use `om certificate-authorities` for root CAs and `maestro list --expires-within` " +
      "plus `maestro topology` for CredHub certificates.",
  }),

  s1ProcedureMapping: (): Caption => ({
    title: "Matching each certificate kind to its rotation procedure",
    body:
      "Ops Manager root CA + BOSH NATS CA + CredHub CAs use the Standard CA Procedure (3 Apply Changes, " +
      "excluding `/services/tls_ca`). Non-configurable leaves take one Apply Changes. Gorouter's " +
      "configurable cert is replaced in EAR > Networking (+ load balancer). `/services/tls_ca` uses " +
      "CredHub Maestro only. Ops Manager VM UI SSL uses Settings > SSL Certificate (no Apply Changes); " +
      "SAML uses Settings > SAML Settings then deploys the Director.",
  }),

  // -------------------------------------------------------------------------
  // Scenario 2: Standard CA Procedure
  // -------------------------------------------------------------------------
  s2StartCheck: (): Caption => ({
    title: "Expiring root CA detected — Standard CA Procedure",
    body:
      "`om expiring-certificates` exited with `found expiring certificates in the foundation`. " +
      `Ops Manager warns: "${VERBATIM_QUOTES.exactOrderWarning}" ` +
      "It takes three Apply Changes so every VM trusts both CAs before switching signers.",
  }),

  s2Step1Generate: (): Caption => ({
    title: "Step 1: Generate the new CA (excluding /services/tls_ca)",
    body:
      "`om generate-certificate-authority` cannot pass an exclusion body, so we call " +
      "`POST /api/v0/certificate_authorities/generate` via `om curl` with " +
      "`exclude_from_rotation` for `/services/tls_ca`. The new root CA starts `active: false`, " +
      "CredHub CAs get transitional versions, and the BOSH NATS CA rotates automatically with the root CA.",
    term: {
      word: "Transitional CA",
      meaning:
        "A newly generated CA trusted by VMs before it starts signing new leaf certificates.",
    },
  }),

  s2Step2Apply1Start: (): Caption => ({
    title: "Step 2: Apply Changes #1 — propagate trust for both CAs",
    body:
      "Tick Select All Products and enable the Upgrade all service instances errand (leave Recreate all " +
      "service instances unticked). On Jammy 1.9073 stemcells, VMs update in place (jobs restart, no VM " +
      "recreate) and the Director pushes new agent certificates over NATS during Apply Changes.",
  }),

  s2Step2Apply1Done: (): Caption => ({
    title: "Apply Changes #1 complete — every VM now trusts both CAs",
    body:
      "Propagation reached 3 of 3 and Rotation Status moved from `Needs propagation` to " +
      "`Ready to activate new CA`. Because every VM trusts both the old and new CAs, switching the " +
      "active signer next will not break mutual TLS.",
  }),

  s2Step3Activate: (): Caption => ({
    title: "Step 3: Activate the new CA",
    body:
      "`om activate-certificate-authority` (calling `POST /api/v0/certificate_authorities/CERTIFICATE-GUID/activate`) " +
      "makes the new CA active and deactivates all others. Leaves now show `Ready to regenerate leaf` " +
      "and `Ready to regenerate configurable leaf`.",
  }),

  s2Step4GorouterLeaf: (): Caption => ({
    title: "Step 4: Regenerate configurable leaf (Gorouter)",
    body:
      "In EAR tile > Networking > Certificates and private keys for the Gorouter > Certificate and private key " +
      "> Change > Generate RSA Certificate > Generate > Save. " +
      `"${VERBATIM_QUOTES.gorouterLbReminder}" ` +
      "If Ops Manager generates certs for a load balancer or router, enable BOSH Director > Security > " +
      "Include Tanzu Ops Manager Root CA in Trusted Certs.",
  }),

  s2Step5NonConfigLeaves: (): Caption => ({
    title: "Step 5: Regenerate non-configurable leaf certificates",
    body:
      "`om regenerate-certificates` (calling `POST /api/v0/certificate_authorities/active/regenerate`, " +
      "or the Rotate All Non-Configurable Leaf Certificates checkbox in Review Pending Changes) reissues " +
      "non-configurable leaves (2-year lifetime) signed by the active new CA.",
  }),

  s2Step6Apply2Start: (): Caption => ({
    title: "Step 6: Apply Changes #2 — deploy new leaves signed by the new CA",
    body:
      "Apply Changes #2 restarts jobs in place across all products so every VM receives leaves signed " +
      "by the new CA. Watch the trust badges switch leaf signers while dual-CA trust keeps every link " +
      "green/amber with zero broken handshakes.",
  }),

  s2Step6Apply2Done: (): Caption => ({
    title: "Apply Changes #2 complete — old CA is Ready to delete old CA",
    body:
      "Every VM's leaf is now signed by the new CA. The inactive old CA's Rotation Status is now " +
      "`Ready to delete old CA`.",
  }),

  s2Step7DeleteOldCa: (): Caption => ({
    title: "Step 7: Delete the old inactive CA",
    body:
      "`om delete-certificate-authority` (calling `DELETE /api/v0/certificate_authorities/OLD-CERTIFICATE-GUID`, " +
      "or `--all-inactive`) removes the inactive old CA from Ops Manager and CredHub. Only inactive CAs " +
      "can be deleted.",
  }),

  s2Step8Apply3Start: (): Caption => ({
    title: "Step 8: Apply Changes #3 — drop the old CA from every VM",
    body:
      "The third and final Apply Changes (Select All Products, Upgrade all service instances) removes " +
      "the deleted old CA from every VM's trust store in place. Afterward, `maestro garbage-collect` " +
      "cleans up old CredHub leaf versions.",
  }),

  s2Complete: (): Caption => ({
    title: "Standard CA Procedure complete!",
    body:
      "All VMs now trust only the new root CA (4-year lifetime) and hold leaves signed by it (2-year " +
      "lifetime), with zero VM recreates on Jammy 1.9073 and zero broken trust links. Run " +
      "`maestro garbage-collect` to clean up old CredHub leaf versions.",
  }),

  // -------------------------------------------------------------------------
  // Scenario 3: Leaf-only rotation
  // -------------------------------------------------------------------------
  s3Start: (): Caption => ({
    title: "Non-configurable leaves expiring — root CA still healthy",
    body:
      "Non-configurable leaf certificates expire after two years, while the Ops Manager root CA expires " +
      "after four years. When only non-configurable leaves are nearing expiry, you do NOT need the " +
      "3-Apply-Changes CA rotation — one Apply Changes is enough.",
  }),

  s3Regenerate: (): Caption => ({
    title: "Regenerating non-configurable leaves only",
    body:
      "`om regenerate-certificates` (`POST /api/v0/certificate_authorities/active/regenerate`, or " +
      "`maestro regenerate leaf --all`) reissues all non-configurable leaves under the existing active CA. " +
      "They move to `Needs propagation` until Apply Changes runs.",
  }),

  s3ApplyOne: (): Caption => ({
    title: "Single Apply Changes (in place, with Upgrade All Service Instances)",
    body:
      "Enable the Upgrade All Service Instances errand and run Review Pending Changes > Apply Changes " +
      "once. Because the signing CA did not change, every VM already trusts the signer and jobs restart " +
      "in place with no trust disruption.",
  }),

  s3Complete: (): Caption => ({
    title: "Leaf-only rotation complete",
    body:
      "`om expiring-certificates` now prints `[✓] No certificates are expiring in 3m`. " +
      "Remember: configurable leaf certificates (like Gorouter) are not touched by leaf-only regeneration.",
  }),

  // -------------------------------------------------------------------------
  // Scenario 4: Gorouter configurable certificate replacement
  // -------------------------------------------------------------------------
  s4Start: (): Caption => ({
    title: "Configurable certificate expiring: Gorouter",
    body:
      "Gorouter's TLS certificate is marked Configurable on the Certificates page. " +
      "`om regenerate-certificates` does NOT rotate configurable certificates — you replace them " +
      "directly in the tile configuration.",
  }),

  s4PasteChain: (): Caption => ({
    title: "EAR tile > Networking > Certificates and private keys for the Gorouter",
    body:
      "Go to EAR tile > Networking > Certificates and private keys for the Gorouter > Certificate and " +
      `private key > Change, paste the CA-signed chain in exact order ("${VERBATIM_QUOTES.gorouterChainOrder}") ` +
      "(or click Generate RSA Certificate > Generate), then click Save.",
  }),

  s4ApplyChanges: (): Caption => ({
    title: "Apply Changes rolls Gorouter VMs in place",
    body:
      "One Apply Changes deploys the updated certificate to `router/0..2` with in-place job restarts " +
      "(waiting for Gorouter drain so active connections finish cleanly).",
  }),

  s4LoadBalancerReminder: (): Caption => ({
    title: "Update your infrastructure load balancer",
    body:
      `"${VERBATIM_QUOTES.gorouterLbReminder}" ` +
      "If Ops Manager generates certificates for a load balancer or router, enable " +
      "BOSH Director > Security > Include Tanzu Ops Manager Root CA in Trusted Certs.",
  }),

  s4LoadBalancerSkippedWarning: (): Caption => ({
    title: "Warning: infrastructure load balancer not updated",
    body:
      "Gorouter VMs now serve the new certificate, but because the infrastructure load balancer was not " +
      "updated, clients hitting the load balancer still see the old certificate. " +
      `"${VERBATIM_QUOTES.gorouterLbReminder}"`,
  }),

  // -------------------------------------------------------------------------
  // Scenario 5: Out-of-order traps (SafetyViolations)
  // -------------------------------------------------------------------------
  s5Intro: (): Caption => ({
    title: "Safety checks protect against out-of-order rotation steps",
    body:
      "CredHub Maestro (which the Ops Manager API calls) enforces the Standard CA Procedure order and " +
      "refuses out-of-order actions with HTTP 422 `SafetyViolations`. `--skip-safety-check` is strongly " +
      "discouraged — fix the underlying propagation or step order instead.",
  }),

  s5Trap1ActivateEarly: (): Caption => ({
    title: "Trap 1: Activating before Apply Changes #1",
    body:
      "The new CA was generated (`Needs propagation`, 0 of 3), so VMs do not trust it yet. Activating " +
      "now is refused with HTTP 422 `SafetyViolations` (the documentation's canonical example). " +
      "Fix: run Apply Changes #1 (Select All Products) first so every tile trusts both CAs.",
  }),

  s5Trap2RegenMidRotation: (): Caption => ({
    title: "Trap 2: Generating a CA again mid-rotation",
    body:
      "Calling generate again while a transitional CA exists fails with HTTP 422 `SafetyViolations`: " +
      "`certificate authorities cannot have a transitional version`. Fix: finish the current rotation " +
      "instead of starting another one.",
  }),

  s5Trap3TileLeftOut: (): Caption => ({
    title: "Trap 3: Leaving a tile out of Apply Changes",
    body:
      "Only `p-bosh` was applied while `cf` was left out (`1 of 3`), causing HTTP 422 `SafetyViolations`: " +
      "`there is more than one signing version of a certificate authority` and " +
      "`active child certificate version is not the latest non-transitional version or more than one active version exists`. " +
      "Fix: check `maestro topology --name X` and run Apply Changes with Select All Products.",
  }),

  s5Trap4DeleteEarly: (): Caption => ({
    title: "Trap 4: Deleting the old CA too early",
    body:
      "Deleting the old CA before leaves are re-signed and applied fails with HTTP 422 `SafetyViolations` " +
      "(`active child certificate version is signed by a certificate authority that is not the latest version`). " +
      "Fix: activate the new CA, regenerate leaves, run Apply Changes #2, and only then delete the old CA.",
  }),

  s5Complete: (): Caption => ({
    title: "All SafetyViolations understood and resolved",
    body:
      "Every HTTP 422 `SafetyViolations` refusal prevents a broken trust graph. Also note: " +
      "`certificate authorities must have a non-transitional version` is fixed with `credhub curl` " +
      "setting transitional version to null; `active child certificate does not trust the certificate " +
      "authority that will regenerate it` requires contacting Support.",
  }),

  // -------------------------------------------------------------------------
  // Scenario 6: Forgot to exclude /services/tls_ca
  // -------------------------------------------------------------------------
  s6Start: (): Caption => ({
    title: "Special case: Services TLS CA (/services/tls_ca)",
    body:
      "On a foundation with service instances, `/services/tls_ca` " +
      `"${VERBATIM_QUOTES.servicesTlsCaExcluded}" — it must be excluded when generating the new CA, ` +
      "or service instances are disrupted. Note that `om generate-certificate-authority` cannot pass " +
      "the exclusion body.",
  }),

  s6Disrupted: (): Caption => ({
    title: "Service instances disrupted — /services/tls_ca was not excluded!",
    body:
      "Generating without excluding `/services/tls_ca` pulled the Services TLS CA into the Standard CA " +
      "Procedure. Service-instance trust links turned RED and service-backed apps are disrupted. " +
      "Always use `om curl -p /api/v0/certificate_authorities/generate -x POST -d " +
      "'{\"exclude_from_rotation\":{\"certificate_authorities\":[\"/services/tls_ca\"]}}'`.",
  }),

  s6ExcludedCleanly: (): Caption => ({
    title: "/services/tls_ca excluded — service instances stay healthy",
    body:
      "Passing `exclude_from_rotation` for `/services/tls_ca` via `om curl` kept service-instance " +
      "trust links green during the Standard CA Procedure.",
  }),

  s6MaestroProcedure: (): Caption => ({
    title: "How to rotate /services/tls_ca separately with CredHub Maestro",
    body:
      "Rotate `/services/tls_ca` with CredHub Maestro using the same three-Apply-Changes shape " +
      "(Select All Products, Upgrade all service instances ticked, Recreate all service instances " +
      "unticked), PLUS rebind/restage apps that read TLS from `VCAP_SERVICES`. MySQL also requires " +
      "the new CA in the Director's Trusted Certificates.",
  }),

  // -------------------------------------------------------------------------
  // Scenario 7: Waited too long (Expired NATS CA)
  // -------------------------------------------------------------------------
  s7ExpiredState: (): Caption => ({
    title: "Disaster: Ops Manager root CA & BOSH NATS CA have already expired",
    body:
      "The Certificates page shows negative days remaining (-5 d) and `Unknown state - contact support`. " +
      "Every agent ↔ Director (NATS) trust link is RED because agents and the Director can no longer " +
      "authenticate over NATS.",
  }),

  s7DeployFails600s: (): Caption => ({
    title: "All BOSH deploys fail — unresponsive agent after 600 seconds",
    body:
      `With an expired NATS CA, "${VERBATIM_QUOTES.natsExpiredDeploysFail}", VMs go ` +
      `"${VERBATIM_QUOTES.natsExpiredUnresponsive}", and "${VERBATIM_QUOTES.natsExpiredTimeout}". ` +
      "The Director cannot even push new agent certificates over NATS once the NATS CA has expired.",
  }),

  s7ProceduresRefused: (): Caption => ({
    title: "Standard rotation procedures no longer work",
    body:
      `"${VERBATIM_QUOTES.alreadyExpired}." ` +
      "`skip_safety_check=true` is only a last resort. Automated rotation assumes healthy NATS " +
      "communication and valid safety preconditions.",
  }),

  s7RecoveryPlan: (): Caption => ({
    title: "Recovery needs Broadcom Support and a maintenance window",
    body:
      "Recovery requires opening a Broadcom Support case and planning a maintenance window: " +
      "`bosh recreate --fix` forces VM stops and risks stateful data. " +
      `Core lesson: "${VERBATIM_QUOTES.rotateBeforeExpiry}."`,
  }),

  // -------------------------------------------------------------------------
  // Scenario 8: Unfinished rotation when an upgrade starts
  // -------------------------------------------------------------------------
  s8MidRotationStart: (): Caption => ({
    title: "Upgrade staged while a CA rotation is still unfinished",
    body:
      "A previous CA rotation generated a new transitional CA (`Needs propagation`, 1 of 3) and never " +
      "finished. Now an EAR/Ops Manager upgrade is staged in Review Pending Changes.",
  }),

  s8ApplyRefused: (): Caption => ({
    title: "Apply Changes refused due to safety violations",
    body:
      `"${VERBATIM_QUOTES.finishBeforeUpgrading}" ` +
      "Maestro/Ops Manager returns HTTP 422 `SafetyViolations` while a transitional CA or mixed " +
      "signing version remains across products.",
  }),

  s8FinishingRotation: (): Caption => ({
    title: "Completing the in-progress CA rotation first",
    body:
      "Pause the upgrade and finish the Standard CA Procedure cleanly across all products: " +
      "Apply Changes #1 (propagate transitional CA to all tiles) -> activate new CA -> regenerate leaves " +
      "-> Apply Changes #2 -> delete old CA -> Apply Changes #3.",
  }),

  s8ReadyToUpgrade: (): Caption => ({
    title: "Rotation complete — foundation is now ready to upgrade",
    body:
      "All VMs now trust only the new CA (`3 of 3`, zero transitional CAs) and all trust links are green. " +
      "Apply Changes will now accept the upgrade without safety violations.",
  }),
} as const;

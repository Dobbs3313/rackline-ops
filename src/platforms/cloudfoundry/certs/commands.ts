/**
 * Exact Ops Manager, om, curl, CredHub Maestro, CredHub, and BOSH commands,
 * verbatim outputs, Rotation Status values, and HTTP 422 SafetyViolations messages.
 *
 * Every command, UI path, Rotation Status, and verbatim output string here comes
 * strictly from docs/cert-rotation-facts.md. Never invent stdout formats not
 * present in that file — use `#` comment lines or captions for explanations instead.
 */

export const CERT_SHELL_PROMPTS = {
  workstation: "admin@workstation:~$",
  opsManager: "admin@ops-manager:~$",
} as const;

/** Exact Rotation Status column values from Installation Dashboard > Certificates. */
export const ROTATION_STATUS = {
  needsPropagation: "Needs propagation",
  readyToRegenerateCa: "Ready to regenerate CA",
  readyToActivateNewCa: "Ready to activate new CA",
  readyToRegenerateLeaf: "Ready to regenerate leaf",
  readyToRegenerateConfigurableLeaf: "Ready to regenerate configurable leaf",
  readyToDeleteOldCa: "Ready to delete old CA",
  rotateParentCa: "Rotate parent CA",
  unknownState: "Unknown state - contact support",
} as const;

export type RotationStatus = (typeof ROTATION_STATUS)[keyof typeof ROTATION_STATUS];

/** Exact commands and API requests from docs/cert-rotation-facts.md. */
export const CERT_COMMANDS = {
  omExpiringCerts: "om expiring-certificates",
  omCertificateAuthorities: "om certificate-authorities",
  curlDeployedCerts6m:
    'curl "https://OPS-MANAGER-FQDN/api/v0/deployed/certificates?expires_within=6m" -H "Authorization: Bearer UAA-ACCESS-TOKEN"',
  curlDeployedCerts1y:
    'curl "https://OPS-MANAGER-FQDN/api/v0/deployed/certificates?expires_within=1y" -H "Authorization: Bearer UAA-ACCESS-TOKEN"',
  curlDeployedCertsV1:
    'curl "https://OPS-MANAGER-FQDN/api/v1/deployed/certificates" -H "Authorization: Bearer UAA-ACCESS-TOKEN"',
  maestroList1y: "maestro list --expires-within 1y",
  maestroTopology: "maestro topology",
  maestroTopologyNamed: (name: string) => `maestro topology --name ${name}`,
  /** Standard CA Procedure Step 1 with /services/tls_ca excluded (om generate-certificate-authority cannot pass body). */
  omCurlGenerateExcludingServicesTlsCa:
    `om curl -p /api/v0/certificate_authorities/generate -x POST -d '{"exclude_from_rotation":{"certificate_authorities":["/services/tls_ca"]}}'`,
  omGenerateCaNoExclude: "om generate-certificate-authority",
  omActivateCa: (guid: string) => `om activate-certificate-authority --id ${guid}`,
  omRegenerateLeaves: "om regenerate-certificates",
  omDeleteCa: (guid: string) => `om delete-certificate-authority --id ${guid}`,
  omDeleteAllInactiveCa: "om delete-certificate-authority --all-inactive",
  maestroGarbageCollect: "maestro garbage-collect",
  maestroRegenerateCaAll: "maestro regenerate ca --all",
  maestroRegenerateCaExcludingServices: "maestro regenerate ca --all --exclude /services/tls_ca",
  maestroUpdateTransitionalSigningExcludingServices:
    "maestro update-transitional signing --all --exclude /services/tls_ca",
  maestroRegenerateLeafExcludingServices:
    "maestro regenerate leaf --all --exclude-signed-by /services/tls_ca",
  maestroUpdateTransitionalRemoveExcludingServices:
    "maestro update-transitional remove --all --exclude /services/tls_ca",
  credhubClearTransitional:
    `credhub curl -X PUT -p /api/v1/certificates/ID/update_transitional_version -d '{ "version": null }'`,
  boshRecreateFix: "bosh recreate --fix",
} as const;

/** Verbatim output lines copied directly from docs/cert-rotation-facts.md. */
export const VERBATIM_OUTPUTS = {
  omExpiringNone3m: "[✓] No certificates are expiring in 3m",
  omExpiringFound: "found expiring certificates in the foundation",
  omRegenerateSuccess: "Certificates regenerated.",
} as const;

/** Exact HTTP 422 SafetyViolations messages from docs/cert-rotation-facts.md. */
export const SAFETY_VIOLATIONS = {
  header: "HTTP 422 SafetyViolations",
  deleteTooEarlyChildSignedByOld:
    "active child certificate version is signed by a certificate authority that is not the latest version",
  deleteTooEarlyActiveNotLatestNonTransitional:
    "active certificate version is not the latest non transitional version",
  deleteTooEarlyTransitionalIsLatest: "transitional certificate authority is the latest version",
  generateAgainMidRotation: "certificate authorities cannot have a transitional version",
  tileLeftOutMultipleSigning: "there is more than one signing version of a certificate authority",
  tileLeftOutChildNotLatest:
    "active child certificate version is not the latest non-transitional version or more than one active version exists",
  mustHaveNonTransitional: "certificate authorities must have a non-transitional version",
  childDoesNotTrustCa:
    "active child certificate does not trust the certificate authority that will regenerate it",
} as const;

/** Exact verbatim quotes used in alerts and captions from docs/cert-rotation-facts.md. */
export const VERBATIM_QUOTES = {
  exactOrderWarning:
    "You must complete these steps in the exact order specified. Otherwise, you can damage your deployment.",
  servicesTlsCaExcluded: "cannot be rotated using this procedure",
  gorouterLbReminder:
    "Ensure that you add any certificates that you generate in this pane to your infrastructure load balancer.",
  gorouterChainOrder: "wildcard, Intermediate, CA",
  finishBeforeUpgrading:
    "Failure to complete the CA rotation results in the inability to Apply Changes due to safety violations.",
  alreadyExpired:
    "The rotation procedures … do not work if the certificates have already expired … contact Broadcom Support",
  natsExpiredDeploysFail: "all bosh deploy tasks suddenly start failing",
  natsExpiredUnresponsive: "unresponsive agent",
  natsExpiredTimeout: "requests will time out after 600 seconds",
  rotateBeforeExpiry: "Rotate CAs and leaf certificates before they expire to avoid downtime",
} as const;

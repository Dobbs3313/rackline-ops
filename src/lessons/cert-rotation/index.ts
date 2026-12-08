import type { LessonDefinition } from "../../core/contracts";
import { CERT_ROTATION_CLUSTER } from "./cluster";

export const CERT_ROTATION_LESSON: LessonDefinition = {
  id: "cloudfoundry-cert-rotation",
  title: "Tanzu Foundation Certificate Rotation",
  platformId: "cloudfoundry-certs",
  summary:
    "Rotate Ops Manager, BOSH, and CredHub certificates on an Ops Manager 11.0 / EAR 11.0 foundation " +
    "(Jammy 1.9073): Certificates page & om CLI inspection, Standard CA Procedure (3 Apply Changes in place), " +
    "leaf-only and Gorouter rotations, SafetyViolations, Services TLS CA exclusion, and expired-CA recovery.",
  available: true,
  catalog: {
    platform: "Cloud Foundry",
    activity: "certificates",
    level: "Advanced",
    minutes: 3,
    objectives: [
      "Identify which certificates exist, how long each lives, and which rotation procedure applies to each",
      "Find expiring certificates using the Certificates page (Rotation Status), the API, and om expiring-certificates",
      "Run the Standard CA Procedure in order across three Apply Changes: trust both CAs, switch signer and reissue leaves, then drop the old CA",
      "Rotate leaf-only certificates and configurable Gorouter certificates, including updating the load balancer",
      "Understand SafetyViolations, why /services/tls_ca is excluded (Maestro procedure), and why letting CAs expire breaks rotation",
      "Know that rotations update VMs in place on current stemcells and must be completed before starting an upgrade",
    ],
    skills: [
      "Root CA rotation",
      "Leaf certificates",
      "om CLI",
      "Maestro",
      "SafetyViolations",
      "Gorouter TLS",
    ],
  },
  scenarios: [
    {
      id: "whats-expiring",
      hotkey: "1",
      title: "What's expiring?",
      summary:
        "Inspect Installation Dashboard > Certificates, om expiring-certificates, and the API (~10 months on root CA, ~8 months on leaves) and match each certificate to its procedure.",
    },
    {
      id: "standard-ca-rotation",
      hotkey: "2",
      title: "Rotate the root CA (Standard CA Procedure)",
      summary:
        "Run the full 8-step Standard CA Procedure in exact order with /services/tls_ca excluded and three in-place Apply Changes (trust both -> switch signer & leaves -> drop old CA).",
    },
    {
      id: "leaf-only-rotation",
      hotkey: "3",
      title: "Leaf-only rotation",
      summary:
        "Regenerate expiring non-configurable leaf certificates (2-year lifetime) via om regenerate-certificates and propagate them with a single Apply Changes.",
    },
    {
      id: "gorouter-cert-replacement",
      hotkey: "4",
      title: "Replace the Gorouter certificate",
      summary:
        "Paste a CA-signed chain (wildcard, Intermediate, CA) in EAR tile > Networking, Apply Changes, and update the infrastructure load balancer.",
    },
    {
      id: "out-of-order-traps",
      hotkey: "5",
      title: "Out-of-order traps",
      summary:
        "Trigger and fix HTTP 422 SafetyViolations: activating before Apply Changes #1, regenerating mid-rotation, leaving a tile out, and deleting the old CA too early.",
    },
    {
      id: "forgot-services-tls-ca",
      hotkey: "6",
      title: "Forgot to exclude the Services TLS CA",
      summary:
        "See why /services/tls_ca must be excluded from the Standard CA Procedure (disrupts service instances) and how CredHub Maestro rotates it separately.",
    },
    {
      id: "expired-nats-ca",
      hotkey: "7",
      title: "Waited too long (Expired NATS CA)",
      summary:
        "When the NATS CA expires, deploys fail, VMs go unresponsive agent with 600-second timeouts, rotation procedures stop working, and recovery needs Support and bosh recreate --fix.",
    },
    {
      id: "unfinished-rotation-upgrade",
      hotkey: "8",
      title: "Rotation still in progress before upgrade",
      summary:
        "An unfinished CA rotation blocks Apply Changes with SafetyViolations when starting an upgrade; finish the rotation cleanly before upgrading.",
    },
  ],
  cluster: CERT_ROTATION_CLUSTER,
};

export {
  CERT_ROTATION_CLUSTER,
  CERT_ROTATION_GROUP_CONFIGS,
  CERT_ROTATION_LESSON_CONFIG,
  CERT_ROTATION_TIMING_DEFAULTS,
  DOCUMENTED_CERT_LIFETIME_DAYS,
  SECONDS_PER_DAY,
} from "./cluster";
export type { CertRotationTimingConfig } from "./cluster";

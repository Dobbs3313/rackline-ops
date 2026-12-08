import type { Id, LessonDefinition, Mode, PlatformModule, Simulation } from "../../../core/contracts";
import { CERT_ROTATION_VOCABULARY, CertRotationSimulation } from "./simulation";

export const cloudfoundryCertsPlatform: PlatformModule = {
  id: "cloudfoundry-certs",
  name: "Cloud Foundry",
  vocabulary: CERT_ROTATION_VOCABULARY,
  createSimulation(
    lesson: LessonDefinition,
    scenarioId: Id,
    mode: Mode,
    seed: number,
  ): Simulation {
    return new CertRotationSimulation(lesson, scenarioId, mode, seed);
  },
};

export { CERT_ROTATION_VOCABULARY, CertRotationSimulation } from "./simulation";
export type { CertRotationSimOptions } from "./simulation";
export {
  buildTrustLinks,
  CA_GUIDS,
  CERT_IDS,
  cloneCertificates,
  createInitialCertificates,
  daysFromNow,
  initNodeTrust,
  REPRESENTATIVE_INTERNAL_TLS_PAIRS,
  SCENARIO_EXPIRY_PRESETS,
  SERVICE_INSTANCE_TLS_PAIRS,
} from "./certificates";
export {
  CERT_COMMANDS,
  CERT_SHELL_PROMPTS,
  ROTATION_STATUS,
  SAFETY_VIOLATIONS,
  VERBATIM_OUTPUTS,
  VERBATIM_QUOTES,
} from "./commands";
export { CERT_ROTATION_CAPTIONS } from "./captions";
export { InPlaceApplyRunner } from "./inPlaceApply";

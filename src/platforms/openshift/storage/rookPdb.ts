import type { Id } from "../../../core/contracts";
import type { StorageEngine, StorageFailureDomain } from "../../../core/storage";
import {
  formatRookBlockingPdbLog,
  formatRookDrainDetectedLog,
  formatSetGroupNooutCommand,
  ROOK_RESTORING_PDB_LOG,
} from "./outputFormatters";

/**
 * Rook `clusterdisruption` controller model (docs/openshift-storage-facts.md §5):
 *
 * - Default state: single PDB `rook-ceph-osd` with `maxUnavailable: 1`.
 * - When OSDs are down and PGs are not active+clean:
 *   - Rook marks the affected failure domain as "draining".
 *   - Deletes the default `rook-ceph-osd` PDB and creates temporary blocking PDBs
 *     `rook-ceph-osd-<type>-<name>` with `maxUnavailable: 0` for every OTHER failure domain.
 *   - If a node in the draining domain is unschedulable (being drained), Rook sets
 *     `ceph osd set-group noout <failure-domain>` for `osdMaintenanceTimeout` (30 min).
 * - Blocking PDBs have no timeout — they stay until ALL PGs are `active+clean`,
 *   at which point Rook logs `all PGs are active+clean. Restoring default OSD pdb settings`,
 *   deletes the blocking PDBs, and restores the default `rook-ceph-osd` PDB.
 */

export interface RookPdbEntry {
  name: string;
  failureDomain?: string;
  maxUnavailable: number;
}

export interface RookPdbReconcileOutput {
  logs: string[];
  changed: boolean;
}

export class RookPdbController {
  private readonly failureDomainType: StorageFailureDomain;
  private readonly allFailureDomains: string[];
  private readonly maintenanceTimeoutSeconds: number;
  private drainingDomain?: string;
  private nooutSetForDomain?: string;
  private nooutExpiresAt?: number;
  private defaultPdbPresent = true;
  private blockingPdbs = new Map<string, RookPdbEntry>(); // key: domainName
  private deletedBlockingPdbsManually = new Set<string>();
  private drainLoggedForNodes = new Set<Id>();

  constructor(params: {
    failureDomainType: StorageFailureDomain;
    allFailureDomains: readonly string[];
    maintenanceTimeoutSeconds?: number;
  }) {
    this.failureDomainType = params.failureDomainType;
    this.allFailureDomains = [...params.allFailureDomains];
    this.maintenanceTimeoutSeconds = params.maintenanceTimeoutSeconds ?? 1800;
  }

  getDrainingDomain(): string | undefined {
    return this.drainingDomain;
  }

  getActivePdbs(): RookPdbEntry[] {
    const out: RookPdbEntry[] = [];
    if (this.defaultPdbPresent) {
      out.push({ name: "rook-ceph-osd", maxUnavailable: 1 });
    }
    for (const pdb of this.blockingPdbs.values()) {
      out.push({ ...pdb });
    }
    return out;
  }

  /** Returns the blocking PDB name if draining a node in `domain` is currently blocked, else undefined. */
  getBlockingPdbForDomain(domain: string): string | undefined {
    const pdb = this.blockingPdbs.get(domain);
    return pdb && pdb.maxUnavailable === 0 ? pdb.name : undefined;
  }

  /** Challenge trap: admin manually deletes a blocking PDB (`oc delete pdb ...`). */
  deleteBlockingPdbManually(domain: string): string | undefined {
    const pdb = this.blockingPdbs.get(domain);
    if (!pdb) return undefined;
    this.blockingPdbs.delete(domain);
    this.deletedBlockingPdbsManually.add(domain);
    return pdb.name;
  }

  /**
   * Reconciles Rook's OSD PDBs and bucket-level `noout` against the current storage engine
   * and set of unschedulable (cordoned/draining) nodes.
   */
  reconcile(params: {
    engine: StorageEngine;
    unschedulableNodeIds: ReadonlySet<Id>;
    simSeconds: number;
  }): RookPdbReconcileOutput {
    const { engine, unschedulableNodeIds, simSeconds } = params;
    const logs: string[] = [];
    let changed = false;

    const allClean = engine.areAllPgsClean();
    const downOsds = engine.getOsds().filter((o) => !o.up && o.status !== "destroyed");

    // Check maintenance noout expiry (30 min default).
    if (
      this.nooutSetForDomain &&
      this.nooutExpiresAt !== undefined &&
      simSeconds >= this.nooutExpiresAt
    ) {
      engine.unsetBucketFlag(this.nooutSetForDomain, "noout");
      this.nooutSetForDomain = undefined;
      this.nooutExpiresAt = undefined;
      changed = true;
    }

    // Determine if a node drain is active or an OSD failure makes PGs not clean.
    const drainingDomainsNow = new Set<string>();
    for (const osd of engine.getOsds()) {
      if (osd.status === "destroyed") continue;
      const domain = this.failureDomainType === "host" ? osd.nodeId : osd.rackId;
      if (unschedulableNodeIds.has(osd.nodeId) || !osd.up) {
        drainingDomainsNow.add(domain);
      }
    }

    const needBlocking = (!allClean || downOsds.length > 0 || drainingDomainsNow.size > 0) &&
      (downOsds.length > 0 || !allClean);

    if (needBlocking) {
      if (!this.drainingDomain) {
        // Pick the affected failure domain as the draining domain.
        const firstDown = downOsds[0];
        if (firstDown) {
          this.drainingDomain =
            this.failureDomainType === "host" ? firstDown.nodeId : firstDown.rackId;
        } else {
          this.drainingDomain = Array.from(drainingDomainsNow)[0];
        }
      }

      // Log drain detection if a down OSD is on an unschedulable node.
      for (const osd of downOsds) {
        if (unschedulableNodeIds.has(osd.nodeId) && !this.drainLoggedForNodes.has(osd.nodeId)) {
          this.drainLoggedForNodes.add(osd.nodeId);
          logs.push(formatRookDrainDetectedLog(osd.id, osd.nodeId));
        }
      }

      // Create blocking PDBs for every OTHER failure domain.
      if (this.drainingDomain && this.defaultPdbPresent) {
        this.defaultPdbPresent = false;
        changed = true;
        for (const domain of this.allFailureDomains) {
          if (domain === this.drainingDomain) continue;
          if (this.deletedBlockingPdbsManually.has(domain)) continue;
          const pdbName = `rook-ceph-osd-${this.failureDomainType}-${domain}`;
          this.blockingPdbs.set(domain, {
            name: pdbName,
            failureDomain: domain,
            maxUnavailable: 0,
          });
          logs.push(formatRookBlockingPdbLog(pdbName, this.failureDomainType, domain));
        }
      }

      // Set bucket-level noout ONLY for an actual node drain (unschedulable node),
      // NOT for a plain disk failure (facts §2 & §5).
      if (this.drainingDomain && !this.nooutSetForDomain) {
        const hasDrainingNodeInDomain = engine.getOsds().some((o) => {
          const dom = this.failureDomainType === "host" ? o.nodeId : o.rackId;
          return dom === this.drainingDomain && unschedulableNodeIds.has(o.nodeId);
        });
        if (hasDrainingNodeInDomain) {
          engine.setBucketFlag(this.drainingDomain, "noout");
          this.nooutSetForDomain = this.drainingDomain;
          this.nooutExpiresAt = simSeconds + this.maintenanceTimeoutSeconds;
          logs.push(`# Rook sets ${formatSetGroupNooutCommand(this.drainingDomain)} (osdMaintenanceTimeout 30m)`);
          changed = true;
        }
      }
    } else if (allClean && downOsds.length === 0 && !this.defaultPdbPresent) {
      // Restore default PDB settings once ALL PGs are active+clean (facts §5).
      this.blockingPdbs.clear();
      this.deletedBlockingPdbsManually.clear();
      this.defaultPdbPresent = true;
      if (this.nooutSetForDomain) {
        engine.unsetBucketFlag(this.nooutSetForDomain, "noout");
        this.nooutSetForDomain = undefined;
        this.nooutExpiresAt = undefined;
      }
      this.drainingDomain = undefined;
      this.drainLoggedForNodes.clear();
      logs.push(ROOK_RESTORING_PDB_LOG);
      changed = true;
    } else if (allClean && downOsds.length === 0 && this.nooutSetForDomain) {
      // Clear bucket noout once nodes are back and PGs clean.
      engine.unsetBucketFlag(this.nooutSetForDomain, "noout");
      this.nooutSetForDomain = undefined;
      this.nooutExpiresAt = undefined;
      this.drainingDomain = undefined;
      this.drainLoggedForNodes.clear();
      changed = true;
    }

    return { logs, changed };
  }
}

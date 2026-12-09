# Swarm task: build lesson 11 (Keys to the cluster — Kubernetes access, credentials and certificates)

## Where to work (read carefully)

- The repository for this work is the git worktree
  `/Users/admin/Development/openshift-upgrade-walkthrough.worktrees/access`, on branch `agy/access`.
  Everything this swarm produces must end up committed on `agy/access` in that folder.
- Do NOT touch `/Users/admin/Development/openshift-upgrade-walkthrough` (that is `main`) or any other worktree.
  Do not push, do not add remotes, do not publish or deploy anything.
- If you give authors their own working copies, start them from `agy/access` and merge their commits back into
  `agy/access` in the folder above before finishing.
- `node_modules` is installed in that folder. No new runtime dependencies; the game must stay one fully offline
  HTML file.

## Read first (all in that folder)

- `SPEC.md`, `AGENTS.md`.
- `docs/lessons/kubernetes-access.md`: the lesson design.
- `docs/kubernetes-access-facts.md`: the ONLY source of truth for:
  - RBAC, `kubectl auth whoami` / `can-i`, the Forbidden, Unauthorized and TLS error lines;
  - `kubeadm certs check-expiration` / `renew`, `kubeadm kubeconfig user`, the kubeadm kubeconfig identities;
  - ServiceAccount tokens, audit logging, and every quoted string.
- `docs/kubernetes-upgrade-facts.md`, `docs/kubernetes-capacity-facts.md`, `docs/lessons/kubernetes-upgrade.md` and
  `docs/lessons/kubernetes-capacity.md`: lessons 3 and 10. Reuse their cluster, Kubernetes module, terminal, command
  picker, Pod naming and `kubectl get` formatters; don't fork them.
- `docs/rack-network.md`: lesson 7's gear. Outside callers come in through the network rack's routers.
- `docs/catalog-design.md`: lesson 11 needs `catalog` data; its activity is the new `"security"`.
- `docs/view-polish-design.md` and `RoomStyle` in the contract: the room's look and the first-view layout are shared,
  so don't change them.
- `src/core/contracts.ts`. It already has:
  - `snapshot.access` (`AccessState`: credentials, bindings, per-node API servers with audit status,
    `controllersWorking`, `auditLines`);
  - `CertificateState.nodeId` / `loadedExpiresAtSimSeconds` / `externallyManaged` for the kubeadm certificates (put
    them in `snapshot.certificates`; lesson 5's certificate UI and trust links can be reused);
  - the `api-request` and `credential-changed` events;
  - `LessonActivity` `"security"`. Art currently falls back to the certificates scene, and the artwork source budget
    is now 64 KB.
- `src/platforms/README.md`, `src/platforms/kubernetes/` (incl. `capacity/`), `src/ui/catalog/`, `src/ui/art/`, and
  the `PROGRESS-*.md` files.

**Do not edit `src/core/contracts.ts`.** Write any change you need under "Contract change requests" in
PROGRESS-access.md.

Lessons 1–10 must keep behaving exactly as they do now: the same snapshots step by step, and the same events and
scores.

**Terminal output rule:**
- Every line shown as real `kubectl`, `kubeadm`, API server or audit log output must be copied from the facts files.
  Filled-in formats with lesson values are fine, e.g. the Forbidden line built exactly as facts §3 describes.
- If the facts file doesn't have a line you need, don't paraphrase one. Show no output, or a clearly marked `#`
  comment, and list it under open questions.
- **[derived]** facts are fine to simulate, but captions say "about". **UNCONFIRMED** items are never shown.
- No vendor names, logos, real hostnames, IPs or UIDs. Use `api.cluster.example:6443` and placeholders like `<uid>`.
  Generated tokens, keys and certificate data are obviously fake, with the right shape only: never a real-looking
  private key, and never a JWT that decodes to anything but placeholders.

## Suggested split (coordinator decides the final shape)

1. **sim** — owns lesson 11:
   - `src/lessons/kubernetes-access/`: lesson 10's cluster with worker-6 joined, the `ci` namespace, the credentials
     and bindings from facts §9, the dates, and `catalog` data. Plus the lesson entry in `src/lessons/index.ts`.
   - The access layer (e.g. `src/platforms/kubernetes/access/`, composing lesson 3/10's module):
     - authentication (TLS server certificate, client certificate, legacy and bound tokens);
     - RBAC authorization with the built-in roles and the defaults for authenticated users;
     - `kubectl auth whoami` / `can-i` (incl. `--list`, `--as`, `--as-group`);
     - kubeadm certificates per control-plane node: file vs loaded expiry, `check-expiration`, `renew`, static Pod
       restarts, expiry effects;
     - `kubeadm kubeconfig user`, ServiceAccount tokens, audit logging (policy, ClusterConfiguration persistence,
       per-node rollout, start-up failure), sampled `api-request` events.
   - All eight scenarios in walkthrough and challenge modes, scoring (incl. control-plane availability and exposure
     time) and the debrief.
   - vitest tests: Forbidden text, can-i answers, the check-expiration table, renew output, the expiry effects,
     token death, and an audit line.
2. **ui** — owns `src/ui/` (outside catalog/art internals):
   - the Access panel: credentials, bindings with risk flags, control-plane certificates per node with "restart
     needed", API server and audit status, and the latest audit lines;
   - terminal reuse and glossary terms.
   - Platform-neutral, driven by the snapshot fields above. Tests.
3. **scene** — owns `src/scene/`:
   - the keyring tray of credentials (expiry ring, type icon, leaked/dead/powerless states);
   - the reach overlay;
   - API request packets (allowed / 403 / 401 / TLS failed; outside callers via the routers; sampled and readable at
     60x);
   - certificate rings on the control-plane servers, with a restart-needed badge and red links on expiry;
   - a "controllers paused" icon;
   - the audit strip (dashed "audit log off" until enabled).
   - Lessons 1–10 visuals unchanged; works in every RoomStyle.
4. **artist** — give the new `"security"` activity its own artwork in `src/ui/art/`:
   - motif: a padlocked API gateway in front of racks, a key card and a certificate ribbon; no text, no logos;
   - distinct per platform like the other activities;
   - add it to the gallery and to `ACTIVITY_CHIPS` if needed, and update the art tests to cover 9 activities;
   - other activities' art byte-identical; stay under the 64 KB source budget.
5. **facts-verifier** (reports only) — checks every command, output line, error, table, date format, flag and order
   against the facts files. Flags:
   - paraphrased output;
   - Forbidden lines that don't follow facts §3 exactly;
   - `kubectl delete user` "working";
   - renew effects without static Pod restarts;
   - certificates revoked by anything other than expiry;
   - a legacy token surviving its Secret's deletion;
   - auditing that survives `kubeadm upgrade` without being in the ClusterConfiguration;
   - Secrets logged above Metadata in the lesson's correct policy;
   - and anything UNCONFIRMED.
6. **play-tester** (reports only) — builds and opens `dist/index.html` at 1920x1080 and 1600x900, opens lesson 11
   from the catalog, plays all walkthrough scenarios to completion and every challenge trap, replays the lessons 1–10
   happy paths, and reports console errors, unreadable text, broken controls, cluttered views or regressions.

## Done means

- `npm run typecheck`, `npm test`, `npm run build` and `npm run check:offline` all pass in the access folder, and
  `dist/index.html` is still one offline file.
- The facts-verifier and play-tester have no open findings.
- Everything is committed on `agy/access`. `PROGRESS-access.md` lists:
  - what was built, and how to see it;
  - verifier results;
  - screenshots (saved under `docs/screenshots/access/`);
  - open questions and any contract change requests.
- Then post `[done]` and stop.

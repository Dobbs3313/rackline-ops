# Third-party notices

## Code shipped in the game

The built game (`dist/index.html`) bundles **three.js**:

```
The MIT License

Copyright © 2010-2026 three.js authors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
```

Build and test tools (not shipped in the game): Vite, vite-plugin-singlefile and Vitest (MIT),
TypeScript (Apache-2.0).

## Quoted material

To keep the lessons accurate, the facts files in `docs/` and the game's simulated terminal output
quote short excerpts — command output formats, log lines, alert texts, condition messages and
sentences from documentation — from the sources below. Those excerpts remain under their owners'
licenses and are **not** covered by this project's MIT license. Each facts file names the exact
repositories, branches and commits it was checked against.

| Source | License |
|---|---|
| OpenShift documentation source (`openshift/openshift-docs`) | Apache-2.0 |
| OpenShift alert runbooks (`openshift/runbooks`) | Apache-2.0 |
| OpenShift components (`openshift/*` operators, installer, `oc`, `api`, `kubernetes`, `node_exporter`, `baremetal-runtimecfg`) | Apache-2.0 |
| Kubernetes source (`kubernetes/kubernetes`, kubectl) | Apache-2.0 |
| Kubernetes documentation (`kubernetes/website`) | CC BY 4.0 |
| KubeVirt (`kubevirt/kubevirt`, `hyperconverged-cluster-operator`, `monitoring`) | Apache-2.0 |
| Cloud Foundry and BOSH documentation and source (`cloudfoundry/*`, bosh.io) | Apache-2.0 |
| Ops Manager CLI (`pivotal-cf/om`) | Apache-2.0 |
| Broadcom TechDocs (Tanzu Operations Manager, Elastic Application Runtime) | © Broadcom; short excerpts quoted for accuracy |
| Linux kernel bonding driver output strings | GPL-2.0 (short output formats only) |
| keepalived manual page | GPL-2.0-or-later (short excerpts only) |

## Trademarks

This is an independent educational project. It is not affiliated with, sponsored by or endorsed by
Red Hat, IBM, Broadcom, VMware, the Cloud Foundry Foundation, the Linux Foundation, the CNCF or
Hewlett Packard Enterprise. OpenShift, Kubernetes, Cloud Foundry, Tanzu, vSphere, ProLiant and other
names are trademarks of their respective owners and are used only to describe the software the
lessons teach. The game uses no vendor logos; its servers and switches are generic.

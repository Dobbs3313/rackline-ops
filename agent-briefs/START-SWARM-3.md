Start two parallel Antigravity agents for my game project, then stop. Do not write any of the game code yourself.

For each brief below, run this in a terminal (one command per brief), using the agentapi tool that ships with Antigravity:

~/.gemini/antigravity/bin/agentapi new-conversation --model=pro --title="Game swarm 3: <name>" "$(cat <brief file>)"

1. name "Cloud Foundry sim", brief file /Users/admin/Development/openshift-upgrade-walkthrough/agent-briefs/cfsim.md
2. name "VM scene + UI",     brief file /Users/admin/Development/openshift-upgrade-walkthrough/agent-briefs/cfview.md

Then write the two conversation IDs (one per line, "name: id") to /Users/admin/Development/openshift-upgrade-walkthrough/agent-briefs/conversations-3.txt and tell me they're running.

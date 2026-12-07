Start three parallel Antigravity agents for my game project, then stop. Do not write any of the game code yourself.

For each brief below, run this in a terminal (one command per brief), using the agentapi tool that ships with Antigravity:

~/.gemini/antigravity/bin/agentapi new-conversation --model=pro --title="Game swarm: <name>" "$(cat <brief file>)"

1. name "simulation", brief file /Users/admin/Development/openshift-upgrade-walkthrough/agent-briefs/sim.md
2. name "3D scene",   brief file /Users/admin/Development/openshift-upgrade-walkthrough/agent-briefs/scene.md
3. name "overlay UI", brief file /Users/admin/Development/openshift-upgrade-walkthrough/agent-briefs/ui.md

Then write the three conversation IDs (one per line, "name: id") to /Users/admin/Development/openshift-upgrade-walkthrough/agent-briefs/conversations.txt and tell me they're running.

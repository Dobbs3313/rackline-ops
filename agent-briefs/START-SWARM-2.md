Start two parallel Antigravity agents for my game project, then stop. Do not write any of the game code yourself.

For each brief below, run this in a terminal (one command per brief), using the agentapi tool that ships with Antigravity:

~/.gemini/antigravity/bin/agentapi new-conversation --model=pro --title="Game swarm 2: <name>" "$(cat <brief file>)"

1. name "integrate", brief file /Users/admin/Development/openshift-upgrade-walkthrough/agent-briefs/integrate.md
2. name "sim fixes", brief file /Users/admin/Development/openshift-upgrade-walkthrough/agent-briefs/simfix.md

Then write the two conversation IDs (one per line, "name: id") to /Users/admin/Development/openshift-upgrade-walkthrough/agent-briefs/conversations-2.txt and tell me they're running.

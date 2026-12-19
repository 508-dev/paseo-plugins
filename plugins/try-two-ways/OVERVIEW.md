# Try two ways

Run two agents on the same task from one Git commit. Select a provider and model for each attempt. Paseo creates two separate workspaces and verifies each checkout before starting the agents. Return to the comparison panel to inspect Git change summaries or open each agent and its workspace.

Paseo 0.20.2 or later, a Git workspace with committed history, and available agent models are required. Commit or stash changes in the source workspace before starting. The plugin reads the Git status and commit on the Paseo host. Paseo sends the task prompt to the two selected providers through their normal agent sessions.

The panel retains the latest pair of links in its tab. Each workspace and its agent stay available in Paseo. You can review full diffs or combine work using your existing Git workflow.

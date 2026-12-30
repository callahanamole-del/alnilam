# Agent instructions

## Codebase exploration

- Use the `graphify` skill to understand the codebase, architecture, dependencies, and relationships between files.
- When `graphify-out/graph.json` exists, query the existing graph first with `graphify query "<question>"`; use `graphify path` and `graphify explain` for focused exploration.
- If no graph exists, use targeted source searches for simple lookups and build a graph with `/graphify <path>` for broader structural analysis. Verify graph findings against the relevant source files before making changes.

## Keep the graph current

- After every task that changes code, refresh the graph before reporting the task complete. Run `/graphify . --update` from the repository root after the final code changes, including any fixes made during validation.
- If `graphify-out/graph.json` does not exist, build it with `/graphify .` instead. For deleted or renamed files, ensure the old files and their relationships are removed; use `/graphify . --force` when a full rebuild is needed.
- Verify that the refresh succeeds and the graph reflects the changed files. If the refresh fails or cannot run, report the blocker and explicitly state that the graph is stale; do not claim it is up to date.

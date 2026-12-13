# Instructions for coding agents

Read [CLAUDE.md](CLAUDE.md) first. Its rules and its map of Flow's page apply to every agent, not only Claude.
[docs/PROGRESS.md](docs/PROGRESS.md) says what works, what is open and what comes next.

- **Build:** `npm run build` (TypeScript in `src/`, output in `dist/`). Edit `src/`, never `dist/`.
- **Credits:** video generation spends the user's Flow credits. Ask before every run that costs anything.
- **Sign-in:** the user signs in to Google by hand. Never type, read or store passwords and keys.
- **One Chrome window:** all copies of this server drive the same Flow window. Do not test against Flow while another
  agent is generating.
- **Running copies:** a server that is already running keeps its old code until its app restarts. Do not kill another
  app's copy.
- **Two agents, one folder:** run `git status` before you start. Leave files with someone else's unfinished changes alone.
- **Language:** files, code and commit messages are in English. The repository is public, so keep personal paths, names
  and keys out of it.

The skill that uses these tools is [skills/higgsflow-mcp/SKILL.md](skills/higgsflow-mcp/SKILL.md).

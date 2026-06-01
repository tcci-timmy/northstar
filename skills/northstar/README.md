# Northstar Skill

This directory is the source of truth for the Northstar Codex skill.

## Sync

Run:

```bash
npm run skill:sync
```

This overwrites the global skill at `~/.codex/skills/northstar` or `%USERPROFILE%\.codex\skills\northstar`.

## Doctor

Run:

```bash
npm run skill:doctor -- --json
```

## Render Consumer Config

Run from a consumer repo:

```bash
npm run skill:render-config -- --cwd /path/to/consumer --json
```

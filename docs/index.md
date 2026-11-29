# fantasy-lineup-alerts -- documentation

Cloudflare Worker that warns a Sleeper fantasy league's group chat about bad starters before each kickoff window; an iPhone Shortcut fetches the message and texts it.

This directory is a wiki maintained by an LLM: linked markdown pages, nothing outside the
repository. The rules are in [`CLAUDE.md`](CLAUDE.md).

## Start here

This wiki grows as work touches new areas, so it doesn't cover everything yet. The
[README](../README.md) covers setup and the Shortcut.

- Why did the phone get an empty message, and how do `/alerts`, peek and status work?
  [[alert-delivery]]

---

## concepts

_No pages yet._

## architecture

_No pages yet._

## subsystems

- [[alert-delivery]] -- cron build, the /alerts T-120 current window, on-demand build, peek, status, request logs

## decisions

_No pages yet._

## reference

_No pages yet._

## operations

_No pages yet._

## history

_No pages yet._

---

## Using this wiki

```
/docs-sync     right after a deploy or release -- reads only what changed since verified_at
/docs-lint     integrity check (orphans, broken links, broken sources, stale, unverified)
/docs-query    ask the docs. If it is not there, the answer says so
/docs-status   commits not yet reflected, stale pages, recent work
```

Every page carries `verified_at`, the commit it was checked against. Change code, run
`/docs-sync`.

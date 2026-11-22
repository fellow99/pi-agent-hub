[中文](./README_zh.md) | English

# @pi-agent-hub/pi-session

> pi session **format v3** toolkit: parse and validate `JSONL` session files, linearize a tree into the single
> chain the hub mirror requires, and reproduce pi's own directory/file naming so a mirror is readable by `pi`
> itself.

```bash
pnpm --filter @pi-agent-hub/pi-session build
```

```ts
import { readSessionFile, serializeSession, sessionFilePath, validateEntries } from "@pi-agent-hub/pi-session";
```

## API

| Export | Description |
|---|---|
| `isRecord(value)` | Narrow to a non-array object |
| `isSessionHeader(value)` | Validate `{ type: "session", id, timestamp, cwd }` |
| `isSessionEntry(value)` | Validate `{ type, id, parentId, timestamp }` |
| `parseJsonLines(text)` | Parse NDJSON, skipping blank lines and malformed trailing lines |
| `readSessionFile(path)` | `{ header, entries }`; throws on a missing/invalid header |
| `validateEntries(entries)` | Chain validation → `string[]` of errors (see below) |
| `linearize(entries)` | Rewrite `parentId` into a single chain (`null`, then previous id) |
| `timestampMs(entry)` | `Date.parse(entry.timestamp)` (NaN when invalid) |
| `encodeSessionDir(cwd)` | `--` + cwd with leading separator dropped and `/ \ :` → `-`, + `--` |
| `sessionFileName(timestamp, id)` | `<ISO timestamp with [:.]→-> _<id>.jsonl` |
| `sessionFilePath(agentDir, cwd, timestamp, id)` | `<agentDir>/sessions/<encoded-dir>/<file>` |
| `createSessionHeader(cwd, id, timestamp?)` | `{ type: "session", version: 3, id, timestamp, cwd }` |
| `serializeSession(header, entries)` | Header line + entry lines, trailing newline |
| `metaFromHeader(header)` | `SessionMeta` derived from the header |
| `sha256(data)` | Hex digest helper |

Types: `SessionHeader`, `ParsedSession`.

## Validation rules

`validateEntries` reports, without throwing:

1. duplicate `id`s;
2. the first entry must have `parentId: null`;
3. every later entry must chain to the previous entry's `id` (broken chain otherwise);
4. every `timestamp` must parse as a date.

`readSessionFile` is deliberately tolerant on input (malformed trailing lines are skipped, e.g. a session file
being appended to while read) but strict on the header.

## Format facts reproduced here

- Session directory: `--<cwd with / \ : → ->--`, e.g. `/home/dev/proj` → `--home-dev-proj--`,
  `D:\work\app` → `--D--work-app--`.
- Session file: `<header.timestamp with : and . replaced by ->_<header.id>.jsonl`.
- Header is the first line and carries `{ type: "session", version: 3, id, timestamp, cwd }`;
  a `parentSession` field may be present upstream and is preserved by `isSessionHeader` (it is optional here).
- Entry base shape `{ type, id, parentId, timestamp }`; the hub only ever writes **v3**.

## Usage in this repo

| Consumer | What it uses |
|---|---|
| `sync-plugin-*` | `readSessionFile`, `linearize`, `validateEntries` to build canonical chunks |
| `sync-daemon` | indirect (through plugins) |
| `hub-service` | `readSessionFile`, `serializeSession`, `validateEntries`, `sessionFilePath`/`encodeSessionDir` to write the mirror |
| `hub-service` tests | chain-validation fixtures |

## Notes

- This package is a **format utility**, not an agent client: it never spawns `pi`, never touches RPC, and has no
  knowledge of `~/.pi/agent` other than the path helpers you pass arguments to.
- Version upgrade paths (v1/v2 → v3) are **not** implemented here; the hub writes v3 only and currently does not
  read older versions.
- Published to npm (`publishConfig.access: public`, `files: ["dist"]`), depends only on `@pi-agent-hub/protocol`
  and Node built-ins (`node:crypto`, `node:fs/promises`, `node:path`).

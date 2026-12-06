# Task 002 spike verdict

Decision for Task 012: **no-go**.

The suite did not pass. node named-parameter-prefixes: bare names were accepted when allowBareNamedParameters was false
node bigint: Value is too large to be represented as a JavaScript number: 9007199254740993

## Runtimes

| Runtime | Electron | Node | SQLite |
| --- | --- | --- | --- |
| system Node | none | 22.23.5 | 3.54.1 |
| Electron `ELECTRON_RUN_AS_NODE=1` | 45.3.4 | 24.22.3 | 3.54.1 |

## Pass/fail matrix

| Check | System Node | Electron |
| --- | --- | --- |
| `runtime-identity` | pass: runtime=node electron=none node=22.23.5 | pass: runtime=electron electron=45.3.4 node=24.22.3 |
| `sqlite-version` | pass: 3.54.1 meets minimum 3.43 and target 3.53 | pass: 3.54.1 meets minimum 3.43 and target 3.53 |
| `constructor-options` | pass: explicit undefined options throw ERR_INVALID_ARG_TYPE; omitting options opens the database | pass: explicit undefined options throw ERR_INVALID_ARG_TYPE; omitting options opens the database |
| `harness-pragmas` | pass: journal_mode=wal synchronous=2 foreign_keys=1 busy_timeout=5000 secure_delete=1 journal_size_limit=67108864 temp_store=2 | pass: journal_mode=wal synchronous=2 foreign_keys=1 busy_timeout=5000 secure_delete=1 journal_size_limit=67108864 temp_store=2 |
| `sql-features` | pass: STRICT WITHOUT ROWID VIRTUAL RETURNING AUTOINCREMENT json_each DEFERRABLE | pass: STRICT WITHOUT ROWID VIRTUAL RETURNING AUTOINCREMENT json_each DEFERRABLE |
| `named-parameter-prefixes` | fail: bare names were accepted when allowBareNamedParameters was false | pass: prefixes=: @ $ bareDefault=accepted bareOff=rejected unknown=rejected queries=45 |
| `bigint` | fail: Value is too large to be represented as a JavaScript number: 9007199254740993 | pass: default read throws; readBigInts returns bigint |
| `begin-immediate` | pass: deferredBegin=rejected busyErrcode=5 | pass: deferredBegin=rejected busyErrcode=5 |
| `schema-suite-memory` | pass: 67/67 SQLite 3.54.1 storage=memory skipped=0 | pass: 67/67 SQLite 3.54.1 storage=memory skipped=0 |
| `schema-suite-wal` | pass: 67/67 SQLite 3.54.1 walFiles=4 skipped=0 | pass: 67/67 SQLite 3.54.1 walFiles=4 skipped=0 |
| `fts-contentless-trap` | pass: contentlessLike=0 externalLike=C-014 | pass: contentlessLike=0 externalLike=C-014 |
| `fts-unicode` | pass: cafe naive camel snake stored=emoji+eszett strasseHits=0 emojiHits=0 | pass: cafe naive camel snake stored=emoji+eszett strasseHits=0 emojiHits=0 |
| `fts-vacuum` | pass: VACUUM and VACUUM INTO kept external FTS and contentless LIKE stayed empty | pass: VACUUM and VACUUM INTO kept external FTS and contentless LIKE stayed empty |
| `iterator-checkpoint` | pass: openIterator=SQLITE_LOCKED 6; return() released PASSIVE RESTART TRUNCATE | pass: openIterator=SQLITE_LOCKED 6; return() released PASSIVE RESTART TRUNCATE |
| `data-version` | pass: same=2->2 other=3 | pass: same=2->2 other=3 |
| `vacuum-into-concurrent` | pass: bytes=59006976 vacuumIntoMs=268 quickCheckMs=51 integrityCheckMs=38 rows=12802 | pass: bytes=59006976 vacuumIntoMs=185 quickCheckMs=37 integrityCheckMs=33 rows=12802 |
| `vacuum-into-destination` | pass: existing destination preserved; partial file removed; fresh copy passed quick_check | pass: existing destination preserved; partial file removed; fresh copy passed quick_check |
| `worker-terminate` | pass: terminateMs=2 PASSIVE=1ms RESTART=0ms TRUNCATE=0ms handlesReleased=yes | pass: terminateMs=2 PASSIVE=4ms RESTART=0ms TRUNCATE=1ms handlesReleased=yes |
| `worker-inflight-call` | pass: inFlightTerminateMs=281 (sqlite3_interrupt is not exposed; terminate waits for the current call) | pass: inFlightTerminateMs=397 (sqlite3_interrupt is not exposed; terminate waits for the current call) |
| `driver-parity` | pass: equal=yes nodeMs=18 fallbackMs=22 sample={"count":1000,"name":"row-0","length":5,"mode":"wal"} | pass: equal=yes nodeMs=12 fallbackMs=14 sample={"count":1000,"name":"row-0","length":5,"mode":"wal"} |
| `native-addons` | pass: nativeAddons=0 better-sqlite3=unresolved | pass: nativeAddons=0 better-sqlite3=unresolved |

## VACUUM INTO

Synthetic database seed `20261119`, 12800 rows, 4096-byte payloads.
System Node copy took 268 ms and was 59006976 bytes. quick_check 51 ms, integrity_check 38 ms.
Electron copy took 185 ms and was 59006976 bytes. quick_check 37 ms, integrity_check 33 ms.

## Driver benchmark

The `SqliteDriver` surface (`beginImmediate`, `savepoint`, `prepare`, `pragma`, `registerFunction`, `close`) produced identical results on `node:sqlite` (18 ms) and the `better-sqlite3`-shaped fallback (22 ms).
Electron parity was identical (`node:sqlite` 12 ms, fallback 14 ms).
Native `.node` addons loaded by the default path: system Node 0, Electron 0. `better-sqlite3` was not resolved.

## Quirks for Task 012

- `allowBareNamedParameters` defaults to accepting bare keys for `:name` parameters (unmeasured on Node, default-accepts-bare-and-prefixed on Electron). `schema/queries.sql` binds that way. Setting the option false rejects bare keys and still accepts `:name`, `@name`, and `$name`. Unknown names throw.
- `node:sqlite` sets a function's arity from `function.length`. A rest wrapper has length 0, so the driver registers functions with `varargs: true`.
- Integers above `Number.MAX_SAFE_INTEGER` were unmeasured on read. Opt in with `readBigInts: true` per statement. Do not enable it for every query: every integer would come back as `bigint`.
- `new DatabaseSync(path, undefined)` throws `ERR_INVALID_ARG_TYPE`. Omit the options argument when there is nothing to set.
- `PRAGMA synchronous = FULL`, `PRAGMA foreign_keys = ON`, and `PRAGMA temp_store = MEMORY` return no rows from `prepare().all()`. `PRAGMA journal_mode = WAL` does. The driver reads the pragma name back after an empty assignment.
- `PRAGMA data_version` is unchanged for a write on the same connection. A second connection's commit changes it. That is the signal for a foreign writer.
- Contentless trigram `LIKE` returned 0 rows on Node and 0 on Electron. `kb_ident` has to stay external content (`content='nodes'`).
- An unexhausted statement iterator fails `wal_checkpoint` with errcode 6 (`SQLITE_LOCKED` is 6). Calling the iterator's `return()` releases `PASSIVE`, `RESTART`, and `TRUNCATE`.
- A second `beginImmediate()` while the writer holds the lock fails with errcode 5 (`SQLITE_BUSY` is 5). The driver rejects `BEGIN` and `BEGIN DEFERRED` so a deferred read cannot upgrade into that error on the first write.
- Chunked read-only work yields between SQLite calls, then `worker.terminate()` 200ms after the reader starts returned in 2 ms on Node and 2 ms on Electron. `wal_checkpoint(TRUNCATE)` then finished in 0 ms and 1 ms. The temp directory was removed with `fs.rmSync`. A tight synchronous loop is not a reliable cancellation point on Windows: `terminate()` can wait until the thread leaves the current native call.
- One in-flight recursive query delayed `worker.terminate()` by 281 ms on Node and 397 ms on Electron. `node:sqlite` does not expose `sqlite3_interrupt`, so cancellation has to happen between SQLite calls.
- `VACUUM INTO` fails with `output file already exists` and must not replace a previous backup. Write a unique partial file, rename it only after success, and delete the partial file if the copy throws.

## Recommendation

No-go until the failing checks above are understood. Do not start the kernel driver on an unproven SQLite build.

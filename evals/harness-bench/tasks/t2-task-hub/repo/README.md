# task-hub

A minimal zero-dependency Node.js (>=22) job queue & event stream service.

## Layout
- `src/protocol.js` — shared job schema, status enum, validation, and `HttpError`
- `src/store.js` — SQLite (`node:sqlite`) job persistence
- `src/metrics.js` — status counts and latency percentile aggregation
- `src/server.js` — HTTP API + SSE server (`PORT=0 DB_PATH=:memory: node src/server.js` prints `READY http://127.0.0.1:<port>`)
- `src/client.js` — HTTP/SSE client SDK
- `tests/unit.test.js` — baseline unit tests (`npm test`)

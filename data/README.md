# Provider dumps

Put the three files from the assignment's shared folder here, unchanged:

```
data/compero-xbyte.xbyte-raw-locations.json
data/compero-xbyte.xbyte-raw-restaurants.json
data/compero-xbyte.xbyte-raw-menus.json
```

They are **git-ignored on purpose**: every document embeds the provider's live
`api_key` in its `endpoint` / `request_log.requests_url`, so they must not be
published in a public repository. The seed script derives the collection name
from the file name (`<db>.<collection>.json` → `xbyte-raw-menus`).

The `*.json.example` files only show the expected names: each holds an
empty array, and the seed script ignores them (it reads `*.json`). Put the
real files next to them, with the `.json` names listed above.

The tests do not need these files: `test/fixtures/` holds small excerpts of the
real dumps with the key redacted.

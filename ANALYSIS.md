# Data analysis and target model

Every number below comes from profiling the three sample files, not from guesswork.
The real export is assumed to be several orders of magnitude larger, so each
decision is made for that scale.

## 1. What the provider sends

The provider is **xbyte**, a scraping vendor. It scrapes the **talabat** delivery
platform. Every raw document is an HTTP-call envelope:
`{ _id, domain: "talabat", endpoint, params?, payload: { request_log, results | error | Message }, statusCode, createdAt, updatedAt, __v }`.

| Collection | Docs | One document is… | Payload |
|---|---|---|---|
| `xbyte-raw-locations` | 8 | one full dump of talabat's area list | `results[]`: `{location_id, location_name, location_slug}` × 697 |
| `xbyte-raw-restaurants` | 70 | one listing page for one area: `params {areaSlug, areaId, page_no}` | `results[]`: `{area_name, restaurant_name, restaurant_url}` (~15 per page) |
| `xbyte-raw-menus` | 500 | one outlet's menu page: `params {restaurant_url}` | `results[0]`: outlet profile + `category[]` → `items[]` |

### Relationships

```
locations.location_id ──(= params.areaId, a string)──> restaurants (listing pages for that area)
restaurants.results[].restaurant_url  = /uae/restaurant/<outletCode>/<slug>?aid=<areaId>
menus.params.restaurant_url           = /uae/restaurant/<outletCode>/<slug>?aid=<areaId>
menus.results[0].outletCode           = <outletCode> (same value as in the URL: 345/345)
```

* The **outlet code in the URL path** is the only identifier that the listing and
  menu collections share. The listing has no other id at all.
* `?aid=` names the area context the URL was discovered in. The same outlet
  appears under several `aid`s (161 of 302 listed outlets). **The URL is not an
  identity, but URL minus query string is.**
* An outlet ↔ area link is **many-to-many**. The listings for al-zaab and
  al-rowdah share 161 outlets.
* All 500 menu URLs carry `aid=1280` (Dubai World Trade Center), and **none** of
  their outlets appears in the two listed areas. So the sample is three slices
  of a larger crawl, not one closed dataset, and the model must not assume
  referential completeness.
* Each menu payload has **two** ids: `results[0].id` and `results[0].outletCode`.
  They never match (0/345). `outletCode` is the branch, because it is the URL id.
  `id` is kept as `vendorId`. Two McDonald's branches have different values for
  both, so `id` is not a brand id.

## 2. Anomalies found (and what the pipeline does about each)

| # | Anomaly | Evidence | Handling |
|---|---|---|---|
| A1 | **Whole collection duplicated**: 8 identical location snapshots | 5,576 rows → 697 unique ids, no variants | dedupe by natural key; latest observation wins (`observedAt`, then `sourceId`) |
| A2 | **Listing pages re-fetched and they disagree** | pages fetched up to 4×; **18 of 18** re-fetched pages return different outlets | listings are a *sample* of a ranking. Edges are unioned (`firstSeenAt`/`lastSeenAt`) and never removed because an outlet is missing from a page |
| A3 | **Soft errors behind HTTP 200** | 155/500 menus (31%) are `{"Message":"This is not restaurant page (Talabat)."}`; 2 listing pages return `error: ""` and no results | classified as **skipped**, written to quarantine with a reason, counted per reason |
| A4 | **Virtual categories** `Picks for you 🔥` (256) and `Offers` (43) | every item they list also sits under a real category (2,329 duplicate item occurrences); their `category_id` is borrowed from an item id and collides with real categories 60 times | not categories. They become item **tags** (`featured`, `offer`), and the dedupe stage merges the duplicate occurrences |
| A5 | **Category ids are not ids** | **every** real category's `category_id` equals the id of one of its own items (3,896/3,896), usually the last item | categories are keyed by a Unicode-aware slug of their name. The provider id is kept as a reference local to one snapshot |
| A6 | **Identity only inside URLs** (listing) and given twice (menus) | see §1 | `outletCode` comes from the URL in both sources. A menu whose body `outletCode` disagrees with its URL is rejected, not guessed |
| A7 | **Type drift** | `location_id` is int while `params.areaId` is string; `rate` is float or int (314/31); `price` is int or float (27,078/3,470); `deliveryFee` is a string (`"9"`, `"9.99"`); `latitude`/`longitude` are strings of varying precision | coercing normalisers (`toInt`, `toNumber`). Money becomes **integer minor units** with the ISO-4217 exponent (AED 2, KWD 3), parsed as a decimal string with no float arithmetic |
| A8 | **Encoded values** | `DeliveryTime: "25-40 mins"` / `"30 mins"` | `{min, max}` minutes |
| A9 | **Placeholders that look like data** | `Contact: "00000-00000"` in 345/345; item `rating: 0` for 93% of items; `totalReviews: 0` everywhere | phone becomes `null`; rating 0 becomes `null` (unrated); `reviewCount` is kept and documented as unreliable |
| A10 | **Misleading field names** | `"Restaurant Address": "Oud Metha"` is an area name | mapped to `areaName` |
| A11 | **Whitespace / encoding noise** | 2,207 item names with trailing spaces or `\r\n` (`"Karahi "`, `"Asparagus with Prawns\r\n"`); 2,071 empty descriptions | normalise stage: NFC, collapse whitespace, trim, `""` becomes `null` |
| A12 | **Non-unique slugs** | 11 area slugs are shared by 23 different area ids (`al-soor`, `industrial-area` ×3: different emirates) | slug is indexed but **not** unique; `areaId` is the key |
| A13 | **Snapshots of different ages** | menus were scraped 2026-07-22, listings and areas 2026-09-14 | every record carries its own `observedAt` from the document, which drives last-writer-wins |
| A14 | **Unreliable metadata** | `Total Page: 227` for both areas regardless of size; `request_time` has no timezone | ignored; `createdAt` (UTC) is the observation time |
| A15 | **Secret in the payload** | the provider's live `api_key` is embedded in `endpoint` / `requests_url` of every document (1,086 occurrences) | never mapped to the domain. The dumps are **not committed** (git-ignored); fixtures are redacted |
| A16 | Free items | 1,985 items priced 0 | valid (choose-your-option items). Kept, not quarantined |

Nested arrays that deserve first-class status: `results[]` of locations
becomes **areas**, `results[]` of listings becomes **restaurants + edges**,
`category[].items[]` becomes **menu items**.

## 3. Target model (`provider_domain`)

Natural keys use the **platform's** identifiers (`platform` = `"talabat"`,
taken from `domain`), never the scraper's. If a second vendor scrapes
talabat, it converges on the same documents. Which provider wrote a value is
recorded as provenance (`sources.*`).

```mermaid
erDiagram
  areas ||--o{ restaurant_areas : "served in"
  restaurants ||--o{ restaurant_areas : "serves"
  restaurants ||--o{ menu_items : "sells"
  areas { string platform PK; int areaId PK; string name; string slug }
  restaurants { string platform PK; int outletCode PK; int vendorId; string name; GeoJSON location; object delivery; array categories; object listing; object sources }
  restaurant_areas { string platform PK; int outletCode PK; int areaId PK; date firstSeenAt; date lastSeenAt }
  menu_items { string platform PK; int outletCode PK; int itemId PK; string categoryKey; Money price; array tags; bool active; object snapshot }
```

| Collection | Owns | Key (unique index) | Other indexes, and why |
|---|---|---|---|
| `areas` | name, slug of a delivery area | `{platform, areaId}` | `{platform, slug}` (non-unique, see A12) for lookups by slug |
| `restaurants` | one **outlet** (branch): identity, profile, delivery terms, the **embedded category tree**, `listing` sub-document, provenance per source | `{platform, outletCode}` | `{platform, vendorId}` to join exports keyed on the payload id; `location` 2dsphere for "restaurants near me" |
| `restaurant_areas` | serviceability edge outlet ↔ area, first/last seen | `{platform, outletCode, areaId}` (also answers "areas of outlet X") | `{platform, areaId, outletCode}` for "outlets serving area Y", the main consumer query |
| `menu_items` | one item of one outlet: name, price (minor units), image, rating, tags, `categoryKey`, position, `active` | `{platform, outletCode, itemId}` | `{platform, outletCode, active, categoryKey, position}` renders a live menu in order, and its prefix also serves the snapshot sweep |
| `factory_runs` / `factory_batches` / `factory_quarantine` | run ledger (see ARCHITECTURE.md) | `_id` | `{runId, status}`; `{runId, kind, sourceCollection, sourceId, _id}` for the paginated errors endpoint |

Two sources write to one `restaurants` document without conflict. The listing
writes only `listing.*` and `sources.listing` (and seeds `name/slug/url` on
insert). The menu profile writes everything else and `sources.profile`. Each
half has its own last-writer-wins guard, so the result doesn't depend on which
source runs first. This is tested both ways.

## 4. Trade-offs (embed vs reference)

* **Categories are embedded in `restaurants`, items are referenced.** A
  category is small, bounded (about 12 per outlet), has no lifecycle of its
  own (its id isn't even stable, see A5) and is always read with its outlet. Items are
  the unbounded part (~90 per outlet here, far more at scale). They are updated
  individually and queried on their own (price, tags), so they get their own
  collection and a compound index for "the menu of outlet X".
* **Outlet ↔ area is a separate edge collection, not an array on the outlet.**
  The edge set only ever grows (A2), queries run in both directions, and edges
  carry metadata (`firstSeenAt`/`lastSeenAt`). An `areaIds[]` array plus a
  multikey index would also work up to a point, but it keeps rewriting a hot document and loses the per-edge timestamps.
* **One `restaurants` document per outlet, not a brand/vendor/outlet hierarchy.**
  The data has no brand id (§1), so inventing a brand entity from names would be
  guesswork. `vendorId` is kept so the hierarchy can be added later.
* **Menu snapshots replace, they don't accumulate.** A menu document is a full
  snapshot of an outlet's menu. Items missing from the newest accepted snapshot
  are kept but marked `active: false`, so nothing is hard-deleted and history
  stays inspectable. The cost is that inactive items stay in the collection;
  a TTL or archive job would be the next step.
* **Money as integer minor units + currency** rather than decimals. This adds a
  conversion step, but it removes float drift (`0.1 + 0.2`) and handles
  3-decimal currencies (KWD, BHD) that talabat also serves.
* **Areas have no city/emirate.** The source doesn't carry one (A12 is the
  symptom), and deriving it from slugs would be guesswork. It is listed as a gap.

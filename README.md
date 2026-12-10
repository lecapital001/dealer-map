# Dealer map and today’s audits

The map and audit reporting use the existing server-side Airtable token and base.
No new Airtable fields are required for the scheduled-day dashboard.

## Existing Audit Visits fields

| Field | Purpose |
| --- | --- |
| Dealer | Link to Dealers; maps visit status to the correct marker |
| Audit Date | Existing formula returning the scheduled audit date |
| Visit Status | Completed, Signed Off and VONR Complete count as complete |
| Total Completed | Existing numeric rollup of checked vehicles |

Opened and Started are in progress. Pending escalation is awaiting review and is
not included in completed audits. Planned, Collection, Re Run VONR, Remote and
Self Audit are not treated as completion states. Canceled/Cancelled visits are excluded.

## What today means

- Today’s audits completed and Scheduled today use visits with Audit Date equal
  to today in Europe/London. Completion states use the existing Visit Status.
- **Vehicles checked today matches the LEAPS manager dashboard**: count records
  in Audited Vehicles whose Date Audited falls today in Europe/London. It is not
  a sum of Total Completed on scheduled visits and is not restricted to visits
  originally scheduled for today. Each archive row counts, just as in LEAPS;
  multiple archive appearances for the same vehicle are not collapsed.
- The API preserves the visit rollup under scheduledVehiclesCountedToday, and
  dealer popup counts retain that scheduled-visit scope. The headline vehicle KPI
  uses the archive count. An archive read failure shows a dash, never a fallback
  to the different scheduled-visit total. Audit progress remains available.
- MEISTER uses its separate recorded check date; see below.

The audit table has no actual completion timestamp, so the audit completion
figure is still scheduled-day progress. Vehicle checks use the archived audit date.
These deliberately follow the respective date fields rather than inferring dates.

## Netlify configuration

Keep the existing AIRTABLE_BASE_ID, AIRTABLE_TABLE_ID and AIRTABLE_TOKEN.
Add AIRTABLE_AUDIT_VISITS_TABLE=tblpJnFdahUCzyxIX to the Production Functions scope.
The existing token must have read access to Audit Visits in the same base.

The optional AIRTABLE_AUDIT_VEHICLES_FIELD override defaults to Total Completed.
If a previous setup used Vehicles Counted, change the override to Total Completed
or remove it. AIRTABLE_AUDIT_COMPLETED_AT_FIELD is no longer used.
Redeploy after environment changes. No credentials belong in HTML or GitHub.

## Behaviour and validation

GET /.netlify/functions/audits is read-only and returns aggregate totals plus
linked dealer IDs/statuses. No individual audit notes, contacts or vehicle records
are returned. This endpoint is public like the existing dealer map.

Multiple linked dealer records do not multiply the overall visit or vehicle totals.
Unavailable archive counts show a dash and a source warning; a confirmed empty archive result displays 0.
Failed upstream reads return no partial totals. The browser polls every minute,
retains labelled same-day figures on failure and clears yesterday’s totals.

Run `node --test tests/*.test.js` with Node 22 or later. No install step is needed.
Netlify publishes the map at / and serves both dealers and audits functions.
The DAKboard widget uses the same audit endpoint.

## MEISTER checks today

GET /.netlify/functions/meister counts distinct vehicles with their recorded
MEISTER Checked ? date equal to today in Europe/London. This is independent of
scheduled audit dates and includes all completed checks, including failed results.
It does not count the individual component answers as separate checks.

The endpoint combines Vehicles (tbl94CHYOKqCxgqLc) and Audited Vehicles
(tblWGNorphd092WF3), deduplicating copies through the Vehicle Record ID link,
VIN and registration (case and spacing normalized). Settled vehicles still count
from their archived VIN or registration after the live vehicle/link is removed.
Aliases are merged across live and archived copies so a missing link does not
double-count a car. Historical MEISTER dates copied into a newer archive do
not count. A vehicle checked more than once on the same date counts once. Checks
not yet submitted to Airtable are not included. The field is date-only, so the
comparison uses the recorded calendar date, not an inferred completion timestamp.

It reuses AIRTABLE_TOKEN and AIRTABLE_BASE_ID. No new fields are needed. The token
must read both tables; optional table overrides are in .env.example. It only reads
the date, VIN, registration and archive vehicle link. No vehicle details are returned
to the browser. Failed upstream reads show unavailable. If an archive check has no
usable link, VIN or registration, the confirmed count remains visible with a ≥ prefix
and an identity warning; unidentified checks are excluded from that lower bound.
The MEISTER tile refreshes independently, so its failure does not hide audit totals.

## Monthly spotlight dashboard

`/dashboard.html` is the full-screen LE Capital board with the approved three-card
Monthly spotlight layout. The original `/` dealer map remains available to existing
embeds. Portrait and landscape layouts retain the dealer tour, weather, snow,
welcome messages and closing announcements. Headline totals are month to date;
each card also shows today's figure. Today's schedule retains its progress bar.

`GET /.netlify/functions/monthly` uses the existing server-side Airtable connection.
It reads from the first of the current month through today in Europe/London:

- Audits completed: Completed, Signed Off and VONR Complete visits by scheduled
  Audit Date. There is no separate actual completion timestamp in the source.
  Future visits and cancelled/incomplete visits are excluded.
- Vehicles checked: Audited Vehicles rows by UK Date Audited, matching LEAPS.
- MEISTER checks: distinct vehicles per recorded MEISTER date, summed over the
  month. Rechecks on different days count again; live/archive copies on the same
  day count once. Settled vehicles count from their archived VIN or registration.

One shared archive scan supplies both monthly archive metrics. Source requests are
paced and paginated in batches of four pages so each invocation stays short. The
browser resumes a read-only report with authenticated AES-GCM encrypted, compressed
continuations (POST); no raw records, vehicle identifiers or credentials are public.
Continuations expire after fifteen minutes and cannot cross a UK date boundary.
No incomplete batch is displayed as a final total. Any cold function instance can
resume the report; completing a report does not depend on sticky server memory.
Successful warm results cache for five minutes, keyed by the UK date. The month and
range roll forward automatically. The display polls monthly figures every five
minutes and today's figures every minute. Failed sources do not become false zeroes
or hide unrelated metrics. Same-day saved values remain labelled while retrying;
old-day/month values clear. Unknown MEISTER identities show a flagged lower bound.

Monthly source selection uses a direct month comparison, with an independent UK
through-today check in the summary. Avoid parsing timezone-formatted archive dates
back into datetime values: live reconciliation demonstrated silent undercounting.

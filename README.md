# Oakland City Meeting Calendars

Unofficial Apple/Google/Outlook calendar subscriptions for City of Oakland government meetings, rebuilt every hour by GitHub Actions.

**Subscribe:** https://notkimroberts.github.io/oakland-meetings/

| Feed | Covers |
|---|---|
| `oakland.ics` | Everything below |
| `council.ics` | City Council and its committees ([Legistar](https://oakland.legistar.com/Calendar.aspx)) |
| `boards.ics` | Boards and commissions ([oaklandca.gov Public Meetings](https://www.oaklandca.gov/Government/Meetings-Agendas/Public-Meetings)) |
| `bodies/<name>.ics` | One feed per body |

In Apple Calendar, use the `webcal://` links on the page above.

## How it works

`build.mjs` (no dependencies, Node 20+) pulls:

1. **Legistar Web API**: `webapi.legistar.com/v1/oakland/events`, covering the past 90 days and all future meetings.
2. **oaklandca.gov Public Meetings**: the paged list (ASP.NET form POST), plus each meeting's details from `OCServiceHandler.axd?...documentrenderer&cvid=…`. Covers the past 60 days and all future meetings.

It writes `.ics` files to `docs/`, which GitHub Pages serves. The workflow commits only when something changed, so the commit history doubles as a log of added, moved and cancelled meetings.

Notes:
- Legistar lists only start times, so those events are assumed to last 2 hours.
- If one source fails during a run, its existing feeds are left untouched.
- Reading the city website depends on its page layout. If boards and commissions stop appearing, the layout probably changed.

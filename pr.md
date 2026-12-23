# Add User Console: create, clone, assign, remove, compare and find user access

## Summary

Adds **User Console**, a page for working with users in bulk:

- **Create or clone** many users at once, with all their access
- **Add or remove** access across many users
- **Offboard** users, with undo
- **Compare** users side by side, down to effective permissions
- **Find** everyone who has a given permission

It replaces the usual Setup routine of cloning a user and then re-adding their permission sets, permission set groups, public groups and queues one at a time.

Opens from **User Console (q)** in the popup's Management section, from the `q` shortcut, or from **Clone**, **Compare** and **Add access** on any user in the popup's Users tab.

## What's included

### Six tabs

| Tab | What it does |
|---|---|
| **Create** | Bulk-create users from an editable grid or a spreadsheet paste, with profile, role, locale, extra fields and an access bundle. |
| **Clone** | Load a source user's profile, role, locale, access and user settings, edit anything, then create many users from it. |
| **Assign** | Add access to existing users; already-assigned items are skipped. Optional bulk password reset. |
| **Remove** | Remove specific access or everything of a kind, freeze and deactivate users. Every job can be undone. |
| **Compare** | Up to 10 users side by side: access, user settings, system, object and field permissions, each cell showing what grants it. |
| **Who has access** | Find users by one or more permission sets, groups, queues, licenses, profiles, roles, system permissions or object permissions (any or all), then compare, assign, remove or export. |

Access covered: permission sets, permission set groups, permission set licenses, public groups, queues and managed package licenses.

### Highlights

- **Review before anything runs:** license seats (re-read at every review), username and nickname uniqueness, required and invalid field values, user license compatibility of permission sets, missing permissions, inactive users, outdated permission set groups. The confirm button stays disabled until every error is resolved.
- **Automatic permission set licenses:** licenses required by selected permission sets, including those inside permission set groups, are added and assigned first.
- **Complete clones:** the User fields to copy come from describe rather than a fixed list. They're grouped, listed with their values, and each group can be unticked. Personal and unique fields are never copied.
- **Required fields:** User fields marked required (for example a custom Business Unit) become columns, with a value for all users or one per row. Any other field can be added. When a validation rule rejects a field that couldn't be detected, the results offer to add it as a column.
- **Quick data entry:**
  - First name, last name, alias and nickname fill in from the email as visible, editable values.
  - Time zone, locale, language and *Receive approval request emails* default as in Setup.
- **"Generate new password and notify user immediately":** ticked by default, like Setup. Users created without an email can be emailed later from the results or from Assign.
- **Undo for Remove:** from the results window, or from a banner that survives a reload.
- **Idempotent jobs:** re-running only does what's still missing, so retrying after a failure is safe.
- **Results:** a notification, plus a table of every operation with Salesforce's error message, filters and CSV export.
- **Templates:** save access bundles per org and reuse them in any tab.
- **Room to work:**
  - The settings panel can be hidden, leaving a one-line summary.
  - Every card collapses to a summary.
  - The user list stays in view while scrolling.

## Why

These points come from the review of an earlier attempt at this feature (`user-management.js`):

| Earlier feedback | How it's addressed |
|---|---|
| UI/UX could be improved | Tabbed SLDS 2 page with a review step, clear results, and collapsible settings. |
| Populate username from email | **Use email as username** toggle, with an automatic sandbox suffix (for example `.uat`). |
| Locale settings | Time zone, locale and language default to the org's defaults; Clone uses the source user's. |
| Better success feedback | Notification, results table with per-operation status, filters, CSV export, retry. |
| Settings like Quick Access Menu not retained | Every setting that can be copied is now listed with its value before creating. The Quick Access Menu preference itself isn't a createable User field (the earlier attempt copied all of those and still lost it), so it stays a known limitation. |
| Permission set licenses not cloned consistently | Root cause: permission set licenses weren't copied, and permission sets owned by permission set groups were inserted as if they were ordinary ones, which Salesforce rejects. Groups are now their own category, and required licenses are detected (including through group components) and assigned first. |
| SLDS 2 styling | SLDS 2 components throughout. Page CSS is layout only and uses SLDS 2 tokens. |
| Keyboard shortcut | `q` opens User Console from the popup. It's one of the three letters not used by another popup action. |

## Files

| File | Change |
|---|---|
| `user-console.html` | **New.** Page shell, same structure as `inspect.html`. |
| `user-console.js` | **New.** The whole page: data and writes, shared components, tabs, app shell. |
| `user-console.css` | **New.** Layout only, SLDS 2 tokens. |
| `popup.js` | **User Console (q)** button in Management, the `q` shortcut, and Clone / Compare / Add access buttons in `UserDetails`. All behind the new `user-console` show-buttons option. |
| `options.js` | Adds **User Console** to *Show buttons* (`user-console`, on by default). Existing saved settings merge automatically. |
| `user-console.spec.js` | **New.** Playwright E2E tests, alongside the other `*.spec.js` files. |

No new dependencies, no manifest or permission changes.

### Layout of `user-console.js`

It's one file per page, like the rest of the extension. The sections are:

1. **Salesforce data and writes:** reference data, snapshots, effective permissions, validation, jobs, undo, templates, spreadsheet parsing. No UI code.
2. **Shared components:** SLDS building blocks, lookup, pills, collapsible cards, access picker, user list, results and progress modal.
3. **Tabs:** Create and Clone (one component), Assign, Remove, Compare, Who has access, plus the shared settings-panel layout.
4. **App shell and start-up.**

## Design notes for reviewers

- **One model for every tab:** a user's access is a *snapshot*, made of User fields plus assignments in six categories. Categories are defined once in `CATEGORIES` (object, user field, item field, filter). Each tab is a view or an action on snapshots.
- **APIs used:**
  - REST queries.
  - REST sObject Collections (`/composite/sobjects`, 200 records per call, `allOrNone: false`) for inserts, updates and deletes.
  - SOAP Partner `create` with `EmailHeader.triggerUserEmail` when the notify box is ticked; this is the API equivalent of Setup's checkbox.
  - SOAP `resetPassword` with the same header. The generated password is never read or stored.
- **Write order:**
  - **Assign:** permission set licenses before permission sets.
  - **Remove:** permission sets before their licenses; freeze first, deactivate last.
  - **Undo:** reverses that order.
- **Idempotency:** before writing, existing assignments are queried and skipped. Undo works the same way.
- **Fields:**
  - Required User fields come from describe (createable, not nillable, no default, not a checkbox).
  - Values are converted to the field type before sending.
  - *Receive approval request emails* maps to two checkbox fields, and the dropdown only appears when both exist in the org's describe.
- **Nicknames:**
  - Automatic ones that clash get a number, after loading every existing nickname with the same start.
  - Typed ones are never changed; a clash is reported as an error.
- **Storage:** templates and the last removal log are kept in `localStorage`, per org (`<host>_userConsoleTemplates`, `<host>_userConsoleLastRemoval`).
- **React 15:** no `createRef`, Fragments, hooks or context. Event values are read before `setState` updaters, because React 15 recycles events once the handler returns. Org data is passed as the `org` prop, since React reserves `ref`.
- **SOQL safety:** every value goes through `soqlString()`. `IN` lists are chunked at 200, and long field lists are split so request URLs stay short.
- **Safety:**
  - Freezing or deactivating yourself is blocked.
  - Your own password is never reset.
  - Production shows a banner on every tab that changes data.
- **Lessons from the earlier attempt:**
  - Querying `PermissionSetAssignment` with only `IsOwnedByProfile = false` also returns group-owned permission sets, which can't be inserted directly.
  - Password resets through anonymous Apex need *Author Apex*; SOAP `resetPassword` only needs Manage Users.
  - Search text pasted into SOQL breaks on quotes.

## Testing

### E2E (`user-console.spec.js`)

**Page tests (13):** these run against an in-memory mock org that answers queries and applies writes, so multi-step flows behave as in a real org, and each test checks exactly what was sent to Salesforce. They're skipped unless `mockEnabled`, because they create and remove users. They cover:
- Page load with org defaults and the required field
- Names, alias and nickname from the email
- Review blocking on a missing required value
- Create with the welcome email (SOAP `create` with `triggerUserEmail`)
- Create without an email, then a password reset
- Spreadsheet paste
- Clone
- Assign skipping existing access
- Remove, then undo from the banner
- Compare, then copy the difference to Assign
- Who has access with *any* and *all*
- The settings panel and collapsible cards
- Opening a tab from a link

**Popup tests (2):** the **User Console (q)** button and link, and the `q` shortcut. These use the shared mock and run in both modes.

The page tests passed 13/13 on four consecutive runs, against the real page in Chromium. The popup tests haven't been run yet, because they need the built extension.

### Unit tests (run during development, not added to the repo)

All of these ran against the final single `user-console.js`, with React 16+ APIs blocked to mimic React 15.

- **79 data and write tests** against a mocked connection, covering:
  - Validation: rows, duplicates, license seats, required licenses, required and invalid field values, nicknames.
  - Write order for create, assign, remove and undo.
  - Skipping existing assignments.
  - SOAP envelope shape and response handling; password resets.
  - Undo and its persistence.
  - Spreadsheet parsing, names from email, org default locale.
  - Who has access with several items (any and all).
  - Approval email mapping.
  - Message wording.
- **35 render tests** of every tab and modal state.
- **31 interaction tests:**
  - Names, alias and nickname following the email until typed.
  - Extra field defaults, per-row values, adding, removing and pasting columns.
  - Offering to add fields Salesforce asked for.
  - The approval email dropdown.
  - Collapsible cards and the settings panel.

### Manual test plan (sandbox)

- [ ] Open from the popup button, the `q` shortcut, and each Users tab button (Clone, Compare, Add access).
- [ ] **Create:** paste 3 users with a header row including `Title`. Check the username suffix, the automatic alias and nickname, and the org default locale. Create with the notify box ticked; welcome emails arrive.
- [ ] **Create:** untick the notify box, create, then use **Send password reset emails** in the results.
- [ ] **Create:** trigger review errors: missing last name, duplicate username, too few license seats, a permission set needing a different user license, a typed nickname that exists.
- [ ] **Required fields:** with a required custom User field, it appears under Extra fields and as a column. Review blocks rows without a value. Set a value for all users and override one row.
- [ ] **Validation rule:** create a user without a field a validation rule requires. The results offer to add it as a column.
- [ ] **Clone:** clone a user with permission set groups and a permission set that needs a permission set license. The license is added automatically, and the listed settings are copied. The approval email choice matches the source.
- [ ] **Retry:** run a job that partly fails, fix the problem, run again. Only missing steps run.
- [ ] **Assign:** add access to 2 users, one of whom already has some of it (reported as skipped). Run a password reset on its own.
- [ ] **Remove:** remove a permission set and its license, freeze and deactivate. Undo from the results. Run another removal, reload, undo from the banner. Try to freeze yourself (blocked).
- [ ] **Compare:** 3 users. Toggle differences only, hover sources, check field permissions for one object. Use **Copy …'s access to others**, **Clone …** and Export CSV.
- [ ] **Who has access:** search a system permission and an object permission, then two permission sets with **Any** and with **All**. Select users, then Compare, Assign and Remove.
- [ ] **Templates:** save in Create, load in Assign, delete.
- [ ] **Layout:** Hide settings and Show settings; collapse each card; scroll a long left side with the user list in view.
- [ ] **Options:** turn off *Show buttons > User Console*. The popup button and Users tab buttons disappear.
- [ ] Dark mode and a narrow window.

## Screenshots

<!-- Add before merging -->
- Create with review
- Clone with user settings
- Compare (access and system permissions)
- Who has access with several items
- Remove results with undo

## Known limitations and follow-ups

- **Direct membership only:** group and queue membership doesn't include access through roles or nested groups.
- **Internal users only:** Experience Cloud and portal users can't be created.
- **Templates:** they store record Ids, so they're per org.
- **Undo:** only the most recent removal is kept.
- **Quick Access Menu:** this preference isn't copied when cloning.

**Possible follow-ups:**
- Temporary access via permission set assignment expiration dates
- Custom permissions, Apex classes, apps and tabs in Compare
- Bulk update of profile, role or manager
- Portable templates by API name
- Indirect group membership

## Release notes (`CHANGES.md`)

```md
- New **User Console** page (popup > Management, shortcut `q`): bulk create and clone users with all their access, assign and remove access in bulk with undo, compare users down to effective permissions, and find who has a given permission. Also available from Clone, Compare and Add access in the popup's Users tab.
```

That spinner isn't a per-tab load. It's the one-time load when the page opens, and every tab waits for it. The message under the spinner says what's loading: *profiles, permission sets, groups and licenses*.

## What happens when the page opens

Before any tab can show, the page loads the org's reference data in two rounds:

1. **Round 1, in parallel:** the User and PermissionSet descriptions, plus queries for profiles, roles, user licenses, permission set licenses, permission sets, permission set groups, groups and queues, package licenses, your permissions, and your user info.
2. **Round 2, after round 1:** your own User record and the org's default locale.

Round 1 waits for its slowest request, then round 2 adds another wait. These are the usual slow parts:

- **The PermissionSet description** is large, with hundreds of permission fields. Only Compare and Who has access use it, but every tab waits for it.
- **Groups and queues** come back 2,000 per page, fetched one page after another. An org with many groups pays for each page.
- **Round 2** only needs your user Id, but it still waits for everything in round 1.

So every tab sits behind the slowest request in the org, even when that tab doesn't need it.

## How I'd make it faster

1. **Show the page immediately.** Render the tabs and cards straight away, and only disable the parts that need data still loading, such as the profile and access lookups, with "Loading…" in them.
2. **Load only what each tab needs.** The PermissionSet description loads the first time you use Compare's permission views or Who has access for a permission. Nothing else waits for it.
3. **Cache per org.** Your extension already has a `DataCache` helper. Profiles, roles, permission sets, groups and the User description change rarely, so the page can show the cached copy instantly and refresh it in the background. The license seat counts that review relies on are re-read at every review anyway, so caching doesn't make the checks stale.
4. **Remove the second round.** Your user Id can come from the same call the header already makes, and the org's default locale query can join round 1.

Options 1, 2 and 4 are low-risk. Option 3 gives the biggest gain on later visits, but it adds cache handling, so it's a larger change.

## To see what's slow in your org

Open DevTools (F12), go to the **Network** tab, reload User Console, and sort by **Time**. The longest request tells us which item above matters most for you. In a Developer Edition org like this one, the PermissionSet description is the most likely culprit.

Do you want me to implement 1, 2 and 4 now, and leave the caching for later?

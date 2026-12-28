# User Console

Create users in bulk, clone a user with all their access, give or remove access for many users at once, compare users, and find out who has a permission. All from one page in Salesforce Inspector Reloaded.

Nothing changes in your org until you review a job and confirm it.

## Contents

1. [Open User Console](#open-user-console)
2. [Find your way around the page](#find-your-way-around-the-page)
3. [Create new users](#create-new-users)
4. [Clone a user](#clone-a-user)
5. [Give users more access](#give-users-more-access)
6. [Reset passwords](#reset-passwords)
7. [Remove access or offboard users](#remove-access-or-offboard-users)
8. [Undo a removal](#undo-a-removal)
9. [Compare users](#compare-users)
10. [Find who has access](#find-who-has-access)
11. [Choose access](#choose-access)
12. [Save and reuse templates](#save-and-reuse-templates)
13. [Review before running](#review-before-running)
14. [Results and retrying](#results-and-retrying)
15. [Permissions you need](#permissions-you-need)
16. [Limitations](#limitations)
17. [Troubleshooting](#troubleshooting)

---

## Open User Console

| From | How |
| --- | --- |
| The popup | Open Salesforce Inspector Reloaded on any Salesforce page. In the **Management** section, select **User Console (q)**. |
| The keyboard | With the popup open, press **q**. |
| A user | In the popup's **Users** tab, find a user, then select **Clone**, **Compare** or **Add access**. User Console opens with that user already filled in. |

To hide the button, go to the extension's **Options**, then **Show buttons**, and turn off **User Console**. This also hides the Clone, Compare and Add access buttons in the Users tab.

[Back to top](#user-console)

---

## Find your way around the page

**Tabs:** **Create**, **Clone**, **Assign**, **Remove**, **Compare** and **Who has access**. Each tab keeps what you entered while you switch between them.

**Settings panel:** on Create, Clone, Assign and Remove, the left side holds the job's settings, and the right side holds the users.

- **Hide panel** above the left side gives the users table the full width. A bar with a one-line summary of the settings stays above the table; select **Show panel** to bring the panel back.
- Each card on the left collapses when you click its title, and then shows a short summary, so you can close the cards you're done with.
- On wide screens, the users list stays in view while you scroll the settings.

**Leaving the page:** your browser asks you to confirm if you reload or close the tab while a job is running, or while Create or Clone has users that aren't created yet.

**Action bar:** at the bottom of the screen, it summarizes the job and holds the **Review** button.

**Production:** a banner reminds you when you're in a production org on a tab that changes data.

[Back to top](#user-console)

---

## Create new users

1. Open the **Create** tab.
2. In **Profile, role and locale**, choose a **Profile**, and optionally a **Role**.
   - Time zone, locale and language start with your org's defaults; change them if needed.
   - **Receive approval request emails** starts with *Only if I am an approver*, as in Setup.
3. In **Access**, add the permission sets, groups, queues and licenses the users need, or load a template. See [Choose access](#choose-access).
4. Select **Add column** above the users table to add User fields and set a default value for all users. Fields your org requires are added automatically. See [Additional and required columns](#additional-and-required-columns).
5. Fill in one row per user, or select **Paste rows**.
6. Leave **Generate new password and notify user immediately** ticked to have Salesforce email each user a link to set their password. Untick it to create the users without an email.
7. Select **Review**, check the summary, then **Create**.

### The columns

| Column | Required | Notes |
| --- | --- | --- |
| First name | No | Fills in from emails like `prem.kumar@company.com`. |
| Last name | Yes | Fills in the same way. |
| Email | Yes | |
| Username | Yes | Comes from the email when **Use email as username** is on. |
| Alias | Yes | Fills in from the name (first initial and last name, up to 8 characters). Type to change it; clear it to go back to the automatic value. |
| Nickname | Yes | Generated as `User` followed by 16 digits. Type to change it. |
| Federation ID | No | For single sign-on. |
| Additional fields | Depends | One column per added or required User field. A row can override that column's default value. |
| Status | | **Not created**, **Created** (with a link to the user), **Error**, or **Empty** for a blank row. |

Names and alias keep following the email while you edit it. The generated nickname stays the same while you edit the row. As soon as you type in one of these yourself, your value is kept.

### Usernames

**Use email as username** builds each username from the email plus a suffix. In a sandbox, the suffix defaults to the sandbox name, for example `.uat`, so `prem@company.com` becomes `prem@company.com.uat`. Change or clear the suffix as needed.

Usernames must be unique across **every** Salesforce org, not just yours. Review catches duplicates in your list and in your org; a username taken in another org is only reported when Salesforce rejects it.

### Nicknames

If an automatic nickname is already taken, review adds a number and shows the final value in the row. If `prem` and `prem1` both exist, the new user gets `prem2`.

If a nickname you typed is taken, used twice in the list, or longer than 40 characters, review shows an error instead of changing it.

### Additional and required columns

**Required fields are added for you.** Fields your org marks as *Required* in their field definition appear in the **Add column** dialog with a *Required* badge, and as columns in the table.

**How values work:**

- **Add column:** add any other User field as a column, for example Department. The list shows every User field. Unavailable ones are greyed out and tagged **In table**, **Always active**, **Read-only** or **Not supported**.
- **Profile and role:** add `Profile.Name` or `UserRole.Name` to pick a different profile or role by name for some users. `ProfileId` and `UserRoleId` are also available if you have record Ids. A row's value overrides the settings panel, and a name wins over an Id. Locale fields can be added the same way.
- **Default value:** set an optional value for all users beneath each selected column in the dialog. Enter a value in an individual row only when it should be different.
- **Remove:** remove optional columns from the dialog. Required columns cannot be removed.
- **Inputs:** they match the field type. Picklists and checkboxes are lists with the default already selected, dates have a date picker, and lookups take a record Id.
- **Clone:** a column's default starts with the source user's value. Profile, role and locale columns follow the settings panel instead.

**Fields required by a validation rule can't be detected in advance.** If creating fails because of one, the results show **Salesforce requires fields that aren't in the table** with **Add as column**. Fill it in and review again.

### Paste from a spreadsheet

Select **Paste rows** and paste rows copied from Excel or Google Sheets.

- **With a header row:** columns can be in any order. Common names like *First Name*, *Surname* or *Email Address* are recognized, and so is the API name or label of any User field you can set, such as `Title` or `Department`. Use the API name if two fields share a label. Those fields are added as columns. `Profile.Name` and `UserRole.Name` (or `Profile` and `Role`) take names.
- **Without a header row:** the order is first name, last name, email, username, alias, federation ID.
- **Formats:** tab-separated (what spreadsheets copy), comma-separated or semicolon-separated.
- **Ignored columns:** columns that aren't recognized are listed and left out.
- **Usernames:** if the pasted data includes usernames, **Use email as username** is turned off so yours are kept.

Pasted rows are added after the rows you've already filled in.

[Back to top](#user-console)

---

## Clone a user

Use this when new people need the same access as someone who already has it.

1. Open the **Clone** tab and search for the user to copy, by name, username, email, alias or Id.
2. Their profile, role, locale, approval email choice and all their access are filled in. Change anything you like.
3. **User settings** lists what will be copied, grouped as below. Untick a group to skip it, or expand it to see each field and its value.
4. Add the new people as in [Create new users](#create-new-users), then select **Review** and **Create**.

| Settings group | Includes |
| --- | --- |
| Feature licenses | Marketing User, Knowledge User, Service Cloud User and similar checkboxes |
| Preferences | Personal, email and display preferences |
| Job and manager | Title, department, division, company, manager, delegated approver, call center, currency |
| Custom fields | Custom User fields that aren't unique or external IDs |
| Other settings | Remaining standard fields that can be set on a new user |

**Never copied:**

- Names, email, username, alias and nickname
- Federation ID, employee number, phone numbers, address and photo
- Signature, "About me" and out-of-office message
- Any field that must be unique

If the source user is **Inactive** or **Frozen**, a badge warns you. Check that their access is still what the new users need.

[Back to top](#user-console)

---

## Give users more access

1. Open the **Assign** tab.
2. In **Access to give**, pick what to add. See [Choose access](#choose-access).
3. Add users: search by name, username, email, alias or Id, or select **Paste list** and paste usernames, emails or user Ids.
4. Select **Review**, then **Assign**.

Users keep everything they already have. Anything they already have is skipped and reported as **Skipped: Already assigned**.

[Back to top](#user-console)

---

## Reset passwords

**For users you just created without an email:** in the results window, select **Send password reset emails**.

**For any existing users:**

1. Open the **Assign** tab and add the users.
2. In **Login**, tick **Reset password and notify users**. You don't have to pick any access.
3. Select **Review**, then **Send**.

Salesforce emails each user a link to set a new password, and their current password stops working. Your own password is never reset, and inactive users can't receive the email.

> **Emails from a sandbox:** password emails are system emails, so Salesforce sends them even from a sandbox, to whatever address is on the user. Untick the email option if those addresses belong to real people who shouldn't get one yet.

[Back to top](#user-console)

---

## Remove access or offboard users

1. Open the **Remove** tab and add the users.
2. Choose what to do. Any combination works:
   - **Freeze users:** blocks login straight away. Runs first.
   - **Deactivate users:** frees their license. Runs last, after access is removed.
   - **Remove everything of a kind:** for example all permission sets or all queues. Profile permissions are never touched.
   - **Specific access to remove:** pick exact items. Users who don't have them are skipped.
3. Select **Review**. You'll see what each user loses, plus warnings for anything that would fail. Then confirm.

**Built-in safety:**

- **Your own user:** you can't freeze or deactivate yourself.
- **Licenses still needed:** removing a permission set license fails while the user keeps a permission set that needs it. Review warns you about this.
- **Order:** permission sets are removed before the licenses they depend on.

[Back to top](#user-console)

---

## Undo a removal

Every removal can be undone:

- **Right after it runs:** select **Undo this removal** in the results.
- **Later:** the **Remove** tab shows **Last removal can be undone** until you undo or dismiss it, even after reloading the page.

Undo shows what it will do first. It then reactivates users, restores their access (licenses first), and unfreezes them.

- **Skipped changes:** only changes that succeeded are undone, and anything already back in place is skipped.
- **Partial failure:** if part of the undo fails, the banner stays so you can try again.
- **One removal kept:** only the most recent removal is kept, so export the results if you need a record of earlier ones.

[Back to top](#user-console)

---

## Compare users

1. Open the **Compare** tab and add 1 to 10 users. With 1 user, all values are shown without diff highlighting.
2. With 2 or more users, the first user is the **baseline**. Cells that differ from the baseline are highlighted. Select **Set as baseline** under another user to change it.
3. Switch between views:

   | View | Shows |
   | --- | --- |
   | Access | Profile, role, license, active, frozen, manager, last login, and every permission set, group, queue and license |
   | User settings | Locale, preferences and other User fields |
   | System permissions | Permissions such as API Enabled or Modify All Data |
   | Object permissions | Access per object: **R** read, **C** create, **E** edit, **D** delete, **V** view all, **M** modify all |
   | Field permissions | Choose an object to see read and edit access per field |

4. **Differences only** is on by default. Turn it off to see everything, and use **Filter rows** to search.

**Hover a cell** in the permission views to see what grants it: the profile, a permission set or a permission set group.

**Act on the differences:**

- **Edit settings** *(User settings view)*: turns updateable fields into inline inputs so you can edit them in place. Read-only fields stay plain text, and blank fields appear so you can fill them in. Changes are highlighted until you select **Save**, review the before/after summary, and confirm. Select **Cancel** to discard.
- **Copy …'s access to others:** opens Assign with whatever the others are missing (shown with 2 or more users). Review it there before running.
- **Clone …:** opens Clone with the baseline user.
- **CSV:** downloads what you see.

[Back to top](#user-console)

---

## Find who has access

1. Open the **Who has access** tab.
2. Choose what to look for: a permission set, permission set group, permission set license, public group, queue, package license, profile, role, system permission, or object permission. For object permissions, also choose the access level.
3. Add **one or more** items. With several, choose whether users need **Any of these** or **All of these**. Profiles and roles always use *any*, since a user has only one of each.
4. Select **Find users**. **Active users only** is on by default.

**The results:**

- **Has:** with several items, shows which ones each user has.
- **Granted by:** for permissions, shows which profile, permission set or group gives the access.
- **Filter results:** narrows the list by name, username or profile.

Tick users, or the header box to select every visible row, then:

| Action | What it does |
| --- | --- |
| **Compare** | Opens Compare with the selected users (1 to 10). |
| **Assign access** | Opens Assign with the selected users. |
| **Remove** | Opens Remove with the selected users. When you searched for permission sets, groups, queues or licenses, they're already selected for removal. |
| **CSV** | Downloads the visible results. |

[Back to top](#user-console)

---

## Choose access

The **Access** card appears in Create, Clone, Assign and Remove. It has one section per kind of access; type in a section's search box to add items, and remove them with the **×** on each one.

| Kind | Notes |
| --- | --- |
| Permission sets | A **Session** badge means the set must be activated in a session to take effect. |
| Permission set groups | A badge such as **Outdated** means the group needs recalculating. |
| Permission set licenses | Shows how many seats are available. |
| Public groups | Direct membership. |
| Queues | Direct membership. |
| Managed package licenses | Shows how many seats are available. |

**Licenses added for you:** some permission sets, including some inside permission set groups, need a permission set license. Review finds them, adds them to the job, and lists them under **Added automatically when running**. Licenses are always assigned before permission sets.

[Back to top](#user-console)

---

## Save and reuse templates

Save a set of access once and reuse it, for example *Sales rep* or *Service agent*.

- **Save:** after picking access, select **Save as template** and give it a name. In Create and Clone, the profile and role are saved too.
- **Use:** pick it from **Templates** in any tab. In Create and Clone it also sets the profile and role.
- **Delete:** select the trash icon next to Templates, pick the template, and confirm.

Templates are saved in your browser, for the org you're in. Items that no longer exist are skipped with a warning when you load one.

[Back to top](#user-console)

---

## Review before running

Every job shows a review first. You can't confirm it until every error is resolved.

**Errors, which block the job:**

- **No profile chosen**
- **Row problems:** a missing last name, an invalid email, a username that isn't shaped like an email, an alias over 8 characters
- **Duplicates:** the same username on more than one row, or a username already in the org
- **Nicknames:** a typed nickname that's taken, duplicated or too long
- **User-field columns:** a required field with no value, or a value that doesn't fit the field (an invalid picklist value, a non-number, or a lookup that isn't a record Id)
- **Seats:** not enough user licenses, permission set license seats or package license seats (counts are re-read every time)
- **License mismatch:** a permission set that needs a different user license than the profile
- **Your permissions:** missing the Manage Users permission when creating users

**Warnings, which you can still run with:**

- **Some existing users won't fit:** a permission set needs a different user license than some of them have
- **Groups and licenses:** a permission set group waiting to be recalculated, or an expired license
- **Inactive users:** some of the selected users are inactive
- **Emails from a sandbox:** welcome emails will be sent from a sandbox

**Information:** licenses added automatically, and session-based permission sets.

[Back to top](#user-console)

---

## Results and retrying

While a job runs, a progress window shows the current step. Keep the tab open until it finishes.

When it's done:

- **Notification:** a short message in the corner says how it went.
- **Results window:** lists every step as **Done**, **Failed** or **Skipped**, with the reason for any failure. Filter it with the buttons at the top.
- **CSV:** keeps a record of the results.

**If something failed:** fix it and select **Review** again. Only what's still missing runs. Users already created aren't created again, and access they already have is skipped.

**Order of steps:**

| Job | Order |
| --- | --- |
| Create, Clone, Assign | Create users, assign permission set licenses, package licenses, permission sets, permission set groups, then add to public groups and queues. Password resets come last. |
| Remove | Freeze, remove access (permission sets before licenses), then deactivate. |
| Undo | Reactivate, restore access (licenses first), then unfreeze. |

[Back to top](#user-console)

---

## Permissions you need

| To | You need |
| --- | --- |
| Open the page | View Setup and Configuration, and API access |
| Create, freeze or deactivate users, or reset passwords | Manage Users |
| Assign or remove permission sets and groups | Assign Permission Sets |
| Assign or remove package licenses | Manage Package Licenses |
| Change group and queue members | Manage Users, or rights to manage those groups and queues |

The review warns you if something is missing.

[Back to top](#user-console)

---

## Limitations

- **Direct membership only:** Who has access and Compare show direct members of public groups and queues, not membership through roles or nested groups.
- **Internal users only:** Experience Cloud and portal users can't be created.
- **Validation rules:** fields they require can't be detected in advance; see [Additional and required columns](#additional-and-required-columns).
- **Quick Access Menu:** this preference isn't copied when cloning.
- **Templates:** they belong to one org and one browser.
- **Undo:** only the most recent removal can be undone from the banner.
- **Compare:** up to 10 users at a time.

[Back to top](#user-console)

---

## Troubleshooting

| You see | What it means | What to do |
| --- | --- | --- |
| `DUPLICATE_USERNAME` | The username is taken in another Salesforce org. | Change the username or the suffix, then review again. |
| Not enough licenses | No seats are left for the license. | Free some seats, or create fewer users. |
| `REQUIRED_FIELD_MISSING` or `FIELD_CUSTOM_VALIDATION_EXCEPTION` | A required field has no value. | Select **Add as column** in the results, fill it in, and review again. |
| `FIELD_INTEGRITY_EXCEPTION` on a permission set | The permission set doesn't fit the user's license, or needs a license they don't have. | Check the license shown next to the permission set. |
| An error on a copied setting when cloning | A setting doesn't fit the new users, for example a feature license their profile can't have. | Untick that settings group, or change the profile. |
| Removing a license fails | The user still has a permission set that needs it. | Remove that permission set too. |
| Deactivation fails | Something the user owns blocks it, such as being a default owner. | Reassign it in Setup, then run Remove again with only **Deactivate**. |
| Undo can't reactivate a user | No license seats are free. | Free a seat, then select **Undo** again. |
| A password reset fails | The user is inactive or only signs in through single sign-on. | Activate them first, or reset through your identity provider. |
| No welcome email arrives | Mail filtering, or the org's email deliverability is set to *No access*. | Check **Setup > Deliverability**, then send a password reset from Assign. |
| "Some data couldn't be loaded" | A list couldn't be read, often because of permissions. | Select its search box again to retry. Clone, templates and Review stop if they need a list that can't be loaded. |
| The page stays on the loading spinner | A script error. | Open the browser console and report the error. |

[Back to top](#user-console)

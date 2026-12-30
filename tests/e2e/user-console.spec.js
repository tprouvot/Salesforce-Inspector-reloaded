import {test, expect} from "./fixtures";
import {TEST_CONSTANTS, injectSessionData} from "./test-helpers";
import {routeMock} from "./test-mock";

const ID = {
  ada: "005000000000001AAA",
  bob: "005000000000002AAA",
  profile: "00e000000000001AAA",
  license: "100000000000001AAA",
  role: "00E000000000001AAA",
  salesPs: "0PS000000000001AAA",
  servicePs: "0PS000000000002AAA",
  group: "00G000000000001AAA",
  queue: "00G000000000002AAA"
};

// ── Mock org ──────────────────────────────────────────────────────────────────

const field = (name, label, extra = {}) => ({
  name,
  label,
  type: "string",
  createable: true,
  nillable: true,
  defaultedOnCreate: false,
  unique: false,
  externalId: false,
  calculated: false,
  custom: name.endsWith("__c"),
  picklistValues: [],
  restrictedPicklist: false,
  ...extra
});
const picklist = values => ({type: "picklist", picklistValues: values.map(value => ({active: true, value, label: value}))});
const checkbox = {type: "boolean", nillable: false, defaultedOnCreate: true};

const USER_DESCRIBE = {
  name: "User",
  fields: [
    field("Username", "Username", {nillable: false, unique: true}),
    field("Email", "Email", {nillable: false, type: "email"}),
    field("FirstName", "First Name"),
    field("LastName", "Last Name", {nillable: false}),
    field("Alias", "Alias", {nillable: false}),
    field("CommunityNickname", "Nickname", {nillable: false, unique: true}),
    field("FederationIdentifier", "SAML Federation ID"),
    field("TimeZoneSidKey", "Time Zone", {nillable: false, ...picklist(["Europe/Paris", "America/New_York"])}),
    field("LocaleSidKey", "Locale", {nillable: false, ...picklist(["en_US", "fr_FR"])}),
    field("LanguageLocaleKey", "Language", {nillable: false, ...picklist(["en_US", "fr"])}),
    field("EmailEncodingKey", "Email Encoding", {nillable: false, ...picklist(["UTF-8", "ISO-8859-1"])}),
    field("ProfileId", "Profile ID", {nillable: false, type: "reference"}),
    field("UserRoleId", "Role ID", {type: "reference"}),
    field("IsActive", "Active", checkbox),
    field("Title", "Title"),
    field("Department", "Department"),
    field("UserPermissionsMarketingUser", "Marketing User", checkbox),
    field("UserPreferencesReceiveNoNotificationsAsApprover", "Receive No Notifications As Approver", checkbox),
    field("UserPreferencesReceiveNotificationsAsDelegatedApprover", "Receive Notifications As Delegated Approver", checkbox),
    // A custom field the org marks as required: User Console must ask for it.
    field("Business_Unit__c", "Business Unit", {nillable: false, restrictedPicklist: true, ...picklist(["EMEA", "APAC"])}),
    field("Name", "Full Name", {createable: false, nillable: false})
  ]
};

const PERMISSION_SET_DESCRIBE = {
  name: "PermissionSet",
  fields: [
    {name: "PermissionsApiEnabled", label: "API Enabled", type: "boolean"},
    {name: "PermissionsModifyAllData", label: "Modify All Data", type: "boolean"}
  ]
};

const PROFILES = [{Id: ID.profile, Name: "Standard User", UserLicenseId: ID.license, UserLicense: {Name: "Salesforce"}, UserType: "Standard"}];
const ROLES = [{Id: ID.role, Name: "CEO", DeveloperName: "CEO", ParentRoleId: null}];
const PERMISSION_SETS = [
  {Id: ID.salesPs, Name: "Sales_PS", Label: "Sales PS", NamespacePrefix: null, LicenseId: null, Type: "Regular"},
  {Id: ID.servicePs, Name: "Service_PS", Label: "Service PS", NamespacePrefix: null, LicenseId: null, Type: "Regular"}
];
const GROUPS = [
  {Id: ID.group, Name: "All Sales", DeveloperName: "All_Sales", Type: "Regular"},
  {Id: ID.queue, Name: "Support Queue", DeveloperName: "Support_Queue", Type: "Queue"}
];

function mockUser(id, firstName, lastName, extra = {}) {
  return {
    Id: id,
    Name: `${firstName} ${lastName}`,
    FirstName: firstName,
    LastName: lastName,
    Username: `${firstName}.${lastName}@example.com`.toLowerCase(),
    Email: `${firstName}.${lastName}@example.com`.toLowerCase(),
    Alias: (firstName[0] + lastName).toLowerCase().slice(0, 8),
    CommunityNickname: firstName.toLowerCase(),
    IsActive: true,
    UserType: "Standard",
    ProfileId: ID.profile,
    Profile: {Name: "Standard User", UserLicenseId: ID.license},
    UserRoleId: ID.role,
    UserRole: {Name: "CEO"},
    ManagerId: null,
    Manager: null,
    LastLoginDate: "2026-12-01T10:00:00.000+0000",
    TimeZoneSidKey: "Europe/Paris",
    LocaleSidKey: "en_US",
    LanguageLocaleKey: "en_US",
    EmailEncodingKey: "UTF-8",
    UserPermissionsMarketingUser: false,
    UserPreferencesReceiveNoNotificationsAsApprover: false,
    UserPreferencesReceiveNotificationsAsDelegatedApprover: false,
    Business_Unit__c: null,
    Title: null,
    Department: null,
    ...extra
  };
}

/** A fresh org per test: Ada has the Sales PS permission set and is in All Sales; Bob has nothing extra. */
function createMockOrg() {
  return {
    users: [
      mockUser(ID.ada, "Ada", "Lovelace", {
        Title: "Analyst",
        Business_Unit__c: "EMEA",
        UserPermissionsMarketingUser: true,
        UserPreferencesReceiveNotificationsAsDelegatedApprover: true
      }),
      mockUser(ID.bob, "Bob", "Builder")
    ],
    permissionSetAssignments: [{Id: "0Pa000000000001AAA", AssigneeId: ID.ada, PermissionSetId: ID.salesPs}],
    groupMembers: [{Id: "011000000000001AAA", UserOrGroupId: ID.ada, GroupId: ID.group}],
    writes: [],
    queries: [],
    seq: 100
  };
}

function newId(org, prefix) {
  org.seq++;
  return prefix + String(org.seq).padStart(12, "0") + "AAA";
}

/** Values of `field IN ('a', 'b')` in a SOQL query. */
function inValues(soql, fieldName) {
  const m = new RegExp(fieldName + " IN \\(([^)]*)\\)").exec(soql);
  return m ? [...m[1].matchAll(/'([^']*)'/g)].map(x => x[1]) : [];
}

function equalsValue(soql, fieldName) {
  const m = new RegExp(fieldName + " = '([^']*)'").exec(soql);
  return m ? m[1] : null;
}

function queryRecords(org, soql) {
  const object = /\bFROM\s+(\w+)/i.exec(soql)?.[1];
  switch (object) {
    case "Profile": return PROFILES;
    case "UserRole": return ROLES;
    case "UserLicense": return [{Id: ID.license, Name: "Salesforce", MasterLabel: "Salesforce", TotalLicenses: 10, UsedLicenses: 2, Status: "Active"}];
    case "Organization": return [{DefaultLocaleSidKey: "en_US", TimeZoneSidKey: "Europe/Paris", LanguageLocaleKey: "en_US"}];
    case "UserPermissionAccess": return [{PermissionsManageUsers: true, PermissionsAssignPermissionSets: true, PermissionsManageInternalUsers: true}];
    case "Group": return GROUPS;
    case "PermissionSet":
      if (soql.includes("IsOwnedByProfile = false")) {
        return PERMISSION_SETS;
      }
      return inValues(soql, "Id").map(Id => ({Id}));
    case "PermissionSetAssignment": {
      if (soql.includes("PermissionSetGroupId != null") && !soql.includes(" OR ")) {
        return [];
      }
      const byPermissionSet = equalsValue(soql, "PermissionSetId");
      const assignees = inValues(soql, "AssigneeId");
      return org.permissionSetAssignments
        .filter(a => (byPermissionSet ? a.PermissionSetId === byPermissionSet : assignees.includes(a.AssigneeId)))
        .map(a => ({...a, PermissionSetGroupId: null, PermissionSet: {Label: PERMISSION_SETS.find(p => p.Id === a.PermissionSetId)?.Label, IsOwnedByProfile: false}}));
    }
    case "GroupMember": {
      const type = /Group\.Type = '(\w+)'/.exec(soql)?.[1];
      const byGroup = equalsValue(soql, "GroupId");
      const members = inValues(soql, "UserOrGroupId");
      return org.groupMembers.filter(m =>
        (byGroup ? m.GroupId === byGroup : members.includes(m.UserOrGroupId))
        && (!type || GROUPS.find(g => g.Id === m.GroupId)?.Type === type))
        .map(m => ({...m, Group: {Type: GROUPS.find(g => g.Id === m.GroupId)?.Type}}));
    }
    case "UserLogin":
      return inValues(soql, "UserId").map((UserId, i) => ({Id: "060" + String(i + 1).padStart(12, "0") + "AAA", UserId, IsFrozen: false}));
    case "User": {
      let users = org.users;
      if (soql.includes("Username IN")) {
        const names = inValues(soql, "Username").map(n => n.toLowerCase());
        return users.filter(u => names.includes(u.Username.toLowerCase()));
      }
      if (soql.includes("CommunityNickname")) {
        return [];
      }
      const like = /Name LIKE '%([^%']*)%'/.exec(soql)?.[1];
      if (like) {
        users = users.filter(u => (u.Name + " " + u.Username).toLowerCase().includes(like.toLowerCase()));
      } else if (soql.includes("Id IN")) {
        const ids = inValues(soql, "Id");
        users = users.filter(u => ids.includes(u.Id));
      } else if (equalsValue(soql, "ProfileId")) {
        users = users.filter(u => u.ProfileId === equalsValue(soql, "ProfileId"));
      } else if (equalsValue(soql, "Id")) {
        users = users.filter(u => u.Id === equalsValue(soql, "Id"));
      }
      if (soql.includes("IsActive = true")) {
        users = users.filter(u => u.IsActive);
      }
      return users;
    }
    default:
      return [];
  }
}

const json = (route, body, status = 200) => route.fulfill({status, contentType: "application/json", body: JSON.stringify(body)});

async function handleRest(org, route) {
  const request = route.request();
  const url = new URL(request.url());
  const path = url.pathname;
  const method = request.method();

  if (path.endsWith("/sobjects/User/describe")) {
    return json(route, USER_DESCRIBE);
  }
  if (path.endsWith("/sobjects/PermissionSet/describe")) {
    return json(route, PERMISSION_SET_DESCRIBE);
  }
  if (path.endsWith("/sobjects/") && method === "GET") {
    return json(route, {sobjects: [{name: "Account", label: "Account", layoutable: true, queryable: true, custom: false}]});
  }
  if (path.includes("/query")) {
    const soql = url.searchParams.get("q") || "";
    org.queries.push(soql);
    const records = queryRecords(org, soql);
    return json(route, {totalSize: records.length, done: true, records});
  }
  if (path.endsWith("/composite/sobjects")) {
    if (method === "DELETE") {
      const ids = (url.searchParams.get("ids") || "").split(",").filter(Boolean);
      org.writes.push({api: "rest", method, ids});
      org.permissionSetAssignments = org.permissionSetAssignments.filter(a => !ids.includes(a.Id));
      org.groupMembers = org.groupMembers.filter(m => !ids.includes(m.Id));
      return json(route, ids.map(id => ({id, success: true, errors: []})));
    }
    const records = JSON.parse(request.postData() || "{}").records || [];
    const type = records[0]?.attributes?.type;
    org.writes.push({api: "rest", method, type, records});
    return json(route, records.map(r => {
      if (method === "PATCH") {
        return {id: r.Id, success: true, errors: []};
      }
      if (type === "User") {
        const id = newId(org, "005");
        org.users.push({...mockUser(id, r.FirstName || "New", r.LastName), ...r, Id: id});
        return {id, success: true, errors: []};
      }
      if (type === "PermissionSetAssignment") {
        if (org.permissionSetAssignments.some(a => a.AssigneeId === r.AssigneeId && a.PermissionSetId === r.PermissionSetId)) {
          return {success: false, errors: [{statusCode: "DUPLICATE_VALUE", message: "Already assigned"}]};
        }
        const id = newId(org, "0Pa");
        org.permissionSetAssignments.push({Id: id, AssigneeId: r.AssigneeId, PermissionSetId: r.PermissionSetId});
        return {id, success: true, errors: []};
      }
      if (type === "GroupMember") {
        const id = newId(org, "011");
        org.groupMembers.push({Id: id, UserOrGroupId: r.UserOrGroupId, GroupId: r.GroupId});
        return {id, success: true, errors: []};
      }
      return {id: newId(org, "a00"), success: true, errors: []};
    }));
  }
  return json(route, {totalSize: 0, done: true, records: []});
}

const soapEnvelope = body => `<?xml version="1.0" encoding="UTF-8"?>
<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/"><soapenv:Body>${body}</soapenv:Body></soapenv:Envelope>`;

/** SOAP create (with the welcome email header) and resetPassword. getUserInfo is left to the shared mock. */
async function handleSoap(org, route) {
  const body = route.request().postData() || "";
  if (/<create>/.test(body)) {
    const value = name => new RegExp(`<${name}>([^<]*)</${name}>`).exec(body)?.[1];
    const id = newId(org, "005");
    org.users.push({...mockUser(id, value("FirstName") || "New", value("LastName")), Username: value("Username"), Id: id});
    org.writes.push({api: "soap", operation: "create", body});
    await route.fulfill({status: 200,
      contentType: "text/xml",
      body: soapEnvelope(`<createResponse><result><id>${id}</id><success>true</success></result></createResponse>`)});
    return true;
  }
  if (/<resetPassword>/.test(body)) {
    org.writes.push({api: "soap", operation: "resetPassword", body});
    await route.fulfill({status: 200,
      contentType: "text/xml",
      body: soapEnvelope("<resetPasswordResponse><result><password>Temp-Password-1</password></result></resetPasswordResponse>")});
    return true;
  }
  return false;
}

// ── Page tests ────────────────────────────────────────────────────────────────

test.describe("User Console", () => {
  const {mockHost, mockToken, apiVersion} = TEST_CONSTANTS;
  let org;

  // These tests create and remove users, so they never run against a real org.
  test.skip(!TEST_CONSTANTS.mockEnabled, "User Console page tests change users and only run against the mock");
  test.setTimeout(15000);

  test.beforeEach(async ({context}) => {
    org = createMockOrg();

    await injectSessionData(context, {host: mockHost, token: mockToken, version: apiVersion});

    await context.route("**/*", async route => {
      const url = route.request().url();
      if (!url.includes(mockHost)) {
        await route.continue();
        return;
      }
      if (url.includes("/services/Soap/")) {
        if (await handleSoap(org, route)) {
          return;
        }
        // getUserInfo and anything else SOAP
        if (await routeMock(route, mockHost)) {
          return;
        }
      }
      if (url.includes("/services/data/")) {
        await handleRest(org, route);
        return;
      }
      await route.continue();
    });
  });

  async function openUserConsole(page, extensionId, query = "") {
    await page.goto(`chrome-extension://${extensionId}/user-console.html?host=${mockHost}${query}`);
    await expect(page.getByRole("tab", {name: "Create", exact: true})).toBeVisible();
  }

  async function openTab(page, name) {
    await page.getByRole("tab", {name, exact: true}).click();
    await expect(page.getByRole("tab", {name, exact: true})).toHaveAttribute("aria-selected", "true");
  }

  /** Types into a User Console lookup and picks the option with that text. */
  async function pick(page, inputId, text) {
    const input = page.locator(`#${inputId}`);
    await input.click();
    await input.fill(text);
    await page.locator(`#${inputId}-listbox [role='option']`, {hasText: text}).first().click();
  }

  // A cell in the new-users table (the Extra fields card has inputs with the same labels)
  function cell(page, label, row = 0) {
    return page.locator(`.uc-edit-table input[aria-label='${label}']`).nth(row);
  }

  async function setDefault(page, prefix, name, value) {
    await page.getByRole("button", {name: "Add column", exact: true}).click();
    const dialog = page.getByRole("dialog");
    await dialog.locator(`#${prefix}-default-${name}`).selectOption(value);
    await dialog.getByRole("button", {name: "Done", exact: true}).click();
  }

  async function review(page) {
    await page.getByRole("button", {name: "Review", exact: true}).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    return dialog;
  }

  // Fills one new user, with the required Business Unit, ready to review.
  async function fillNewUser(page, email) {
    await pick(page, "uc-create-profile", "Standard User");
    await cell(page, "Email").fill(email);
    await setDefault(page, "uc-create", "Business_Unit__c", "EMEA");
  }

  test("Load page with all tabs and org defaults", async ({page, extensionId}) => {
    await openUserConsole(page, extensionId);

    await expect(page).toHaveTitle(/User Console/);
    for (const tab of ["Create", "Clone", "Assign", "Remove", "Compare", "Who has access"]) {
      await expect(page.getByRole("tab", {name: tab, exact: true})).toBeVisible();
    }
    // New users default to the org's locale and Setup's approval email setting
    await expect(page.locator("#uc-create-TimeZoneSidKey")).toHaveValue("Europe/Paris");
    await expect(page.locator("#uc-create-approval-emails")).toHaveValue("approver");
    // The org's required custom field is asked for
    await expect(page.locator("th", {hasText: "Business Unit"})).toBeVisible();
  });

  test("Fill name, alias and nickname from the email", async ({page, extensionId}) => {
    await openUserConsole(page, extensionId);

    await cell(page, "Email").fill("ada.king@example.com");
    await expect(cell(page, "FirstName")).toHaveValue("Ada");
    await expect(cell(page, "LastName")).toHaveValue("King");
    await expect(cell(page, "Alias")).toHaveValue("aking");
    await expect(cell(page, "Nickname")).toHaveValue(/^User\d{16}$/);
    await expect(page.locator(".uc-status-text").first()).toHaveText("Not created");

    // A nickname you type is kept when the email changes
    await cell(page, "Nickname").fill("countess");
    await cell(page, "Email").fill("ada.byron@example.com");
    await expect(cell(page, "Nickname")).toHaveValue("countess");
    await expect(cell(page, "LastName")).toHaveValue("Byron");
  });

  test("Block review until the required field has a value", async ({page, extensionId}) => {
    await openUserConsole(page, extensionId);
    await pick(page, "uc-create-profile", "Standard User");
    await cell(page, "Email").fill("ada.king@example.com");

    const dialog = await review(page);
    await expect(dialog).toContainText("Resolve before continuing");
    await expect(dialog.getByRole("button", {name: "Create 1 user"})).toBeDisabled();
    await expect(page.getByText("Business Unit is required.")).toBeVisible();
    await dialog.getByRole("button", {name: "Cancel", exact: true}).click();

    await setDefault(page, "uc-create", "Business_Unit__c", "EMEA");
    const ready = await review(page);
    await expect(ready.getByRole("button", {name: "Create 1 user"})).toBeEnabled();
  });

  test("Create a user with a welcome email", async ({page, extensionId}) => {
    await openUserConsole(page, extensionId);
    await fillNewUser(page, "ada.king@example.com");

    const dialog = await review(page);
    await expect(dialog).toContainText("Salesforce emails the new user a link to set their password");
    await expect(dialog).toContainText("Emails will be sent from this sandbox");
    await dialog.getByRole("button", {name: "Create 1 user"}).click();

    await expect(dialog).toContainText("1 user created");
    // Created through SOAP with the email header, as Setup's "notify user" checkbox does
    const create = org.writes.find(w => w.operation === "create");
    expect(create.body).toContain("<triggerUserEmail>true</triggerUserEmail>");
    expect(create.body).toContain("<Username>ada.king@example.com</Username>");
    expect(create.body).toContain("<Business_Unit__c>EMEA</Business_Unit__c>");
    expect(org.writes.some(w => w.api === "rest" && w.type === "User")).toBe(false);

    await dialog.getByRole("button", {name: "Close", exact: true}).click();
    await expect(page.locator(".slds-badge", {hasText: "Created"})).toBeVisible();
  });

  test("Create a user without an email, then send a password reset", async ({page, extensionId}) => {
    await openUserConsole(page, extensionId);
    await page.locator("label[for='uc-create-notify']").click();
    await fillNewUser(page, "grace.hopper@example.com");

    const dialog = await review(page);
    await expect(dialog).toContainText("No emails are sent");
    await dialog.getByRole("button", {name: "Create 1 user"}).click();

    await expect(dialog).toContainText("created without a notification email");
    const insert = org.writes.find(w => w.api === "rest" && w.type === "User");
    expect(insert.records[0]).toMatchObject({Username: "grace.hopper@example.com", FirstName: "Grace", LastName: "Hopper", Business_Unit__c: "EMEA", IsActive: true});

    await dialog.getByRole("button", {name: "Send password reset email (1)"}).click();
    await expect(dialog).toContainText("Email sent");
    const reset = org.writes.find(w => w.operation === "resetPassword");
    expect(reset.body).toContain("<triggerUserEmail>true</triggerUserEmail>");
  });

  test("Add column disables fields that can't be set", async ({page, extensionId}) => {
    await openUserConsole(page, extensionId);
    await page.getByRole("button", {name: "Add column", exact: true}).click();
    await page.locator("#uc-create-modal-add-field").click();

    const options = page.locator("#uc-create-modal-add-field-listbox [role='option']");
    for (const apiName of ["IsActive", "Name (standard)", "Username"]) {
      await expect(options.filter({hasText: apiName}).first()).toHaveAttribute("aria-disabled", "true");
    }
    await expect(options.filter({hasText: "UserRole.Name"})).not.toHaveAttribute("aria-disabled", "true");
  });

  test("Profile and role by name override the left panel", async ({page, extensionId}) => {
    await openUserConsole(page, extensionId);
    await page.getByRole("button", {name: "Add column", exact: true}).click();
    await pick(page, "uc-create-modal-add-field", "Profile.Name");
    await pick(page, "uc-create-modal-add-field", "UserRole.Name");
    const dialog = page.getByRole("dialog");
    await dialog.locator("[id='uc-create-default-Profile.Name']").selectOption({label: "Standard User"});
    await dialog.locator("[id='uc-create-default-UserRole.Name']").selectOption({label: "CEO"});
    await dialog.locator("#uc-create-default-Business_Unit__c").selectOption("EMEA");
    await dialog.getByRole("button", {name: "Done", exact: true}).click();
    await cell(page, "Email").fill("ada.king@example.com");

    const confirm = await review(page);
    await confirm.getByRole("button", {name: "Create 1 user"}).click();
    await expect(confirm).toContainText("1 user created");

    const create = org.writes.find(w => w.operation === "create");
    expect(create.body).toContain(`<ProfileId>${ID.profile}</ProfileId>`);
    expect(create.body).toContain(`<UserRoleId>${ID.role}</UserRoleId>`);
  });

  test("Query lists only when they're first used", async ({page, extensionId}) => {
    await openUserConsole(page, extensionId);
    await expect(page.locator("#uc-create-TimeZoneSidKey")).toHaveValue("Europe/Paris");
    const count = object => org.queries.filter(q => new RegExp(`FROM ${object}\\b`).test(q)).length;
    for (const object of ["Profile", "UserRole", "PermissionSet", "PermissionSetGroup", "Group", "PackageLicense"]) {
      expect(count(object)).toBe(0);
    }

    await pick(page, "uc-create-profile", "Standard User");
    expect(count("Profile")).toBe(1);
    expect(count("UserRole")).toBe(0);
  });

  test("Paste users from a spreadsheet", async ({page, extensionId}) => {
    await openUserConsole(page, extensionId);

    await page.getByRole("button", {name: "Paste rows", exact: true}).click();
    const dialog = page.getByRole("dialog");
    await dialog.locator("textarea").fill("First Name\tLast Name\tEmail\tTitle\nGrace\tHopper\tgrace.hopper@example.com\tAdmiral\nAlan\tTuring\talan.turing@example.com\tScientist");
    await expect(dialog).toContainText("2 users found");
    await dialog.getByRole("button", {name: "Add 2 users"}).click();

    await expect(cell(page, "FirstName", 0)).toHaveValue("Grace");
    await expect(cell(page, "LastName", 1)).toHaveValue("Turing");
    // The Title column became an extra field
    await expect(page.locator("th", {hasText: "Title"})).toBeVisible();
    await expect(cell(page, "Title", 0)).toHaveValue("Admiral");
  });

  test("Clone loads the source user's settings and access", async ({page, extensionId}) => {
    await openUserConsole(page, extensionId);
    await openTab(page, "Clone");

    await pick(page, "uc-clone-source", "Ada Lovelace");

    await expect(page.locator(".slds-pill", {hasText: "Standard User"})).toBeVisible();
    await expect(page.locator(".slds-pill", {hasText: "CEO"})).toBeVisible();
    await expect(page.locator(".slds-pill", {hasText: "Sales PS"})).toBeVisible();
    await expect(page.locator(".slds-pill", {hasText: "All Sales"})).toBeVisible();
    await expect(page.locator("#uc-clone-approval-emails")).toHaveValue("delegate");
    await page.getByRole("button", {name: "Add column", exact: true}).click();
    await expect(page.locator("#uc-clone-default-Business_Unit__c")).toHaveValue("EMEA");
    await page.getByRole("dialog").getByRole("button", {name: "Done", exact: true}).click();
    await expect(page.getByRole("heading", {name: /User settings \(\d+ copied\)/})).toBeVisible();
  });

  test("Read each assignment object once", async ({page, extensionId}) => {
    await openUserConsole(page, extensionId);
    await openTab(page, "Clone");
    await pick(page, "uc-clone-source", "Ada Lovelace");
    await expect(page.locator(".slds-pill", {hasText: "All Sales"})).toBeVisible();

    for (const object of ["PermissionSetAssignment", "GroupMember"]) {
      expect(org.queries.filter(q => new RegExp(`FROM ${object}\\b`).test(q))).toHaveLength(1);
    }
  });

  test("Warn before leaving with users not yet created", async ({page, extensionId}) => {
    await openUserConsole(page, extensionId);
    const warns = () => page.evaluate(() => {
      const event = new Event("beforeunload", {cancelable: true});
      window.dispatchEvent(event);
      return event.defaultPrevented;
    });
    expect(await warns()).toBe(false);

    await cell(page, "Email").fill("ada.king@example.com");
    expect(await warns()).toBe(true);

    await cell(page, "Email").fill("");
    await cell(page, "FirstName").fill("");
    await cell(page, "LastName").fill("");
    expect(await warns()).toBe(false);
  });

  test("Assign skips access a user already has", async ({page, extensionId}) => {
    await openUserConsole(page, extensionId);
    await openTab(page, "Assign");

    await pick(page, "uc-assign-access-ps", "Sales PS");
    await pick(page, "uc-assign-users-search", "Ada Lovelace");
    await pick(page, "uc-assign-users-search", "Bob Builder");

    const dialog = await review(page);
    await dialog.getByRole("button", {name: "Assign to 2 users"}).click();
    await expect(dialog).toContainText("1 done, 1 skipped");

    // Only Bob was sent; Ada already had the permission set
    const insert = org.writes.find(w => w.type === "PermissionSetAssignment");
    expect(insert.records).toHaveLength(1);
    expect(insert.records[0]).toMatchObject({AssigneeId: ID.bob, PermissionSetId: ID.salesPs});
  });

  test("Remove access, then undo from the banner", async ({page, extensionId}) => {
    await openUserConsole(page, extensionId);
    await openTab(page, "Remove");

    await pick(page, "uc-remove-users-search", "Ada Lovelace");
    await pick(page, "uc-remove-access-ps", "Sales PS");

    const dialog = await review(page);
    await expect(dialog).toContainText("Removes 1 permission set assignment");
    await dialog.getByRole("button", {name: "Remove 1 assignment"}).click();
    await expect(dialog.getByRole("button", {name: "Undo this removal (1)"})).toBeVisible();
    expect(org.permissionSetAssignments.some(a => a.AssigneeId === ID.ada)).toBe(false);
    await dialog.getByRole("button", {name: "Close", exact: true}).click();

    // The banner keeps the removal so it can be undone later
    await expect(page.getByText("Last removal can be undone")).toBeVisible();
    await page.getByRole("button", {name: "Undo", exact: true}).click();
    const undo = page.getByRole("dialog");
    await expect(undo).toContainText("Restores 1 assignment");
    await undo.getByRole("button", {name: "Restore", exact: true}).click();

    await expect(page.getByRole("dialog")).toContainText("1 done");
    expect(org.permissionSetAssignments.some(a => a.AssigneeId === ID.ada && a.PermissionSetId === ID.salesPs)).toBe(true);
    await page.getByRole("dialog").getByRole("button", {name: "Close", exact: true}).click();
    await expect(page.getByText("Last removal can be undone")).toHaveCount(0);
  });

  test("Compare users and copy the difference", async ({page, extensionId}) => {
    await openUserConsole(page, extensionId);
    await openTab(page, "Compare");

    await pick(page, "uc-compare-users-search", "Ada Lovelace");
    await pick(page, "uc-compare-users-search", "Bob Builder");

    const matrix = page.locator(".uc-matrix");
    await expect(matrix).toContainText("Sales PS");
    await expect(matrix).toContainText("All Sales");
    await expect(matrix.locator(".uc-diff").first()).toBeVisible();

    await page.getByRole("button", {name: /Copy .*access to others \(2\)/}).click();

    // Assign opens with Bob and the access he's missing
    await expect(page.getByRole("tab", {name: "Assign", exact: true})).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("heading", {name: "Users (1)"})).toBeVisible();
    await expect(page.getByRole("link", {name: "Bob Builder"})).toBeVisible();
    await expect(page.locator(".slds-pill", {hasText: "Sales PS"})).toBeVisible();
    await expect(page.locator(".slds-pill", {hasText: "All Sales"})).toBeVisible();
  });

  test("Who has access with one and with all of several items", async ({page, extensionId}) => {
    await openUserConsole(page, extensionId);
    await openTab(page, "Who has access");

    await pick(page, "uc-lookup-items-ps", "Sales PS");
    await page.getByRole("button", {name: "Find users"}).click();
    await expect(page.getByRole("heading", {name: "1 user with permission set Sales PS"})).toBeVisible();
    await expect(page.getByRole("link", {name: "Ada Lovelace"})).toBeVisible();

    // Nobody has both permission sets
    await pick(page, "uc-lookup-items-ps", "Service PS");
    await page.locator("label[for='uc-lookup-match-all']").click();
    await page.getByRole("button", {name: "Find users"}).click();
    await expect(page.getByText("No users found")).toBeVisible();
  });

  test("Hide the left panel and collapse a card", async ({page, extensionId}) => {
    await openUserConsole(page, extensionId);

    await page.getByRole("button", {name: "Hide panel"}).click();
    await expect(page.locator(".uc-panel-summary")).toContainText("No profile");
    await expect(page.locator("#uc-create-profile")).toBeHidden();
    await page.getByRole("button", {name: "Show panel"}).click();
    await expect(page.locator("#uc-create-profile")).toBeVisible();

    await page.getByRole("button", {name: "Profile, role and locale"}).click();
    await expect(page.locator(".uc-card-summary", {hasText: "No profile"})).toBeVisible();
    await expect(page.locator("#uc-create-profile")).toHaveCount(0);

    // Hiding and showing the panel keeps the card collapsed
    await page.getByRole("button", {name: "Hide panel"}).click();
    await page.getByRole("button", {name: "Show panel"}).click();
    await expect(page.locator(".uc-card-summary", {hasText: "No profile"})).toBeVisible();
    await expect(page.locator("#uc-create-profile")).toHaveCount(0);
  });

  test("Open a tab with a user from the link", async ({page, extensionId}) => {
    await openUserConsole(page, extensionId, `&tab=assign&userIds=${ID.bob}`);

    await expect(page.getByRole("tab", {name: "Assign", exact: true})).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("link", {name: "Bob Builder"})).toBeVisible();
  });
});

// ── Popup ─────────────────────────────────────────────────────────────────────

test.describe("User Console in the popup", () => {
  const {mockHost, mockToken, apiVersion} = TEST_CONSTANTS;

  test.beforeEach(async ({context}) => {
    await injectSessionData(context, {host: mockHost, token: mockToken, version: apiVersion});
    await context.route("**/*", async route => {
      if (!TEST_CONSTANTS.mockEnabled) {
        await route.continue();
        return;
      }
      if (await routeMock(route, mockHost)) {
        return;
      }
      await route.continue();
    });
  });

  async function openPopup(page, extensionId) {
    await page.goto(`chrome-extension://${extensionId}/test-popup.html?host=${mockHost}`);
    await page.locator(".insext-btn").click();
    const popup = page.frameLocator(".insext-popup");
    await expect(popup.locator("#root")).toBeVisible();
    return popup;
  }

  test("User Console button links to the page", async ({page, extensionId}) => {
    const popup = await openPopup(page, extensionId);

    const button = popup.locator("a:has-text('User Console')");
    await expect(button).toBeVisible();
    await expect(button).toHaveText("User Console (q)");
    expect(await button.getAttribute("href")).toContain("user-console.html");
  });

  test("q shortcut opens User Console", async ({page, extensionId}) => {
    const popup = await openPopup(page, extensionId);
    await expect(popup.locator("a:has-text('User Console')")).toBeVisible();

    await popup.locator("body").press("q");
    await page.waitForURL(/user-console\.html/, {timeout: 5000});
  });
});

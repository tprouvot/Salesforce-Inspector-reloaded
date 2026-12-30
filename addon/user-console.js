/* global React ReactDOM */
/* global initButton */
import {sfConn, apiVersion} from "./inspector.js";
import {PageHeader} from "./components/PageHeader.js";
import ConfirmModal from "./components/ConfirmModal.js";
import Toast from "./components/Toast.js";
import {UserInfoModel, applyProductionStyling, isProductionOrg, downloadCsvFile, readFromClipboard} from "./utils.js";

const h = React.createElement;

const api = () => `/services/data/v${apiVersion}`;

function plural(n, word, pluralWord) {
  return `${n} ${n === 1 ? word : (pluralWord || word + "s")}`;
}

const CHUNK_IDS = 200;
const CHUNK_DML = 200; // sObject Collections limit

const CATEGORIES = {
  ps: {
    key: "ps",
    label: "Permission sets",
    singular: "permission set",
    sobject: "PermissionSetAssignment",
    userField: "AssigneeId",
    itemField: "PermissionSetId",
    where: "PermissionSetGroupId = null AND PermissionSet.IsOwnedByProfile = false"
  },
  psg: {
    key: "psg",
    label: "Permission set groups",
    singular: "permission set group",
    sobject: "PermissionSetAssignment",
    userField: "AssigneeId",
    itemField: "PermissionSetGroupId",
    where: "PermissionSetGroupId != null"
  },
  psl: {
    key: "psl",
    label: "Permission set licenses",
    singular: "permission set license",
    sobject: "PermissionSetLicenseAssign",
    userField: "AssigneeId",
    itemField: "PermissionSetLicenseId",
    where: null
  },
  group: {
    key: "group",
    label: "Public groups",
    singular: "public group",
    sobject: "GroupMember",
    userField: "UserOrGroupId",
    itemField: "GroupId",
    where: "Group.Type = 'Regular'"
  },
  queue: {
    key: "queue",
    label: "Queues",
    singular: "queue",
    sobject: "GroupMember",
    userField: "UserOrGroupId",
    itemField: "GroupId",
    where: "Group.Type = 'Queue'"
  },
  pkg: {
    key: "pkg",
    label: "Managed package licenses",
    singular: "package license",
    sobject: "UserPackageLicense",
    userField: "UserId",
    itemField: "PackageLicenseId",
    where: null
  }
};

const CATEGORY_ORDER = ["ps", "psg", "psl", "group", "queue", "pkg"];
// Licenses first, so permission sets that depend on them can be assigned.
const ASSIGN_ORDER = ["psl", "pkg", "ps", "psg", "group", "queue"];
// Permission sets before their licenses, otherwise the license removal fails.
const REMOVE_ORDER = ["ps", "psg", "group", "queue", "pkg", "psl"];

function emptyBundle() {
  return {ps: [], psg: [], psl: [], group: [], queue: [], pkg: []};
}

function bundleSize(bundle) {
  return CATEGORY_ORDER.reduce((n, c) => n + (bundle[c]?.length || 0), 0);
}

function soqlString(value) {
  return "'" + String(value).replace(/\\/g, "\\\\").replace(/'/g, "\\'") + "'";
}

function chunk(array, size) {
  const out = [];
  for (let i = 0; i < array.length; i += size) {
    out.push(array.slice(i, i + size));
  }
  return out;
}

async function queryAll(soql, {tooling = false} = {}) {
  let url = `${api()}/${tooling ? "tooling/" : ""}query/?q=${encodeURIComponent(soql)}`;
  const records = [];
  while (url) {
    const res = await sfConn.rest(url);
    records.push(...res.records);
    url = res.done ? null : res.nextRecordsUrl;
  }
  return records;
}

async function queryIn(values, build, size = CHUNK_IDS) {
  const unique = [...new Set(values.filter(Boolean))];
  const records = [];
  for (const part of chunk(unique, size)) {
    const inList = part.map(soqlString).join(",");
    records.push(...await queryAll(build(inList)));
  }
  return records;
}

function to18(id) {
  if (!id || id.length !== 15) {
    return id;
  }
  let suffix = "";
  for (let block = 0; block < 3; block++) {
    let flags = 0;
    for (let i = 0; i < 5; i++) {
      const c = id.charAt((block * 5) + i);
      if (c >= "A" && c <= "Z") {
        flags += 1 << i;
      }
    }
    suffix += "ABCDEFGHIJKLMNOPQRSTUVWXYZ012345".charAt(flags);
  }
  return id + suffix;
}

function errorText(errors) {
  return (errors || []).map(e => (e.statusCode ? e.statusCode + ": " : "") + e.message
    + (e.fields?.length ? ` (${e.fields.join(", ")})` : "")).join("; ") || "Unknown error";
}

function available(total, used) {
  if (total == null || total < 0) {
    return Infinity;
  }
  return Math.max(0, total - (used || 0));
}

function seatsText(total, used) {
  if (total == null || total < 0) {
    return "Unlimited";
  }
  return `${available(total, used)} of ${total} available`;
}

const DATA_LOADERS = {
  profiles: async ref => {
    const profiles = await queryAll("SELECT Id, Name, UserLicenseId, UserLicense.Name, UserType FROM Profile ORDER BY Name");
    for (const p of profiles) {
      ref.profiles.set(p.Id, {id: p.Id, label: p.Name, sub: p.UserLicense?.Name || "", licenseId: p.UserLicenseId, userType: p.UserType, raw: p});
    }
  },
  roles: async ref => {
    const roles = await queryAll("SELECT Id, Name, DeveloperName, ParentRoleId FROM UserRole WHERE PortalType = 'None' ORDER BY Name");
    for (const r of roles) {
      ref.roles.set(r.Id, {id: r.Id, label: r.Name, sub: r.DeveloperName, raw: r});
    }
  },
  userLicenses: async ref => {
    for (const l of await queryAll("SELECT Id, Name, MasterLabel, TotalLicenses, UsedLicenses, Status FROM UserLicense")) {
      ref.userLicenses.set(l.Id, l);
    }
  },
  psl: async ref => {
    const psls = await queryAll("SELECT Id, MasterLabel, DeveloperName, TotalLicenses, UsedLicenses, Status, ExpirationDate FROM PermissionSetLicense ORDER BY MasterLabel");
    for (const l of psls) {
      ref.items.psl.set(l.Id, {
        id: l.Id,
        label: l.MasterLabel,
        sub: seatsText(l.TotalLicenses, l.UsedLicenses),
        badge: l.Status && l.Status !== "Active" ? l.Status : null,
        available: available(l.TotalLicenses, l.UsedLicenses),
        raw: l
      });
    }
  },
  ps: async ref => {
    const [permSets] = await Promise.all([
      queryAll("SELECT Id, Name, Label, NamespacePrefix, LicenseId, Type, Description FROM PermissionSet WHERE IsOwnedByProfile = false AND PermissionSetGroupId = null ORDER BY Label"),
      // Only used to name each permission set's license, so a failure isn't fatal.
      Promise.allSettled([ensureData(ref, "userLicenses"), ensureData(ref, "psl")])
    ]);
    for (const ps of permSets) {
      const licenseLabel = ps.LicenseId
        ? (ref.userLicenses.get(ps.LicenseId)?.Name || ref.items.psl.get(ps.LicenseId)?.label || null)
        : null;
      ref.items.ps.set(ps.Id, {
        id: ps.Id,
        label: ps.Label,
        sub: (ps.NamespacePrefix ? ps.NamespacePrefix + "__" : "") + ps.Name + (licenseLabel ? " (" + licenseLabel + ")" : ""),
        badge: ps.Type === "Session" ? "Session" : null,
        licenseId: ps.LicenseId,
        raw: ps
      });
    }
  },
  psg: async ref => {
    const psgs = await queryAll("SELECT Id, DeveloperName, MasterLabel, NamespacePrefix, Status, Description FROM PermissionSetGroup ORDER BY MasterLabel");
    for (const g of psgs) {
      ref.items.psg.set(g.Id, {
        id: g.Id,
        label: g.MasterLabel,
        sub: (g.NamespacePrefix ? g.NamespacePrefix + "__" : "") + g.DeveloperName,
        badge: g.Status && g.Status !== "Updated" ? g.Status : null,
        raw: g
      });
    }
  },
  group: async ref => {
    const groups = await queryAll("SELECT Id, Name, DeveloperName, Type FROM Group WHERE Type IN ('Regular', 'Queue') ORDER BY Name");
    for (const g of groups) {
      const target = g.Type === "Queue" ? ref.items.queue : ref.items.group;
      target.set(g.Id, {id: g.Id, label: g.Name || g.DeveloperName, sub: g.DeveloperName, raw: g});
    }
  },
  pkg: async ref => {
    const packages = await queryAll("SELECT Id, NamespacePrefix, AllowedLicenses, UsedLicenses, Status, ExpirationDate FROM PackageLicense ORDER BY NamespacePrefix");
    for (const p of packages) {
      // Site-wide licenses (AllowedLicenses = -1) apply to everyone and can't be assigned.
      if (p.AllowedLicenses === -1) {
        continue;
      }
      ref.items.pkg.set(p.Id, {
        id: p.Id,
        label: p.NamespacePrefix || p.Id,
        sub: seatsText(p.AllowedLicenses, p.UsedLicenses),
        badge: p.Status && p.Status !== "Active" ? p.Status : null,
        available: available(p.AllowedLicenses, p.UsedLicenses),
        raw: p
      });
    }
  },
  permissions: async ref => {
    const [access] = await queryAll("SELECT PermissionsManageUsers, PermissionsAssignPermissionSets, PermissionsManageInternalUsers FROM UserPermissionAccess");
    if (access) {
      ref.permissions = {
        manageUsers: access.PermissionsManageUsers !== false || access.PermissionsManageInternalUsers === true,
        assignPermissionSets: access.PermissionsAssignPermissionSets !== false || access.PermissionsManageUsers === true,
        known: true
      };
    }
  }
};

const DATA_LABELS = {
  profiles: "Profiles",
  roles: "Roles",
  userLicenses: "User licenses",
  psl: "Permission set licenses",
  ps: "Permission sets",
  psg: "Permission set groups",
  group: "Groups and queues",
  pkg: "Package licenses",
  permissions: "Your permissions"
};

// Queues come from the same query as public groups.
const dataKey = key => key === "queue" ? "group" : key;

/** Fetches each list once. A failed fetch is forgotten, so the next call retries. */
function ensureData(ref, ...keys) {
  return Promise.all([...new Set(keys.map(dataKey))].map(key => {
    if (!ref.loads.has(key)) {
      delete ref.errors[key];
      ref.loads.set(key, DATA_LOADERS[key](ref).then(() => {
        ref.loaded.add(key);
        ref.onChange();
      }, err => {
        console.error(key, err);
        ref.loads.delete(key);
        ref.errors[key] = err.message;
        ref.onChange();
        throw err;
      }));
      ref.onChange();
    }
    return ref.loads.get(key);
  }));
}

/** For inputs: the failure is shown from ref.errors. */
function requestData(ref, ...keys) {
  if (ref) {
    ensureData(ref, ...keys).catch(() => {});
  }
}

function isLoaded(ref, key) {
  return !!ref?.loaded.has(dataKey(key));
}

function lookupState(ref, key) {
  return {
    loading: !!ref && ref.loads.has(dataKey(key)) && !isLoaded(ref, key),
    loadError: ref?.errors[dataKey(key)],
    onOpen: () => requestData(ref, key)
  };
}

// TODO: Cache the lists above per org with DataCache so later visits can reuse them.
// License seat counts must still be re-read at review.
async function loadReferenceData(userInfoPromise) {
  const currentUserPromise = (userInfoPromise
    ? Promise.resolve(userInfoPromise).then(info => info?.userId || null)
    : sfConn.soap(sfConn.wsdl(apiVersion, "Partner"), "getUserInfo", {}).then(info => info?.userId || null)
  ).then(userId => userId
    ? queryAll(`SELECT Id, Name, TimeZoneSidKey, LocaleSidKey, LanguageLocaleKey, EmailEncodingKey FROM User WHERE Id = ${soqlString(to18(userId))}`).then(r => r[0] || null)
    : null
  ).catch(err => {
    console.error("current user", err);
    return null;
  });

  const [userDescribe, orgRows, currentUser] = await Promise.all([
    sfConn.rest(`${api()}/sobjects/User/describe`),
    queryAll("SELECT DefaultLocaleSidKey, TimeZoneSidKey, LanguageLocaleKey FROM Organization").catch(() => [null]),
    currentUserPromise
  ]);

  const fieldsByName = new Map(userDescribe.fields.map(f => [f.name, f]));
  const org = orgRows[0] || null;
  // New users default to the org's locale settings, as in Setup. Email encoding has no org default, so it comes from you.
  const localeDefaults = {
    TimeZoneSidKey: org?.TimeZoneSidKey || currentUser?.TimeZoneSidKey || "",
    LocaleSidKey: org?.DefaultLocaleSidKey || currentUser?.LocaleSidKey || "",
    LanguageLocaleKey: org?.LanguageLocaleKey || currentUser?.LanguageLocaleKey || "",
    EmailEncodingKey: currentUser?.EmailEncodingKey || "UTF-8"
  };

  return {
    items: {ps: new Map(), psg: new Map(), psl: new Map(), group: new Map(), queue: new Map(), pkg: new Map()},
    profiles: new Map(),
    roles: new Map(),
    userLicenses: new Map(),
    userDescribe,
    fieldsByName,
    systemPermissionFields: null,
    systemPermissionFieldsPromise: null,
    currentUser,
    localeDefaults,
    permissions: {manageUsers: true, assignPermissionSets: true, known: false},
    loads: new Map(),
    loaded: new Set(),
    errors: {},
    onChange: () => {}
  };
}

async function ensureSystemPermissionFields(ref) {
  if (ref.systemPermissionFields) {
    return ref.systemPermissionFields;
  }
  if (!ref.systemPermissionFieldsPromise) {
    ref.systemPermissionFieldsPromise = sfConn.rest(`${api()}/sobjects/PermissionSet/describe`).then(describe => {
      const fields = (describe.fields || [])
        .filter(f => f.type === "boolean" && f.name.startsWith("Permissions"))
        .map(f => ({name: f.name, label: f.label}));
      ref.systemPermissionFields = fields;
      return fields;
    }).catch(err => {
      ref.systemPermissionFieldsPromise = null;
      throw err;
    });
  }
  return ref.systemPermissionFieldsPromise;
}

async function refreshLicenseCounts(ref, keys) {
  const read = (key, soql) => keys.includes(key) ? queryAll(soql) : [];
  const [userLicenses, psls, packages] = await Promise.all([
    read("userLicenses", "SELECT Id, TotalLicenses, UsedLicenses FROM UserLicense"),
    read("psl", "SELECT Id, TotalLicenses, UsedLicenses FROM PermissionSetLicense"),
    read("pkg", "SELECT Id, AllowedLicenses, UsedLicenses FROM PackageLicense")
  ]);
  for (const l of userLicenses) {
    const known = ref.userLicenses.get(l.Id);
    if (known) {
      known.TotalLicenses = l.TotalLicenses;
      known.UsedLicenses = l.UsedLicenses;
    }
  }
  for (const l of psls) {
    const item = ref.items.psl.get(l.Id);
    if (item) {
      item.available = available(l.TotalLicenses, l.UsedLicenses);
      item.sub = seatsText(l.TotalLicenses, l.UsedLicenses);
    }
  }
  for (const p of packages) {
    const item = ref.items.pkg.get(p.Id);
    if (item) {
      item.available = available(p.AllowedLicenses, p.UsedLicenses);
      item.sub = seatsText(p.AllowedLicenses, p.UsedLicenses);
    }
  }
}

function itemLabel(ref, category, id) {
  return ref.items[category]?.get(id)?.label || id;
}

const LOCALE_FIELDS = ["TimeZoneSidKey", "LocaleSidKey", "LanguageLocaleKey", "EmailEncodingKey"];

// Personal or identifying fields that never come from a source user.
const NEVER_COPY = new Set([
  "Username", "Email", "FirstName", "LastName", "MiddleName", "Suffix", "Alias", "CommunityNickname",
  "FederationIdentifier", "EmployeeNumber", "ProfileId", "UserRoleId", "IsActive", "ContactId", "AccountId",
  "IndividualId", "Phone", "MobilePhone", "Fax", "Extension", "Street", "City", "State", "PostalCode", "Country",
  "StateCode", "CountryCode", "Latitude", "Longitude", "GeocodeAccuracy", "AboutMe", "Signature", "SenderEmail",
  "SenderName", "OutOfOfficeMessage", "BadgeText", "PortalRole", "IsPortalSelfRegistered", "FullPhotoUrl",
  "SmallPhotoUrl", "MediumPhotoUrl", "BannerPhotoUrl", "IsProfilePhotoActive", ...LOCALE_FIELDS
]);

const PREFERENCE_FIELDS = new Set([
  "DigestFrequency", "DefaultGroupNotificationFrequency", "ReceivesInfoEmails", "ReceivesAdminInfoEmails",
  "ForecastEnabled", "StartDay", "EndDay"
]);
const JOB_FIELDS = new Set([
  "Title", "Department", "Division", "CompanyName", "ManagerId", "DelegatedApproverId", "CallCenterId",
  "CurrencyIsoCode", "DefaultCurrencyIsoCode"
]);

const FIELD_GROUPS = [
  {key: "features", label: "Feature licenses", hint: "Marketing User, Knowledge User, Service Cloud User and similar checkboxes"},
  {key: "prefs", label: "Preferences", hint: "Personal and email preferences, including setup and UI preferences"},
  {key: "job", label: "Job and manager", hint: "Title, department, manager, delegated approver, call center, currency"},
  {key: "custom", label: "Custom fields", hint: "Custom User fields that aren't unique or external IDs"},
  {key: "other", label: "Other settings", hint: "Remaining createable standard fields"}
];

function fieldGroupOf(name) {
  if (name.startsWith("UserPermissions")) {
    return "features";
  }
  if (name.startsWith("UserPreferences") || name.startsWith("EmailPreferences") || PREFERENCE_FIELDS.has(name)) {
    return "prefs";
  }
  if (JOB_FIELDS.has(name)) {
    return "job";
  }
  if (name.endsWith("__c")) {
    return "custom";
  }
  return "other";
}

function copyableUserFields(ref) {
  return ref.userDescribe.fields
    .filter(f => f.createable && !f.unique && !f.externalId && !f.calculated && !NEVER_COPY.has(f.name)
      && !["base64", "address", "location"].includes(f.type))
    .map(f => ({name: f.name, label: f.label, type: f.type, group: fieldGroupOf(f.name)}));
}

// Fields the Create/Clone grid and settings already set on every new user.
const SET_ON_CREATE = new Set([
  "Username", "Email", "FirstName", "LastName", "Alias", "CommunityNickname", "FederationIdentifier",
  "ProfileId", "UserRoleId", "IsActive", ...LOCALE_FIELDS
]);

function settableField(f) {
  return f.createable && !SET_ON_CREATE.has(f.name) && !f.calculated && !["base64", "address", "location"].includes(f.type);
}

/**
 * User fields Salesforce requires on insert that the page doesn't fill by itself,
 * for example a custom "Business Unit" field marked Required.
 * Fields made mandatory by validation rules or page layouts can't be detected here.
 */
function requiredUserFields(ref) {
  return (ref.userDescribe?.fields || [])
    .filter(f => settableField(f) && f.nillable === false && !f.defaultedOnCreate && f.type !== "boolean")
    .map(f => f.name);
}

const NAME_COLUMNS = {
  "Profile.Name": {items: "profiles", idField: "ProfileId"},
  "UserRole.Name": {items: "roles", idField: "UserRoleId"}
};
const PANEL_FIELDS = new Set([...Object.keys(NAME_COLUMNS), "ProfileId", "UserRoleId", ...LOCALE_FIELDS]);
const FIXED_FIELDS = new Map([
  ...["Username", "Email", "FirstName", "LastName", "Alias", "CommunityNickname", "FederationIdentifier"].map(n => [n, "In table"]),
  ["IsActive", "Always active"]
]);

function columnMeta(ref, name) {
  const column = NAME_COLUMNS[name];
  if (!ref || !column) {
    return ref?.fieldsByName.get(name);
  }
  const items = [...ref[column.items].values()];
  const isDuplicate = item => items.some(o => o !== item && o.label === item.label);
  return {
    name,
    label: name,
    type: "picklist",
    createable: true,
    loading: !isLoaded(ref, column.items) && !ref.errors[column.items],
    picklistValues: items.map(o => ({value: o.id, label: isDuplicate(o) ? `${o.label} (${o.sub})` : o.label, active: true}))
  };
}

function nameToId(ref, name, value) {
  const items = [...ref[NAME_COLUMNS[name].items].values()];
  const lower = value.toLowerCase();
  const byId = items.find(o => o.id === value || (value.length === 15 && o.id.startsWith(value)) || o.raw.DeveloperName?.toLowerCase() === lower);
  const byName = items.filter(o => o.label.toLowerCase() === lower);
  return byId?.id || (byName.length === 1 ? byName[0].id : value);
}

function extraFieldOptions(ref) {
  const fields = (ref.userDescribe?.fields || []).map(f => {
    const blocked = FIXED_FIELDS.get(f.name)
      || (!f.createable || f.calculated ? "Read-only" : null)
      || (["base64", "address", "location"].includes(f.type) ? "Not supported" : null);
    return {id: f.name, label: f.label, sub: f.name + (f.custom ? "" : " (standard)"), badge: blocked, disabled: !!blocked};
  });
  const names = Object.entries(NAME_COLUMNS).map(([name, c]) => ({id: name, label: name, sub: "Sets " + c.idField + " by name"}));
  return [...fields, ...names].sort((a, b) => !!a.disabled - !!b.disabled || a.label.localeCompare(b.label));
}

function coerceFieldValue(field, raw) {
  if (raw === null || raw === undefined) {
    return raw;
  }
  if (typeof raw !== "string") {
    return raw;
  }
  const v = raw.trim();
  if (!field) {
    return v;
  }
  switch (field.type) {
    case "boolean":
      return /^(true|yes|y|1|x)$/i.test(v);
    case "int":
      return v === "" ? null : parseInt(v, 10);
    case "double": case "currency": case "percent":
      return v === "" ? null : Number(v.replace(",", "."));
    default:
      return v;
  }
}

function isBlank(v) {
  return v === null || v === undefined || (typeof v === "string" && v.trim() === "");
}

function picklistOptions(ref, fieldName) {
  const f = ref.fieldsByName.get(fieldName);
  return (f?.picklistValues || []).filter(v => v.active).map(v => ({value: v.value, label: v.label}));
}

const USER_BASE_FIELDS = [
  "Id", "Name", "FirstName", "LastName", "Username", "Email", "Alias", "IsActive", "UserType",
  "ProfileId", "Profile.Name", "Profile.UserLicenseId", "UserRoleId", "UserRole.Name",
  "ManagerId", "Manager.Name", "LastLoginDate", "FederationIdentifier", "CreatedDate",
  ...LOCALE_FIELDS
];

function userOption(u) {
  return {
    id: u.Id,
    label: u.Name,
    sub: u.Username + (u.Profile?.Name ? " (" + u.Profile.Name + ")" : ""),
    badge: u.IsActive === false ? "Inactive" : null,
    raw: u
  };
}

async function searchUsers(term, {includeInactive = true, limit = 25} = {}) {
  const t = term.trim();
  if (!t) {
    return [];
  }
  const fields = "Id, Name, Username, Email, IsActive, Alias, Profile.Name, UserRole.Name, UserType";
  let where;
  if (/^005[a-zA-Z0-9]{12}([a-zA-Z0-9]{3})?$/.test(t)) {
    where = `Id = ${soqlString(t)}`;
  } else {
    // soqlString escapes backslashes, so wildcards in the term are left as-is (they only widen the match).
    const like = soqlString("%" + t + "%");
    where = `(Name LIKE ${like} OR Username LIKE ${like} OR Email LIKE ${like} OR Alias LIKE ${like})`;
  }
  if (!includeInactive) {
    where += " AND IsActive = true";
  }
  const records = await queryAll(`SELECT ${fields} FROM User WHERE ${where} ORDER BY IsActive DESC, Name LIMIT ${limit}`);
  return records.map(userOption);
}

async function resolveUsers(lines) {
  const values = [...new Set(lines.map(l => l.trim()).filter(Boolean))];
  const ids = values.filter(v => /^005[a-zA-Z0-9]{12}([a-zA-Z0-9]{3})?$/.test(v)).map(to18);
  const names = values.filter(v => !/^005/.test(v));
  const fields = "Id, Name, Username, Email, IsActive, Alias, Profile.Name, UserRole.Name, UserType";
  const found = [
    ...await queryIn(ids, inList => `SELECT ${fields} FROM User WHERE Id IN (${inList})`),
    ...await queryIn(names, inList => `SELECT ${fields} FROM User WHERE Username IN (${inList}) OR Email IN (${inList})`)
  ];
  const byId = new Map(found.map(u => [u.Id, u]));
  const matched = new Set();
  for (const u of byId.values()) {
    matched.add(u.Id);
    matched.add(u.Id.slice(0, 15));
    matched.add(u.Username.toLowerCase());
    if (u.Email) {
      matched.add(u.Email.toLowerCase());
    }
  }
  const missing = values.filter(v => !matched.has(v) && !matched.has(v.toLowerCase()) && !matched.has(to18(v)));
  return {users: [...byId.values()].map(userOption), missing};
}

async function loadUsers(userIds, extraFields = []) {
  const fields = [...new Set([...USER_BASE_FIELDS, ...extraFields])].join(", ");
  const records = await queryIn(userIds.map(to18), inList => `SELECT ${fields} FROM User WHERE Id IN (${inList})`, 100);
  return new Map(records.map(u => [u.Id, u]));
}

// Categories that live on the same object, read with one query when both are wanted.
const MERGED_ASSIGNMENTS = [
  {
    keys: ["ps", "psg"],
    sobject: "PermissionSetAssignment",
    userField: "AssigneeId",
    fields: ["PermissionSetId", "PermissionSetGroupId"],
    where: "(PermissionSetGroupId != null OR PermissionSet.IsOwnedByProfile = false)",
    keyOf: r => r.PermissionSetGroupId ? "psg" : "ps"
  },
  {
    keys: ["group", "queue"],
    sobject: "GroupMember",
    userField: "UserOrGroupId",
    fields: ["GroupId", "Group.Type"],
    where: "Group.Type IN ('Regular', 'Queue')",
    keyOf: r => r.Group.Type === "Queue" ? "queue" : "group"
  }
];

/**
 * Loads assignments for many users at once.
 * Returns Map(userId -> {ps: Map(itemId -> assignmentId), psg: ..., ...}).
 */
async function loadAssignments(userIds, categories = CATEGORY_ORDER) {
  const ids = [...new Set(userIds.map(to18))];
  const result = new Map(ids.map(id => [id, emptyAssignmentMap()]));
  const single = new Set(categories);
  const queries = [];
  for (const merged of MERGED_ASSIGNMENTS) {
    if (merged.keys.every(key => single.has(key))) {
      merged.keys.forEach(key => single.delete(key));
      queries.push(merged);
    }
  }
  for (const key of single) {
    const {sobject, userField, itemField, where} = CATEGORIES[key];
    queries.push({sobject, userField, fields: [itemField], where, keyOf: () => key});
  }
  await Promise.all(queries.map(async ({sobject, userField, fields, where, keyOf}) => {
    const records = await queryIn(ids, inList =>
      `SELECT Id, ${userField}, ${fields.join(", ")} FROM ${sobject} WHERE ${userField} IN (${inList})${where ? " AND " + where : ""}`
    );
    for (const r of records) {
      const key = keyOf(r);
      result.get(r[userField])?.[key].set(r[CATEGORIES[key].itemField], r.Id);
    }
  }));
  return result;
}

function emptyAssignmentMap() {
  return {ps: new Map(), psg: new Map(), psl: new Map(), group: new Map(), queue: new Map(), pkg: new Map()};
}

async function loadFrozenState(userIds) {
  const records = await queryIn(userIds.map(to18), inList => `SELECT Id, UserId, IsFrozen FROM UserLogin WHERE UserId IN (${inList})`);
  return new Map(records.map(r => [r.UserId, r]));
}

/**
 * Full access snapshots for one or more users.
 * withFields: also load every copyable User field (needed for Clone and Compare settings).
 */
async function loadSnapshots(userIds, ref, {withFields = false} = {}) {
  const fieldNames = withFields ? copyableUserFields(ref).map(f => f.name) : [];
  const [users, assignments, frozen] = await Promise.all([
    loadUsers(userIds, fieldNames),
    loadAssignments(userIds),
    loadFrozenState(userIds).catch(() => new Map())
  ]);
  const snapshots = new Map();
  for (const [id, user] of users) {
    snapshots.set(id, {
      user,
      assignments: assignments.get(id) || emptyAssignmentMap(),
      frozen: frozen.get(id)?.IsFrozen === true
    });
  }
  return snapshots;
}

function bundleFromSnapshot(snapshot, ref) {
  const bundle = emptyBundle();
  for (const key of CATEGORY_ORDER) {
    // Only keep items we know about (e.g. site-wide package licenses are skipped).
    bundle[key] = [...snapshot.assignments[key].keys()].filter(id => ref.items[key].has(id));
  }
  return bundle;
}

function itemApiName(ref, key, id) {
  const raw = ref?.items[key]?.get(id)?.raw;
  if (!raw) {
    return "";
  }
  const name = raw.DeveloperName || raw.Name || "";
  if (raw.NamespacePrefix) {
    return name ? `${raw.NamespacePrefix}__${name}` : raw.NamespacePrefix;
  }
  return name;
}

/**
 * Merges system and object permissions across the profile, permission sets and permission set groups
 * of each user. Every permission keeps the list of sources that grant it.
 */
async function loadEffectivePermissions(userIds, ref) {
  const ids = userIds.map(to18);
  const psa = await queryIn(ids, inList =>
    `SELECT AssigneeId, PermissionSetId, PermissionSet.Label, PermissionSet.IsOwnedByProfile, PermissionSet.Profile.Name, PermissionSetGroupId, PermissionSetGroup.MasterLabel FROM PermissionSetAssignment WHERE AssigneeId IN (${inList})`
  );
  const sourceLabel = new Map();
  const psByUser = new Map(ids.map(id => [id, new Set()]));
  for (const a of psa) {
    psByUser.get(a.AssigneeId)?.add(a.PermissionSetId);
    let label;
    if (a.PermissionSet?.IsOwnedByProfile) {
      label = "Profile: " + (a.PermissionSet.Profile?.Name || a.PermissionSetId);
    } else if (a.PermissionSetGroupId) {
      label = "Group: " + (a.PermissionSetGroup?.MasterLabel || a.PermissionSetGroupId);
    } else {
      label = "Permission set: " + (a.PermissionSet?.Label || a.PermissionSetId);
    }
    sourceLabel.set(a.PermissionSetId, label);
  }
  const psIds = [...sourceLabel.keys()];

  // System permissions: split fields so the query URL stays short.
  const systemPermissionFields = await ensureSystemPermissionFields(ref);
  const permFields = systemPermissionFields.map(f => f.name);
  const grantedByPs = new Map(psIds.map(id => [id, new Set()]));
  for (const fieldPart of chunk(permFields, 120)) {
    const records = await queryIn(psIds, inList => `SELECT Id, ${fieldPart.join(", ")} FROM PermissionSet WHERE Id IN (${inList})`, 100);
    for (const r of records) {
      for (const f of fieldPart) {
        if (r[f] === true) {
          grantedByPs.get(r.Id)?.add(f);
        }
      }
    }
  }

  const objectRecords = await queryIn(psIds, inList =>
    `SELECT ParentId, SobjectType, PermissionsRead, PermissionsCreate, PermissionsEdit, PermissionsDelete, PermissionsViewAllRecords, PermissionsModifyAllRecords FROM ObjectPermissions WHERE ParentId IN (${inList})`
  );
  const objectsByPs = new Map();
  for (const r of objectRecords) {
    if (!objectsByPs.has(r.ParentId)) {
      objectsByPs.set(r.ParentId, []);
    }
    objectsByPs.get(r.ParentId).push(r);
  }

  const system = new Map();
  const objects = new Map();
  for (const userId of ids) {
    const sys = new Map();
    const obj = new Map();
    for (const psId of psByUser.get(userId) || []) {
      const src = sourceLabel.get(psId);
      for (const perm of grantedByPs.get(psId) || []) {
        if (!sys.has(perm)) {
          sys.set(perm, []);
        }
        sys.get(perm).push(src);
      }
      for (const r of objectsByPs.get(psId) || []) {
        if (!obj.has(r.SobjectType)) {
          obj.set(r.SobjectType, {read: [], create: [], edit: [], delete: [], viewAll: [], modifyAll: []});
        }
        const o = obj.get(r.SobjectType);
        if (r.PermissionsRead) {
          o.read.push(src);
        }
        if (r.PermissionsCreate) {
          o.create.push(src);
        }
        if (r.PermissionsEdit) {
          o.edit.push(src);
        }
        if (r.PermissionsDelete) {
          o.delete.push(src);
        }
        if (r.PermissionsViewAllRecords) {
          o.viewAll.push(src);
        }
        if (r.PermissionsModifyAllRecords) {
          o.modifyAll.push(src);
        }
      }
    }
    system.set(userId, sys);
    objects.set(userId, obj);
  }
  return {system, objects, psByUser, sourceLabel};
}

async function loadFieldPermissions(effective, sobjectType) {
  const psIds = [...effective.sourceLabel.keys()];
  const records = await queryIn(psIds, inList =>
    `SELECT ParentId, Field, PermissionsRead, PermissionsEdit FROM FieldPermissions WHERE SobjectType = ${soqlString(sobjectType)} AND ParentId IN (${inList})`
  );
  const byPs = new Map();
  for (const r of records) {
    if (!byPs.has(r.ParentId)) {
      byPs.set(r.ParentId, []);
    }
    byPs.get(r.ParentId).push(r);
  }
  const result = new Map();
  for (const [userId, psSet] of effective.psByUser) {
    const fields = new Map();
    for (const psId of psSet) {
      const src = effective.sourceLabel.get(psId);
      for (const r of byPs.get(psId) || []) {
        if (!fields.has(r.Field)) {
          fields.set(r.Field, {read: [], edit: []});
        }
        if (r.PermissionsRead) {
          fields.get(r.Field).read.push(src);
        }
        if (r.PermissionsEdit) {
          fields.get(r.Field).edit.push(src);
        }
      }
    }
    result.set(userId, fields);
  }
  return result;
}

const LOOKUP_TYPES = [
  {key: "ps", label: "Permission set"},
  {key: "psg", label: "Permission set group"},
  {key: "psl", label: "Permission set license"},
  {key: "group", label: "Public group"},
  {key: "queue", label: "Queue"},
  {key: "pkg", label: "Package license"},
  {key: "profile", label: "Profile"},
  {key: "role", label: "Role"},
  {key: "systemPermission", label: "System permission"},
  {key: "objectPermission", label: "Object permission"}
];

const OBJECT_ACCESS_LEVELS = [
  {key: "PermissionsRead", label: "Read"},
  {key: "PermissionsCreate", label: "Create"},
  {key: "PermissionsEdit", label: "Edit"},
  {key: "PermissionsDelete", label: "Delete"},
  {key: "PermissionsViewAllRecords", label: "View all"},
  {key: "PermissionsModifyAllRecords", label: "Modify all"}
];

const LOOKUP_USER_FIELDS = "Id, Name, Username, Email, IsActive, Alias, Profile.Name, UserRole.Name, UserType, LastLoginDate";

async function usersForItem({type, item, accessLevel, activeOnly}) {
  const result = new Map();
  const add = (userId, source) => {
    if (!result.has(userId)) {
      result.set(userId, new Set());
    }
    if (source) {
      result.get(userId).add(source);
    }
  };
  const assigneeActive = activeOnly ? " AND Assignee.IsActive = true" : "";

  if (type === "profile" || type === "role") {
    const field = type === "profile" ? "ProfileId" : "UserRoleId";
    const users = await queryAll(`SELECT Id FROM User WHERE ${field} = ${soqlString(item.id)}${activeOnly ? " AND IsActive = true" : ""}`);
    users.forEach(u => add(u.Id, null));
  } else if (CATEGORIES[type]) {
    const c = CATEGORIES[type];
    const records = await queryAll(`SELECT ${c.userField} FROM ${c.sobject} WHERE ${c.itemField} = ${soqlString(item.id)}${c.where ? " AND " + c.where : ""}`);
    records.filter(r => String(r[c.userField]).startsWith("005")).forEach(r => add(r[c.userField], null));
  } else if (type === "systemPermission") {
    // item.id is a PermissionSet field name from describe, never user text.
    const records = await queryAll(
      `SELECT AssigneeId, PermissionSet.Label, PermissionSet.IsOwnedByProfile, PermissionSet.Profile.Name, PermissionSetGroup.MasterLabel FROM PermissionSetAssignment WHERE PermissionSet.${item.id} = true${assigneeActive}`
    );
    records.forEach(r => add(r.AssigneeId, assignmentSource(r)));
  } else if (type === "objectPermission") {
    const parents = await queryAll(
      `SELECT ParentId FROM ObjectPermissions WHERE SobjectType = ${soqlString(item.id)} AND ${accessLevel} = true`
    );
    const records = await queryIn(parents.map(p => p.ParentId), inList =>
      `SELECT AssigneeId, PermissionSet.Label, PermissionSet.IsOwnedByProfile, PermissionSet.Profile.Name, PermissionSetGroup.MasterLabel FROM PermissionSetAssignment WHERE PermissionSetId IN (${inList})${assigneeActive}`
    );
    records.forEach(r => add(r.AssigneeId, assignmentSource(r)));
  }
  return result;
}

/**
 * Users who have any (match = "any") or all (match = "all") of the given items.
 * items: [{id, label}]. Returns [{user, matched: [item labels], sources: [granted-by labels]}].
 */
async function findUsersWith({type, items, accessLevel, activeOnly, match = "any"}) {
  if (!items?.length) {
    return [];
  }
  const perItem = [];
  for (const item of items) {
    perItem.push({item, users: await usersForItem({type, item, accessLevel, activeOnly})});
  }
  let ids = [...new Set(perItem.flatMap(p => [...p.users.keys()]))];
  if (match === "all") {
    ids = ids.filter(id => perItem.every(p => p.users.has(id)));
  }
  if (!ids.length) {
    return [];
  }
  const users = await queryIn(ids, inList =>
    `SELECT ${LOOKUP_USER_FIELDS} FROM User WHERE Id IN (${inList})${activeOnly ? " AND IsActive = true" : ""} ORDER BY Name`
  );
  return users.map(user => {
    const hits = perItem.filter(p => p.users.has(user.Id));
    return {
      user,
      matched: hits.map(p => p.item.label),
      sources: [...new Set(hits.flatMap(p => [...p.users.get(user.Id)]))]
    };
  });
}

function assignmentSource(r) {
  if (r.PermissionSet?.IsOwnedByProfile) {
    return "Profile: " + (r.PermissionSet.Profile?.Name || "");
  }
  if (r.PermissionSetGroup?.MasterLabel) {
    return "Group: " + r.PermissionSetGroup.MasterLabel;
  }
  return r.PermissionSet?.Label ? "Permission set: " + r.PermissionSet.Label : "";
}

function sortSources(items) {
  const rank = s => s.startsWith("Profile: ") ? 0 : s.startsWith("Group: ") ? 1 : s.startsWith("Permission set: ") ? 2 : 3;
  return [...new Set(items)].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

let sobjectListCache = null;
async function loadSobjectNames() {
  if (!sobjectListCache) {
    const res = await sfConn.rest(`${api()}/sobjects/`);
    sobjectListCache = res.sobjects
      .filter(s => s.layoutable || s.custom || s.queryable)
      .map(s => ({id: s.name, label: s.label, sub: s.name}))
      .sort((a, b) => a.label.localeCompare(b.label));
  }
  return sobjectListCache;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function isValidEmail(value) {
  return EMAIL_RE.test(value || "");
}

function suggestAlias(firstName, lastName) {
  const base = ((firstName || "").charAt(0) + (lastName || "")).toLowerCase().normalize("NFD").replace(/[^a-z0-9]/g, "");
  return base.slice(0, 8) || "user";
}

/**
 * "prem.kumar@acme.com" -> {FirstName: "Prem", LastName: "Kumar"}.
 * Only for addresses shaped first.last, first_last or first-last; anything else returns null.
 */
function namesFromEmail(email) {
  const local = String(email || "").split("@")[0];
  const m = /^([a-zA-Z\u00C0-\u024F]+)[._-]([a-zA-Z\u00C0-\u024F]+)(?:[._-]?\d*)$/.exec(local);
  if (!m) {
    return null;
  }
  const cap = w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
  return {FirstName: cap(m[1]), LastName: cap(m[2])};
}

function suggestNickname(row) {
  if (!row.Email && !row.FirstName && !row.LastName) {
    return "";
  }
  if (/^User\d{16}$/.test(row.CommunityNickname)) {
    return row.CommunityNickname;
  }
  return "User" + Date.now() + String(Math.floor(Math.random() * 1000)).padStart(3, "0");
}

const nicknameBase = suggestNickname;

// "Receive Approval Request Emails" in Setup is two checkbox fields in the API.
const APPROVAL_EMAIL_FIELDS = {
  never: "UserPreferencesReceiveNoNotificationsAsApprover",
  delegate: "UserPreferencesReceiveNotificationsAsDelegatedApprover"
};

const APPROVAL_EMAIL_OPTIONS = [
  {value: "approver", label: "Only if I am an approver"},
  {value: "delegate", label: "If I am an approver or delegated approver"},
  {value: "never", label: "Never"}
];

function approvalEmailsSupported(ref) {
  return Object.values(APPROVAL_EMAIL_FIELDS).every(n => ref.fieldsByName?.get(n)?.createable);
}

function approvalEmailsFromUser(user) {
  if (user?.[APPROVAL_EMAIL_FIELDS.never]) {
    return "never";
  }
  return user?.[APPROVAL_EMAIL_FIELDS.delegate] ? "delegate" : "approver";
}

function approvalEmailsToFields(value) {
  return {
    [APPROVAL_EMAIL_FIELDS.never]: value === "never",
    [APPROVAL_EMAIL_FIELDS.delegate]: value === "delegate"
  };
}

/**
 * Required permission set licenses for the chosen permission sets and groups.
 * Returns Map(pslId -> [reason labels]).
 */
async function requiredLicenses(bundle, ref) {
  const required = new Map();
  const userLicenseNeeds = []; // [{licenseId, reason}]
  const note = (licenseId, reason) => {
    if (!licenseId) {
      return;
    }
    if (licenseId.startsWith("0PL")) {
      if (!required.has(licenseId)) {
        required.set(licenseId, []);
      }
      required.get(licenseId).push(reason);
    } else if (licenseId.startsWith("100")) {
      userLicenseNeeds.push({licenseId, reason});
    }
  };
  for (const id of bundle.ps) {
    const ps = ref.items.ps.get(id);
    note(ps?.licenseId, ps?.label || id);
  }
  if (bundle.psg.length) {
    const components = await queryIn(bundle.psg, inList =>
      `SELECT PermissionSetGroupId, PermissionSet.LicenseId, PermissionSet.Label FROM PermissionSetGroupComponent WHERE PermissionSetGroupId IN (${inList})`
    ).catch(() => []);
    for (const c of components) {
      const groupLabel = itemLabel(ref, "psg", c.PermissionSetGroupId);
      note(c.PermissionSet?.LicenseId, `${groupLabel} (${c.PermissionSet?.Label || "component"})`);
    }
  }
  return {required, userLicenseNeeds};
}

/**
 * Validates a provisioning job before anything is written.
 * rows: new users (Create / Clone), each {key, FirstName, LastName, Email, Username, Alias, ...}
 * targets: existing users (Assign, plus rows already created in an earlier run) as user records
 */
async function validateProvisioning({rows = [], targets = [], bundle, profileId, ref}) {
  const errors = [];
  const warnings = [];
  const info = [];
  const rowErrors = {};
  const generated = {};
  const rowError = (key, msg) => {
    (rowErrors[key] = rowErrors[key] || []).push(msg);
  };

  const newRows = rows.filter(r => !r.userId);
  const profileIdOf = row => row.extra?.ProfileId || profileId;
  const requiredFields = newRows.length ? requiredUserFields(ref) : [];
  const hasSets = bundle.ps.length > 0 || bundle.psg.length > 0;
  const needed = [...new Set([
    ...CATEGORY_ORDER.filter(key => bundle[key].length),
    ...(hasSets ? ["psl"] : []),
    ...(newRows.length ? ["profiles"] : [])
  ])];
  const seatLists = [
    ...(newRows.length || hasSets ? ["userLicenses"] : []),
    ...["psl", "pkg"].filter(key => needed.includes(key))
  ];
  const stale = seatLists.filter(key => isLoaded(ref, key));
  await Promise.all([
    ensureData(ref, ...needed),
    ensureData(ref, "permissions").catch(() => {}),
    ...seatLists.includes("userLicenses") ? [ensureData(ref, "userLicenses").catch(err => warnings.push("Couldn't load user licenses: " + err.message))] : []
  ]);
  await refreshLicenseCounts(ref, stale).catch(err => warnings.push("Couldn't refresh license counts: " + err.message));

  if (ref.permissions.known && !ref.permissions.manageUsers && newRows.length) {
    errors.push("Creating users requires the Manage Users permission.");
  }
  if (ref.permissions.known && !ref.permissions.assignPermissionSets && (bundle.ps.length || bundle.psg.length)) {
    warnings.push("The Assign Permission Sets permission may be missing. Permission set assignments could fail.");
  }

  // Row checks
  if (newRows.length) {
    if (!newRows.every(profileIdOf)) {
      errors.push("Choose a profile for the new users.");
    }
    const seenUsernames = new Map(); // lower-case username -> [row keys]
    for (const row of newRows) {
      if (!row.LastName?.trim()) {
        rowError(row.key, "Last name is required.");
      }
      if (!isValidEmail(row.Email)) {
        rowError(row.key, "Enter a valid email.");
      }
      if (!isValidEmail(row.Username)) {
        rowError(row.key, "Username must look like an email address.");
      }
      if (row.Username && row.Username.length > 80) {
        rowError(row.key, "Username can't be longer than 80 characters.");
      }
      const alias = row.Alias?.trim() || suggestAlias(row.FirstName, row.LastName);
      if (alias.length > 8) {
        rowError(row.key, "Alias can't be longer than 8 characters.");
      }
      const lower = (row.Username || "").toLowerCase();
      if (lower) {
        seenUsernames.set(lower, [...(seenUsernames.get(lower) || []), row.key]);
      }
      // A nickname you typed is kept as is (an error if taken); an automatic one gets a number when taken.
      const typedNickname = row.nicknameAuto === false && row.CommunityNickname?.trim() ? row.CommunityNickname.trim() : null;
      if (typedNickname && typedNickname.length > 40) {
        rowError(row.key, "Nickname can't be longer than 40 characters.");
      }
      generated[row.key] = {Alias: alias, CommunityNickname: typedNickname || row.CommunityNickname?.trim() || nicknameBase(row), nicknameTyped: !!typedNickname};

      // Extra fields: required ones must have a value; values must fit the field.
      for (const name of requiredFields) {
        if (isBlank(row.extra?.[name])) {
          rowError(row.key, `${ref.fieldsByName?.get(name)?.label || name} is required.`);
        }
      }
      for (const [name, value] of Object.entries(row.extra || {})) {
        const f = ref.fieldsByName?.get(name);
        if (!f || isBlank(value)) {
          continue;
        }
        if (!f.createable) {
          rowError(row.key, `${f.label} can't be set when creating a user.`);
        } else if (f.restrictedPicklist && f.type === "picklist" && !f.picklistValues.some(p => p.active && p.value === String(value).trim())) {
          rowError(row.key, `"${value}" isn't a valid ${f.label}.`);
        } else if (["int", "double", "currency", "percent"].includes(f.type) && Number.isNaN(Number(String(value).replace(",", ".")))) {
          rowError(row.key, `${f.label} must be a number.`);
        } else if (f.type === "reference" && !/^[a-zA-Z0-9]{15}([a-zA-Z0-9]{3})?$/.test(String(value).trim())) {
          rowError(row.key, `"${value}" isn't a record Id or a known name for ${f.label}.`);
        }
      }
    }
    for (const keys of seenUsernames.values()) {
      if (keys.length > 1) {
        keys.forEach(key => rowError(key, `Same username as ${keys.length - 1} other row${keys.length > 2 ? "s" : ""}.`));
      }
    }

    // Usernames already in this org (global uniqueness is only known on insert).
    const existingUsernames = await queryIn([...seenUsernames.keys()], inList => `SELECT Username FROM User WHERE Username IN (${inList})`);
    for (const u of existingUsernames) {
      (seenUsernames.get(u.Username.toLowerCase()) || []).forEach(key => rowError(key, `Username ${u.Username} already exists in this org.`));
    }

    // Nicknames must be unique in the org and in this list.
    const candidates = Object.values(generated).map(g => g.CommunityNickname).filter(Boolean);
    const takenRecords = await queryIn(candidates, inList => `SELECT CommunityNickname FROM User WHERE CommunityNickname IN (${inList})`);
    const taken = new Set(takenRecords.map(r => r.CommunityNickname.toLowerCase()));
    const typedCount = new Map();
    newRows.filter(r => generated[r.key].nicknameTyped).forEach(r => {
      const k = generated[r.key].CommunityNickname.toLowerCase();
      typedCount.set(k, (typedCount.get(k) || 0) + 1);
    });
    // Automatic nicknames that clash get a number. Load every existing nickname that starts the same way,
    // so the numbered one isn't taken either.
    const clashing = [...new Set(newRows.filter(r => !generated[r.key].nicknameTyped).map(r => generated[r.key].CommunityNickname)
      .filter(nick => taken.has(nick.toLowerCase()) || typedCount.has(nick.toLowerCase())))];
    for (const base of clashing) {
      const similar = await queryAll(`SELECT CommunityNickname FROM User WHERE CommunityNickname LIKE ${soqlString(base.slice(0, 36) + "%")}`);
      similar.forEach(r => taken.add(r.CommunityNickname.toLowerCase()));
    }
    const used = new Set([...typedCount.keys()]);
    for (const row of newRows) {
      const g = generated[row.key];
      if (g.nicknameTyped) {
        const k = g.CommunityNickname.toLowerCase();
        if (taken.has(k)) {
          rowError(row.key, `Nickname ${g.CommunityNickname} is already in use.`);
        } else if (typedCount.get(k) > 1) {
          rowError(row.key, "Same nickname as another row.");
        }
        continue;
      }
      let nick = g.CommunityNickname;
      let n = 1;
      while (taken.has(nick.toLowerCase()) || used.has(nick.toLowerCase())) {
        nick = g.CommunityNickname.slice(0, 36) + (n++);
      }
      used.add(nick.toLowerCase());
      g.CommunityNickname = nick;
    }

    // User license seats
    const seats = new Map();
    for (const row of newRows) {
      const licenseId = ref.profiles.get(profileIdOf(row))?.licenseId;
      if (licenseId) {
        seats.set(licenseId, (seats.get(licenseId) || 0) + 1);
      }
    }
    for (const [licenseId, needed] of seats) {
      const license = ref.userLicenses.get(licenseId);
      if (license) {
        const free = available(license.TotalLicenses, license.UsedLicenses);
        if (needed > free) {
          errors.push(`Not enough ${license.Name} licenses: ${needed} needed, ${free} available.`);
        }
      }
    }
  }

  // License compatibility and required permission set licenses
  const effectiveBundle = {...bundle, psl: [...bundle.psl]};
  const {required, userLicenseNeeds} = await requiredLicenses(bundle, ref);
  for (const [pslId, reasons] of required) {
    if (!effectiveBundle.psl.includes(pslId)) {
      effectiveBundle.psl.push(pslId);
      info.push(`Also assigning ${itemLabel(ref, "psl", pslId)}, required by ${[...new Set(reasons)].join(", ")}.`);
    }
  }
  const newProfiles = [...new Set(newRows.map(profileIdOf))].map(id => ref.profiles.get(id)).filter(Boolean);
  const incompatible = [];
  for (const need of userLicenseNeeds) {
    const licenseName = ref.userLicenses.get(need.licenseId)?.Name || need.licenseId;
    for (const p of newProfiles.filter(p => p.licenseId !== need.licenseId)) {
      errors.push(`${need.reason} requires the ${licenseName} user license, but profile ${p.label} uses ${p.sub}.`);
    }
    const mismatched = targets.filter(t => t.Profile?.UserLicenseId && t.Profile.UserLicenseId !== need.licenseId);
    if (mismatched.length) {
      incompatible.push(need);
      warnings.push(`${need.reason} requires the ${licenseName} user license and will fail for ${plural(mismatched.length, "user")} with a different license.`);
    }
  }

  // Seats for permission set licenses and package licenses
  const assignTargetsCount = newRows.length + targets.length;
  let existingAssignments = new Map();
  if (targets.length) {
    existingAssignments = await loadAssignments(targets.map(t => t.Id), ["psl", "pkg"]);
  }
  for (const key of ["psl", "pkg"]) {
    for (const id of effectiveBundle[key]) {
      const item = ref.items[key].get(id);
      if (!item) {
        continue;
      }
      const alreadyHave = targets.filter(t => existingAssignments.get(t.Id)?.[key].has(id)).length;
      const needed = assignTargetsCount - alreadyHave;
      if (needed > item.available) {
        errors.push(`Not enough ${item.label} licenses: ${needed} needed, ${item.available} available.`);
      }
      if (item.badge === "Expired") {
        warnings.push(`${item.label} is expired.`);
      }
    }
  }

  for (const id of bundle.psg) {
    const g = ref.items.psg.get(id);
    if (g?.badge) {
      warnings.push(`Permission set group ${g.label} has status ${g.badge}. Assignments may fail until it's recalculated.`);
    }
  }
  const sessionSets = bundle.ps.map(id => ref.items.ps.get(id)).filter(p => p?.badge === "Session");
  if (sessionSets.length) {
    info.push(`${sessionSets.map(p => p.label).join(", ")} ${sessionSets.length > 1 ? "are" : "is"} session-based and must be activated in a session to take effect.`);
  }
  const inactiveTargets = targets.filter(t => t.IsActive === false);
  if (inactiveTargets.length) {
    warnings.push(`${plural(inactiveTargets.length, "selected user is", "selected users are")} inactive. Most assignments fail for inactive users.`);
  }

  const hasRowErrors = Object.keys(rowErrors).length > 0;
  return {
    ok: errors.length === 0 && !hasRowErrors,
    errors,
    warnings,
    info,
    rowErrors,
    generated,
    effectiveBundle,
    incompatible
  };
}

async function collectionsWrite(method, sobject, records) {
  const results = [];
  for (const part of chunk(records, CHUNK_DML)) {
    try {
      const res = await sfConn.rest(`${api()}/composite/sobjects`, {
        method,
        body: {allOrNone: false, records: part.map(r => ({attributes: {type: sobject}, ...r}))}
      });
      results.push(...res);
    } catch (err) {
      part.forEach(() => results.push({success: false, errors: [{message: err.message}]}));
    }
  }
  return results;
}

function insertRecords(sobject, records) {
  return collectionsWrite("POST", sobject, records);
}

const SOAP_CHUNK = 200;
const EMAIL_HEADER = {EmailHeader: {triggerUserEmail: true}};

function soapErrors(errors) {
  return sfConn.asArray(errors).map(e => ({statusCode: e.statusCode, message: e.message, fields: sfConn.asArray(e.fields)}));
}

/**
 * Creates users through the SOAP API with EmailHeader.triggerUserEmail = true.
 * This is the API equivalent of "Generate new password and notify user immediately" in Setup:
 * Salesforce sends its standard welcome email with a link to set a password.
 * Returns results in the same shape as insertRecords.
 */
async function insertUsersWithEmail(records) {
  const wsdl = sfConn.wsdl(apiVersion, "Partner");
  const results = [];
  for (const part of chunk(records, SOAP_CHUNK)) {
    try {
      // Partner API: the object type goes first, as sf:type; fields follow as plain elements. Null values are left out.
      const sObjects = part.map(r => {
        const o = {"sf:type": "User"};
        for (const [k, v] of Object.entries(r)) {
          if (v !== null && v !== undefined && v !== "") {
            o[k] = v;
          }
        }
        return o;
      });
      const res = await sfConn.soap(wsdl, "create", {sObjects}, {headers: EMAIL_HEADER});
      for (const r of sfConn.asArray(res)) {
        results.push({success: r.success === "true" || r.success === true, id: r.id || null, errors: soapErrors(r.errors)});
      }
    } catch (err) {
      part.forEach(() => results.push({success: false, errors: [{message: err.message}]}));
    }
  }
  return results;
}

/**
 * Resets passwords and lets Salesforce email each user (SOAP resetPassword with triggerUserEmail).
 * The generated password is never read or shown.
 * targets: [{id, label, rowKey?}]
 */
async function runPasswordResets({targets, currentUserId, onProgress = () => {}}) {
  const wsdl = sfConn.wsdl(apiVersion, "Partner");
  const log = [];
  let done = 0;
  for (const t of targets) {
    onProgress({step: `Resetting passwords (${done + 1} of ${targets.length})`, done, total: targets.length});
    if (t.id === currentUserId) {
      log.push(logEntry(t, "Reset password", "", t.id, "", "skipped", "Your own password can't be reset here."));
    } else {
      try {
        await sfConn.soap(wsdl, "resetPassword", {userId: t.id}, {headers: EMAIL_HEADER});
        log.push(logEntry(t, "Reset password", "", t.id, "", "success", "Email sent"));
      } catch (err) {
        log.push(logEntry(t, "Reset password", "", t.id, "", "error", err.message));
      }
    }
    done++;
  }
  onProgress({step: "Done", done: targets.length, total: targets.length});
  return {log};
}

function updateRecords(sobject, records) {
  return collectionsWrite("PATCH", sobject, records);
}

async function deleteRecords(ids) {
  const results = [];
  for (const part of chunk(ids, CHUNK_DML)) {
    try {
      const res = await sfConn.rest(`${api()}/composite/sobjects?allOrNone=false&ids=${part.join(",")}`, {method: "DELETE"});
      results.push(...res);
    } catch (err) {
      part.forEach(id => results.push({id, success: false, errors: [{message: err.message}]}));
    }
  }
  return results;
}

function logEntry(user, action, category, itemId, itemLabelText, status, message = "", extra = {}) {
  return {
    ...extra,
    userId: user.id || "",
    userLabel: user.label || "",
    rowKey: user.rowKey || null,
    action,
    category: category || "",
    itemId: itemId || "",
    itemLabel: itemLabelText || "",
    status,
    message
  };
}

/**
 * Creates users (if any) and assigns the bundle to every target.
 * newUsers: [{rowKey, label, record}]
 * targets: [{id, label}] existing users
 * onProgress({step, done, total})
 */
async function runProvisioning({newUsers = [], targets = [], bundle, ref, notify = false, onProgress = () => {}}) {
  const log = [];
  const created = new Map(); // rowKey -> userId
  const allTargets = [...targets];
  const steps = (newUsers.length ? 1 : 0) + 1 + ASSIGN_ORDER.filter(c => bundle[c]?.length).length;
  let stepNo = 0;
  const progress = (step) => onProgress({step, done: stepNo++, total: steps});

  if (newUsers.length) {
    progress(`Creating ${newUsers.length} user${newUsers.length > 1 ? "s" : ""}${notify ? " and sending welcome emails" : ""}`);
    const records = newUsers.map(u => u.record);
    const results = notify ? await insertUsersWithEmail(records) : await insertRecords("User", records);
    results.forEach((res, i) => {
      const u = newUsers[i];
      if (res.success) {
        created.set(u.rowKey, res.id);
        const target = {id: res.id, label: u.label, rowKey: u.rowKey};
        allTargets.push(target);
        log.push(logEntry(target, "Create user", "", res.id, u.record.Username, "success", notify ? "Welcome email sent" : ""));
      } else {
        // Keep the fields Salesforce named (e.g. a required Business Unit), so the page can offer to add them as columns.
        const fields = [...new Set((res.errors || []).flatMap(e => e.fields || []))];
        log.push(logEntry({label: u.label, rowKey: u.rowKey}, "Create user", "", "", u.record.Username, "error", errorText(res.errors), {fields}));
      }
    });
  }

  if (!allTargets.length || bundleSize(bundle) === 0) {
    onProgress({step: "Done", done: steps, total: steps});
    return {log, created};
  }

  progress("Checking existing access");
  const existing = await loadAssignments(allTargets.map(t => t.id));

  for (const key of ASSIGN_ORDER) {
    const ids = bundle[key] || [];
    if (!ids.length) {
      continue;
    }
    const c = CATEGORIES[key];
    progress(`Assigning ${c.label.toLowerCase()}`);
    const toInsert = [];
    const meta = [];
    for (const target of allTargets) {
      for (const itemId of ids) {
        const label = itemLabel(ref, key, itemId);
        if (existing.get(target.id)?.[key].has(itemId)) {
          log.push(logEntry(target, "Assign", c.label, itemId, label, "skipped", "Already assigned"));
        } else {
          toInsert.push({[c.userField]: target.id, [c.itemField]: itemId});
          meta.push({target, itemId, label});
        }
      }
    }
    const results = await insertRecords(c.sobject, toInsert);
    results.forEach((res, i) => {
      const m = meta[i];
      log.push(logEntry(m.target, "Assign", c.label, m.itemId, m.label, res.success ? "success" : "error", res.success ? "" : errorText(res.errors)));
    });
  }
  onProgress({step: "Done", done: steps, total: steps});
  return {log, created};
}

/**
 * Removes access from users.
 * removeAll: {ps: true, ...} removes everything of that category
 * bundle: specific items to remove
 * freeze / deactivate: offboarding actions, done after removals
 */
async function planRemoval({targets, bundle, removeAll, ref}) {
  const assignments = await loadAssignments(targets.map(t => t.Id));
  const plan = [];
  const listed = REMOVE_ORDER.filter(key => targets.some(t =>
    [...(assignments.get(t.Id)?.[key].keys() || [])].some(id => removeAll[key] || bundle[key].includes(id))));
  await ensureData(ref, ...listed, ...(listed.includes("psl") ? ["ps"] : []));
  for (const key of REMOVE_ORDER) {
    const c = CATEGORIES[key];
    for (const t of targets) {
      const map = assignments.get(t.Id)?.[key] || new Map();
      for (const [itemId, assignmentId] of map) {
        if (removeAll[key] || bundle[key].includes(itemId)) {
          plan.push({target: {id: t.Id, label: t.Name}, key, category: c.label, itemId, label: itemLabel(ref, key, itemId), assignmentId});
        }
      }
    }
  }
  // A license can't be removed while the user keeps a permission set that needs it.
  const warnings = [];
  for (const t of targets) {
    const removing = new Set(plan.filter(p => p.target.id === t.Id).map(p => p.key + ":" + p.itemId));
    const keptPs = [...(assignments.get(t.Id)?.ps.keys() || [])].filter(id => !removing.has("ps:" + id));
    for (const p of plan.filter(x => x.target.id === t.Id && x.key === "psl")) {
      const blockers = keptPs.filter(id => ref.items.ps.get(id)?.licenseId === p.itemId).map(id => itemLabel(ref, "ps", id));
      if (blockers.length) {
        warnings.push(`${t.Name}: ${p.label} can't be removed while ${blockers.join(", ")} ${blockers.length > 1 ? "are" : "is"} still assigned. Include ${blockers.length > 1 ? "them" : "it"} in the removal.`);
      }
    }
  }
  plan.warnings = warnings;
  return plan;
}

async function runRemoval({targets, plan, freeze, deactivate, onProgress = () => {}}) {
  const log = [];
  const steps = (freeze ? 1 : 0) + (plan.length ? 1 : 0) + (deactivate ? 1 : 0);
  let stepNo = 0;
  const progress = (step) => onProgress({step, done: stepNo++, total: steps});
  const userTarget = t => ({id: t.Id, label: t.Name});

  if (freeze) {
    progress("Freezing users");
    const logins = await loadFrozenState(targets.map(t => t.Id));
    const toFreeze = [];
    const meta = [];
    for (const t of targets) {
      const login = logins.get(t.Id);
      if (!login) {
        log.push(logEntry(userTarget(t), "Freeze", "", "", "", "skipped", "No login record"));
      } else if (login.IsFrozen) {
        log.push(logEntry(userTarget(t), "Freeze", "", "", "", "skipped", "Already frozen"));
      } else {
        toFreeze.push({Id: login.Id, IsFrozen: true});
        meta.push({...t, loginId: login.Id});
      }
    }
    const results = await updateRecords("UserLogin", toFreeze);
    results.forEach((res, i) => log.push(logEntry(userTarget(meta[i]), "Freeze", "", meta[i].loginId, "", res.success ? "success" : "error", res.success ? "" : errorText(res.errors))));
  }

  if (plan.length) {
    progress(`Removing ${plan.length} assignment${plan.length > 1 ? "s" : ""}`);
    // Delete in REMOVE_ORDER so permission sets go before the licenses they depend on.
    for (const key of REMOVE_ORDER) {
      const part = plan.filter(p => p.key === key);
      if (!part.length) {
        continue;
      }
      const results = await deleteRecords(part.map(p => p.assignmentId));
      results.forEach((res, i) => {
        const p = part[i];
        log.push(logEntry(p.target, "Remove", p.category, p.itemId, p.label, res.success ? "success" : "error", res.success ? "" : errorText(res.errors), {key: p.key}));
      });
    }
  }

  if (deactivate) {
    progress("Deactivating users");
    const active = targets.filter(t => t.IsActive !== false);
    targets.filter(t => t.IsActive === false).forEach(t => log.push(logEntry(userTarget(t), "Deactivate", "", "", "", "skipped", "Already inactive")));
    const results = await updateRecords("User", active.map(t => ({Id: t.Id, IsActive: false})));
    results.forEach((res, i) => log.push(logEntry(userTarget(active[i]), "Deactivate", "", "", "", res.success ? "success" : "error", res.success ? "" : errorText(res.errors))));
  }
  onProgress({step: "Done", done: steps, total: steps});
  return {log};
}

function restorableFromLog(log) {
  const ok = log.filter(e => e.status === "success");
  return {
    removed: ok.filter(e => e.action === "Remove" && e.key && CATEGORIES[e.key]),
    frozen: ok.filter(e => e.action === "Freeze" && e.itemId),
    deactivated: ok.filter(e => e.action === "Deactivate")
  };
}

function restorableCount(log) {
  const r = restorableFromLog(log);
  return r.removed.length + r.frozen.length + r.deactivated.length;
}

/**
 * Undoes a removal job: reactivates users, puts removed assignments back (licenses first), then unfreezes.
 * Anything already back in place is skipped, so it's safe to run twice.
 */
async function runRestore({log, onProgress = () => {}}) {
  const {removed, frozen, deactivated} = restorableFromLog(log);
  const out = [];
  const steps = (deactivated.length ? 1 : 0) + (removed.length ? 2 : 0) + (frozen.length ? 1 : 0);
  let stepNo = 0;
  const progress = step => onProgress({step, done: stepNo++, total: steps});
  const user = e => ({id: e.userId, label: e.userLabel});

  if (deactivated.length) {
    progress("Reactivating users");
    const results = await updateRecords("User", deactivated.map(e => ({Id: e.userId, IsActive: true})));
    results.forEach((res, i) => out.push(logEntry(user(deactivated[i]), "Reactivate", "", "", "", res.success ? "success" : "error", res.success ? "" : errorText(res.errors))));
  }

  if (removed.length) {
    progress("Checking current access");
    const existing = await loadAssignments([...new Set(removed.map(e => e.userId))]);
    progress(`Restoring ${removed.length} assignment${removed.length > 1 ? "s" : ""}`);
    for (const key of ASSIGN_ORDER) {
      const c = CATEGORIES[key];
      const toInsert = [];
      const meta = [];
      for (const e of removed.filter(x => x.key === key)) {
        if (existing.get(e.userId)?.[key].has(e.itemId)) {
          out.push(logEntry(user(e), "Restore", c.label, e.itemId, e.itemLabel, "skipped", "Already assigned"));
        } else {
          toInsert.push({[c.userField]: e.userId, [c.itemField]: e.itemId});
          meta.push(e);
        }
      }
      const results = await insertRecords(c.sobject, toInsert);
      results.forEach((res, i) => out.push(logEntry(user(meta[i]), "Restore", c.label, meta[i].itemId, meta[i].itemLabel, res.success ? "success" : "error", res.success ? "" : errorText(res.errors), {key})));
    }
  }

  if (frozen.length) {
    progress("Unfreezing users");
    const results = await updateRecords("UserLogin", frozen.map(e => ({Id: e.itemId, IsFrozen: false})));
    results.forEach((res, i) => out.push(logEntry(user(frozen[i]), "Unfreeze", "", "", "", res.success ? "success" : "error", res.success ? "" : errorText(res.errors))));
  }
  onProgress({step: "Done", done: steps, total: steps});
  return {log: out};
}

// The last removal job is kept per org, so it can still be undone after closing the results or reloading.
function lastRemovalKey(sfHost) {
  return sfHost + "_userConsoleLastRemoval";
}

function saveLastRemoval(sfHost, log) {
  try {
    if (restorableCount(log)) {
      localStorage.setItem(lastRemovalKey(sfHost), JSON.stringify({at: new Date().toISOString(), log}));
    }
  } catch (e) {
    console.error("Couldn't save the removal log", e);
  }
}

function loadLastRemoval(sfHost) {
  try {
    return JSON.parse(localStorage.getItem(lastRemovalKey(sfHost)) || "null");
  } catch {
    return null;
  }
}

function clearLastRemoval(sfHost) {
  localStorage.removeItem(lastRemovalKey(sfHost));
}

function summarizeLog(log) {
  const s = {success: 0, error: 0, skipped: 0, usersCreated: 0, usersFailed: 0};
  for (const e of log) {
    s[e.status]++;
    if (e.action === "Create user") {
      if (e.status === "success") {
        s.usersCreated++;
      } else {
        s.usersFailed++;
      }
    }
  }
  return s;
}

function logToCsv(log) {
  const header = ["User", "User Id", "Action", "Category", "Item", "Item Id", "Status", "Message"];
  const esc = v => {
    const s = v == null ? "" : String(v);
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const lines = [header.join(",")];
  for (const e of log) {
    lines.push([e.userLabel, e.userId, e.action, e.category, e.itemLabel, e.itemId, e.status, e.message].map(esc).join(","));
  }
  return lines.join("\n");
}

function toCsv(header, rows) {
  const esc = v => {
    const s = v == null ? "" : String(v);
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  return [header.map(esc).join(","), ...rows.map(r => r.map(esc).join(","))].join("\n");
}

function templateKey(sfHost) {
  return sfHost + "_userConsoleTemplates";
}

function loadTemplates(sfHost) {
  try {
    return JSON.parse(localStorage.getItem(templateKey(sfHost)) || "[]");
  } catch {
    return [];
  }
}

function saveTemplate(sfHost, template) {
  const list = loadTemplates(sfHost).filter(t => t.name !== template.name);
  list.push({...template, savedAt: new Date().toISOString()});
  list.sort((a, b) => a.name.localeCompare(b.name));
  localStorage.setItem(templateKey(sfHost), JSON.stringify(list));
  return list;
}

function deleteTemplate(sfHost, name) {
  const list = loadTemplates(sfHost).filter(t => t.name !== name);
  localStorage.setItem(templateKey(sfHost), JSON.stringify(list));
  return list;
}

const HEADER_ALIASES = {
  firstname: "FirstName",
  first: "FirstName",
  givenname: "FirstName",
  lastname: "LastName",
  last: "LastName",
  surname: "LastName",
  familyname: "LastName",
  email: "Email",
  emailaddress: "Email",
  mail: "Email",
  username: "Username",
  login: "Username",
  alias: "Alias",
  nickname: "CommunityNickname",
  communitynickname: "CommunityNickname",
  "profile.name": "Profile.Name",
  profile: "Profile.Name",
  profilename: "Profile.Name",
  "userrole.name": "UserRole.Name",
  role: "UserRole.Name",
  rolename: "UserRole.Name",
  federationid: "FederationIdentifier",
  federationidentifier: "FederationIdentifier",
  ssoid: "FederationIdentifier"
};
const POSITIONAL = ["FirstName", "LastName", "Email", "Username", "Alias", "FederationIdentifier"];

function splitLine(line, delimiter) {
  if (delimiter === "\t") {
    return line.split("\t");
  }
  const out = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') { quoted = false; } else { cur += ch; }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === delimiter) {
      out.push(cur); cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

/**
 * Parses rows pasted from Excel/Sheets (tab separated) or CSV.
 * A header row is detected when a cell matches a known column or a User field API name.
 */
function parsePastedUsers(text, ref) {
  const lines = text.split(/\r?\n/).filter(l => l.trim());
  if (!lines.length) {
    return {rows: [], columns: [], unknown: []};
  }
  const delimiter = lines[0].includes("\t") ? "\t" : (lines[0].includes(";") && !lines[0].includes(",") ? ";" : ",");
  const first = splitLine(lines[0], delimiter).map(c => c.trim());
  const fieldNameLower = new Map([...ref.fieldsByName.values()].filter(f => f.createable && f.name !== "IsActive").map(f => [f.name.toLowerCase(), f.name]));
  const fieldLabelLower = new Map();
  for (const name of fieldNameLower.values()) {
    const label = ref.fieldsByName.get(name).label.toLowerCase();
    fieldLabelLower.set(label, fieldLabelLower.has(label) ? null : name);
  }
  const mapHeader = cell => HEADER_ALIASES[cell.toLowerCase().replace(/[\s_-]/g, "")]
    || fieldNameLower.get(cell.toLowerCase()) || fieldLabelLower.get(cell.toLowerCase()) || null;
  const mapped = first.map(mapHeader);
  const hasHeader = mapped.some(Boolean) && !first.some(c => isValidEmail(c));
  const columns = hasHeader ? mapped : POSITIONAL.slice(0, first.length);
  const unknown = hasHeader ? first.filter((c, i) => !mapped[i]) : [];
  const rows = (hasHeader ? lines.slice(1) : lines).map(line => {
    const cells = splitLine(line, delimiter);
    const row = {extra: {}};
    columns.forEach((col, i) => {
      const value = (cells[i] || "").trim();
      if (!col || value === "") {
        return;
      }
      if (POSITIONAL.includes(col) || col === "CommunityNickname") {
        row[col] = value;
      } else {
        row.extra[col] = NAME_COLUMNS[col] ? nameToId(ref, col, value) : value;
      }
    });
    if (!row.FirstName && !row.LastName && row.Email) {
      Object.assign(row, namesFromEmail(row.Email) || {});
    }
    return row;
  }).filter(r => r.LastName || r.Email);
  return {rows, columns: columns.filter(Boolean), unknown};
}

function sandboxName(sfHost) {
  const m = /--([a-z0-9]+)\./i.exec(sfHost || "");
  return m ? m[1].toLowerCase() : null;
}

function userSetupLink(sfHost, userId) {
  return `https://${sfHost}/lightning/setup/ManageUsers/page?address=%2F${userId}%3Fnoredirect%3D1%26isUserEntityOverride%3D1`;
}

function Icon({name, className = "slds-icon slds-icon_x-small slds-icon-text-default"}) {
  return h("svg", {className, "aria-hidden": "true"}, h("use", {xlinkHref: "symbols.svg#" + name}));
}

function ButtonIcon({icon, title, onClick, disabled, className = ""}) {
  return h("button", {
    type: "button",
    className: "slds-button slds-button_icon slds-button_icon-border-filled " + className,
    title,
    onClick,
    disabled
  },
  h(Icon, {name: icon, className: "slds-button__icon"}),
  h("span", {className: "slds-assistive-text"}, title));
}

function Button({label, onClick, variant = "neutral", icon, disabled, title, className = ""}) {
  return h("button", {
    type: "button",
    className: `slds-button slds-button_${variant} ${className}`,
    onClick,
    disabled,
    title
  },
  icon ? h("span", {className: "uc-btn-label"},
    h(Icon, {name: icon, className: "slds-button__icon slds-button__icon_left"}),
    label) : label);
}

function Badge({label, variant, className = "slds-m-left_x-small"}) {
  if (!label) {
    return null;
  }
  const cls = {
    success: "slds-badge slds-theme_success",
    error: "slds-badge slds-theme_error",
    warning: "slds-badge slds-theme_warning",
    inverse: "slds-badge slds-badge_inverse",
    light: "slds-badge slds-badge_lightest"
  }[variant] || "slds-badge";
  return h("span", {className: cls + " " + className}, label);
}

function Notice({variant = "info", title, children}) {
  const theme = {
    info: "slds-scoped-notification_light",
    warning: "slds-theme_warning",
    error: "slds-theme_error",
    success: "slds-theme_success"
  }[variant];
  const icon = {info: "info", warning: "warning", error: "error", success: "success"}[variant];
  return h("div", {className: `slds-scoped-notification slds-media slds-media_center ${theme} slds-m-bottom_small`, role: "status"},
    h("div", {className: "slds-media__figure"},
      h("span", {className: "slds-icon_container"},
        h(Icon, {name: icon, className: "slds-icon slds-icon_small" + (variant === "info" ? " slds-icon-text-default" : "")})
      )
    ),
    h("div", {className: "slds-media__body"},
      title ? h("p", {className: "slds-text-title_bold"}, title) : null,
      children
    )
  );
}

function Card({title, actions, children, className = "", footer, icon}) {
  return h("article", {className: "slds-card " + className},
    h("div", {className: "slds-card__header slds-grid"},
      h("header", {className: "slds-media slds-media_center slds-has-flexi-truncate"},
        icon ? h("div", {className: "slds-media__figure"}, h(Icon, {name: icon, className: "slds-icon slds-icon_x-small slds-icon-text-default uc-card-icon"})) : null,
        h("div", {className: "slds-media__body"},
          h("h2", {className: "slds-card__header-title"}, h("span", {className: "slds-truncate"}, title))
        ),
        actions ? h("div", {className: "slds-no-flex uc-card-actions"}, actions) : null
      )
    ),
    h("div", {className: "slds-card__body slds-card__body_inner"}, children),
    footer ? h("footer", {className: "slds-card__footer"}, footer) : null
  );
}

/**
 * Card whose body can be collapsed. When collapsed, the header shows a one-line summary instead.
 * The open state lives in the component, so it's kept while the tab stays open.
 */
class CollapsibleCard extends React.Component {
  constructor(props) {
    super(props);
    this.state = {open: props.defaultOpen !== false};
  }

  render() {
    const {title, actions, children, className = "", icon, summary, id} = this.props;
    const {open} = this.state;
    const bodyId = (id || "uc-card") + "-body";
    return h("article", {className: "slds-card uc-collapsible " + (open ? "" : "uc-collapsed ") + className},
      h("div", {className: "slds-card__header slds-grid"},
        h("header", {className: "slds-media slds-media_center slds-has-flexi-truncate"},
          h("div", {className: "slds-media__body slds-truncate"},
            h("h2", {className: "slds-card__header-title"},
              h("button", {
                type: "button",
                className: "slds-button slds-button_reset uc-card-toggle",
                "aria-expanded": open ? "true" : "false",
                "aria-controls": bodyId,
                title: open ? "Collapse " + title : "Expand " + title,
                onClick: () => this.setState({open: !open})
              },
              h(Icon, {name: "chevrondown", className: "slds-button__icon uc-card-chevron"}),
              icon ? h(Icon, {name: icon, className: "slds-icon slds-icon_x-small slds-icon-text-default uc-card-icon"}) : null,
              h("span", {className: "slds-truncate"}, title)
              )
            ),
            !open && summary ? h("p", {className: "uc-card-summary slds-truncate", title: summary}, summary) : null
          ),
          open && actions ? h("div", {className: "slds-no-flex uc-card-actions"}, actions) : null
        )
      ),
      open ? h("div", {className: "slds-card__body slds-card__body_inner", id: bodyId}, children) : null
    );
  }
}

function Checkbox({label, checked, onChange, disabled, id, help}) {
  return h("div", {className: "slds-form-element"},
    h("div", {className: "slds-form-element__control"},
      h("div", {className: "slds-checkbox"},
        h("input", {type: "checkbox", id, checked: !!checked, disabled, onChange: e => onChange(e.target.checked)}),
        h("label", {className: "slds-checkbox__label", htmlFor: id},
          h("span", {className: "slds-checkbox_faux"}),
          h("span", {className: "slds-form-element__label"}, label)
        )
      ),
      help ? h("div", {className: "slds-form-element__help uc-help"}, help) : null
    )
  );
}

function Toggle({label, checked, onChange, id}) {
  return h("div", {className: "slds-form-element"},
    h("label", {className: "slds-checkbox_toggle slds-grid slds-grid_vertical-align-center", htmlFor: id},
      h("span", {className: "slds-form-element__label slds-m-bottom_none slds-p-top_none"}, label),
      h("input", {type: "checkbox", id, checked: !!checked, onChange: e => onChange(e.target.checked)}),
      h("span", {className: "slds-checkbox_faux_container", "aria-live": "assertive"},
        h("span", {className: "slds-checkbox_faux"})
      )
    )
  );
}

function Select({label, value, options, onChange, id, required, disabled, placeholder}) {
  return h("div", {className: "slds-form-element"},
    label ? h("label", {className: "slds-form-element__label", htmlFor: id},
      required ? h("abbr", {className: "slds-required", title: "required"}, "*") : null, label) : null,
    h("div", {className: "slds-form-element__control"},
      h("div", {className: "slds-select_container"},
        h("select", {className: "slds-select", id, value: value || "", disabled, onChange: e => onChange(e.target.value)},
          placeholder !== undefined ? h("option", {value: ""}, placeholder) : null,
          value && !options.some(o => o.value === value) ? h("option", {value}, value) : null,
          options.map(o => h("option", {key: o.value, value: o.value}, o.label))
        )
      )
    )
  );
}

function TextInput({label, value, onChange, id, placeholder, required, type = "text", error, disabled, onKeyDown, className = "", searchable = false}) {
  const input = h("input", {className: "slds-input", id, type, value: value || "", placeholder, disabled, onKeyDown, onChange: e => onChange(e.target.value)});
  return h("div", {className: "slds-form-element " + (error ? "slds-has-error " : "") + className},
    label ? h("label", {className: "slds-form-element__label", htmlFor: id},
      required ? h("abbr", {className: "slds-required", title: "required"}, "*") : null, label) : null,
    h("div", {className: "slds-form-element__control" + (searchable ? " slds-input-has-icon slds-input-has-icon_right" : "")},
      input,
      searchable
        ? (value
          ? h("button", {
            type: "button",
            className: "slds-button slds-button_icon slds-input__icon slds-input__icon_right",
            title: "Clear",
            onMouseDown: e => e.preventDefault(),
            onClick: () => onChange("")
          },
          h(Icon, {name: "close", className: "slds-button__icon"}),
          h("span", {className: "slds-assistive-text"}, "Clear"))
          : h("span", {className: "slds-icon_container slds-input__icon slds-input__icon_right"},
            h(Icon, {name: "search", className: "slds-icon slds-icon_x-small slds-icon-text-default"})))
        : null
    ),
    error ? h("div", {className: "slds-form-element__help"}, error) : null
  );
}

/**
 * Input that fits a User field's type: picklist and checkbox fields get a list, dates a date picker,
 * everything else a text box. compact = borderless-width version for table cells.
 */
function FieldInput({field, value, onChange, id, placeholder, compact, disabled, label, onOpen}) {
  const v = value === null || value === undefined ? "" : String(value);
  let control;
  if (field?.type === "picklist" || field?.type === "boolean") {
    const options = field.type === "boolean"
      ? [{value: "true", label: "Yes"}, {value: "false", label: "No"}]
      : field.picklistValues.filter(p => p.active).map(p => ({value: p.value, label: p.label}));
    const preset = v ? null : options.find(o => o.label === placeholder);
    const shown = preset?.value || v;
    control = h("div", {className: "slds-select_container"},
      h("select", {className: "slds-select" + (compact ? " uc-cell-input" : ""), id, value: shown, disabled, onFocus: onOpen, "aria-label": label || field.label, onChange: e => onChange(e.target.value)},
        preset ? null : h("option", {value: ""}, field.loading ? "Loading…" : placeholder ? `Default: ${placeholder}` : "None"),
        v && !options.some(o => o.value === v) ? h("option", {value: v}, v) : null,
        options.map(o => h("option", {key: o.value, value: o.value}, o.label))
      ));
  } else {
    const type = field?.type === "date" ? "date" : ["int", "double", "currency", "percent"].includes(field?.type) ? "number" : field?.type === "email" ? "email" : "text";
    control = h("input", {
      className: "slds-input" + (compact ? " uc-cell-input" : ""),
      id,
      type,
      value: v,
      disabled,
      placeholder: placeholder || (field?.type === "reference" ? "Record Id" : field?.type === "multipicklist" ? "Value 1;Value 2" : ""),
      "aria-label": label || field?.label,
      onChange: e => onChange(e.target.value)
    });
  }
  return control;
}

function Spinner({label = "Loading"}) {
  return h("div", {className: "slds-is-relative uc-spinner-box"},
    h("div", {role: "status", className: "slds-spinner slds-spinner_small"},
      h("span", {className: "slds-assistive-text"}, label),
      h("div", {className: "slds-spinner__dot-a"}),
      h("div", {className: "slds-spinner__dot-b"})
    )
  );
}

function EmptyState({title, children}) {
  return h("div", {className: "uc-empty slds-text-align_center slds-p-around_large"},
    h("p", {className: "slds-text-heading_small slds-m-bottom_x-small"}, title),
    children ? h("div", {className: "slds-text-color_weak"}, children) : null
  );
}

function ProgressBar({done, total, label}) {
  const pct = total ? Math.round(done / total * 100) : 0;
  return h("div", {},
    h("div", {className: "slds-grid slds-grid_align-spread slds-p-bottom_x-small"},
      h("span", {}, label),
      h("span", {"aria-hidden": "true"}, pct + "%")
    ),
    h("div", {className: "slds-progress-bar slds-progress-bar_circular", "aria-valuemin": 0, "aria-valuemax": 100, "aria-valuenow": pct, role: "progressbar"},
      h("span", {className: "slds-progress-bar__value", style: {width: pct + "%"}},
        h("span", {className: "slds-assistive-text"}, "Progress: " + pct + "%")
      )
    )
  );
}

const MAX_OPTIONS = 50;

function matches(option, words) {
  const text = (option.label + " " + (option.sub || "")).toLowerCase();
  return words.every(w => text.includes(w));
}

class Lookup extends React.Component {
  constructor(props) {
    super(props);
    this.state = {term: "", open: false, results: [], total: 0, active: 0, loading: false};
    this.searchSeq = 0;
    this.timer = null;
    this.inputEl = null;
    this.setInputEl = el => {
      this.inputEl = el;
    };
  }

  componentDidUpdate(prev) {
    if (!this.props.search && this.state.open && prev.options?.length !== this.props.options?.length) {
      this.setState({...this.computeLocal(this.state.term), active: 0});
    }
  }

  componentWillUnmount() {
    clearTimeout(this.timer);
    clearTimeout(this.blurTimer);
  }

  focus() {
    this.inputEl?.focus();
  }

  computeLocal(term) {
    const {options = [], excludeIds, maxOptions = MAX_OPTIONS} = this.props;
    const words = term.toLowerCase().split(/\s+/).filter(Boolean);
    const all = options.filter(o => !excludeIds?.has(o.id) && (!words.length || matches(o, words)));
    return {results: all.slice(0, maxOptions), total: all.length};
  }

  runSearch(term) {
    const {search, excludeIds, minChars = 2} = this.props;
    if (!search) {
      this.setState({...this.computeLocal(term), active: 0, open: true});
      return;
    }
    clearTimeout(this.timer);
    if (term.trim().length < minChars) {
      this.setState({results: [], total: 0, loading: false, open: term.length > 0});
      return;
    }
    const seq = ++this.searchSeq;
    this.setState({loading: true, open: true});
    this.timer = setTimeout(async () => {
      try {
        const res = (await search(term)).filter(o => !excludeIds?.has(o.id));
        if (seq === this.searchSeq) {
          this.setState({results: res, total: res.length, loading: false, active: 0});
        }
      } catch (err) {
        console.error(err);
        if (seq === this.searchSeq) {
          this.setState({results: [], total: 0, loading: false, error: err.message});
        }
      }
    }, 250);
  }

  onInput(term) {
    clearTimeout(this.blurTimer);
    this.setState({term, error: null});
    this.runSearch(term);
  }

  onFocus() {
    // Leaving and coming back quickly would otherwise let the earlier blur close the list just reopened.
    clearTimeout(this.blurTimer);
    this.props.onOpen?.();
    if (!this.props.search) {
      this.setState({...this.computeLocal(this.state.term), open: true, active: 0});
    }
  }

  onBlur() {
    this.blurTimer = setTimeout(() => this.setState({open: false}), 150);
  }

  select(option) {
    if (!option || option.disabled) {
      return;
    }
    this.props.onSelect(option);
    const keepOpen = this.props.keepOpen !== false && !this.props.search;
    this.setState({term: "", active: 0, ...(keepOpen ? this.computeLocalAfterSelect(option) : {open: false, results: []})});
  }

  computeLocalAfterSelect(option) {
    // excludeIds from props is updated on next render; filter the picked option now.
    const local = this.computeLocal("");
    return {results: local.results.filter(o => o.id !== option.id), total: Math.max(0, local.total - 1), open: true};
  }

  onKeyDown(e) {
    const {results, active, open} = this.state;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!open) {
        this.onFocus();
        return;
      }
      const next = results.findIndex((o, i) => i > active && !o.disabled);
      this.setState({active: next < 0 ? active : next});
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      let prev = active - 1;
      while (prev >= 0 && results[prev].disabled) {
        prev--;
      }
      this.setState({active: prev < 0 ? active : prev});
    } else if (e.key === "Enter") {
      e.preventDefault();
      this.select(results[active]);
    } else if (e.key === "Escape") {
      if (open) {
        e.stopPropagation();
        this.setState({open: false});
      }
    }
  }

  render() {
    const {id, label, placeholder, disabled, required, help} = this.props;
    const {term, open, results, total, active} = this.state;
    const loading = this.state.loading || this.props.loading;
    const error = this.state.error || this.props.loadError;
    const listId = id + "-listbox";
    const showDropdown = open && (results.length > 0 || loading || term.length > 0 || !!this.props.loadError);
    return h("div", {className: "slds-form-element"},
      label ? h("label", {className: "slds-form-element__label", htmlFor: id},
        required ? h("abbr", {className: "slds-required", title: "required"}, "*") : null, label) : null,
      h("div", {className: "slds-form-element__control"},
        h("div", {className: "slds-combobox_container"},
          h("div", {className: "slds-combobox slds-dropdown-trigger slds-dropdown-trigger_click" + (showDropdown ? " slds-is-open" : "")},
            h("div", {className: "slds-combobox__form-element slds-input-has-icon slds-input-has-icon_right", role: "none"},
              h("input", {
                ref: this.setInputEl,
                id,
                className: "slds-input slds-combobox__input",
                role: "combobox",
                type: "text",
                autoComplete: "off",
                "aria-autocomplete": "list",
                "aria-controls": listId,
                "aria-expanded": showDropdown ? "true" : "false",
                "aria-activedescendant": results[active] ? `${id}-opt-${active}` : undefined,
                placeholder,
                disabled,
                value: term,
                onChange: e => this.onInput(e.target.value),
                onFocus: () => this.onFocus(),
                onClick: () => {
                  if (!this.props.search && (!open || this.props.loadError)) {
                    this.onFocus();
                  }
                },
                onBlur: () => this.onBlur(),
                onKeyDown: e => this.onKeyDown(e)
              }),
              term
                ? h("button", {
                  type: "button",
                  className: "slds-button slds-button_icon slds-input__icon slds-input__icon_right",
                  title: "Clear",
                  onMouseDown: e => e.preventDefault(),
                  onClick: () => {
                    this.onInput("");
                    this.inputEl?.focus();
                  }
                },
                h(Icon, {name: "close", className: "slds-button__icon"}),
                h("span", {className: "slds-assistive-text"}, "Clear"))
                : h("span", {className: "slds-icon_container slds-input__icon slds-input__icon_right"},
                  h(Icon, {name: "search", className: "slds-icon slds-icon_x-small slds-icon-text-default"})
                )
            ),
            showDropdown ? h("div", {
              id: listId,
              className: "slds-dropdown slds-dropdown_length-with-icon-7 slds-dropdown_fluid",
              role: "listbox",
              // Keep focus in the input so clicking or dragging the scrollbar doesn't close the list.
              onMouseDown: e => e.preventDefault()
            },
            h("ul", {className: "slds-listbox slds-listbox_vertical", role: "presentation"},
              loading ? h("li", {className: "slds-listbox__item", role: "presentation"},
                h("div", {className: "slds-media slds-listbox__option slds-listbox__option_plain"}, this.props.search ? "Searching…" : "Loading…")) : null,
              !loading && results.length === 0 ? h("li", {className: "slds-listbox__item", role: "presentation"},
                h("div", {className: "slds-media slds-listbox__option slds-listbox__option_plain slds-text-color_weak"},
                  error ? (this.props.search ? "Search failed: " + error : "Couldn't load: " + error + ". Click to retry.") : (this.props.search && term.trim().length < (this.props.minChars ?? 2) ? "Keep typing to search" : "No matches"))) : null,
              !loading ? results.map((o, i) => h("li", {key: o.id, className: "slds-listbox__item", role: "presentation"},
                h("div", {
                  id: `${id}-opt-${i}`,
                  className: "slds-media slds-listbox__option slds-listbox__option_entity slds-listbox__option_has-meta" + (o.disabled ? "" : i === active ? " slds-has-focus" : ""),
                  role: "option",
                  "aria-selected": i === active && !o.disabled ? "true" : "false",
                  "aria-disabled": o.disabled ? "true" : undefined,
                  onMouseDown: e => e.preventDefault(),
                  onMouseEnter: () => !o.disabled && this.setState({active: i}),
                  onClick: () => this.select(o)
                },
                h("span", {className: "slds-media__body"},
                  h("span", {className: "slds-listbox__option-text slds-listbox__option-text_entity"}, o.label),
                  o.sub ? h("span", {className: "slds-listbox__option-meta slds-listbox__option-meta_entity"}, o.sub) : null
                ),
                o.badge ? h("span", {className: "slds-no-flex", style: {alignSelf: "center"}}, h(Badge, {label: o.badge})) : null
                )
              )) : null,
              !loading && total > results.length ? h("li", {className: "slds-listbox__item", role: "presentation"},
                h("div", {className: "slds-media slds-listbox__option slds-listbox__option_plain slds-text-color_weak"},
                  `Showing ${results.length} of ${total}. Keep typing to narrow down.`)) : null
            )
            ) : null
          )
        )
      ),
      help ? h("div", {className: "slds-form-element__help uc-help"}, help) : null
    );
  }
}

function SingleLookup(props) {
  const {selected, onClear, label, required, id} = props;
  if (selected) {
    return h("div", {className: "slds-form-element"},
      label ? h("span", {className: "slds-form-element__label"},
        required ? h("abbr", {className: "slds-required", title: "required"}, "*") : null, label) : null,
      h("div", {className: "slds-form-element__control"},
        h("div", {className: "slds-pill_container uc-single-pill", id},
          h(Pill, {item: selected, onRemove: onClear})
        )
      )
    );
  }
  return h(Lookup, {...props, keepOpen: false});
}

function Pill({item, onRemove, variant}) {
  return h("span", {className: "slds-pill" + (variant === "error" ? " slds-has-error" : ""), title: item.sub ? item.label + " (" + item.sub + ")" : item.label},
    h("span", {className: "slds-pill__label"}, item.label),
    item.badge ? h(Badge, {label: item.badge, variant: "light"}) : null,
    onRemove ? h("button", {type: "button", className: "slds-button slds-button_icon slds-button_icon slds-pill__remove", title: "Remove " + item.label, onClick: onRemove},
      h(Icon, {name: "close", className: "slds-button__icon"}),
      h("span", {className: "slds-assistive-text"}, "Remove")
    ) : null
  );
}

function Pills({items, onRemove}) {
  if (!items.length) {
    return null;
  }
  return h("ul", {className: "slds-listbox slds-listbox_horizontal uc-pills", role: "listbox", "aria-orientation": "horizontal"},
    items.map(item => h("li", {key: item.id, className: "slds-listbox-item", role: "presentation"},
      h(Pill, {item, onRemove: onRemove ? () => onRemove(item) : null})
    ))
  );
}

class Section extends React.Component {
  constructor(props) {
    super(props);
    this.state = {open: props.defaultOpen !== false};
  }

  componentDidUpdate(prevProps) {
    // Items added from elsewhere (another tab, a template) should be visible, not hidden in a closed section.
    if (!prevProps.count && this.props.count > 0 && !this.state.open) {
      this.setState({open: true});
    }
  }
  render() {
    const {title, count, children, actions} = this.props;
    const {open} = this.state;
    return h("div", {className: "slds-section" + (open ? " slds-is-open" : "")},
      h("h3", {className: "slds-section__title uc-section-title"},
        h("button", {
          type: "button",
          className: "slds-button slds-section__title-action",
          "aria-expanded": open ? "true" : "false",
          onClick: () => this.setState({open: !open})
        },
        h(Icon, {name: "chevrondown", className: "slds-section__title-action-icon slds-button__icon slds-button__icon_left"}),
        h("span", {className: "slds-truncate", title}, title),
        count != null ? h("span", {className: "slds-badge slds-badge_lightest slds-m-left_x-small"}, count) : null
        ),
        actions || null
      ),
      open ? h("div", {className: "slds-section__content uc-section-content"}, children) : null
    );
  }
}

class AccessPicker extends React.Component {
  constructor(props) {
    super(props);
    this.state = {saving: false, templateName: ""};
  }

  componentDidMount() {
    this.loadSelected();
  }

  componentDidUpdate(prev) {
    if (prev.bundle !== this.props.bundle || prev.org !== this.props.org) {
      this.loadSelected();
    }
  }

  loadSelected() {
    const {org: ref, bundle} = this.props;
    requestData(ref, ...CATEGORY_ORDER.filter(key => bundle[key]?.length));
  }

  setCategory(key, ids) {
    const {bundle, onChange} = this.props;
    onChange({...bundle, [key]: ids});
  }

  onSaveTemplate() {
    const name = this.state.templateName.trim();
    if (!name) {
      return;
    }
    const {sfHost, bundle, templateExtras} = this.props;
    saveTemplate(sfHost, {name, bundle, ...(templateExtras ? templateExtras() : {})});
    this.setState({saving: false, templateName: ""});
    this.props.onNotify?.("success", "Template saved", `"${name}" is available in every tab for this org.`);
  }

  async onLoadTemplate(name) {
    const t = loadTemplates(this.props.sfHost).find(x => x.name === name);
    if (!t) {
      return;
    }
    const {org: ref, onChange, onTemplateLoaded} = this.props;
    try {
      await ensureData(ref,
        ...CATEGORY_ORDER.filter(key => t.bundle?.[key]?.length),
        ...(onTemplateLoaded && t.profileId ? ["profiles"] : []),
        ...(onTemplateLoaded && t.roleId ? ["roles"] : []));
    } catch (err) {
      this.props.onNotify?.("error", "Couldn't load the template", err.message);
      return;
    }
    const bundle = emptyBundle();
    const missing = [];
    for (const key of CATEGORY_ORDER) {
      for (const id of t.bundle?.[key] || []) {
        if (ref.items[key].has(id)) {
          bundle[key].push(id);
        } else {
          missing.push(id);
        }
      }
    }
    onChange(bundle);
    onTemplateLoaded?.(t);
    if (missing.length) {
      this.props.onNotify?.("warning", "Template loaded", `${plural(missing.length, "item no longer exists", "items no longer exist")} in this org and ${missing.length === 1 ? "was" : "were"} skipped.`);
    }
  }

  onDeleteTemplate(name) {
    deleteTemplate(this.props.sfHost, name);
    this.forceUpdate();
  }

  render() {
    const {org: ref, bundle, idPrefix, categories = CATEGORY_ORDER, autoAdded = {}, title = "Access", emptyHint} = this.props;
    const {saving, templateName} = this.state;
    // Read on every render so a template saved in another tab shows up here too.
    const templates = loadTemplates(this.props.sfHost);
    const total = bundleSize(bundle);
    const autoAddedLabels = ref
      ? CATEGORY_ORDER.flatMap(key => (autoAdded[key] || []).map(id => ref.items[key].get(id)?.label || id))
      : [];

    const templateControls = h("div", {className: "uc-template-bar slds-m-bottom_small"},
      saving
        ? h("div", {className: "slds-grid slds-gutters_xx-small slds-grid_vertical-align-end"},
          h("div", {className: "slds-col"},
            h(TextInput, {
              id: idPrefix + "-template-name",
              label: "Template name",
              value: templateName,
              placeholder: "e.g. Sales rep EMEA",
              onChange: v => this.setState({templateName: v}),
              onKeyDown: e => {
                if (e.key === "Enter") {
                  this.onSaveTemplate();
                }
              }
            })
          ),
          h("div", {className: "slds-col slds-no-flex"},
            h(Button, {label: "Save", variant: "brand", onClick: () => this.onSaveTemplate(), disabled: !templateName.trim()})),
          h("div", {className: "slds-col slds-no-flex"},
            h(Button, {label: "Cancel", onClick: () => this.setState({saving: false})}))
        )
        : h("div", {className: "slds-grid slds-gutters_xx-small slds-grid_vertical-align-end"},
          h("div", {className: "slds-col"},
            h(Select, {
              id: idPrefix + "-template",
              label: "Templates",
              value: "",
              placeholder: templates.length ? "Load a template" : "No saved templates",
              disabled: !ref || !templates.length,
              options: templates.map(t => ({value: t.name, label: `${t.name} (${bundleSize(t.bundle || {})} items)`})),
              onChange: v => this.onLoadTemplate(v)
            })
          ),
          h("div", {className: "slds-col slds-no-flex"},
            h(Button, {label: "Save as template", onClick: () => this.setState({saving: true}), disabled: total === 0})),
          templates.length ? h("div", {className: "slds-col slds-no-flex"},
            h(TemplateDeleteMenu, {templates, onDelete: n => this.onDeleteTemplate(n)})) : null
        )
    );

    const summary = total
      ? CATEGORY_ORDER.filter(k => bundle[k]?.length).map(k => plural(bundle[k].length, CATEGORIES[k].singular)).join(", ")
      : "Nothing selected";
    return h(CollapsibleCard, {
      id: idPrefix,
      title: total ? `${title} (${total})` : title,
      icon: "settings",
      summary,
      actions: total ? h(Button, {label: "Clear", onClick: () => this.props.onChange(emptyBundle())}) : null
    },
    templateControls,
    total === 0 && emptyHint ? h("p", {className: "slds-text-color_weak slds-m-bottom_small"}, emptyHint) : null,
    categories.map(key => {
      const c = CATEGORIES[key];
      const map = ref ? ref.items[key] : null;
      const selected = bundle[key] || [];
      const selectedSet = new Set(selected);
      const loaded = isLoaded(ref, key);
      const items = selected.map(id => map?.get(id) || {id, label: id, badge: loaded ? "Not found" : null});
      return h(Section, {key, title: c.label, count: selected.length, defaultOpen: key === "ps" || key === "psg" || selected.length > 0},
        h(Lookup, {
          id: `${idPrefix}-${key}`,
          placeholder: loaded ? `Search ${map.size} ${c.label.toLowerCase()}` : `Search ${c.label.toLowerCase()}`,
          ...lookupState(ref, key),
          loading: !ref || lookupState(ref, key).loading,
          options: map ? [...map.values()] : [],
          excludeIds: selectedSet,
          onSelect: o => this.setCategory(key, [...selected, o.id])
        }),
        h(Pills, {items, onRemove: item => this.setCategory(key, selected.filter(id => id !== item.id))})
      );
    }),
    autoAddedLabels.length ? h("div", {className: "slds-m-top_small"},
      h(Notice, {variant: "info", title: "Added automatically when running"},
        h("p", {}, autoAddedLabels.join(", ")),
        h("p", {className: "uc-help"}, "Required by the permission sets or groups above."))) : null
    );
  }
}

class TemplateDeleteMenu extends React.Component {
  constructor(props) {
    super(props);
    this.state = {open: false};
  }
  render() {
    const {templates, onDelete} = this.props;
    const {open} = this.state;
    return h("div", {className: "slds-dropdown-trigger slds-dropdown-trigger_click" + (open ? " slds-is-open" : ""), onBlur: () => setTimeout(() => this.setState({open: false}), 150)},
      h(ButtonIcon, {icon: "delete", title: "Delete a template", onClick: () => this.setState({open: !open})}),
      open ? h("div", {className: "slds-dropdown slds-dropdown_right slds-dropdown_small"},
        h("ul", {className: "slds-dropdown__list", role: "menu"},
          templates.map(t => h("li", {key: t.name, className: "slds-dropdown__item", role: "presentation"},
            h("a", {href: "#",
              role: "menuitem",
              onMouseDown: e => e.preventDefault(),
              onClick: e => {
                e.preventDefault();
                this.setState({open: false});
                if (confirm(`Delete the template "${t.name}"?`)) {
                  onDelete(t.name);
                }
              }},
            h("span", {className: "slds-truncate", title: "Delete " + t.name}, "Delete " + t.name))
          ))
        )
      ) : null
    );
  }
}

class UserTargets extends React.Component {
  constructor(props) {
    super(props);
    this.state = {pasteOpen: false, pasteText: "", resolving: false, missing: []};
  }

  async onResolvePaste() {
    const lines = this.state.pasteText.split(/[\n,;\t]+/);
    this.setState({resolving: true});
    try {
      const {users, missing} = await resolveUsers(lines);
      this.props.onAdd(users.map(u => u.raw));
      this.setState({pasteOpen: false, pasteText: "", missing, resolving: false});
    } catch (err) {
      this.setState({resolving: false, missing: ["Lookup failed: " + err.message]});
    }
  }

  async togglePaste() {
    if (this.state.pasteOpen) {
      this.setState({pasteOpen: false});
      return;
    }
    this.setState({pasteOpen: true});
    if (!this.state.pasteText.trim()) {
      const text = await readFromClipboard();
      if (text) {
        this.setState(s => s.pasteOpen && !s.pasteText.trim() ? {pasteText: text} : {});
      }
    }
  }

  render() {
    const {users, onAdd, onRemove, onClear, title = "Users", idPrefix, sfHost, max, emptyText, extraColumns = [], renderHeaderCell, actions} = this.props;
    const {pasteOpen, pasteText, resolving, missing} = this.state;
    const excludeIds = new Set(users.map(u => u.Id));
    const full = max && users.length >= max;
    return h(Card, {
      title: users.length ? `${title} (${users.length})` : title,
      actions: h("div", {className: "slds-button-group-row"},
        actions || null,
        h("div", {className: "slds-button-group-item"}, h(Button, {label: pasteOpen ? "Cancel" : "Paste list", icon: pasteOpen ? "close" : "paste", onClick: () => this.togglePaste(), disabled: full})),
        users.length ? h("div", {className: "slds-button-group-item"}, h(Button, {label: "Clear", onClick: onClear})) : null
      )
    },
    pasteOpen ? h("div", {className: "slds-m-bottom_small"},
      h("div", {className: "slds-form-element"},
        h("label", {className: "slds-form-element__label", htmlFor: idPrefix + "-paste"}, "Usernames, emails or user Ids, one per line"),
        h("div", {className: "slds-form-element__control"},
          h("textarea", {id: idPrefix + "-paste", className: "slds-textarea uc-paste", rows: 5, value: pasteText, onChange: e => this.setState({pasteText: e.target.value})})
        )
      ),
      h("div", {className: "slds-m-top_x-small"},
        h(Button, {label: resolving ? "Finding users…" : "Add users", variant: "brand", disabled: resolving || !pasteText.trim(), onClick: () => this.onResolvePaste()}))
    ) : null,
    missing.length ? h(Notice, {variant: "warning", title: `${plural(missing.length, "user", "users")} not found`}, h("p", {className: "uc-break"}, missing.join(", "))) : null,
    full ? null : h(Lookup, {
      id: idPrefix + "-search",
      placeholder: "Search by name, username, email, alias or Id",
      search: term => searchUsers(term),
      excludeIds,
      minChars: 2,
      onSelect: o => onAdd([o.raw])
    }),
    max ? h("p", {className: "uc-help slds-text-color_weak slds-m-top_xx-small"}, `Up to ${max} users.`) : null,
    users.length === 0
      ? h(EmptyState, {title: emptyText || "No users yet"}, "Search above or paste a list.")
      : h("div", {className: "uc-table-scroll slds-m-top_small"},
        h("table", {className: "slds-table slds-table_cell-buffer slds-table_bordered slds-table_striped"},
          h("thead", {},
            h("tr", {className: "slds-line-height_reset"},
              h("th", {scope: "col"}, "Name"),
              h("th", {scope: "col"}, "Username"),
              h("th", {scope: "col"}, "Profile"),
              h("th", {scope: "col"}, "Role"),
              extraColumns.map(c => h("th", {key: c.key, scope: "col"}, renderHeaderCell ? renderHeaderCell(c) : c.label)),
              h("th", {scope: "col", className: "uc-col-action"}, h("span", {className: "slds-assistive-text"}, "Actions"))
            )
          ),
          h("tbody", {},
            users.map(u => h("tr", {key: u.Id, className: "slds-hint-parent"},
              h("td", {},
                h("a", {href: userSetupLink(sfHost, u.Id), target: "_blank", rel: "noopener"}, u.Name),
                u.IsActive === false ? h(Badge, {label: "Inactive", variant: "warning"}) : null
              ),
              h("td", {className: "uc-break"}, u.Username),
              h("td", {}, u.Profile?.Name || ""),
              h("td", {}, u.UserRole?.Name || ""),
              extraColumns.map(c => h("td", {key: c.key}, c.render(u))),
              h("td", {className: "uc-col-action"}, h(ButtonIcon, {icon: "close", title: "Remove " + u.Name, onClick: () => onRemove(u)}))
            ))
          )
        )
      )
    );
  }
}

function ValidationMessages({validation}) {
  if (!validation) {
    return null;
  }
  const rowErrorCount = Object.keys(validation.rowErrors || {}).length;
  return h("div", {},
    validation.errors.length || rowErrorCount
      ? h(Notice, {variant: "error", title: "Resolve before continuing"},
        h("ul", {className: "slds-list_dotted"},
          validation.errors.map((e, i) => h("li", {key: i}, e)),
          rowErrorCount ? h("li", {}, `${plural(rowErrorCount, "row has errors", "rows have errors")}, highlighted in the table.`) : null
        )) : null,
    validation.warnings.length
      ? h(Notice, {variant: "warning", title: "Review before continuing"},
        h("ul", {className: "slds-list_dotted"}, validation.warnings.map((e, i) => h("li", {key: i}, e)))) : null,
    validation.info.length
      ? h(Notice, {variant: "info"},
        h("ul", {className: "slds-list_dotted"}, validation.info.map((e, i) => h("li", {key: i}, e)))) : null
  );
}

const STATUS_BADGE = {success: ["Done", "success"], error: ["Failed", "error"], skipped: ["Skipped", "light"]};

class ResultsTable extends React.Component {
  constructor(props) {
    super(props);
    this.state = {filter: props.log.some(e => e.status === "error") ? "error" : "all"};
  }
  render() {
    const {log, sfHost} = this.props;
    const {filter} = this.state;
    const counts = summarizeLog(log);
    const rows = filter === "all" ? log : log.filter(e => e.status === filter);
    const filters = [["all", `All (${log.length})`], ["error", `Failed (${counts.error})`], ["success", `Done (${counts.success})`], ["skipped", `Skipped (${counts.skipped})`]];
    return h("div", {},
      h("div", {className: "slds-radio_button-group slds-m-bottom_small", role: "radiogroup"},
        filters.map(([key, label]) => h("span", {key, className: "slds-button slds-radio_button"},
          h("input", {type: "radio", name: "uc-results-filter", id: "uc-results-" + key, value: key, checked: filter === key, onChange: () => this.setState({filter: key})}),
          h("label", {className: "slds-radio_button__label", htmlFor: "uc-results-" + key},
            h("span", {className: "slds-radio_faux"}, label))
        ))
      ),
      rows.length === 0 ? h(EmptyState, {title: "Nothing to show"})
      : h("div", {className: "uc-results-scroll"},
        h("table", {className: "slds-table slds-table_cell-buffer slds-table_bordered slds-table_fixed-layout"},
          h("thead", {},
            h("tr", {className: "slds-line-height_reset"},
              h("th", {scope: "col", className: "uc-w-user"}, "User"),
              h("th", {scope: "col", className: "uc-w-action"}, "Action"),
              h("th", {scope: "col"}, "Item"),
              h("th", {scope: "col", className: "uc-w-status"}, "Status"),
              h("th", {scope: "col"}, "Details")
            )
          ),
          h("tbody", {},
            rows.map((e, i) => h("tr", {key: i},
              h("td", {className: "slds-truncate", title: e.userLabel}, e.userId ? h("a", {href: userSetupLink(sfHost, e.userId), target: "_blank", rel: "noopener"}, e.userLabel) : e.userLabel),
              h("td", {className: "slds-truncate"}, e.action),
              h("td", {className: "slds-truncate", title: e.category ? e.category + ": " + e.itemLabel : e.itemLabel}, e.category ? h("span", {className: "slds-text-color_weak"}, e.category + ": ") : null, e.itemLabel),
              h("td", {}, h(Badge, {label: STATUS_BADGE[e.status][0], variant: STATUS_BADGE[e.status][1]})),
              h("td", {className: "slds-cell-wrap uc-break"}, e.message)
            ))
          )
        )
      )
    );
  }
}

/**
 * Modal that shows progress while a job runs, then the results.
 * job: {title, running, progress: {step, done, total}, log}
 */
function JobModal({job, sfHost, onClose, filePrefix, actions}) {
  if (!job) {
    return null;
  }
  const counts = job.log ? summarizeLog(job.log) : null;
  const summary = counts ? [
    counts.usersCreated ? `${counts.usersCreated} user${counts.usersCreated > 1 ? "s" : ""} created` : null,
    counts.usersFailed ? `${counts.usersFailed} user${counts.usersFailed > 1 ? "s" : ""} not created` : null,
    `${counts.success} done`,
    counts.error ? `${counts.error} failed` : null,
    counts.skipped ? `${counts.skipped} skipped` : null
  ].filter(Boolean).join(", ") : "";
  return h(ConfirmModal, {
    isOpen: true,
    title: job.title,
    modalSize: job.running ? "small" : "large",
    ignoreEsc: job.running,
    onConfirm: job.running ? undefined : onClose,
    confirmLabel: "Close",
    onCopy: job.running || !job.log?.length ? undefined : () => downloadCsvFile(logToCsv(job.log), `${filePrefix || "user-console"}-results-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.csv`),
    copyLabel: h("span", {className: "uc-btn-label", title: "Export CSV"},
      h(Icon, {name: "download", className: "slds-button__icon slds-button__icon_left"}),
      "CSV")
  },
  job.running
    ? h("div", {className: "slds-p-vertical_medium"},
      h(ProgressBar, {done: job.progress?.done || 0, total: job.progress?.total || 1, label: job.progress?.step || "Starting"}),
      h("p", {className: "slds-text-color_weak slds-m-top_small"}, "Keep this tab open until the job finishes."))
    : h("div", {},
      job.error ? h(Notice, {variant: "error", title: "The job didn't complete"}, h("p", {}, job.error)) : null,
      counts ? h(Notice, {variant: counts.error || counts.usersFailed ? "warning" : "success", title: summary},
        counts.error ? h("p", {}, "Resolve the errors and run the job again. Completed steps are skipped.") : null) : null,
      actions ? h("div", {className: "slds-m-bottom_small"}, actions) : null,
      job.log ? h(ResultsTable, {log: job.log, sfHost}) : null
    )
  );
}

const TABS = [
  {key: "create", label: "Create", title: "Create new users"},
  {key: "clone", label: "Clone", title: "Create users with the same access as an existing user"},
  {key: "assign", label: "Assign", title: "Give existing users more access"},
  {key: "remove", label: "Remove", title: "Remove access, freeze or deactivate users"},
  {key: "compare", label: "Compare", title: "Compare access and permissions side by side"},
  {key: "lookup", label: "Who has access", title: "Find every user with a given access or permission"}
];

let rowSeq = 0;

function withAutoFields(row) {
  const next = {...row};
  if (next.aliasAuto) {
    next.Alias = next.FirstName.trim() || next.LastName.trim() ? suggestAlias(next.FirstName, next.LastName) : "";
  }
  if (next.nicknameAuto) {
    next.CommunityNickname = suggestNickname(next);
  }
  return next;
}

const newRow = (data = {}) => withAutoFields({
  key: "row" + (++rowSeq),
  FirstName: "",
  LastName: "",
  Email: "",
  Username: "",
  Alias: "",
  CommunityNickname: "",
  FederationIdentifier: "",
  extra: {},
  userId: null,
  message: null,
  namesFromEmail: false, // true while first/last name were filled from the email, so they follow email edits
  // Alias and nickname follow the name and email until you type your own. Pasted values count as typed.
  aliasAuto: !data.Alias,
  nicknameAuto: !data.CommunityNickname,
  ...data
});
const isEmptyRow = r => !r.userId && !r.FirstName?.trim() && !r.LastName?.trim() && !r.Email?.trim() && !r.Username?.trim();


function bundleSummary(bundle) {
  return CATEGORY_ORDER.filter(k => bundle[k]?.length).map(k => plural(bundle[k].length, CATEGORIES[k].singular)).join(", ");
}

function uniqueById(users) {
  const map = new Map();
  users.forEach(u => map.set(u.Id, u));
  return [...map.values()];
}

function prefillChanged(prev, next) {
  return next && next.nonce && (!prev || prev.nonce !== next.nonce);
}

// Tabs that hold work a reload would lose.
const unsavedTabs = new Set();
window.addEventListener("beforeunload", e => {
  if ([...unsavedTabs].some(tab => tab.hasUnsavedWork())) {
    e.preventDefault();
    e.returnValue = "";
  }
});

class NewUsersTab extends React.Component {
  constructor(props) {
    super(props);
    const {org: ref, sfHost} = props;
    const sbx = sandboxName(sfHost);
    this.state = {
      sourceUser: null,
      sourceFrozen: false,
      profile: null,
      role: null,
      locale: Object.fromEntries(LOCALE_FIELDS.map(f => [f, ref?.localeDefaults?.[f] || ref?.currentUser?.[f] || ""])),
      bundle: emptyBundle(),
      groupsEnabled: Object.fromEntries(FIELD_GROUPS.map(g => [g.key, true])),
      rows: [newRow(), newRow(), newRow()],
      usernameFromEmail: true,
      usernameSuffix: sbx ? "." + sbx : "",
      // Same default as Setup's "Generate new password and notify user immediately".
      notifyUsers: true,
      approvalEmails: "approver", // Setup's default: "Only if I am an approver"
      validation: null,
      reviewing: false,
      validating: false,
      job: null,
      pasteOpen: false,
      pasteText: "",
      addColumnOpen: false,
      // Extra User fields shown as columns: required ones (e.g. a custom Business Unit) plus any you add.
      extraFields: ref ? requiredUserFields(ref).map(name => ({name, required: true})) : [],
      extraDefaults: {}
    };
    // The approval email fields are set from their own dropdown, so they're left out of the settings copy.
    this.copyable = ref ? copyableUserFields(ref).filter(f => !Object.values(APPROVAL_EMAIL_FIELDS).includes(f.name)) : [];
    this.approvalSupported = ref ? approvalEmailsSupported(ref) : false;
    this.pendingPrefill = null;
  }

  fieldMeta(name) {
    return columnMeta(this.props.org, name);
  }

  blankValue(name, {withAll = true} = {}) {
    const {extraDefaults, profile, role, locale, sourceUser, approvalEmails} = this.state;
    const field = this.fieldMeta(name);
    const panel = {
      ...locale,
      ProfileId: profile?.id,
      UserRoleId: role?.id,
      "Profile.Name": profile?.id,
      "UserRole.Name": role?.id,
      ...(this.approvalSupported ? approvalEmailsToFields(approvalEmails) : {})
    };
    const copied = this.copiedFields().some(f => f.name === name) ? sourceUser[name] : null;
    const value = [withAll ? extraDefaults[name] : null, panel[name], copied, field?.defaultValue].find(v => !isBlank(v));
    if (value === undefined) {
      return "";
    }
    if (field?.type === "boolean") {
      return coerceFieldValue(field, String(value)) ? "Yes" : "No";
    }
    return field?.picklistValues?.find(p => p.value === value)?.label || String(value);
  }

  addExtraFields(names) {
    requestData(this.props.org, ...names.filter(n => NAME_COLUMNS[n]).map(n => NAME_COLUMNS[n].items));
    this.setState(s => {
      const have = new Set(s.extraFields.map(f => f.name));
      const added = names.filter(n => !have.has(n) && this.fieldMeta(n));
      const defaults = {...s.extraDefaults};
      // When cloning, start from the source user's value.
      added.forEach(n => {
        if (!PANEL_FIELDS.has(n) && s.sourceUser && s.sourceUser[n] !== null && s.sourceUser[n] !== undefined && defaults[n] === undefined) {
          defaults[n] = String(s.sourceUser[n]);
        }
      });
      return {extraFields: [...s.extraFields, ...added.map(name => ({name, required: false}))], extraDefaults: defaults, validation: null};
    });
  }

  removeExtraField(name) {
    this.setState(s => {
      const defaults = {...s.extraDefaults};
      delete defaults[name];
      return {
        extraFields: s.extraFields.filter(f => f.name !== name),
        extraDefaults: defaults,
        rows: s.rows.map(r => {
          const extra = {...r.extra};
          delete extra[name];
          return {...r, extra};
        }),
        validation: null
      };
    });
  }

  hasUnsavedWork() {
    return !!this.state.job?.running || this.state.rows.some(r => !r.userId && !isEmptyRow(r));
  }

  componentDidMount() {
    unsavedTabs.add(this);
    if (this.props.prefill) {
      if (this.props.org) {
        this.applyPrefill(this.props.prefill);
      } else {
        this.pendingPrefill = this.props.prefill;
      }
    }
  }

  componentDidUpdate(prev) {
    if (!prev.org && this.props.org) {
      const ref = this.props.org;
      this.copyable = copyableUserFields(ref).filter(f => !Object.values(APPROVAL_EMAIL_FIELDS).includes(f.name));
      this.approvalSupported = approvalEmailsSupported(ref);
      const reqFields = requiredUserFields(ref);
      this.setState(s => {
        const have = new Set(s.extraFields.map(f => f.name));
        const added = reqFields.filter(n => !have.has(n)).map(name => ({name, required: true}));
        const locale = {...s.locale};
        for (const f of LOCALE_FIELDS) {
          if (!locale[f]) {
            locale[f] = ref.localeDefaults?.[f] || ref.currentUser?.[f] || "";
          }
        }
        return {
          locale,
          extraFields: added.length ? [...added, ...s.extraFields] : s.extraFields
        };
      });
      if (this.pendingPrefill) {
        const p = this.pendingPrefill;
        this.pendingPrefill = null;
        this.applyPrefill(p);
      }
    }
    if (prefillChanged(prev.prefill, this.props.prefill)) {
      if (this.props.org) {
        this.applyPrefill(this.props.prefill);
      } else {
        this.pendingPrefill = this.props.prefill;
      }
    }
  }

  applyPrefill(p) {
    if (p.sourceUserId) {
      this.loadSource(p.sourceUserId);
    }
  }

  async loadSource(userId) {
    const {org: ref, spin, notify} = this.props;
    const task = loadSnapshots([userId], ref, {withFields: true}).then(async snapshots => {
      const snap = snapshots.get(to18(userId));
      if (!snap) {
        notify("error", "User not found", "The source user couldn't be loaded.");
        return;
      }
      const u = snap.user;
      await ensureData(ref, "profiles", ...(u.UserRoleId ? ["roles"] : []),
        ...CATEGORY_ORDER.filter(key => snap.assignments[key].size));
      this.setState({
        sourceUser: u,
        sourceFrozen: snap.frozen,
        profile: ref.profiles.get(u.ProfileId) || null,
        role: ref.roles.get(u.UserRoleId) || null,
        locale: Object.fromEntries(LOCALE_FIELDS.map(f => [f, u[f] || this.state.locale[f]])),
        approvalEmails: approvalEmailsFromUser(u),
        bundle: bundleFromSnapshot(snap, ref),
        extraDefaults: Object.fromEntries(this.state.extraFields
          .filter(f => !PANEL_FIELDS.has(f.name) && u[f.name] !== null && u[f.name] !== undefined && u[f.name] !== "")
          .map(f => [f.name, String(u[f.name])])),
        validation: null
      });
    }).catch(err => notify("error", "Couldn't load the source user", err.message));
    spin(task);
  }

  usernameFor(row) {
    const {usernameFromEmail, usernameSuffix} = this.state;
    if (!usernameFromEmail) {
      return row.Username.trim();
    }
    return row.Email.trim() ? row.Email.trim() + usernameSuffix.trim() : "";
  }

  copiedFields() {
    const {sourceUser, groupsEnabled} = this.state;
    if (!this.props.clone || !sourceUser) {
      return [];
    }
    return this.copyable.filter(f => groupsEnabled[f.group] && sourceUser[f.name] !== null && sourceUser[f.name] !== undefined && sourceUser[f.name] !== "");
  }

  buildRecord(row, generated) {
    const {sourceUser, profile, role, locale} = this.state;
    const rec = {};
    for (const f of this.copiedFields()) {
      rec[f.name] = sourceUser[f.name];
    }
    Object.assign(rec, locale);
    if (this.approvalSupported) {
      Object.assign(rec, approvalEmailsToFields(this.state.approvalEmails));
    }
    rec.ProfileId = profile?.id;
    if (role) {
      rec.UserRoleId = role.id;
    }
    if (row.FirstName.trim()) {
      rec.FirstName = row.FirstName.trim();
    }
    rec.LastName = row.LastName.trim();
    rec.Email = row.Email.trim();
    rec.Username = this.usernameFor(row);
    rec.Alias = generated.Alias;
    rec.CommunityNickname = generated.CommunityNickname;
    if (row.FederationIdentifier.trim()) {
      rec.FederationIdentifier = row.FederationIdentifier.trim();
    }
    for (const [name, value] of Object.entries(row.extra)) {
      rec[name] = coerceFieldValue(this.fieldMeta(name), value);
    }
    rec.IsActive = true;
    return rec;
  }

  /** Row value, or the "value for all users" when the cell is empty. Only fields still shown as columns. */
  effectiveExtra(row) {
    const extra = {};
    for (const source of [this.state.extraDefaults, row.extra || {}]) {
      // Name columns go last so they win over the matching Id column.
      const names = this.state.extraFields.map(f => f.name).sort((a, b) => !!NAME_COLUMNS[a] - !!NAME_COLUMNS[b]);
      for (const name of names) {
        const value = source[name];
        if (value !== undefined && String(value).trim() !== "") {
          extra[NAME_COLUMNS[name]?.idField || name] = value;
        }
      }
    }
    return extra;
  }

  preparedRows() {
    return this.state.rows.filter(r => !isEmptyRow(r)).map(r => ({...r, Username: this.usernameFor(r), extra: this.effectiveExtra(r)}));
  }

  async onReview() {
    const {org: ref, notify} = this.props;
    const {bundle, profile} = this.state;
    const rows = this.preparedRows();
    if (!rows.length) {
      notify("info", "Add at least one user", "Fill in a row or paste users from a spreadsheet.");
      return;
    }
    this.setState({validating: true});
    try {
      const createdIds = rows.filter(r => r.userId).map(r => r.userId);
      const targets = createdIds.length ? [...(await loadUsers(createdIds)).values()] : [];
      const validation = await validateProvisioning({rows, targets, bundle, profileId: profile?.id, ref});
      this.setState(s => ({
        rows: s.rows.map(r => {
          const g = validation.generated[r.key];
          return g && r.nicknameAuto && !r.userId ? {...r, CommunityNickname: g.CommunityNickname} : r;
        }),
        validation,
        reviewing: true,
        validating: false
      }));
    } catch (err) {
      this.setState({validating: false});
      notify("error", "Review failed", err.message);
    }
  }

  async onRun() {
    const {org: ref} = this.props;
    const {validation} = this.state;
    const rows = this.preparedRows();
    const newUsers = rows.filter(r => !r.userId).map(r => ({
      rowKey: r.key,
      label: [r.FirstName, r.LastName].filter(Boolean).join(" "),
      record: this.buildRecord(r, validation.generated[r.key])
    }));
    const targets = rows.filter(r => r.userId).map(r => ({id: r.userId, label: [r.FirstName, r.LastName].filter(Boolean).join(" "), rowKey: r.key}));
    const notify = this.state.notifyUsers;
    const title = newUsers.length ? `Creating ${plural(newUsers.length, "user")}` : "Assigning access";
    this.setState({reviewing: false, job: {title, running: true, progress: null}});
    try {
      const {log, created} = await runProvisioning({
        newUsers,
        targets,
        bundle: validation.effectiveBundle,
        ref,
        notify,
        onProgress: progress => this.setState(s => ({job: {...s.job, progress}}))
      });
      const createdTargets = newUsers.filter(u => created.has(u.rowKey)).map(u => ({id: created.get(u.rowKey), label: u.label, rowKey: u.rowKey}));
      const errorsByRow = {};
      log.filter(e => e.status === "error" && e.rowKey).forEach(e => {
        (errorsByRow[e.rowKey] = errorsByRow[e.rowKey] || []).push((e.category ? e.category + " " + e.itemLabel + ": " : "") + e.message);
      });
      this.setState(s => ({
        rows: s.rows.map(r => ({...r, userId: r.userId || created.get(r.key) || null, message: errorsByRow[r.key]?.join(" | ") || null})),
        job: {title: "Results", running: false, log, createdTargets, notified: notify},
        validation: null
      }));
      const c = summarizeLog(log);
      this.props.notify(c.error ? "warning" : "success",
        c.usersCreated ? `${plural(c.usersCreated, "user")} created` : "Access assigned",
        c.error ? `${plural(c.error, "step")} failed. See the results for details.`
        : c.usersCreated && notify ? "Salesforce is emailing each new user a link to set their password." : "Everything finished without errors.");
    } catch (err) {
      this.setState({job: {title: "Results", running: false, error: err.message, log: []}});
    }
  }

  async onSendResets(targets) {
    const {org: ref} = this.props;
    this.setState({job: {title: "Sending password reset emails", running: true}});
    const {log} = await runPasswordResets({
      targets,
      currentUserId: ref.currentUser?.Id,
      onProgress: progress => this.setState(s => ({job: {...s.job, progress}}))
    });
    this.setState({job: {title: "Results", running: false, log, resetsSent: true}});
    const c = summarizeLog(log);
    this.props.notify(c.error ? "warning" : "success", c.error ? `${plural(c.error, "email")} not sent` : "Password reset emails sent", `${c.success} of ${targets.length} sent.`);
  }

  renderJobActions(job) {
    if (!job || job.running) {
      return null;
    }
    const have = new Set(this.state.extraFields.map(f => f.name));
    const asked = [...new Set((job.log || []).filter(e => e.status === "error").flatMap(e => e.fields || []))]
      .filter(n => !have.has(n) && this.fieldMeta(n)?.createable);
    const addFields = asked.length ? h(Notice, {variant: "warning", title: "Salesforce requires fields that aren't in the table"},
      h("p", {className: "slds-m-bottom_x-small"}, asked.map(n => this.fieldMeta(n).label).join(", ")
        + ". A validation rule probably makes them mandatory."),
      h(Button, {label: `Add ${asked.length > 1 ? "them" : "it"} as column${asked.length > 1 ? "s" : ""}`,
        variant: "brand",
        onClick: () => {
          this.addExtraFields(asked);
          this.setState({job: null, addColumnOpen: true});
        }})) : null;
    const resets = this.renderResetOffer(job);
    return addFields || resets ? h("div", {}, addFields, resets) : null;
  }

  renderResetOffer(job) {
    if (job.resetsSent || job.notified || !job.createdTargets?.length) {
      return null;
    }
    const n = job.createdTargets.length;
    return h(Notice, {variant: "info", title: `${plural(n, "user was", "users were")} created without a notification email`},
      h("p", {className: "slds-m-bottom_x-small"}, "Send them a password reset email now, or later from the Assign tab."),
      h(Button, {label: `Send password reset email${n > 1 ? "s" : ""} (${n})`, variant: "brand", onClick: () => this.onSendResets(job.createdTargets)}));
  }

  updateRow(key, patch) {
    this.setState(s => ({rows: s.rows.map(r => {
      if (r.key !== key) {
        return r;
      }
      let next = {...r, ...patch, message: null};
      if ("Alias" in patch) {
        // Clearing the box hands it back to the automatic value.
        next.aliasAuto = !String(patch.Alias).trim();
      }
      if ("CommunityNickname" in patch) {
        next.nicknameAuto = !String(patch.CommunityNickname).trim();
      }
      if ("FirstName" in patch || "LastName" in patch) {
        // The user typed a name: stop filling it from the email.
        next.namesFromEmail = false;
      } else if ("Email" in patch && (r.namesFromEmail || (!r.FirstName.trim() && !r.LastName.trim()))) {
        const names = namesFromEmail(patch.Email);
        Object.assign(next, names || {FirstName: "", LastName: ""}, {namesFromEmail: !!names});
      }
      next = withAutoFields(next);
      return next;
    }),
    validation: null}));
  }

  onPasteConfirm(parsed) {
    this.addExtraFields([...new Set(parsed.rows.flatMap(r => Object.keys(r.extra || {})))]);
    this.setState(s => {
      const kept = s.rows.filter(r => !isEmptyRow(r));
      const added = parsed.rows.map(r => newRow({...r, extra: r.extra || {}}));
      const anyUsername = added.some(r => r.Username);
      return {
        rows: [...kept, ...added],
        pasteOpen: false,
        pasteText: "",
        usernameFromEmail: anyUsername ? false : s.usernameFromEmail,
        validation: null
      };
    });
  }

  renderSource() {
    const {sourceUser, sourceFrozen} = this.state;
    return h(CollapsibleCard, {id: `uc-${this.props.tabKey}-source`,
      title: "Copy from",
      icon: "copy",
      summary: sourceUser ? `${sourceUser.Name} (${sourceUser.Username})` : "No user chosen"},
    sourceUser
      ? h("div", {},
        h("div", {className: "slds-grid slds-grid_vertical-align-center"},
          h("div", {className: "slds-col"},
            h("a", {href: userSetupLink(this.props.sfHost, sourceUser.Id), target: "_blank", rel: "noopener", className: "slds-text-heading_small"}, sourceUser.Name),
            sourceUser.IsActive === false ? h(Badge, {label: "Inactive", variant: "warning"}) : null,
            sourceFrozen ? h(Badge, {label: "Frozen", variant: "warning"}) : null,
            h("p", {className: "slds-text-color_weak uc-break"}, sourceUser.Username),
            h("p", {className: "slds-text-color_weak"}, [sourceUser.Profile?.Name, sourceUser.UserRole?.Name].filter(Boolean).join(", "))
          ),
          h("div", {className: "slds-col slds-no-flex"},
            h(Button, {label: "Change", onClick: () => this.setState({sourceUser: null})}))
        ),
        sourceUser.IsActive === false ? h("div", {className: "slds-m-top_small"},
          h(Notice, {variant: "warning"}, "This user is inactive. Check that their access is still what new users need.")) : null
      )
      : h(Lookup, {
        id: "uc-clone-source",
        label: "User to copy",
        placeholder: "Search by name, username or email",
        search: term => searchUsers(term),
        minChars: 2,
        onSelect: o => this.loadSource(o.id),
        help: "Their profile, role, locale, access and user settings are copied. You can change anything before creating."
      })
    );
  }

  renderProfile() {
    const {org: ref} = this.props;
    const {profile, role, locale} = this.state;
    const localeLabels = {TimeZoneSidKey: "Time zone", LocaleSidKey: "Locale", LanguageLocaleKey: "Language", EmailEncodingKey: "Email encoding"};
    return h(CollapsibleCard, {
      id: `uc-${this.props.tabKey}-profile-card`,
      title: "Profile, role and locale",
      icon: "settings",
      summary: [profile?.label || "No profile", role?.label, locale.TimeZoneSidKey, locale.LocaleSidKey].filter(Boolean).join(", ")
    },
    h("div", {className: "slds-form slds-form_stacked"},
      h(SingleLookup, {
        id: `uc-${this.props.tabKey}-profile`,
        label: "Profile",
        required: true,
        placeholder: "Search profiles",
        options: ref ? [...ref.profiles.values()] : [],
        ...lookupState(ref, "profiles"),
        loading: !ref || lookupState(ref, "profiles").loading,
        selected: profile,
        onSelect: o => this.setState({profile: o, validation: null}),
        onClear: () => this.setState({profile: null, validation: null})
      }),
      h(SingleLookup, {
        id: `uc-${this.props.tabKey}-role`,
        label: "Role",
        placeholder: "Search roles (optional)",
        options: ref ? [...ref.roles.values()] : [],
        ...lookupState(ref, "roles"),
        loading: !ref || lookupState(ref, "roles").loading,
        selected: role,
        onSelect: o => this.setState({role: o}),
        onClear: () => this.setState({role: null})
      }),
      h("div", {className: "slds-grid slds-wrap slds-gutters_small slds-m-top_x-small"},
        LOCALE_FIELDS.map(f => h("div", {key: f, className: "slds-col slds-size_1-of-1 slds-medium-size_1-of-2"},
          h(Select, {
            id: `uc-${this.props.tabKey}-${f}`,
            label: localeLabels[f],
            value: locale[f],
            placeholder: ref ? undefined : "Select…",
            disabled: !ref,
            options: ref ? picklistOptions(ref, f) : [],
            onChange: v => this.setState(s => ({locale: {...s.locale, [f]: v}}))
          })
        ))
      ),
      !ref || this.approvalSupported ? h(Select, {
        id: `uc-${this.props.tabKey}-approval-emails`,
        label: "Receive approval request emails",
        value: this.state.approvalEmails,
        disabled: !ref,
        options: APPROVAL_EMAIL_OPTIONS,
        onChange: v => this.setState({approvalEmails: v})
      }) : null
    )
    );
  }

  renderSettings() {
    const {sourceUser, groupsEnabled} = this.state;
    if (!sourceUser) {
      return null;
    }
    const withValues = this.copyable.filter(f => sourceUser[f.name] !== null && sourceUser[f.name] !== undefined && sourceUser[f.name] !== "");
    const total = this.copiedFields().length;
    const display = (f) => {
      const v = sourceUser[f.name];
      if (f.name === "ManagerId" && sourceUser.Manager?.Name) {
        return sourceUser.Manager.Name;
      }
      if (typeof v === "boolean") {
        return v ? "Yes" : "No";
      }
      return String(v);
    };
    return h(CollapsibleCard, {id: `uc-${this.props.tabKey}-settings`,
      title: `User settings (${total} copied)`,
      icon: "settings",
      summary: `${plural(total, "setting")} copied from ${sourceUser.Name}`},
    h("p", {className: "slds-text-color_weak slds-m-bottom_small"}, "Fields read from the source user. Names, email, username, federation ID and other personal fields are never copied."),
    FIELD_GROUPS.map(g => {
      const fields = withValues.filter(f => f.group === g.key);
      if (!fields.length) {
        return null;
      }
      return h(Section, {key: g.key,
        title: g.label,
        count: fields.length,
        defaultOpen: false,
        actions: h("div", {className: "uc-section-toggle"},
          h(Checkbox, {id: `uc-group-${g.key}`, label: "Copy", checked: groupsEnabled[g.key], onChange: v => this.setState(s => ({groupsEnabled: {...s.groupsEnabled, [g.key]: v}}))}))},
      h("p", {className: "uc-help slds-text-color_weak slds-m-bottom_x-small"}, g.hint),
      h("dl", {className: "slds-list_horizontal slds-wrap uc-field-list" + (groupsEnabled[g.key] ? "" : " uc-muted")},
        fields.map(f => [
          h("dt", {key: f.name + "-t", className: "slds-item_label slds-text-color_weak slds-truncate", title: f.name}, f.label),
          h("dd", {key: f.name + "-d", className: "slds-item_detail slds-truncate", title: display(f)}, display(f))
        ])
      )
      );
    })
    );
  }

  async openPasteModal() {
    this.setState({pasteOpen: true});
    if (!this.state.pasteText.trim()) {
      const text = await readFromClipboard();
      if (text) {
        this.setState(s => s.pasteOpen && !s.pasteText.trim() ? {pasteText: text} : {});
      }
    }
  }

  renderRows() {
    const {rows, usernameFromEmail, usernameSuffix, validation} = this.state;
    const rowErrors = validation?.rowErrors || {};
    const filled = rows.filter(r => !isEmptyRow(r));
    return h(Card, {
      title: filled.length ? `New users (${filled.length})` : "New users",
      actions: h("div", {className: "slds-button-group-row"},
        h("div", {className: "slds-button-group-item"}, h(Button, {label: "Add row", icon: "add", onClick: () => this.setState(s => ({rows: [...s.rows, newRow()]}))})),
        h("div", {className: "slds-button-group-item"}, h(Button, {label: "Add column", icon: "add", onClick: () => this.setState({addColumnOpen: true})})),
        h("div", {className: "slds-button-group-item"}, h(Button, {label: "Paste rows", icon: "paste", onClick: () => this.openPasteModal()})),
        h("div", {className: "slds-button-group-item"}, h(Button, {label: "Clear", onClick: () => this.setState({rows: [newRow()], validation: null})}))
      )
    },
    h("div", {className: "slds-grid slds-wrap slds-gutters_small slds-grid_vertical-align-end slds-m-bottom_small"},
      h("div", {className: "slds-col slds-no-flex"},
        h(Toggle, {id: `uc-${this.props.tabKey}-username-email`, label: "Use email as username", checked: usernameFromEmail, onChange: v => this.setState({usernameFromEmail: v, validation: null})})),
      usernameFromEmail ? h("div", {className: "slds-col slds-no-flex uc-suffix"},
        h(TextInput, {id: `uc-${this.props.tabKey}-suffix`, label: "Username suffix", value: usernameSuffix, placeholder: "e.g. .uat", onChange: v => this.setState({usernameSuffix: v, validation: null})})) : null,
      h("div", {className: "slds-col"},
        h("p", {className: "uc-help slds-text-color_weak"}, "Names, alias and nickname fill in from the email (for example first.last@company.com) until you type your own. Usernames must be unique across all Salesforce orgs."))
    ),
    h("div", {className: "slds-m-bottom_small"},
      h(Checkbox, {
        id: `uc-${this.props.tabKey}-notify`,
        label: "Generate new password and notify user immediately",
        checked: this.state.notifyUsers,
        onChange: v => this.setState({notifyUsers: v}),
        help: this.state.notifyUsers
          ? "Salesforce emails each new user a link to set their password, as when this box is ticked in Setup."
          : "Users are created without an email. You can send password reset emails from the results or the Assign tab."
      })
    ),
    h("div", {className: "uc-table-scroll"},
      h("table", {className: "slds-table slds-table_bordered slds-table_cell-buffer uc-edit-table"},
        h("thead", {},
          h("tr", {className: "slds-line-height_reset"},
            h("th", {scope: "col", className: "uc-col-num"}, "#"),
            h("th", {scope: "col"}, "First name"),
            h("th", {scope: "col"}, h("abbr", {className: "slds-required", title: "required"}, "*"), "Last name"),
            h("th", {scope: "col"}, h("abbr", {className: "slds-required", title: "required"}, "*"), "Email"),
            h("th", {scope: "col"}, h("abbr", {className: "slds-required", title: "required"}, "*"), "Username"),
            h("th", {scope: "col", className: "uc-col-alias"}, h("abbr", {className: "slds-required", title: "required"}, "*"), "Alias"),
            h("th", {scope: "col"}, h("abbr", {className: "slds-required", title: "required"}, "*"), "Nickname"),
            h("th", {scope: "col"}, "Federation ID"),
            this.state.extraFields.map(({name, required}) => h("th", {key: name, scope: "col", className: "uc-col-extra"},
              required ? h("abbr", {className: "slds-required", title: "required"}, "*") : null,
              h("span", {title: name}, this.fieldMeta(name)?.label || name))),
            h("th", {scope: "col", className: "uc-col-status"}, "Status"),
            h("th", {scope: "col", className: "uc-col-action"}, h("span", {className: "slds-assistive-text"}, "Remove"))
          )
        ),
        h("tbody", {},
          rows.map((r, i) => {
            const errs = [...(rowErrors[r.key] || []), ...(r.message ? [r.message] : [])];
            const locked = !!r.userId;
            const cell = (field, extraProps = {}) => h("td", {},
              h("input", {
                className: "slds-input uc-cell-input",
                value: r[field],
                disabled: locked,
                "aria-label": field,
                onChange: e => this.updateRow(r.key, {[field]: e.target.value}),
                ...extraProps
              })
            );
            return [
              h("tr", {key: r.key, className: errs.length ? "uc-row-error" : ""},
                h("td", {className: "uc-col-num slds-text-color_weak"}, i + 1),
                cell("FirstName"),
                cell("LastName"),
                cell("Email", {type: "email"}),
                h("td", {},
                  usernameFromEmail
                    ? h("span", {className: "uc-computed uc-break", title: "From email"}, this.usernameFor(r) || h("span", {className: "slds-text-color_weak"}, "From email"))
                    : h("input", {className: "slds-input uc-cell-input", value: r.Username, disabled: locked, "aria-label": "Username", onChange: e => this.updateRow(r.key, {Username: e.target.value})})
                ),
                h("td", {className: "uc-col-alias"},
                  h("input", {className: "slds-input uc-cell-input",
                    value: r.Alias,
                    disabled: locked,
                    maxLength: 8,
                    "aria-label": "Alias",
                    title: r.aliasAuto ? "Filled from the name. Type to change it." : "",
                    onChange: e => this.updateRow(r.key, {Alias: e.target.value})})),
                h("td", {},
                  h("input", {className: "slds-input uc-cell-input",
                    value: r.CommunityNickname,
                    disabled: locked,
                    maxLength: 40,
                    "aria-label": "Nickname",
                    title: r.nicknameAuto ? "Filled from the email. A number is added during review if it's taken. Type to change it." : "",
                    onChange: e => this.updateRow(r.key, {CommunityNickname: e.target.value})})),
                cell("FederationIdentifier"),
                this.state.extraFields.map(({name}) => h("td", {key: name, className: "uc-col-extra"},
                  h(FieldInput, {
                    field: this.fieldMeta(name),
                    compact: true,
                    disabled: locked,
                    value: r.extra?.[name],
                    placeholder: this.blankValue(name),
                    onOpen: NAME_COLUMNS[name] && (() => requestData(this.props.org, NAME_COLUMNS[name].items)),
                    label: this.fieldMeta(name)?.label || name,
                    onChange: v => this.updateRow(r.key, {extra: {...r.extra, [name]: v}})
                  }))),
                h("td", {className: "uc-col-status"},
                  r.userId
                    ? h("a", {href: userSetupLink(this.props.sfHost, r.userId), target: "_blank", rel: "noopener"}, h(Badge, {label: "Created", variant: "success", className: ""}))
                    : errs.length
                      ? h(Badge, {label: "Error", variant: "error", className: ""})
                      : h("span", {className: "uc-status-text"}, isEmptyRow(r) ? "Empty" : "Not created")
                ),
                h("td", {className: "uc-col-action"},
                  h("button", {type: "button", className: "slds-button slds-button_icon", title: "Remove row", onClick: () => this.setState(s => ({rows: s.rows.filter(x => x.key !== r.key), validation: null}))},
                    h(Icon, {name: "delete", className: "slds-button__icon"}),
                    h("span", {className: "slds-assistive-text"}, "Remove row")))
              ),
              errs.length ? h("tr", {key: r.key + "-err", className: "uc-row-error-detail"},
                h("td", {}),
                h("td", {colSpan: 9 + this.state.extraFields.length, className: "slds-text-color_error slds-cell-wrap"}, errs.join(" "))) : null
            ];
          })
        )
      )
    )
    );
  }

  renderAddColumnModal() {
    const {org: ref, tabKey} = this.props;
    const {addColumnOpen, extraFields, extraDefaults} = this.state;
    if (!addColumnOpen) {
      return null;
    }
    const have = new Set(extraFields.map(f => f.name));
    return h(ConfirmModal, {
      isOpen: true,
      title: "Add column",
      modalSize: "small",
      containerClassName: "uc-add-column-modal",
      onCancel: () => this.setState({addColumnOpen: false}),
      onConfirm: () => this.setState({addColumnOpen: false}),
      confirmLabel: "Done"
    },
    h("p", {className: "slds-m-bottom_small slds-text-color_weak"},
      "Add a User field as a column. Set a default for all users below, then override it in individual rows when needed."),
    h(Lookup, {
      id: `uc-${tabKey}-modal-add-field`,
      label: "User field",
      placeholder: "Search User fields",
      loading: !ref,
      options: ref ? extraFieldOptions(ref) : [],
      excludeIds: have,
      maxOptions: Infinity,
      keepOpen: false,
      onSelect: o => this.addExtraFields([o.id])
    }),
    extraFields.length ? h("div", {className: "slds-m-top_medium"},
      h("div", {className: "slds-text-title_caps slds-m-bottom_x-small"}, "Columns in the table"),
      extraFields.map(({name, required}) => {
        const field = this.fieldMeta(name);
        const label = field?.label || name;
        return h("div", {key: name, className: "uc-column-setting"},
          h("div", {className: "uc-column-setting__header"},
            h("span", {title: name}, required ? h("abbr", {className: "slds-required", title: "required"}, "*") : null, label),
            required
              ? h(Badge, {label: "Required", variant: "light"})
              : h("button", {type: "button", className: "slds-button slds-button_icon slds-button_icon-border-filled", title: "Remove " + label, onClick: () => this.removeExtraField(name)},
                h(Icon, {name: "close", className: "slds-button__icon"}),
                h("span", {className: "slds-assistive-text"}, "Remove"))
          ),
          h("div", {className: "slds-form-element"},
            h("label", {className: "slds-form-element__label", htmlFor: `uc-${tabKey}-default-${name}`}, "Value for all users (optional)"),
            h("div", {className: "slds-form-element__control"},
              h(FieldInput, {
                field,
                id: `uc-${tabKey}-default-${name}`,
                onOpen: NAME_COLUMNS[name] && (() => requestData(ref, NAME_COLUMNS[name].items)),
                value: extraDefaults[name],
                placeholder: this.blankValue(name, {withAll: false}),
                label: `${label}: value for all users`,
                onChange: v => this.setState(st => ({extraDefaults: {...st.extraDefaults, [name]: v}, validation: null}))
              }))
          )
        );
      })
    ) : null,
    h("p", {className: "uc-help slds-text-color_weak slds-m-top_small"},
      "Fields made mandatory by a validation rule can't be detected in advance. If creating fails on one, the results let you add it here.")
    );
  }

  renderPasteModal() {
    const {org: ref} = this.props;
    const {pasteOpen, pasteText} = this.state;
    if (!pasteOpen) {
      return null;
    }
    const parsed = pasteText.trim() && ref ? parsePastedUsers(pasteText, ref) : {rows: [], columns: [], unknown: []};
    const lists = parsed.columns.filter(c => NAME_COLUMNS[c]).map(c => NAME_COLUMNS[c].items);
    const listError = lists.map(key => ref.errors[key]).find(Boolean);
    return h(ConfirmModal, {
      isOpen: true,
      title: "Paste users from a spreadsheet",
      modalSize: "medium",
      onCancel: () => this.setState({pasteOpen: false}),
      onConfirm: () => this.onPasteConfirm(parsed),
      confirmLabel: parsed.rows.length ? `Add ${plural(parsed.rows.length, "user")}` : "Add users",
      confirmDisabled: !parsed.rows.length || !lists.every(key => isLoaded(ref, key))
    },
    h("p", {className: "slds-m-bottom_small"}, "Copy rows from Excel or Google Sheets and paste them here. With a header row, columns can be in any order and can include any User field API name (for example Title, Department, ManagerId). Without a header, the order is first name, last name, email, username, alias, federation ID."),
    h("textarea", {className: "slds-textarea uc-paste",
      rows: 10,
      autoFocus: true,
      value: pasteText,
      placeholder: "First Name\tLast Name\tEmail\nPrem\tKumar\tprem@example.com",
      onChange: e => {
        const text = e.target.value;
        this.setState({pasteText: text});
        if (ref) {
          requestData(ref, ...parsePastedUsers(text, ref).columns.filter(c => NAME_COLUMNS[c]).map(c => NAME_COLUMNS[c].items));
        }
      }}),
    listError ? h(Notice, {variant: "error"}, `Couldn't load names: ${listError}. Edit the text to retry.`) : null,
    pasteText.trim() ? h("div", {className: "slds-m-top_small"},
      h("p", {}, `${plural(parsed.rows.length, "user")} found. Columns: ${parsed.columns.join(", ") || "none recognized"}.`),
      parsed.unknown.length ? h(Notice, {variant: "warning"}, `Ignored columns: ${parsed.unknown.join(", ")}`) : null
    ) : null
    );
  }

  renderReview() {
    const {sfHost} = this.props;
    const {reviewing, validation, profile, role, sourceUser} = this.state;
    if (!reviewing || !validation) {
      return null;
    }
    const rows = this.preparedRows();
    const toCreate = rows.filter(r => !r.userId).length;
    const existing = rows.length - toCreate;
    const eff = validation.effectiveBundle;
    const confirmLabel = toCreate ? `Create ${plural(toCreate, "user")}` : "Assign access";
    return h(ConfirmModal, {
      isOpen: true,
      title: "Review",
      modalSize: "medium",
      onCancel: () => this.setState({reviewing: false}),
      onConfirm: () => this.onRun(),
      confirmLabel,
      confirmDisabled: !validation.ok
    },
    h("ul", {className: "slds-list_dotted slds-m-bottom_medium"},
      toCreate ? h("li", {}, `Creates ${plural(toCreate, "user")} with profile ${profile?.label || "(none)"}${role ? " and role " + role.label : ""}${rows.some(r => !r.userId && (r.extra.ProfileId || r.extra.UserRoleId)) ? " (rows with their own profile or role use that instead)" : ""}.`) : null,
      existing ? h("li", {}, `Retries access for ${plural(existing, "user")} created earlier. Anything they already have is skipped.`) : null,
      bundleSize(eff) ? h("li", {}, `Assigns ${bundleSummary(eff)} to each user.`) : h("li", {}, "No additional access is assigned."),
      this.props.clone && sourceUser ? h("li", {}, `Copies ${this.copiedFields().length} user settings from ${sourceUser.Name}.`) : null,
      toCreate ? h("li", {}, this.state.notifyUsers
        ? `Salesforce emails ${toCreate === 1 ? "the new user" : "each of the " + toCreate + " new users"} a link to set their password.`
        : "No emails are sent. You can send password reset emails afterwards.") : null
    ),
    toCreate && isProductionOrg(sfHost) ? h(Notice, {variant: "warning", title: "This is a production org"}, "Users can be deactivated later, but never deleted.") : null,
    toCreate && this.state.notifyUsers && !isProductionOrg(sfHost) ? h(Notice, {variant: "warning", title: "Emails will be sent from this sandbox"},
      "Password emails are system emails, so Salesforce delivers them regardless of the sandbox's email deliverability setting. To create the users without notifying them, clear Generate new password and notify user immediately.") : null,
    h(ValidationMessages, {validation})
    );
  }

  render() {
    const {org: ref, clone, sfHost, tabKey} = this.props;
    const {bundle, validating, job, validation, sourceUser} = this.state;
    const filled = this.state.rows.filter(r => !isEmptyRow(r));
    const blocked = clone && !sourceUser;
    const profileColumn = this.state.extraFields.some(f => f.name === "ProfileId" || f.name === "Profile.Name");
    const summary = [
      clone && sourceUser ? "Copy of " + sourceUser.Name : null,
      this.state.profile?.label || (profileColumn ? "Profile from column" : "No profile"),
      this.state.role?.label,
      bundleSize(bundle) ? bundleSummary(bundle) : "no extra access",
      this.state.extraFields.length ? plural(this.state.extraFields.length, "extra field") : null
    ].filter(Boolean).join(", ");
    return h("div", {className: "uc-tab"},
      h(SplitLayout, {
        idPrefix: `uc-${tabKey}`,
        canCollapse: !blocked,
        summary,
        warning: this.state.profile || profileColumn ? null : "Profile required",
        left: h("div", {className: "uc-stack"},
          clone ? this.renderSource() : null,
          blocked ? null : this.renderProfile(),
          blocked ? null : h(AccessPicker, {
            org: ref,
            sfHost,
            idPrefix: `uc-${tabKey}-access`,
            bundle,
            title: "Access",
            emptyHint: clone ? null : "Pick what the new users get, or load a saved template.",
            autoAdded: validation ? {psl: validation.effectiveBundle.psl.filter(id => !bundle.psl.includes(id))} : {},
            onChange: b => this.setState({bundle: b, validation: null}),
            templateExtras: () => ({profileId: this.state.profile?.id, roleId: this.state.role?.id}),
            onTemplateLoaded: t => this.setState({
              profile: (t.profileId && ref.profiles.get(t.profileId)) || this.state.profile,
              role: (t.roleId && ref.roles.get(t.roleId)) || this.state.role
            }),
            onNotify: this.props.notify
          }),
          clone ? this.renderSettings() : null
        ),
        right: blocked
          ? h(Card, {title: "New users"}, h(EmptyState, {title: "Choose a user to copy"}, "Pick the source user on the left. Their access becomes the starting point for every new user."))
          : this.renderRows()
      }),
      blocked ? null : h(ActionBar, {
        text: filled.length ? `${plural(filled.length, "user")}${bundleSize(bundle) ? ", " + bundleSummary(bundle) + " each" : ""}` : "No users yet",
        buttonLabel: validating ? "Checking…" : "Review",
        disabled: !ref || validating || !filled.length,
        onClick: () => this.onReview()
      }),
      this.renderAddColumnModal(),
      this.renderPasteModal(),
      this.renderReview(),
      h(JobModal, {job, sfHost, filePrefix: tabKey, actions: this.renderJobActions(job), onClose: () => this.setState({job: null})})
    );
  }
}

/**
 * Left settings panel + right work area. The panel can be hidden to give the right side the full width;
 * a one-line summary of the settings stays visible above it.
 */
class SplitLayout extends React.Component {
  constructor(props) {
    super(props);
    this.state = {collapsed: false};
  }

  render() {
    const {left, right, summary, warning, canCollapse = true, idPrefix} = this.props;
    const collapsed = canCollapse && this.state.collapsed;
    return h("div", {className: "slds-grid slds-wrap slds-gutters_small uc-split-layout"},
      h("div", {className: "slds-col slds-size_1-of-1 slds-large-size_1-of-3 uc-stack", style: collapsed ? {display: "none"} : undefined},
        canCollapse ? h("div", {className: "uc-panel-bar"},
          h("button", {
            type: "button",
            className: "slds-button slds-button_neutral uc-panel-toggle",
            title: "Hide the left panel to give the table the full width",
            "aria-controls": idPrefix + "-summary",
            onClick: () => this.setState({collapsed: true})
          },
          h("span", {className: "uc-btn-label"},
            h(Icon, {name: "back", className: "slds-button__icon slds-button__icon_left"}),
            "Hide panel"))) : null,
        left
      ),
      h("div", {className: "slds-col slds-size_1-of-1 uc-stack uc-sticky-col" + (collapsed ? "" : " slds-large-size_2-of-3")},
        collapsed ? h("div", {className: "slds-box slds-box_x-small uc-panel-summary", id: idPrefix + "-summary"},
          h("div", {className: "slds-grid slds-grid_vertical-align-center slds-gutters_small"},
            h("div", {className: "slds-col slds-truncate", title: summary},
              warning ? h("span", {className: "slds-badge slds-theme_warning slds-m-right_x-small"}, warning) : null,
              h("span", {className: "slds-text-title_bold"}, "Summary: "), summary),
            h("div", {className: "slds-col slds-no-flex"},
              h(Button, {label: "Show panel", onClick: () => this.setState({collapsed: false})}))
          )
        ) : null,
        right
      )
    );
  }
}

function ActionBar({text, buttonLabel, disabled, onClick, variant = "brand", secondary}) {
  return h("div", {className: "slds-docked-form-footer uc-action-bar"},
    h("span", {className: "slds-text-color_weak slds-m-right_medium"}, text),
    secondary || null,
    h(Button, {label: buttonLabel, variant, disabled, onClick})
  );
}

class AssignTab extends React.Component {
  constructor(props) {
    super(props);
    this.state = {
      users: [],
      bundle: emptyBundle(),
      resetPasswords: false,
      validation: null,
      validating: false,
      reviewing: false,
      job: null,
      targets: []
    };
  }

  hasUnsavedWork() {
    return !!this.state.job?.running;
  }

  componentDidMount() {
    unsavedTabs.add(this);
    if (this.props.prefill) {
      this.applyPrefill(this.props.prefill);
    }
  }

  componentDidUpdate(prev) {
    if (prefillChanged(prev.prefill, this.props.prefill)) {
      this.applyPrefill(this.props.prefill);
    }
  }

  async applyPrefill(p) {
    let users = p.users || [];
    if (p.userIds?.length) {
      users = [...(await loadUsers(p.userIds)).values()];
    }
    this.setState({
      users: uniqueById(users),
      bundle: p.bundle || this.state.bundle,
      resetPasswords: p.resetPasswords ?? this.state.resetPasswords,
      validation: null
    });
  }

  async onReview() {
    const {org: ref, notify} = this.props;
    const {users, bundle, resetPasswords} = this.state;
    this.setState({validating: true});
    try {
      const targets = [...(await loadUsers(users.map(u => u.Id))).values()];
      const validation = await validateProvisioning({targets, bundle, ref});
      if (resetPasswords) {
        const inactive = targets.filter(t => t.IsActive === false).length;
        if (inactive) {
          validation.warnings.push(`${plural(inactive, "inactive user")} can't receive a password reset email and will be reported as failed.`);
        }
        if (targets.some(t => t.Id === ref.currentUser?.Id)) {
          validation.info.push("Your own password isn't reset.");
        }
      }
      this.setState({validation, targets, reviewing: true, validating: false});
    } catch (err) {
      this.setState({validating: false});
      notify("error", "Review failed", err.message);
    }
  }

  async onRun() {
    const {org: ref, notify} = this.props;
    const {validation, targets, bundle, resetPasswords} = this.state;
    const hasAccess = bundleSize(bundle) > 0;
    this.setState({reviewing: false, job: {title: hasAccess ? "Assigning access" : "Sending password reset emails", running: true}});
    const onProgress = progress => this.setState(s => ({job: {...s.job, progress}}));
    try {
      let log = [];
      const list = targets.map(t => ({id: t.Id, label: t.Name}));
      if (hasAccess) {
        log = (await runProvisioning({targets: list, bundle: validation.effectiveBundle, ref, onProgress})).log;
      }
      if (resetPasswords) {
        this.setState(s => ({job: {...s.job, title: "Sending password reset emails"}}));
        log = log.concat((await runPasswordResets({targets: list, currentUserId: ref.currentUser?.Id, onProgress})).log);
      }
      this.setState({job: {title: "Results", running: false, log}, validation: null});
      const c = summarizeLog(log);
      notify(c.error ? "warning" : "success", c.error ? `${plural(c.error, "step")} failed` : "Done", `${c.success} done, ${c.skipped} skipped.`);
    } catch (err) {
      this.setState({job: {title: "Results", running: false, error: err.message, log: []}});
    }
  }

  render() {
    const {org: ref, sfHost} = this.props;
    const {users, bundle, resetPasswords, validating, reviewing, validation, job} = this.state;
    const hasAccess = bundleSize(bundle) > 0;
    const ready = users.length && (hasAccess || resetPasswords);
    const what = [hasAccess ? bundleSummary(bundle) : null, resetPasswords ? "password reset email" : null].filter(Boolean).join(" and ");
    return h("div", {className: "uc-tab"},
      h(SplitLayout, {
        idPrefix: "uc-assign",
        summary: [hasAccess ? bundleSummary(bundle) : "No access selected", resetPasswords ? "password reset email" : null].filter(Boolean).join(", "),
        left: h("div", {className: "uc-stack"},
          h(AccessPicker, {
            org: ref,
            sfHost,
            idPrefix: "uc-assign-access",
            bundle,
            title: "Access to give",
            emptyHint: "Pick what to add. Users keep everything they already have.",
            onChange: b => this.setState({bundle: b, validation: null}),
            onNotify: this.props.notify
          }),
          h(CollapsibleCard, {id: "uc-assign-login", title: "Login", summary: resetPasswords ? "Reset password and notify users" : "No password reset"},
            h(Checkbox, {
              id: "uc-assign-reset",
              label: "Reset password and notify users",
              checked: resetPasswords,
              onChange: v => this.setState({resetPasswords: v}),
              help: "Salesforce emails each user a link to set a new password. Their current password stops working. Use it for users created without an email, or who never logged in."
            })
          )
        ),
        right: h(UserTargets, {
          idPrefix: "uc-assign-users",
          sfHost,
          users,
          title: "Users",
          emptyText: "Choose who gets the access",
          onAdd: list => this.setState(s => ({users: uniqueById([...s.users, ...list]), validation: null})),
          onRemove: u => this.setState(s => ({users: s.users.filter(x => x.Id !== u.Id), validation: null})),
          onClear: () => this.setState({users: [], validation: null})
        })
      }),
      h(ActionBar, {
        text: ready ? `${what} for ${plural(users.length, "user")}` : "Choose access or a password reset, and users",
        buttonLabel: validating ? "Checking…" : "Review",
        disabled: !ref || !ready || validating,
        onClick: () => this.onReview()
      }),
      reviewing && validation ? h(ConfirmModal, {
        isOpen: true,
        title: "Review",
        modalSize: "medium",
        onCancel: () => this.setState({reviewing: false}),
        onConfirm: () => this.onRun(),
        confirmLabel: hasAccess ? `Assign to ${plural(users.length, "user")}` : `Send ${plural(users.length, "email")}`,
        confirmDisabled: !validation.ok
      },
      h("ul", {className: "slds-list_dotted slds-m-bottom_medium"},
        hasAccess ? h("li", {}, `Assigns ${bundleSummary(validation.effectiveBundle)} to ${plural(users.length, "user")}.`) : null,
        hasAccess ? h("li", {}, "Anything a user already has is skipped.") : null,
        resetPasswords ? h("li", {}, `Resets the password of ${plural(users.length, "user")} and Salesforce emails each of them a link to set a new one. Their current password stops working.`) : null
      ),
      h(ValidationMessages, {validation})
      ) : null,
      h(JobModal, {job, sfHost, filePrefix: "assign", onClose: () => this.setState({job: null})})
    );
  }
}

class RemoveTab extends React.Component {
  constructor(props) {
    super(props);
    this.state = {
      users: [],
      bundle: emptyBundle(),
      removeAll: Object.fromEntries(CATEGORY_ORDER.map(k => [k, false])),
      freeze: false,
      deactivate: false,
      plan: null,
      planning: false,
      reviewing: false,
      job: null,
      targets: [],
      // Last removal job for this org, kept so it can be undone after closing the results or reloading.
      lastRemoval: loadLastRemoval(props.sfHost),
      restoreLog: null
    };
  }

  hasUnsavedWork() {
    return !!this.state.job?.running;
  }

  componentDidMount() {
    unsavedTabs.add(this);
    if (this.props.prefill) {
      this.applyPrefill(this.props.prefill);
    }
  }

  componentDidUpdate(prev) {
    if (prefillChanged(prev.prefill, this.props.prefill)) {
      this.applyPrefill(this.props.prefill);
    }
  }

  async applyPrefill(p) {
    let users = p.users || [];
    if (p.userIds?.length) {
      users = [...(await loadUsers(p.userIds)).values()];
    }
    this.setState({users: uniqueById(users), bundle: p.bundle || this.state.bundle, plan: null});
  }

  removalSummary() {
    const {bundle, removeAll, freeze, deactivate} = this.state;
    const parts = [
      freeze ? "freeze" : null,
      ...CATEGORY_ORDER.filter(k => removeAll[k]).map(k => "all " + CATEGORIES[k].label.toLowerCase()),
      bundleSize(bundle) ? bundleSummary(bundle) : null,
      deactivate ? "deactivate" : null
    ].filter(Boolean);
    return parts.length ? parts.join(", ").replace(/^./, c => c.toUpperCase()) : "Nothing selected";
  }

  hasWork() {
    const {bundle, removeAll, freeze, deactivate} = this.state;
    return bundleSize(bundle) > 0 || Object.values(removeAll).some(Boolean) || freeze || deactivate;
  }

  async onReview() {
    const {org: ref, notify} = this.props;
    const {users, bundle, removeAll} = this.state;
    this.setState({planning: true});
    try {
      const targets = [...(await loadUsers(users.map(u => u.Id))).values()];
      const plan = await planRemoval({targets, bundle, removeAll, ref});
      this.setState({plan, targets, planning: false, reviewing: true});
    } catch (err) {
      this.setState({planning: false});
      notify("error", "Review failed", err.message);
    }
  }

  async onRun() {
    const {notify} = this.props;
    const {plan, targets, freeze, deactivate} = this.state;
    this.setState({reviewing: false, job: {title: "Removing access", running: true}});
    try {
      const {log} = await runRemoval({
        targets,
        plan,
        freeze,
        deactivate,
        onProgress: progress => this.setState(s => ({job: {...s.job, progress}}))
      });
      saveLastRemoval(this.props.sfHost, log);
      this.setState({job: {title: "Results", running: false, log, removal: true}, plan: null, lastRemoval: loadLastRemoval(this.props.sfHost)});
      const c = summarizeLog(log);
      notify(c.error ? "warning" : "success", c.error ? `${plural(c.error, "step")} failed` : "Done", `${c.success} done, ${c.skipped} skipped.`);
    } catch (err) {
      this.setState({job: {title: "Results", running: false, error: err.message, log: []}});
    }
  }

  async onRestore() {
    const {notify, sfHost} = this.props;
    const log = this.state.restoreLog;
    this.setState({restoreLog: null, job: {title: "Restoring", running: true}});
    try {
      const res = await runRestore({log, onProgress: progress => this.setState(s => ({job: {...s.job, progress}}))});
      const c = summarizeLog(res.log);
      if (!c.error) {
        clearLastRemoval(sfHost);
      }
      this.setState({job: {title: "Restore results", running: false, log: res.log}, lastRemoval: c.error ? this.state.lastRemoval : null});
      notify(c.error ? "warning" : "success", c.error ? `${plural(c.error, "step")} couldn't be restored` : "Restored",
        c.error ? "Resolve the errors and restore again. Changes already restored are skipped." : `${plural(c.success, "change")} restored.`);
    } catch (err) {
      this.setState({job: {title: "Restore results", running: false, error: err.message, log: []}});
    }
  }

  renderRestoreConfirm() {
    const {restoreLog} = this.state;
    if (!restoreLog) {
      return null;
    }
    const {removed, frozen, deactivated} = restorableFromLog(restoreLog);
    const users = new Set([...removed, ...frozen, ...deactivated].map(e => e.userId)).size;
    return h(ConfirmModal, {
      isOpen: true,
      title: "Undo removal",
      modalSize: "medium",
      onCancel: () => this.setState({restoreLog: null}),
      onConfirm: () => this.onRestore(),
      confirmLabel: "Restore"
    },
    h("p", {className: "slds-m-bottom_small"}, `Puts back what the removal job changed for ${plural(users, "user")}:`),
    h("ul", {className: "slds-list_dotted slds-m-bottom_medium"},
      deactivated.length ? h("li", {}, `Reactivates ${plural(deactivated.length, "user")}. Each one uses a license seat again.`) : null,
      removed.length ? h("li", {}, `Restores ${plural(removed.length, "assignment")}. Licenses are restored first.`) : null,
      frozen.length ? h("li", {}, `Unfreezes ${plural(frozen.length, "user")}, so they can log in again.`) : null
    ),
    h("p", {className: "slds-text-color_weak"}, "Only changes that succeeded are undone. Anything already back in place is skipped.")
    );
  }

  renderJobActions(job) {
    if (!job || job.running || !job.removal || !job.log) {
      return null;
    }
    const n = restorableCount(job.log);
    if (!n) {
      return null;
    }
    return h("div", {className: "slds-grid slds-grid_vertical-align-center slds-gutters_small"},
      h("div", {className: "slds-col"}, h("span", {className: "slds-text-color_weak"}, "This removal can also be undone later from the Remove tab.")),
      h("div", {className: "slds-col slds-no-flex"},
        h(Button, {label: `Undo this removal (${n})`, icon: "undo", onClick: () => this.setState({restoreLog: job.log, job: null})})));
  }

  renderLastRemoval() {
    const {lastRemoval, job} = this.state;
    if (!lastRemoval || job) {
      return null;
    }
    const n = restorableCount(lastRemoval.log);
    const r = restorableFromLog(lastRemoval.log);
    const users = new Set([...r.removed, ...r.frozen, ...r.deactivated].map(e => e.userId)).size;
    const when = new Date(lastRemoval.at).toLocaleString();
    return h(Notice, {variant: "info", title: "Last removal can be undone"},
      h("div", {className: "slds-grid slds-wrap slds-grid_vertical-align-center slds-gutters_small"},
        h("div", {className: "slds-col"}, `${when}: ${plural(n, "change")} for ${plural(users, "user")}.`),
        h("div", {className: "slds-col slds-no-flex"},
          h(Button, {label: "Undo", icon: "undo", onClick: () => this.setState({restoreLog: lastRemoval.log})})),
        h("div", {className: "slds-col slds-no-flex"},
          h(Button, {label: "Dismiss",
            onClick: () => {
              clearLastRemoval(this.props.sfHost);
              this.setState({lastRemoval: null});
            }}))
      )
    );
  }

  renderReview() {
    const {org: ref, sfHost} = this.props;
    const {reviewing, plan, targets, freeze, deactivate} = this.state;
    if (!reviewing || !plan) {
      return null;
    }
    const selfIncluded = targets.some(t => t.Id === ref.currentUser?.Id);
    const blockSelf = selfIncluded && (freeze || deactivate);
    const byCategory = {};
    plan.forEach(p => { byCategory[p.key] = (byCategory[p.key] || 0) + 1; });
    const nothing = !plan.length && !freeze && !deactivate;
    const actions = [
      freeze ? "freeze" : null,
      plan.length ? `remove ${plural(plan.length, "assignment")}` : null,
      deactivate ? "deactivate" : null
    ].filter(Boolean);
    const label = actions.length ? actions[0].charAt(0).toUpperCase() + actions.join(", ").slice(1) : "Run";
    const perUser = targets.map(t => ({user: t, count: plan.filter(p => p.target.id === t.Id).length}));
    return h(ConfirmModal, {
      isOpen: true,
      title: "Review",
      modalSize: "medium",
      onCancel: () => this.setState({reviewing: false}),
      onConfirm: () => this.onRun(),
      confirmLabel: label,
      confirmVariant: "destructive",
      confirmDisabled: nothing || blockSelf
    },
    nothing ? h(Notice, {variant: "info"}, "None of these users have the selected access. Nothing to remove.") : null,
    plan.warnings?.length ? h(Notice, {variant: "warning", title: "Some removals will fail"},
      h("ul", {className: "slds-list_dotted"}, plan.warnings.map((w, i) => h("li", {key: i}, w)))) : null,
    blockSelf ? h(Notice, {variant: "error", title: "Your own user is selected"}, "Remove your own user from the list to freeze or deactivate the others.") : null,
    h("ul", {className: "slds-list_dotted slds-m-bottom_medium"},
      freeze ? h("li", {}, `Freezes ${plural(targets.length, "user")} so they can't log in.`) : null,
      CATEGORY_ORDER.filter(k => byCategory[k]).map(k => h("li", {key: k}, `Removes ${plural(byCategory[k], CATEGORIES[k].singular + " assignment")}.`)),
      deactivate ? h("li", {}, `Deactivates ${plural(targets.length, "user")}. They can be reactivated later, but their license seat is freed now.`) : null
    ),
    isProductionOrg(sfHost) ? h(Notice, {variant: "warning", title: "This is a production org"}, "Removed access has to be assigned again by hand. Export the results to keep a record.") : null,
    plan.length ? h("table", {className: "slds-table slds-table_cell-buffer slds-table_bordered"},
      h("thead", {}, h("tr", {}, h("th", {}, "User"), h("th", {}, "Assignments removed"))),
      h("tbody", {}, perUser.map(p => h("tr", {key: p.user.Id}, h("td", {}, p.user.Name), h("td", {}, p.count))))
    ) : null
    );
  }

  render() {
    const {org: ref, sfHost} = this.props;
    const {users, bundle, removeAll, freeze, deactivate, planning, job} = this.state;
    const ready = users.length && this.hasWork();
    return h("div", {className: "uc-tab"},
      this.renderLastRemoval(),
      h(SplitLayout, {
        idPrefix: "uc-remove",
        summary: this.removalSummary(),
        left: h("div", {className: "uc-stack"},
          h(CollapsibleCard, {id: "uc-remove-offboarding",
            title: "Offboarding",
            icon: "warning",
            summary: [freeze ? "Freeze" : null, deactivate ? "Deactivate" : null].filter(Boolean).join(", ") || "No freeze or deactivation"},
          h(Checkbox, {id: "uc-remove-freeze", label: "Freeze users", checked: freeze, onChange: v => this.setState({freeze: v}), help: "Blocks login right away. Runs first."}),
          h(Checkbox, {id: "uc-remove-deactivate", label: "Deactivate users", checked: deactivate, onChange: v => this.setState({deactivate: v}), help: "Frees the license seat. Runs last, after access is removed."})
          ),
          h(CollapsibleCard, {id: "uc-remove-all",
            title: "Remove everything of a kind",
            icon: "delete",
            summary: CATEGORY_ORDER.filter(k => removeAll[k]).map(k => "All " + CATEGORIES[k].label.toLowerCase()).join(", ") || "None"},
          CATEGORY_ORDER.map(k => h(Checkbox, {
            key: k,
            id: "uc-remove-all-" + k,
            label: "All " + CATEGORIES[k].label.toLowerCase(),
            checked: removeAll[k],
            onChange: v => this.setState(s => ({removeAll: {...s.removeAll, [k]: v}}))
          }))
          ),
          h(AccessPicker, {
            org: ref,
            sfHost,
            idPrefix: "uc-remove-access",
            bundle,
            title: "Specific access to remove",
            emptyHint: "Or pick exact items. Users who don't have them are skipped.",
            categories: CATEGORY_ORDER.filter(k => !removeAll[k]),
            onChange: b => this.setState({bundle: b}),
            onNotify: this.props.notify
          })
        ),
        right: h(UserTargets, {
          idPrefix: "uc-remove-users",
          sfHost,
          users,
          title: "Users",
          emptyText: "Choose whose access to remove",
          onAdd: list => this.setState(s => ({users: uniqueById([...s.users, ...list])})),
          onRemove: u => this.setState(s => ({users: s.users.filter(x => x.Id !== u.Id)})),
          onClear: () => this.setState({users: []})
        })
      }),
      h(ActionBar, {
        text: users.length ? plural(users.length, "user") : "Choose users and what to remove",
        buttonLabel: planning ? "Checking…" : "Review",
        disabled: !ref || !ready || planning,
        onClick: () => this.onReview()
      }),
      this.renderReview(),
      this.renderRestoreConfirm(),
      h(JobModal, {job, sfHost, filePrefix: "remove", actions: this.renderJobActions(job), onClose: () => this.setState({job: null})})
    );
  }
}

const COMPARE_VIEWS = [
  {key: "access", label: "Access"},
  {key: "settings", label: "User settings"},
  {key: "system", label: "System permissions"},
  {key: "objects", label: "Object permissions"},
  {key: "fields", label: "Field permissions"}
];
const OBJ_LETTERS = [["read", "R", "Read"], ["create", "C", "Create"], ["edit", "E", "Edit"], ["delete", "D", "Delete"], ["viewAll", "V", "View all"], ["modifyAll", "M", "Modify all"]];

class CompareTab extends React.Component {
  constructor(props) {
    super(props);
    this.state = {
      users: [],
      baselineId: null,
      view: "access",
      diffOnly: true,
      filter: "",
      snapshots: null,
      effective: null,
      loading: false,
      loadingPerms: false,
      fieldObject: null,
      fieldPerms: null,
      loadingFields: false,
      error: null,
      editing: false,
      edits: {},
      reviewingEdits: false,
      savingEdits: false,
      sourceTip: null,
      objectLabels: null,
      fieldLabels: null
    };
    this.loadSeq = 0;
  }

  componentDidMount() {
    if (this.props.prefill) {
      this.applyPrefill(this.props.prefill);
    }
  }

  componentDidUpdate(prev, prevState) {
    if (prefillChanged(prev.prefill, this.props.prefill)) {
      this.applyPrefill(this.props.prefill);
    }
    if (prevState.users !== this.state.users || (!prev.org && this.props.org && this.state.users.length >= 1 && !this.state.snapshots)) {
      this.reload();
    }
    if (prevState.view !== this.state.view && ["system", "objects", "fields"].includes(this.state.view) && !this.state.effective) {
      this.loadPerms();
    } else if (!prev.org && this.props.org && ["system", "objects", "fields"].includes(this.state.view) && !this.state.effective) {
      this.loadPerms();
    }
  }

  async applyPrefill(p) {
    let users = p.users || [];
    if (p.userIds?.length) {
      users = [...(await loadUsers(p.userIds)).values()];
    }
    users = uniqueById(users).slice(0, 10);
    this.setState({users, baselineId: users[0]?.Id || null});
  }

  async reload() {
    const {org: ref} = this.props;
    const ids = this.state.users.map(u => u.Id);
    const seq = ++this.loadSeq;
    this.setState({effective: null, fieldPerms: null, error: null, edits: {}, editing: false, reviewingEdits: false});
    if (!ref || ids.length < 1) {
      this.setState({snapshots: null});
      return;
    }
    this.setState({loading: true});
    try {
      const snapshots = await loadSnapshots(ids, ref, {withFields: true});
      const lists = CATEGORY_ORDER.filter(key => [...snapshots.values()].some(snap => snap.assignments[key].size));
      await Promise.allSettled(["userLicenses", ...lists].map(key => ensureData(ref, key)));
      if (seq !== this.loadSeq) {
        return;
      }
      this.setState({snapshots, loading: false});
      if (["system", "objects", "fields"].includes(this.state.view)) {
        this.loadPerms();
      }
    } catch (err) {
      if (seq === this.loadSeq) {
        this.setState({loading: false, error: err.message});
      }
    }
  }

  async loadPerms() {
    const {org: ref} = this.props;
    const ids = this.state.users.map(u => u.Id);
    if (!ref || ids.length < 1 || this.permsLoadingFor === this.loadSeq) {
      return;
    }
    const seq = this.loadSeq;
    this.permsLoadingFor = seq;
    this.setState({loadingPerms: true});
    try {
      const [effective, objList] = await Promise.all([
        loadEffectivePermissions(ids, ref),
        this.state.objectLabels ? Promise.resolve(null) : loadSobjectNames().catch(() => [])
      ]);
      if (seq === this.loadSeq) {
        this.setState(s => ({
          effective,
          loadingPerms: false,
          objectLabels: s.objectLabels || new Map((objList || []).map(o => [o.id, o.label]))
        }));
      }
    } catch (err) {
      this.permsLoadingFor = null;
      this.setState({loadingPerms: false, error: err.message});
    }
  }

  async loadFields(obj) {
    this.setState({fieldObject: obj, loadingFields: true, fieldPerms: null, fieldLabels: null});
    try {
      const [fieldPerms, describe] = await Promise.all([
        loadFieldPermissions(this.state.effective, obj.id),
        sfConn.rest(`${api()}/sobjects/${encodeURIComponent(obj.id)}/describe`).catch(() => null)
      ]);
      const fieldLabels = new Map((describe?.fields || []).map(f => [f.name, f.label]));
      this.setState({fieldPerms, fieldLabels, loadingFields: false});
    } catch (err) {
      this.setState({loadingFields: false, error: err.message});
    }
  }

  orderedUsers() {
    const {users, baselineId} = this.state;
    const base = users.find(u => u.Id === baselineId);
    return base ? [base, ...users.filter(u => u.Id !== baselineId)] : users;
  }

  /** rows: [{key, label, sub, group, values: [{text, title, on}]}] */
  buildRows() {
    const {org: ref} = this.props;
    const {view, snapshots, effective, fieldPerms} = this.state;
    const users = this.orderedUsers();
    const rows = [];
    if (!snapshots) {
      return rows;
    }
    const snap = id => snapshots.get(id);

    if (view === "access") {
      const summary = [
        ["Profile", u => snap(u.Id)?.user.Profile?.Name || ""],
        ["Role", u => snap(u.Id)?.user.UserRole?.Name || ""],
        ["User license", u => ref.userLicenses.get(snap(u.Id)?.user.Profile?.UserLicenseId)?.Name || ""],
        ["Active", u => snap(u.Id)?.user.IsActive ? "Yes" : "No"],
        ["Frozen", u => snap(u.Id)?.frozen ? "Yes" : "No"],
        ["Manager", u => snap(u.Id)?.user.Manager?.Name || ""],
        ["Last login", u => (snap(u.Id)?.user.LastLoginDate || "").replace("T", " ").slice(0, 16)]
      ];
      summary.forEach(([label, fn]) => rows.push({key: "sum-" + label, group: "User", label, values: users.map(u => ({text: fn(u)})), compare: label !== "Last login"}));
      for (const key of CATEGORY_ORDER) {
        const all = new Set();
        users.forEach(u => snap(u.Id)?.assignments[key].forEach((_, id) => all.add(id)));
        [...all].map(id => ({id, label: itemLabel(ref, key, id), apiName: itemApiName(ref, key, id)})).sort((a, b) => a.label.localeCompare(b.label)).forEach(item => {
          rows.push({
            key: key + "-" + item.id,
            group: CATEGORIES[key].label,
            label: item.label,
            sub: item.apiName,
            category: key,
            itemId: item.id,
            values: users.map(u => {
              const on = snap(u.Id)?.assignments[key].has(item.id);
              return {on, text: on ? "Yes" : ""};
            })
          });
        });
      }
    } else if (view === "settings") {
      const fields = [...LOCALE_FIELDS.map(n => ({name: n, label: ref.fieldsByName.get(n)?.label || n, group: "Locale"})), ...copyableUserFields(ref).map(f => ({...f, group: FIELD_GROUPS.find(g => g.key === f.group)?.label}))];
      fields.forEach(f => {
        const meta = ref.fieldsByName.get(f.name);
        const values = users.map(u => {
          const v = snap(u.Id)?.user[f.name];
          const text = v === null || v === undefined ? "" : typeof v === "boolean" ? (v ? "Yes" : "No") : String(v);
          return {text, title: text, userId: u.Id, fieldName: f.name, raw: v};
        });
        const hasEdit = users.some(u => this.state.edits[u.Id] && f.name in this.state.edits[u.Id]);
        if (!hasEdit && !this.state.editing && values.every(v => v.text === "" || v.text === "No")) {
          return;
        }
        rows.push({key: "f-" + f.name, group: f.group, label: f.label, sub: f.name, values, field: meta, editable: !!meta?.updateable});
      });
    } else if (view === "system" && effective) {
      (ref.systemPermissionFields || []).forEach(p => {
        const values = users.map(u => {
          const src = effective.system.get(u.Id)?.get(p.name);
          const unique = src ? sortSources(src) : null;
          return {on: !!unique, text: unique ? "Yes" : "", sources: unique ? [{label: "Granted by", items: unique}] : null};
        });
        if (!values.some(v => v.on)) {
          return;
        }
        rows.push({key: "sp-" + p.name, group: "System permissions", label: p.label, sub: p.name, values});
      });
    } else if (view === "objects" && effective) {
      const {objectLabels} = this.state;
      const all = new Set();
      users.forEach(u => effective.objects.get(u.Id)?.forEach((_, k) => all.add(k)));
      [...all].map(obj => ({obj, label: objectLabels?.get(obj) || obj}))
        .sort((a, b) => a.label.localeCompare(b.label) || a.obj.localeCompare(b.obj))
        .forEach(({obj, label}) => {
          const values = users.map(u => {
            const o = effective.objects.get(u.Id)?.get(obj);
            if (!o) {
              return {text: "", on: false};
            }
            const letters = OBJ_LETTERS.filter(([k]) => o[k].length).map(([, l]) => l).join(" ");
            const sources = OBJ_LETTERS.filter(([k]) => o[k].length).map(([k, , lbl]) => ({label: lbl, items: sortSources(o[k])}));
            return {text: letters, sources: sources.length ? sources : null, on: !!letters};
          });
          if (!values.some(v => v.on)) {
            return;
          }
          rows.push({key: "obj-" + obj, group: "Objects", label, sub: obj, values, mono: true});
        });
    } else if (view === "fields" && fieldPerms) {
      const {fieldLabels} = this.state;
      const all = new Set();
      users.forEach(u => fieldPerms.get(u.Id)?.forEach((_, k) => all.add(k)));
      [...all].map(field => {
        const apiName = field.split(".").slice(1).join(".");
        return {field, label: fieldLabels?.get(apiName) || apiName};
      }).sort((a, b) => a.label.localeCompare(b.label) || a.field.localeCompare(b.field))
        .forEach(({field, label}) => {
          const values = users.map(u => {
            const f = fieldPerms.get(u.Id)?.get(field);
            const text = f?.edit.length ? "Edit" : f?.read.length ? "Read" : "";
            const sources = f ? [
              f.read.length ? {label: "Read", items: sortSources(f.read)} : null,
              f.edit.length ? {label: "Edit", items: sortSources(f.edit)} : null
            ].filter(Boolean) : [];
            return {text, sources: sources.length ? sources : null, on: !!text};
          });
          rows.push({key: "fld-" + field, group: "Fields", label, sub: field, values});
        });
    }
    return rows;
  }

  visibleRows(rows) {
    const {diffOnly, filter} = this.state;
    const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
    return rows.filter(r => {
      if (words.length && !words.every(w => (r.label + " " + (r.sub || "") + " " + r.group).toLowerCase().includes(w))) {
        return false;
      }
      if (diffOnly && this.state.users.length > 1 && r.compare !== false) {
        const first = r.values[0]?.text;
        if (r.values.every(v => v.text === first)) {
          return false;
        }
      }
      return true;
    });
  }

  missingFromOthers() {
    const {org: ref} = this.props;
    const {snapshots, baselineId} = this.state;
    const bundle = emptyBundle();
    const base = snapshots?.get(baselineId);
    if (!base) {
      return {bundle, others: []};
    }
    const others = this.state.users.filter(u => u.Id !== baselineId);
    for (const key of CATEGORY_ORDER) {
      base.assignments[key].forEach((_, id) => {
        if (ref.items[key].has(id) && others.some(o => !snapshots.get(o.Id)?.assignments[key].has(id))) {
          bundle[key].push(id);
        }
      });
    }
    return {bundle, others};
  }

  originalSettingValue(userId, fieldName) {
    const v = this.state.snapshots?.get(userId)?.user[fieldName];
    if (v === null || v === undefined) {
      return "";
    }
    if (typeof v === "boolean") {
      return v ? "true" : "false";
    }
    return String(v);
  }

  setSettingEdit(userId, fieldName, rawValue) {
    const meta = this.props.org?.fieldsByName.get(fieldName);
    const normalized = meta?.type === "boolean" && rawValue === "" ? "false" : rawValue;
    const orig = this.originalSettingValue(userId, fieldName);
    this.setState(s => {
      const next = {...s.edits};
      const userEdits = {...(next[userId] || {})};
      if (String(normalized) === orig) {
        delete userEdits[fieldName];
      } else {
        userEdits[fieldName] = normalized;
      }
      if (Object.keys(userEdits).length) {
        next[userId] = userEdits;
      } else {
        delete next[userId];
      }
      return {edits: next};
    });
  }

  formatSettingValue(meta, value) {
    if (value === "" || value === null || value === undefined) {
      return "(empty)";
    }
    if (meta?.type === "boolean") {
      return value === "true" || value === true ? "Yes" : "No";
    }
    if (meta?.type === "picklist") {
      return meta.picklistValues?.find(p => p.value === value)?.label || value;
    }
    return String(value);
  }

  editEntries() {
    const {org: ref} = this.props;
    const {edits, users} = this.state;
    const byId = new Map(users.map(u => [u.Id, u]));
    const list = [];
    for (const [userId, fields] of Object.entries(edits)) {
      const userName = byId.get(userId)?.Name || userId;
      for (const [fieldName, newValue] of Object.entries(fields)) {
        const meta = ref?.fieldsByName.get(fieldName);
        list.push({
          userId,
          userName,
          fieldName,
          label: meta?.label || fieldName,
          oldValue: this.formatSettingValue(meta, this.originalSettingValue(userId, fieldName)),
          newValue: this.formatSettingValue(meta, newValue)
        });
      }
    }
    return list;
  }

  async saveSettingEdits() {
    const {org: ref, notify} = this.props;
    const {edits, users} = this.state;
    const userIds = Object.keys(edits);
    if (!userIds.length) {
      return;
    }
    const records = userIds.map(id => {
      const rec = {Id: id};
      for (const [fieldName, raw] of Object.entries(edits[id])) {
        const meta = ref.fieldsByName.get(fieldName);
        const coerced = coerceFieldValue(meta, raw);
        rec[fieldName] = coerced === "" && meta?.type !== "boolean" ? null : coerced;
      }
      return rec;
    });
    this.setState({savingEdits: true, reviewingEdits: false});
    try {
      const results = await updateRecords("User", records);
      const byId = new Map(users.map(u => [u.Id, u.Name]));
      const failedEdits = {};
      const errors = [];
      let savedCount = 0;
      results.forEach((res, i) => {
        const uid = records[i].Id;
        if (res.success) {
          savedCount++;
        } else {
          failedEdits[uid] = edits[uid];
          const msg = (res.errors || []).map(e => e.message).join("; ") || "Update failed";
          errors.push(`${byId.get(uid) || uid}: ${msg}`);
        }
      });
      this.setState({savingEdits: false, edits: failedEdits, editing: errors.length > 0, error: errors.length ? errors.join(" | ") : null});
      if (savedCount) {
        notify(errors.length ? "warning" : "success", errors.length ? `${plural(errors.length, "user")} failed` : "Settings saved", `Updated ${plural(savedCount, "user")}.`);
        await this.reload();
        if (errors.length) {
          this.setState({edits: failedEdits, editing: true, error: errors.join(" | ")});
        }
      } else {
        notify("error", "Save failed", errors[0] || "Couldn't save changes.");
      }
    } catch (err) {
      this.setState({savingEdits: false, error: err.message});
      notify("error", "Save failed", err.message);
    }
  }

  componentWillUnmount() {
    clearTimeout(this.tipTimer);
  }

  showSourceTip(e, title, userName, sources) {
    if (!sources?.length) {
      return;
    }
    clearTimeout(this.tipTimer);
    const rect = e.currentTarget.getBoundingClientRect();
    const maxW = 384;
    const left = Math.max(8, Math.min(rect.left + (rect.width / 2) - (maxW / 2), window.innerWidth - maxW - 8));
    const spaceBelow = window.innerHeight - rect.bottom - 12;
    const spaceAbove = rect.top - 12;
    const placeAbove = spaceBelow < 360 && spaceAbove > spaceBelow;
    const maxHeight = Math.max(120, Math.min(480, placeAbove ? spaceAbove : spaceBelow));
    this.setState({
      sourceTip: {
        title,
        userName,
        sources,
        style: placeAbove
          ? {left: Math.round(left) + "px", bottom: Math.round(window.innerHeight - rect.top + 2) + "px", maxHeight: Math.round(maxHeight) + "px"}
          : {left: Math.round(left) + "px", top: Math.round(rect.bottom + 2) + "px", maxHeight: Math.round(maxHeight) + "px"}
      }
    });
  }

  hideSourceTip(immediate = false) {
    clearTimeout(this.tipTimer);
    if (immediate) {
      if (this.state.sourceTip) {
        this.setState({sourceTip: null});
      }
      return;
    }
    this.tipTimer = setTimeout(() => {
      if (this.state.sourceTip) {
        this.setState({sourceTip: null});
      }
    }, 150);
  }

  renderSourceTip() {
    const tip = this.state.sourceTip;
    if (!tip) {
      return null;
    }
    return h("div", {
      className: "uc-popover",
      role: "tooltip",
      style: tip.style,
      onMouseEnter: () => clearTimeout(this.tipTimer),
      onMouseLeave: () => this.hideSourceTip()
    },
    h("div", {className: "uc-popover-title"}, tip.title),
    h("div", {className: "uc-popover-subtitle"}, tip.userName),
    tip.sources.map(g => h("div", {key: g.label, className: "uc-popover-group"},
      h("div", {className: "uc-popover-label"}, g.label),
      h("ul", {className: "uc-popover-items"},
        g.items.map(item => h("li", {key: item}, item))
      )
    ))
    );
  }

  renderSaveEditsModal() {
    const {sfHost} = this.props;
    const {reviewingEdits, savingEdits} = this.state;
    if (!reviewingEdits) {
      return null;
    }
    const entries = this.editEntries();
    return h(ConfirmModal, {
      isOpen: true,
      title: "Review setting changes",
      modalSize: "medium",
      onCancel: () => this.setState({reviewingEdits: false}),
      onConfirm: () => this.saveSettingEdits(),
      confirmLabel: savingEdits ? "Saving…" : `Save ${plural(entries.length, "change")}`,
      confirmDisabled: savingEdits || !entries.length
    },
    isProductionOrg(sfHost) ? h(Notice, {variant: "warning", title: "This is a production org"}, "Changes take effect immediately.") : null,
    h("div", {className: "uc-results-scroll"},
      h("table", {className: "slds-table slds-table_bordered slds-table_cell-buffer"},
        h("thead", {},
          h("tr", {},
            h("th", {scope: "col"}, "User"),
            h("th", {scope: "col"}, "Field"),
            h("th", {scope: "col"}, "From"),
            h("th", {scope: "col"}, "To")
          )
        ),
        h("tbody", {},
          entries.map(e => h("tr", {key: `${e.userId}-${e.fieldName}`},
            h("td", {}, e.userName),
            h("td", {}, e.label),
            h("td", {className: "slds-text-color_weak"}, e.oldValue || "(empty)"),
            h("td", {}, e.newValue || "(empty)")
          ))
        )
      )
    ));
  }

  exportCsv(rows) {
    const users = this.orderedUsers();
    const {view} = this.state;
    const emptyTextFor = r => {
      if (view === "objects" || view === "fields") {
        return "No access";
      }
      if (view === "system" || (view === "access" && r.category)) {
        return "No";
      }
      return "";
    };
    const header = ["Group", "Item", "API name", ...users.map(u => u.Name + " (" + u.Username + ")")];
    const csv = toCsv(header,
      rows.map(r => {
        const empty = emptyTextFor(r);
        return [r.group, r.label, r.sub || "", ...r.values.map(v => v.text || empty)];
      }));
    downloadCsvFile(csv, `user-compare-${view}.csv`);
  }

  renderMatrix() {
    const {view, loading, loadingPerms, effective, loadingFields, fieldObject, fieldPerms, baselineId, snapshots} = this.state;
    const users = this.orderedUsers();
    if (users.length < 1) {
      return h(EmptyState, {title: "Add a user to inspect or compare"}, "Search for users above, or start from Who has access and compare the results.");
    }
    if (loading || !snapshots) {
      return h(Spinner, {label: "Loading access"});
    }
    if (["system", "objects", "fields"].includes(view) && !effective) {
      return h(Spinner, {label: loadingPerms ? "Merging permissions from profiles and permission sets" : "Loading"});
    }

    let header = null;
    if (view === "fields") {
      const objects = new Set();
      users.forEach(u => effective.objects.get(u.Id)?.forEach((_, k) => objects.add(k)));
      header = h("div", {className: "slds-m-bottom_small uc-narrow"},
        h(SingleLookup, {
          id: "uc-compare-field-object",
          label: "Object",
          placeholder: "Search objects these users can access",
          options: [...objects].sort().map(o => ({id: o, label: o})),
          selected: fieldObject,
          onSelect: o => this.loadFields(o),
          onClear: () => this.setState({fieldObject: null, fieldPerms: null})
        }));
      if (!fieldObject) {
        return header;
      }
      if (loadingFields || !fieldPerms) {
        return h("div", {}, header, h(Spinner, {}));
      }
    }

    const all = this.buildRows();
    const rows = this.visibleRows(all);
    const editCount = this.editEntries().length;
    const isSettings = view === "settings";
    const {editing, savingEdits} = this.state;
    let lastGroup = null;
    return h("div", {},
      header,
      view === "objects" ? h("p", {className: "uc-help slds-text-color_weak slds-m-bottom_x-small"}, "R read, C create, E edit, D delete, V view all, M modify all. Hover a cell to see what grants it.") : null,
      view === "system" || view === "fields" ? h("p", {className: "uc-help slds-text-color_weak slds-m-bottom_x-small"}, "Hover a cell to see which profile, permission set or group grants it.") : null,
      h("div", {className: "slds-grid slds-grid_align-spread slds-grid_vertical-align-center slds-m-bottom_x-small"},
        h("span", {className: "slds-text-color_weak"}, `${rows.length} of ${all.length} rows${editCount ? ` • ${plural(editCount, "unsaved change")}` : ""}`),
        h("div", {className: "slds-button-group-row"},
          isSettings && !editing ? h("div", {className: "slds-button-group-item"},
            h(Button, {label: "Edit settings", icon: "edit", onClick: () => this.setState({editing: true})})) : null,
          isSettings && editing ? h("div", {className: "slds-button-group-item"},
            h(Button, {label: "Cancel", disabled: savingEdits, onClick: () => this.setState({editing: false, edits: {}})})) : null,
          isSettings && editing ? h("div", {className: "slds-button-group-item"},
            h(Button, {label: savingEdits ? "Saving…" : `Save${editCount ? ` (${editCount})` : ""}`, variant: "brand", disabled: savingEdits || !editCount, onClick: () => this.setState({reviewingEdits: true})})) : null,
          h("div", {className: "slds-button-group-item"},
            h(Button, {label: "CSV", title: "Export CSV", icon: "download", onClick: () => this.exportCsv(rows), disabled: !rows.length}))
        )
      ),
      rows.length === 0 ? h(EmptyState, {title: users.length > 1 && this.state.diffOnly ? "No differences" : "Nothing to show"}, users.length > 1 && this.state.diffOnly ? "These users match. Turn off Differences only to see everything." : null)
      : h("div", {className: "uc-matrix-scroll", onScroll: () => this.hideSourceTip(true)},
        h("table", {className: "slds-table slds-table_bordered slds-table_cell-buffer uc-matrix"},
          h("thead", {},
            h("tr", {className: "slds-line-height_reset"},
              h("th", {scope: "col", className: "uc-matrix-label"}, "Item"),
              users.map(u => h("th", {key: u.Id, scope: "col", className: "uc-matrix-user" + (u.Id === baselineId ? " uc-baseline" : "")},
                h("div", {className: "slds-truncate", title: u.Username}, u.Name),
                users.length > 1
                  ? (u.Id === baselineId ? h("div", {className: "uc-help slds-text-color_weak"}, "Baseline")
                  : h("button", {type: "button", className: "slds-button uc-link-button uc-help", onClick: () => this.setState({baselineId: u.Id})}, "Set as baseline"))
                  : null
              ))
            )
          ),
          h("tbody", {},
            rows.map(r => {
              const groupRow = r.group !== lastGroup ? h("tr", {key: "g-" + r.group + r.key, className: "uc-group-row"},
                h("th", {colSpan: users.length + 1, scope: "rowgroup"}, r.group)) : null;
              lastGroup = r.group;
              const base = r.values[0]?.text;
              return [groupRow, h("tr", {key: r.key, className: "slds-hint-parent"},
                h("th", {scope: "row", className: "uc-matrix-label"},
                  h("div", {className: "slds-truncate", title: r.sub || r.label}, r.label),
                  r.sub && r.sub !== r.label ? h("div", {className: "slds-truncate uc-help slds-text-color_weak"}, r.sub) : null
                ),
                r.values.map((v, i) => {
                  const isEditingCell = isSettings && editing && r.editable;
                  const dirty = isEditingCell && !!(this.state.edits[v.userId] && v.fieldName in this.state.edits[v.userId]);
                  const cellValue = dirty ? this.state.edits[v.userId][v.fieldName] : this.originalSettingValue(v.userId, v.fieldName);
                  const hasSources = !isEditingCell && !!v.sources?.length;
                  return h("td", {
                    key: i,
                    title: hasSources ? undefined : (isEditingCell ? r.label : (isSettings && editing && !r.editable ? "Read-only field" : (v.title || v.text))),
                    className: "uc-matrix-cell" + (dirty ? " uc-dirty" : (i > 0 && v.text !== base && r.compare !== false ? " uc-diff" : "")) + (r.mono ? " uc-mono" : "") + (hasSources ? " uc-source-cell" : ""),
                    onMouseEnter: hasSources ? e => this.showSourceTip(e, r.label, users[i]?.Name || "", v.sources) : undefined,
                    onMouseLeave: hasSources ? () => this.hideSourceTip() : undefined
                  }, isEditingCell
                    ? h(FieldInput, {
                      field: r.field,
                      value: cellValue,
                      compact: true,
                      label: `${r.label} for ${users[i]?.Name || ""}`,
                      onChange: val => this.setSettingEdit(v.userId, v.fieldName, val)
                    })
                    : (v.on === true && v.text === "Yes" ? h(Icon, {name: "check", className: "slds-icon slds-icon_x-small slds-icon-text-success"}) : h("span", {className: "slds-truncate"}, v.text)));
                })
              )];
            })
          )
        )
      )
    );
  }

  render() {
    const {sfHost, openTab} = this.props;
    const {users, view, diffOnly, filter, snapshots, baselineId, error} = this.state;
    const {bundle, others} = snapshots ? this.missingFromOthers() : {bundle: emptyBundle(), others: []};
    const baseline = users.find(u => u.Id === baselineId);
    return h("div", {className: "uc-tab uc-tab_no-footer"},
      h(UserTargets, {
        idPrefix: "uc-compare-users",
        sfHost,
        users,
        title: "Users to compare",
        max: 10,
        emptyText: "Choose one or more users",
        onAdd: list => this.setState(s => {
          const next = uniqueById([...s.users, ...list]).slice(0, 10);
          return {users: next, baselineId: s.baselineId || next[0]?.Id || null};
        }),
        onRemove: u => this.setState(s => {
          const next = s.users.filter(x => x.Id !== u.Id);
          return {users: next, baselineId: s.baselineId === u.Id ? next[0]?.Id || null : s.baselineId};
        }),
        onClear: () => this.setState({users: [], baselineId: null})
      }),
      error ? h(Notice, {variant: "error", title: "Couldn't load everything"}, error) : null,
      h(Card, {
        title: "Comparison",
        actions: baseline && snapshots ? h("div", {className: "slds-button-group-row"},
          users.length > 1 ? h("div", {className: "slds-button-group-item"},
            h(Button, {
              label: bundleSize(bundle) ? `Copy ${baseline.FirstName || baseline.Name}'s access to others (${bundleSize(bundle)})` : "Others already match the baseline",
              disabled: !bundleSize(bundle),
              title: bundleSize(bundle) ? bundleSummary(bundle) : "",
              onClick: () => openTab("assign", {users: others, bundle})
            })) : null,
          h("div", {className: "slds-button-group-item"},
            h(Button, {label: `Clone ${baseline.FirstName || baseline.Name}`, onClick: () => openTab("clone", {sourceUserId: baseline.Id})}))
        ) : null
      },
      h("div", {className: "slds-grid slds-wrap slds-grid_vertical-align-end slds-gutters_small slds-m-bottom_small uc-compare-toolbar"},
        h("div", {className: "slds-col slds-no-flex"},
          h("div", {className: "slds-tabs_scoped"},
            h("ul", {className: "slds-tabs_scoped__nav", role: "tablist"},
              COMPARE_VIEWS.map(v => h("li", {key: v.key, className: "slds-tabs_scoped__item" + (view === v.key ? " slds-is-active" : ""), role: "presentation"},
                h("a", {className: "slds-tabs_scoped__link",
                  href: "#",
                  role: "tab",
                  "aria-selected": view === v.key ? "true" : "false",
                  onClick: e => { e.preventDefault(); this.setState({view: v.key}); }}, v.label)
              ))
            )
          )
        ),
        h("div", {className: "slds-col uc-narrow"},
          h(TextInput, {id: "uc-compare-filter", label: "Filter rows", value: filter, placeholder: "Filter by name", searchable: true, onChange: v => this.setState({filter: v})})),
        users.length > 1 ? h("div", {className: "slds-col slds-no-flex uc-compare-toggle"},
          h(Toggle, {id: "uc-compare-diff", label: "Differences only", checked: diffOnly, onChange: v => this.setState({diffOnly: v})})) : null
      ),
      this.renderMatrix()
      ),
      this.renderSaveEditsModal(),
      this.renderSourceTip()
    );
  }
}

const MULTI_MATCH_TYPES = new Set(["ps", "psg", "psl", "group", "queue", "pkg", "systemPermission", "objectPermission"]);

class LookupTab extends React.Component {
  constructor(props) {
    super(props);
    this.state = {
      type: "ps",
      items: [],
      level: "PermissionsEdit",
      activeOnly: true,
      match: "any",
      results: null,
      searchedFor: null,
      searching: false,
      selected: new Set(),
      objects: null,
      error: null,
      filter: ""
    };
  }

  optionsFor(type) {
    const {org: ref} = this.props;
    if (type === "objectPermission") {
      return this.state.objects || [];
    }
    if (!ref) {
      return [];
    }
    if (CATEGORIES[type]) {
      return [...ref.items[type].values()];
    }
    if (type === "profile") {
      return [...ref.profiles.values()];
    }
    if (type === "role") {
      return [...ref.roles.values()];
    }
    if (type === "systemPermission") {
      return (ref.systemPermissionFields || []).map(f => ({id: f.name, label: f.label, sub: f.name}));
    }
    return [];
  }

  async onTypeChange(type) {
    const {org: ref} = this.props;
    this.setState({type, items: [], results: null, selected: new Set(), error: null});
    if (type === "objectPermission" && !this.state.objects) {
      try {
        this.setState({objects: await loadSobjectNames()});
      } catch (err) {
        this.setState({error: err.message});
      }
    } else if (type === "systemPermission" && ref && !ref.systemPermissionFields) {
      try {
        await ensureSystemPermissionFields(ref);
        this.forceUpdate();
      } catch (err) {
        this.setState({error: err.message});
      }
    }
  }

  componentDidUpdate(prev) {
    if (!prev.org && this.props.org && this.state.type === "systemPermission" && !this.props.org.systemPermissionFields) {
      ensureSystemPermissionFields(this.props.org)
        .then(() => this.forceUpdate())
        .catch(err => this.setState({error: err.message}));
    }
  }

  async onSearch() {
    const {type, items, level, activeOnly, match} = this.state;
    const effectiveMatch = MULTI_MATCH_TYPES.has(type) ? match : "any";
    this.setState({searching: true, error: null, selected: new Set()});
    try {
      const results = await findUsersWith({type, items, accessLevel: level, activeOnly, match: effectiveMatch});
      this.setState({results, searching: false, searchedFor: {type, items, level, match: effectiveMatch}});
    } catch (err) {
      this.setState({searching: false, error: err.message});
    }
  }

  description() {
    const {searchedFor} = this.state;
    if (!searchedFor) {
      return "";
    }
    const {type, items, level, match} = searchedFor;
    const joiner = match === "all" ? " and " : " or ";
    const names = items.map(i => i.label).join(joiner);
    if (type === "objectPermission") {
      return `${OBJECT_ACCESS_LEVELS.find(l => l.key === level)?.label} access on ${names}`;
    }
    const typeLabel = LOOKUP_TYPES.find(t => t.key === type)?.label.toLowerCase();
    return `${typeLabel} ${names}`;
  }

  exportCsv(rows) {
    const {searchedFor} = this.state;
    const isPermission = searchedFor && (searchedFor.type === "systemPermission" || searchedFor.type === "objectPermission");
    const showHas = searchedFor && searchedFor.items.length > 1;
    const header = ["Name", "Username", "Email", "Profile", "Role", "Active", "Last login"];
    if (showHas) {
      header.push("Has");
    }
    if (isPermission) {
      header.push("Granted by");
    }
    const csv = toCsv(header,
      rows.map(r => {
        const line = [r.user.Name, r.user.Username, r.user.Email, r.user.Profile?.Name, r.user.UserRole?.Name, r.user.IsActive ? "Yes" : "No", r.user.LastLoginDate || ""];
        if (showHas) {
          line.push(r.matched.join("; "));
        }
        if (isPermission) {
          line.push(r.sources.join("; "));
        }
        return line;
      }));
    downloadCsvFile(csv, "who-has-access.csv");
  }

  toggle(ids, checked) {
    this.setState(s => {
      const next = new Set(s.selected);
      ids.forEach(id => (checked ? next.add(id) : next.delete(id)));
      return {selected: next};
    });
  }

  render() {
    const {org: ref, sfHost, openTab} = this.props;
    const {type, items, level, activeOnly, match, results, searchedFor, searching, selected, objects, error, filter} = this.state;
    const itemsLoading = type === "objectPermission"
      ? !objects
      : !ref || (type === "systemPermission" && !ref.systemPermissionFields);
    const lookupKey = CATEGORIES[type] ? type : (type === "profile" || type === "role" ? type + "s" : null);
    const remoteLookup = lookupKey ? lookupState(ref, lookupKey) : {};
    const typeLabel = LOOKUP_TYPES.find(t => t.key === type)?.label;
    const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
    const rows = (results || []).filter(r => !words.length || words.every(w => (r.user.Name + " " + r.user.Username + " " + (r.user.Profile?.Name || "")).toLowerCase().includes(w)));
    const selectedUsers = (results || []).filter(r => selected.has(r.user.Id)).map(r => r.user);
    const allSelected = rows.length > 0 && rows.every(r => selected.has(r.user.Id));
    const isPermission = searchedFor && (searchedFor.type === "systemPermission" || searchedFor.type === "objectPermission");
    const showHas = searchedFor && searchedFor.items.length > 1;
    let removable = null;
    if (searchedFor && CATEGORIES[searchedFor.type]) {
      removable = emptyBundle();
      removable[searchedFor.type] = searchedFor.items.map(i => i.id);
    }
    const selectedIds = new Set(items.map(i => i.id));

    return h("div", {className: "uc-tab uc-tab_no-footer"},
      h(Card, {title: "Find users", icon: "search"},
        h("div", {className: "slds-grid slds-wrap slds-gutters_small"},
          h("div", {className: "slds-col slds-size_1-of-1 slds-medium-size_1-of-4"},
            h(Select, {id: "uc-lookup-type", label: "Who has", value: type, options: LOOKUP_TYPES.map(t => ({value: t.key, label: t.label})), onChange: v => this.onTypeChange(v)})),
          h("div", {className: "slds-col slds-size_1-of-1 slds-medium-size_2-of-5"},
            h(Lookup, {
              id: "uc-lookup-items-" + type,
              label: type === "objectPermission" ? "Objects" : typeLabel + (items.length ? ` (${items.length})` : ""),
              placeholder: type === "objectPermission" ? "Search objects" : "Search and add one or more",
              options: this.optionsFor(type),
              ...remoteLookup,
              loading: itemsLoading || !!remoteLookup.loading,
              excludeIds: selectedIds,
              onSelect: o => this.setState(s => ({items: [...s.items, o], results: null}))
            }),
            h(Pills, {items, onRemove: item => this.setState(s => ({items: s.items.filter(i => i.id !== item.id), results: null}))})
          ),
          type === "objectPermission" ? h("div", {className: "slds-col slds-size_1-of-1 slds-medium-size_1-of-4"},
            h(Select, {id: "uc-lookup-level", label: "Access", value: level, options: OBJECT_ACCESS_LEVELS.map(l => ({value: l.key, label: l.label})), onChange: v => this.setState({level: v, results: null})})) : null,
          h("div", {className: "slds-col slds-no-flex uc-lookup-action"},
            h(Toggle, {id: "uc-lookup-active", label: "Active users only", checked: activeOnly, onChange: v => this.setState({activeOnly: v, results: null})})),
          h("div", {className: "slds-col slds-no-flex uc-lookup-action"},
            h(Button, {label: searching ? "Searching…" : "Find users", variant: "brand", disabled: !ref || !items.length || searching, onClick: () => this.onSearch()}))
        ),
        h("div", {className: "slds-grid slds-wrap slds-gutters_small slds-grid_vertical-align-end slds-m-top_small"},
          items.length > 1 && MULTI_MATCH_TYPES.has(type) ? h("div", {className: "slds-col slds-no-flex"},
            h("fieldset", {className: "slds-form-element"},
              h("legend", {className: "slds-form-element__legend slds-form-element__label"}, "Users who have"),
              h("div", {className: "slds-form-element__control"},
                h("div", {className: "slds-radio_button-group"},
                  [["any", "Any of these"], ["all", "All of these"]].map(([key, label]) => h("span", {key, className: "slds-button slds-radio_button"},
                    h("input", {type: "radio", name: "uc-lookup-match", id: "uc-lookup-match-" + key, value: key, checked: match === key, onChange: () => this.setState({match: key, results: null})}),
                    h("label", {className: "slds-radio_button__label", htmlFor: "uc-lookup-match-" + key},
                      h("span", {className: "slds-radio_faux"}, label))
                  ))
                )
              )
            )) : null
        ),
        (type === "profile" || type === "role") && items.length > 1
          ? h("p", {className: "uc-help slds-text-color_weak slds-m-top_x-small"}, `A user has one ${type}, so this finds users with any of them.`)
          : null,
        type === "systemPermission" || type === "objectPermission"
          ? h("p", {className: "uc-help slds-text-color_weak slds-m-top_x-small"}, "Includes access granted by profiles, permission sets and permission set groups.")
          : null
      ),
      error ? h(Notice, {variant: "error", title: "Search failed"}, error) : null,
      results ? h(Card, {
        title: `${plural(results.length, "user")} with ${this.description()}`,
        actions: h("div", {className: "slds-button-group-row"},
          h("div", {className: "slds-button-group-item"},
            h(Button, {label: `Compare (${selectedUsers.length})`, disabled: selectedUsers.length < 1 || selectedUsers.length > 10, title: "Select 1 to 10 users", onClick: () => openTab("compare", {users: selectedUsers})})),
          h("div", {className: "slds-button-group-item"},
            h(Button, {label: "Assign access", disabled: !selectedUsers.length, onClick: () => openTab("assign", {users: selectedUsers})})),
          h("div", {className: "slds-button-group-item"},
            h(Button, {
              label: removable ? `Remove ${searchedFor.items.length === 1 ? searchedFor.items[0].label : "these " + plural(searchedFor.items.length, "item")}` : "Remove access",
              disabled: !selectedUsers.length,
              onClick: () => openTab("remove", {users: selectedUsers, bundle: removable || undefined})
            })),
          h("div", {className: "slds-button-group-item"},
            h(Button, {label: "CSV", title: "Export CSV", icon: "download", disabled: !rows.length, onClick: () => this.exportCsv(rows)}))
        )
      },
      results.length ? h("div", {className: "uc-narrow slds-m-bottom_small"},
        h(TextInput, {id: "uc-lookup-filter", label: "Filter results", value: filter, placeholder: "Name, username or profile", searchable: true, onChange: v => this.setState({filter: v})})) : null,
      results.length === 0 ? h(EmptyState, {title: "No users found"}, activeOnly ? "Turn off Active users only to include inactive users." : null)
      : h("div", {className: "uc-results-scroll"},
        h("table", {className: "slds-table slds-table_bordered slds-table_cell-buffer slds-table_fixed-layout"},
          h("thead", {},
            h("tr", {className: "slds-line-height_reset"},
              h("th", {scope: "col", className: "uc-col-check"},
                h("div", {className: "slds-checkbox"},
                  h("input", {type: "checkbox", id: "uc-lookup-all", checked: allSelected, onChange: e => this.toggle(rows.map(r => r.user.Id), e.target.checked)}),
                  h("label", {className: "slds-checkbox__label", htmlFor: "uc-lookup-all"},
                    h("span", {className: "slds-checkbox_faux"}),
                    h("span", {className: "slds-assistive-text"}, "Select all"))
                )),
              h("th", {scope: "col"}, "Name"),
              h("th", {scope: "col"}, "Username"),
              h("th", {scope: "col"}, "Profile"),
              h("th", {scope: "col"}, "Role"),
              h("th", {scope: "col", className: "uc-w-status"}, "Last login"),
              showHas ? h("th", {scope: "col"}, "Has") : null,
              isPermission ? h("th", {scope: "col"}, "Granted by") : null
            )
          ),
          h("tbody", {},
            rows.map(r => h("tr", {key: r.user.Id, className: "slds-hint-parent" + (selected.has(r.user.Id) ? " slds-is-selected" : "")},
              h("td", {className: "uc-col-check"},
                h("div", {className: "slds-checkbox"},
                  h("input", {type: "checkbox", id: "uc-lk-" + r.user.Id, checked: selected.has(r.user.Id), onChange: e => this.toggle([r.user.Id], e.target.checked)}),
                  h("label", {className: "slds-checkbox__label", htmlFor: "uc-lk-" + r.user.Id},
                    h("span", {className: "slds-checkbox_faux"}),
                    h("span", {className: "slds-assistive-text"}, "Select " + r.user.Name))
                )),
              h("td", {className: "slds-truncate", title: r.user.Name},
                h("a", {href: userSetupLink(sfHost, r.user.Id), target: "_blank", rel: "noopener"}, r.user.Name),
                r.user.IsActive === false ? h(Badge, {label: "Inactive", variant: "warning"}) : null),
              h("td", {className: "slds-truncate", title: r.user.Username}, r.user.Username),
              h("td", {className: "slds-truncate", title: r.user.Profile?.Name}, r.user.Profile?.Name || ""),
              h("td", {className: "slds-truncate", title: r.user.UserRole?.Name}, r.user.UserRole?.Name || ""),
              h("td", {className: "slds-truncate"}, (r.user.LastLoginDate || "Never").replace("T", " ").slice(0, 16)),
              showHas ? h("td", {className: "slds-truncate", title: r.matched.join("\n")}, r.matched.join(", ")) : null,
              isPermission ? h("td", {className: "slds-truncate", title: r.sources.join("\n")}, r.sources.join(", ")) : null
            ))
          )
        )
      )
      ) : h(Card, {title: "Results"}, h(EmptyState, {title: "Choose what to look for"}, "Add one or more items, then select Find users."))
    );
  }
}

class App extends React.Component {
  constructor(props) {
    super(props);
    const {initialTab} = props;
    this.state = {
      ref: null,
      loadError: null,
      spinnerCount: 1,
      tab: TABS.some(t => t.key === initialTab) ? initialTab : "create",
      visited: new Set([TABS.some(t => t.key === initialTab) ? initialTab : "create"]),
      prefill: {},
      toast: null
    };
    // UserInfoModel starts fetching right away; the spinner is attached once mounted.
    this.userInfoModel = new UserInfoModel(promise => { this.userInfoPromise = promise; });
    this.spin = this.spin.bind(this);
    this.notify = this.notify.bind(this);
    this.openTab = this.openTab.bind(this);
  }

  componentDidMount() {
    if (this.userInfoPromise) {
      this.spin(this.userInfoPromise);
    }
    loadReferenceData(this.userInfoPromise).then(ref => {
      ref.onChange = () => this.forceUpdate();
      this.setState(s => ({ref, spinnerCount: s.spinnerCount - 1}));
      const {initialPrefill} = this.props;
      if (initialPrefill) {
        this.openTab(this.state.tab, initialPrefill);
      }
    }).catch(err => {
      console.error(err);
      this.setState(s => ({loadError: err.message, spinnerCount: s.spinnerCount - 1}));
    });
  }

  spin(promise) {
    this.setState(s => ({spinnerCount: s.spinnerCount + 1}));
    Promise.resolve(promise).catch(err => console.error(err)).then(() => this.setState(s => ({spinnerCount: s.spinnerCount - 1})));
  }

  notify(variant, title, message) {
    clearTimeout(this.toastTimer);
    this.setState({toast: {variant, title, message}});
    this.toastTimer = setTimeout(() => this.setState({toast: null}), variant === "error" ? 10000 : 6000);
  }

  openTab(tab, prefill) {
    this.setState(s => {
      const visited = new Set(s.visited);
      visited.add(tab);
      return {
        tab,
        visited,
        prefill: prefill ? {...s.prefill, [tab]: {...prefill, nonce: Date.now() + Math.random()}} : s.prefill
      };
    });
    const url = new URL(location.href);
    url.searchParams.set("tab", tab);
    ["userId", "userIds"].forEach(p => url.searchParams.delete(p));
    history.replaceState(null, "", url.toString());
  }

  renderTab(key) {
    const {ref, prefill} = this.state;
    const {sfHost} = this.props;
    const common = {org: ref, sfHost, spin: this.spin, notify: this.notify, openTab: this.openTab, prefill: prefill[key], tabKey: key};
    switch (key) {
      case "create": return h(NewUsersTab, {...common, clone: false});
      case "clone": return h(NewUsersTab, {...common, clone: true});
      case "assign": return h(AssignTab, common);
      case "remove": return h(RemoveTab, common);
      case "compare": return h(CompareTab, common);
      case "lookup": return h(LookupTab, common);
      default: return null;
    }
  }

  render() {
    const {sfHost} = this.props;
    const {ref, loadError, spinnerCount, tab, visited, toast} = this.state;
    const current = TABS.find(t => t.key === tab);
    document.title = "User Console: " + current.label;
    const writesData = !["compare", "lookup"].includes(tab);
    return h("div", {},
      h(PageHeader, {
        pageTitle: "User Console",
        subTitle: current.title,
        orgName: sfHost.split(".")[0]?.toUpperCase() || "",
        sfLink: "https://" + sfHost,
        sfHost,
        spinnerCount,
        ...this.userInfoModel.getProps()
      }),
      toast ? h(Toast, {variant: toast.variant, title: toast.title, message: toast.message, onClose: () => this.setState({toast: null})}) : null,
      h("div", {className: "slds-m-top_xx-large uc-page" + (writesData ? "" : " uc-page_no-footer")},
        h("div", {className: "slds-tabs_default uc-tabs"},
          h("ul", {className: "slds-tabs_default__nav", role: "tablist"},
            TABS.map(t => h("li", {key: t.key, className: "slds-tabs_default__item" + (tab === t.key ? " slds-is-active" : ""), title: t.title, role: "presentation"},
              h("a", {className: "slds-tabs_default__link",
                href: "#",
                role: "tab",
                "aria-selected": tab === t.key ? "true" : "false",
                onClick: e => { e.preventDefault(); this.openTab(t.key); }}, t.label)
            ))
          )
        ),
        loadError ? h("div", {className: "slds-p-vertical_medium"}, h(Notice, {variant: "error", title: "Couldn't load org data"}, h("p", {}, loadError), h("p", {}, "Check your session and that you have the View Setup and Configuration permission."))) : null,
        ref && Object.keys(ref.errors).length ? h("div", {className: "slds-p-top_small"},
          h(Notice, {variant: "warning", title: "Some data couldn't be loaded"}, h("ul", {className: "slds-list_dotted"},
            Object.entries(ref.errors).map(([key, message]) => h("li", {key}, `${DATA_LABELS[key]}: ${message}`))))) : null,
        ref && writesData && isProductionOrg(sfHost) ? h("div", {className: "slds-p-top_small"},
          h(Notice, {variant: "warning"}, "This is a production org. Changes take effect immediately.")) : null,
        TABS.filter(t => visited.has(t.key)).map(t => h("div", {key: t.key, role: "tabpanel", hidden: t.key !== tab, className: "slds-p-vertical_small"}, this.renderTab(t.key)))
      )
    );
  }
}

{
  const args = new URLSearchParams(location.search.slice(1));
  const sfHost = args.get("host");
  initButton(sfHost, true);
  applyProductionStyling(sfHost);
  sfConn.getSession(sfHost).then(() => {
    const initialTab = args.get("tab") || (args.get("userId") ? "clone" : "create");
    let initialPrefill = null;
    if (args.get("userId") && initialTab === "clone") {
      initialPrefill = {sourceUserId: args.get("userId")};
    } else if (args.get("userIds") || args.get("userId")) {
      initialPrefill = {userIds: (args.get("userIds") || args.get("userId")).split(",").filter(Boolean)};
    }
    ReactDOM.render(h(App, {sfHost, initialTab, initialPrefill}), document.getElementById("root"));
  });
}

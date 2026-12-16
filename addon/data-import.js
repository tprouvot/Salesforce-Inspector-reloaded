/* global React ReactDOM */
import { sfConn, apiVersion } from "./inspector.js";
/* global initButton */
import { csvParse } from "./csv-parse.js";
import { DescribeInfo, initScrollTable } from "./data-load.js";
import { PageHeader } from "./components/PageHeader.js";
import { UserInfoModel, createSpinForMethod, copyToClipboard, getSobjectsList, Constants, applyProductionStyling, downloadCsvFile } from "./utils.js";

const allApis = [
  { value: "Enterprise", label: "Enterprise (default)" },
  { value: "Tooling", label: "Tooling" },
  { value: "Metadata", label: "Metadata" }
];

const allActions = [
  { value: "create", label: "Insert", supportedApis: ["Enterprise", "Tooling"] },
  { value: "update", label: "Update", supportedApis: ["Enterprise", "Tooling"] },
  { value: "upsert", label: "Upsert", supportedApis: ["Enterprise", "Tooling"] },
  { value: "delete", label: "Delete", supportedApis: ["Enterprise", "Tooling"] },
  { value: "undelete", label: "Undelete", supportedApis: ["Enterprise", "Tooling"] },
  { value: "upsertMetadata", label: "Upsert Metadata", supportedApis: ["Metadata"] },
  { value: "deleteMetadata", label: "Delete Metadata", supportedApis: ["Metadata"] }
];

const headersTemplates = [
  '{"OwnerChangeOptions": {"options": [{"type": "KeepAccountTeam", "execute": true}]}}',
  '{"AssignmentRuleHeader": {"useDefaultRule": true}}',
  '{"DuplicateRuleHeader": {"allowSave": true}}'
];

class Model {

  constructor(sfHost, args) {
    this.sfHost = sfHost;
    this.importData = undefined;
    this.consecutiveFailures = 0;

    this.sfLink = "https://" + this.sfHost;
    this.spinnerCount = 0;
    this.showHelp = false;
    this.orgName = this.sfHost.split(".")[0]?.toUpperCase() || "";
    this.dataError = "";
    this.apiType = "Enterprise";
    this.dataFormat = "excel";
    this.importActionSelected = false;
    this.updateAvailableActions();
    this.importType = "Account";
    this.externalId = "Id";
    this.batchSize = localStorage.getItem("defaultBatchSize") ? localStorage.getItem("defaultBatchSize") : "200";
    this.batchConcurrency = localStorage.getItem("defaultThreadSize") ? localStorage.getItem("defaultThreadSize") : "6";
    this.confirmPopup = null;
    this.showCustomHeadersError = false;
    this.activeBatches = 0;
    this.isProcessingQueue = false;
    this.importState = null;
    this.previousImportDetected = false;
    this.greyOutSkippedColumns = localStorage.getItem("greyOutSkippedColumns") === "true";
    this.showPasteButton = localStorage.getItem("showPasteClipboardButton") !== "false";
    this.showStatus = {
      Queued: true,
      Processing: true,
      Succeeded: true,
      Failed: true
    };
    if (args.has("sobject")) {
      this.importType = args.get("sobject");
    }
    applyProductionStyling(sfHost);
    this.importTableResult = null;
    this.updateResult(null);

    // Initialize spinFor method
    this.spinFor = createSpinForMethod(this);

    this.describeInfo = new DescribeInfo(this.spinFor.bind(this), () => { this.refreshColumn(); });
    this.sobjectsList = null;
    getSobjectsList(sfHost).then((sobjectsList) => {
      this.sobjectsList = sobjectsList;
      this.didUpdate();
    });

    // Initialize user info model - handles all user-related properties
    this.userInfoModel = new UserInfoModel(this.spinFor.bind(this));

    let apiTypeParam = args.get("apitype");
    this.apiType = this.importType.endsWith("__mdt") ? "Metadata" : apiTypeParam ? apiTypeParam : "Enterprise";

    if (args.has("data")) {
      let data = atob(args.get("data"));
      this.dataFormat = "csv";
      this.setData(data);
      this.updateAvailableActions();
      this.importAction = this.importType.endsWith("__mdt") ? "deleteMetadata" : "delete";
      this.importActionName = this.importType.endsWith("__mdt") ? "Delete Metadata" : "Delete";
      this.skipAllUnknownFields();
      console.log(this.importData);
    }
  }

  // set available actions based on api type, and set the first one as the default
  updateAvailableActions() {
    this.availableActions = allActions.filter(action => action.supportedApis.includes(this.apiType));
    if (!this.importActionSelected || !this.availableActions.some(a => a.value === this.importAction)) {
      this.importAction = this.availableActions[0].value;
      this.importActionName = this.availableActions[0].label;
    }
  }

  /**
   * Notify React that we changed something, so it will rerender the view.
   * Should only be called once at the end of an event or asynchronous operation, since each call can take some time.
   * All event listeners (functions starting with "on") should call this function if they update the model.
   * Asynchronous operations should use the spinFor function, which will call this function after the asynchronous operation completes.
   * Other functions should not call this function, since they are called by a function that does.
   * @param cb A function to be called once React has processed the update.
   */
  didUpdate(cb) {
    if (this.reactCallback) {
      this.reactCallback(cb);
    }
    if (this.testCallback) {
      this.testCallback();
    }
  }


  getFormat(text) {
    const trimmedText = text.trim();

    if (trimmedText.startsWith("{") || trimmedText.startsWith("[")) {
      try {
        JSON.parse(trimmedText);
        return "json";
      } catch (e) {
        this.errorText = e;
      }
    }
    if (trimmedText.includes("\t")) {
      return "excel";
    }
    if (trimmedText.includes(",") && !trimmedText.includes("\t")) {
      return "csv";
    }
    return "";
  }


  setData(text) {
    if (this.isWorking()) {
      return;
    }
    this.dataFormat = this.getFormat(text);
    if (this.dataFormat == "json") {
      text = this.getDataFromJson(text);
    }
    let csvSeparator = ",";
    if (localStorage.getItem("csvSeparator")) {
      csvSeparator = localStorage.getItem("csvSeparator");
    }
    let separator = this.dataFormat == "excel" ? "\t" : csvSeparator;
    let data;
    try {
      data = csvParse(text, separator);
    } catch (e) {
      this.dataError = "" + e.message;
      this.updateResult(null);
      return;
    }

    if (data[0] && data[0][0] && data[0][0].trimStart().startsWith("salesforce-inspector-import-options")) {
      let importOptions = new URLSearchParams(data.shift()[0].trim());
      if (importOptions.get("useToolingApi") == "1") this.apiType = "Tooling";
      if (importOptions.get("useToolingApi") == "0") this.apiType = "Enterprise";
      // Keep the above two checks, in order to support old import options
      if (allApis.some(api => api.value == importOptions.get("apiType"))) this.apiType = importOptions.get("apiType");
      if (importOptions.get("action") == "create") this.importAction = "create";
      if (importOptions.get("action") == "update") this.importAction = "update";
      if (importOptions.get("action") == "upsert") this.importAction = "upsert";
      if (importOptions.get("action") == "delete") this.importAction = "delete";
      if (importOptions.get("object")) this.importType = importOptions.get("object");
      if (importOptions.get("externalId") && this.importAction == "upsert") this.externalId = importOptions.get("externalId");
      if (importOptions.get("batchSize")) this.batchSize = importOptions.get("batchSize");
      if (importOptions.get("threads")) this.batchConcurrency = importOptions.get("threads");
    }

    if (data.length < 2) {
      this.dataError = "No records to import";
      this.updateResult(null);
      return;
    }
    this.dataError = "";
    let header = data.shift().map((c, index) => this.makeColumn(c, index));
    this.updateResult(null); // Two updates, the first clears state from the scrolltable
    this.updateResult({ header, data });

    //automatically select the SObject if possible
    let sobj = this.getSObject(data);
    if (sobj) {
      //We avoid overwriting the Tooling option in case it was already set
      this.apiType = sobj.endsWith("__mdt") ? "Metadata" : this.apiType === "Tooling" ? "Tooling" : "Enterprise";
      this.updateAvailableActions();
      this.importType = sobj;
    }
    //automatically select update if header contains id
    if (this.hasIdColumn(header) && !this.importActionSelected && this.apiType != "Metadata") {
      this.importAction = "update";
      this.importActionName = "Update";
    }
    this.refreshColumn();
    this.updateResult(this.importData.importTable);
    this.previousImportDetected = this.hasCompletedImportResults(header, data);
  }

  getDataFromJson(json) {
    json = JSON.parse(json);
    let fields = ["_"].concat(Object.keys(json[0]));
    fields = fields.filter(field => field != "attributes");

    let separator = ",";
    if (localStorage.getItem("csvSeparator")) {
      separator = localStorage.getItem("csvSeparator");
    }

    let sobject = json[0]?.attributes?.type;
    if (!sobject) {
      // Remove the "_" column if no sobject type
      fields = fields.filter(field => field != "_");
    }

    let csv = json
      .map((row) => fields
        .map((fieldName) => {
          const ignore = fieldName == "_";
          let value = ignore ? sobject : row[fieldName];
          if (typeof value == "boolean" || (value && typeof value !== "object")) {
            return ignore ? `"[${sobject}]"` : JSON.stringify(value);
          } else {
            return null;
          }
        })
        .filter(value => value !== null)
        .join(separator));
    fields = fields.map(str => `"${str}"`);
    csv.unshift(fields.join(separator));
    csv = csv.join("\r\n");
    return csv;
  }

  copyOptions() {
    let importOptions = new URLSearchParams();
    importOptions.set("salesforce-inspector-import-options", "");
    importOptions.set("apiType", this.apiType);
    importOptions.set("action", this.importAction);
    importOptions.set("object", this.importType);
    if (this.importAction == "upsert") importOptions.set("externalId", this.externalId);
    importOptions.set("batchSize", this.batchSize);
    importOptions.set("threads", this.batchConcurrency);
    copyToClipboard(importOptions.toString());
  }

  skipAllUnknownFields() {
    for (let column of this.importData.importTable.header) {
      if (column.columnUnknownField() || column.columnError()) {
        column.columnSkip();
      }
    }
    this.didUpdate();
  }

  // Used only for requried fields that will prevent us from building a valid API request or definitely cause an error if missing.
  getRequiredMissingFields() {
    let missingFields = [];

    if (!this.importIdColumnValid()) {
      missingFields.push(this.idFieldName());
    }

    if (this.apiType == "Metadata" && this.importAction == "upsertMetadata" && !this.columns().some(c => c.columnValue == "MasterLabel")) {
      missingFields.push("MasterLabel");
    }
    return missingFields;
  }

  invalidInput() {
    // We should try to allow imports to succeed even if our validation logic does not exactly match the one in Salesforce.
    // We only hard-fail on errors that prevent us from building the API request.
    // When possible, we submit the request with errors and let Salesforce give a descriptive message in the response.
    return !this.importData.importTable || !this.importData.importTable.header.every(col => col.columnIgnore() || col.columnValid()) || this.getRequiredMissingFields().length > 0;
  }

  isWorking() {
    return this.activeBatches != 0 || this.isProcessingQueue;
  }

  columns() {
    return this.importData.importTable ? this.importData.importTable.header : [];
  }

  sobjectList() {
    const hardcodedObjectsPrefix = ["01Z", "00O"];//Dashboard and Report can be deleted
    // Use cached sobjects list from utils (like popup.js) to avoid redundant API call
    if (this.sobjectsList && this.sobjectsList.length > 0) {
      if (this.apiType == "Metadata") {
        return this.sobjectsList.filter(sobject => sobject.name.endsWith("__mdt"));
      }
      const useToolingApi = this.apiType == "Tooling";
      const requiredApi = useToolingApi ? "toolingApi" : "regularApi";

      return this.sobjectsList.filter(
        sobject => (sobject.availableApis || []).includes(requiredApi)
          && (sobject.createable || sobject.deletable || sobject.updateable || hardcodedObjectsPrefix.includes(sobject.keyPrefix))
      );
    }
    // Fallback to DescribeInfo when cache not yet loaded or disabled
    let { globalDescribe } = this.describeInfo.describeGlobal(this.apiType == "Tooling");
    if (!globalDescribe) {
      return [];
    }

    if (this.apiType == "Metadata") {
      return globalDescribe.sobjects
        .filter(sobjectDescribe => sobjectDescribe.name.endsWith("__mdt"));
    } else {
      return globalDescribe.sobjects
        .filter(sobjectDescribe => sobjectDescribe.createable || sobjectDescribe.deletable || sobjectDescribe.updateable || hardcodedObjectsPrefix.includes(sobjectDescribe.keyPrefix));
    }
  }

  // True while neither the cached sobjects list nor the DescribeInfo fallback has data yet,
  // e.g. right after a page reload before the async fetches resolve.
  sobjectListLoading() {
    if (this.sobjectsList && this.sobjectsList.length > 0) {
      return false;
    }
    let { globalDescribe } = this.describeInfo.describeGlobal(this.apiType == "Tooling");
    return !globalDescribe;
  }

  idLookupList() {
    let sobjectName = this.importType;
    let sobjectDescribe = this.describeInfo.describeSobject(this.apiType == "Tooling", sobjectName).sobjectDescribe;

    if (!sobjectDescribe) {
      return [];
    }
    return sobjectDescribe.fields.filter(field => field.idLookup).map(field => field.name);
  }

  columnList() {
    let self = this;
    return Array.from(function* () {
      let importAction = self.importAction;

      if (importAction == "delete" || importAction == "undelete") {
        yield "Id";
      } else if (importAction == "deleteMetadata") {
        yield "DeveloperName";
      } else {
        let sobjectName = self.importType;
        let sobjectDescribe = self.describeInfo.describeSobject(self.apiType == "Tooling", sobjectName).sobjectDescribe;
        if (sobjectDescribe) {
          let idFieldName = self.idFieldName();
          for (let field of sobjectDescribe.fields) {
            if (field.createable || field.updateable) {
              yield field.name;
              for (let referenceSobjectName of field.referenceTo) {
                let referenceSobjectDescribe = self.describeInfo.describeSobject(self.apiType == "Tooling", referenceSobjectName).sobjectDescribe;
                if (referenceSobjectDescribe) {
                  for (let referenceField of referenceSobjectDescribe.fields) {
                    if (referenceField.idLookup) {
                      yield field.relationshipName + ":" + referenceSobjectDescribe.name + ":" + referenceField.name;
                    }
                  }
                }
              }
            } else if (field.idLookup && field.name.toLowerCase() == idFieldName.toLowerCase()) {
              yield field.name;
            } else if (importAction == "upsertMetadata") {
              if (["DeveloperName", "MasterLabel"].includes(field.name) || field.custom) {
                yield field.name;
              }
            }
          }
        }
      }
      yield "__Status";
      yield "__Id";
      yield "__Action";
      yield "__Errors";
    }());
  }

  importIdColumnValid() {
    return this.importAction == "create" || this.inputIdColumnIndex() > -1;
  }

  importTypeError() {
    let importType = this.importType;
    if (this.sobjectListLoading()) {
      return "";
    }
    if (!this.sobjectList().some(s => s.name.toLowerCase() == importType.toLowerCase())) {
      return "Unknown object";
    }
    return "";
  }

  externalIdError() {
    let externalId = this.externalId;
    if (!this.idLookupList().some(s => s.toLowerCase() == externalId.toLowerCase())) {
      return "Unknown field or not an external ID";
    }
    return "";
  }

  idFieldName() {
    if (this.importAction == "create") {
      return "";
    } else if (this.importAction == "upsert") {
      return this.externalId;
    } else if (this.apiType == "Metadata") {
      return "DeveloperName";
    } else {
      return "Id";
    }
  }

  inputIdColumnIndex() {
    let importTable = this.importData.importTable;
    if (!importTable) {
      return -1;
    }
    let idFieldName = this.idFieldName();
    return importTable.header.findIndex(c => c.columnValue.toLowerCase() == idFieldName.toLowerCase());
  }

  batchSizeError() {
    if (!(+this.batchSize > 0)) { // This also handles NaN
      return "Must be a positive number";
    }
    return "";
  }

  batchConcurrencyError() {
    if (!(+this.batchConcurrency > 0)) { // This also handles NaN
      return "Must be a positive number";
    }
    if (+this.batchConcurrency > 6) {
      return "Note: More than 6 threads will not help since Salesforce does not support HTTP2";
    }
    return "";
  }

  customHeadersError() {
    if (!(this.customHeaders?.length > 0)) {
      return "";
    }
    try {
      JSON.parse(this.customHeaders);
    } catch (e) {
      return "Invalid header: " + e.message;
    }
    return "";
  }

  canCopy() {
    return this.importData.taggedRows != null;
  }

  canSkipAllUnknownFields() {
    if (this.importData.importTable && this.importData.importTable.header) {
      for (let column of this.importData.importTable.header) {
        if (!column.columnIgnore() && column.columnError()) {
          return true;
        }
      }
    }
    return false;
  }

  copyResult(separator) {
    let header = this.importData.importTable.header.map(c => c.columnValue);
    let data = this.importData.taggedRows.filter(row => this.showStatus[row.status]).map(row => row.cells);
    copyToClipboard(csvSerialize([header, ...data], separator));
  }

  downloadResult(separator) {
    let header = this.importData.importTable.header.map(c => c.columnValue);
    let data = this.importData.taggedRows.filter(row => this.showStatus[row.status]).map(row => row.cells);
    let csvContent = csvSerialize([header, ...data], separator);
    let objectName = this.importType;
    let actionName = this.importAction[0].toUpperCase() + this.importAction.slice(1);
    const statuses = ["Succeeded", "Failed", "Processing", "Queued"];
    let countParts = statuses
      .filter(status => this.showStatus[status] && this.importData.counts[status] > 0)
      .map(status => `${status}_${this.importData.counts[status]}`);
    let countsStr = countParts.length > 0 ? "-" + countParts.join("-") : "";
    let dateStr = new Date().toLocaleDateString();
    let filename = `${objectName}-${actionName}${countsStr}-${dateStr}.csv`;
    downloadCsvFile(csvContent, filename);
  }

  importCounts() {
    return this.importData.counts;
  }

  // Must be called whenever any of its inputs changes.
  updateImportTableResult() {
    if (this.importData.taggedRows == null) {
      this.importTableResult = null;
      if (this.resultTableCallback) {
        this.resultTableCallback(this.importTableResult);
      }
      return;
    }
    let header = this.importData.importTable.header.map(c => c.columnValue);
    let data = this.importData.taggedRows.map(row => row.cells);
    this.importTableResult = {
      table: [header, ...data],
      isTooling: this.apiType == "Tooling",
      describeInfo: this.describeInfo,
      sfHost: this.sfHost,
      rowVisibilities: [true, ...this.importData.taggedRows.map(row => this.showStatus[row.status])],
      colVisibilities: header.map(() => true)
    };
    if (this.resultTableCallback) {
      this.resultTableCallback(this.importTableResult);
    }
  }

  confirmPopupYes() {
    this.confirmPopup = null;

    let { header, data } = this.importData.importTable;

    let statusColumnIndex = header.findIndex(c => c.columnValue.toLowerCase() == "__status");
    if (statusColumnIndex == -1) {
      statusColumnIndex = header.length;
      header.push(this.makeColumn("__Status"));
      for (let row of data) {
        row.push("");
      }
    }
    let resultIdColumnIndex = header.findIndex(c => c.columnValue.toLowerCase() == "__id");
    if (resultIdColumnIndex == -1) {
      resultIdColumnIndex = header.length;
      header.push(this.makeColumn("__Id"));
      for (let row of data) {
        row.push("");
      }
    }
    let actionColumnIndex = header.findIndex(c => c.columnValue.toLowerCase() == "__action");
    if (actionColumnIndex == -1) {
      actionColumnIndex = header.length;
      header.push(this.makeColumn("__Action"));
      for (let row of data) {
        row.push("");
      }
    }
    let errorColumnIndex = header.findIndex(c => c.columnValue.toLowerCase() == "__errors");
    if (errorColumnIndex == -1) {
      errorColumnIndex = header.length;
      header.push(this.makeColumn("__Errors"));
      for (let row of data) {
        row.push("");
      }
    }
    for (let row of data) {
      if (["queued", "processing", ""].includes(row[statusColumnIndex].toLowerCase())) {
        row[statusColumnIndex] = "Queued";
      }
    }
    this.updateResult(this.importData.importTable);
    this.importState = {
      statusColumnIndex,
      resultIdColumnIndex,
      actionColumnIndex,
      errorColumnIndex,
      importAction: this.importAction,
      sobjectType: this.importType,
      idFieldName: this.idFieldName(),
      inputIdColumnIndex: this.inputIdColumnIndex()
    };

    this.consecutiveFailures = 0;
    this.isProcessingQueue = true;
    this.executeBatch();
  }

  confirmPopupNo() {
    this.confirmPopup = null;
  }

  showDescribeUrl() {
    let args = new URLSearchParams();
    args.set("host", this.sfHost);
    args.set("objectType", this.importType);
    if (this.apiType == "Tooling") {
      args.set("useToolingApi", "1");
    }
    return "inspect.html?" + args;
  }

  doImport() {
    if (this.customHeadersError()) {
      this.showCustomHeadersError = true;
      return;
    }
    let importedRecords = this.importData.counts.Queued + this.importData.counts.Processing;
    let skippedRecords = this.importAction != "undelete" ? this.importData.counts.Succeeded + this.importData.counts.Failed : 0;
    let actionVerb = this.getActionVerb(this.importAction);
    this.confirmPopup = {
      text: importedRecords + " records will be " + actionVerb + "."
        + (skippedRecords > 0 ? " " + skippedRecords + " records will be skipped because they have __Status Succeeded or Failed." : "")
    };
  }

  getActionVerb(importAction) {
    switch (importAction) {
      case "create":
        return "created";
      case "update":
        return "updated";
      case "upsert":
        return "upserted";
      case "delete":
        return "deleted";
      case "undelete":
        return "undeleted";
      default:
        return "imported";
    }
  }

  retryFailed() {
    if (!this.importData.importTable) {
      return;
    }
    let statusColumnIndex = this.importData.importTable.header.findIndex(c => c.columnValue.toLowerCase() == "__status");
    if (statusColumnIndex < 0) {
      return;
    }
    for (let row of this.importData.taggedRows) {
      if (row.status == "Failed") {
        row.cells[statusColumnIndex] = "Queued";
      }
    }
    this.updateResult(this.importData.importTable);
    this.executeBatch();
  }

  hasCompletedImportResults(header, data) {
    let statusColumnIndex = header.findIndex(c => c.columnValue.toLowerCase() == "__status");
    if (statusColumnIndex == -1) {
      return false;
    }
    return data.some(row => {
      let status = (row[statusColumnIndex] || "").toLowerCase();
      return status == "succeeded" || status == "failed";
    });
  }

  resetPreviousImportStatuses() {
    if (!this.importData.importTable) {
      return;
    }
    let { header, data } = this.importData.importTable;
    let statusColumnIndex = header.findIndex(c => c.columnValue.toLowerCase() == "__status");
    if (statusColumnIndex > -1) {
      for (let row of data) {
        row[statusColumnIndex] = "";
      }
    }
    this.previousImportDetected = false;
    this.updateResult(this.importData.importTable);
  }

  continuePreviousImport() {
    this.previousImportDetected = false;
  }

  updateResult(importTable) {
    let counts = { Queued: 0, Processing: 0, Succeeded: 0, Failed: 0 };
    if (!importTable) {
      this.importData = {
        importTable: null,
        counts,
        taggedRows: null
      };
      this.updateImportTableResult();
      return;
    }
    let statusColumnIndex = importTable.header.findIndex(c => c.columnValue.toLowerCase() == "__status");
    let taggedRows = [];
    for (let cells of importTable.data) {
      let status = statusColumnIndex < 0 ? "Queued"
        : cells[statusColumnIndex].toLowerCase() == "queued" ? "Queued"
          : cells[statusColumnIndex].toLowerCase() == "" ? "Queued"
            : cells[statusColumnIndex].toLowerCase() == "processing" && !this.isWorking() ? "Queued"
              : cells[statusColumnIndex].toLowerCase() == "processing" ? "Processing"
                : cells[statusColumnIndex].toLowerCase() == "succeeded" ? "Succeeded"
                  : "Failed";
      counts[status]++;
      taggedRows.push({ status, cells });
    }
    // Note: caller will call this.executeBatch() if needed
    this.importData = { importTable, counts, taggedRows };
    this.updateImportTableResult();
  }

  getSObject(data) {
    if (data[0][0].startsWith("[") && data[0][0].endsWith("]")) {
      let obj = data[0][0].substr(1, data[0][0].length - 2);
      return obj;
    }

    // Check if we have an ID field in the data
    const idIndex = this.importData.importTable.header.findIndex(col => col.columnValue.toLowerCase() === "id");
    if (idIndex !== -1 && data[0] && data[0][idIndex]) {
      const idValue = data[0][idIndex];
      if (idValue && idValue.length >= 3) {
        const prefix = idValue.substring(0, 3);

        const matchingObject = this.sobjectList().find(sobject => sobject.keyPrefix === prefix);
        if (matchingObject) {
          return matchingObject.name;
        }
      }
    }
    return "";
  }

  hasIdColumn(header) {
    let hasId = header.find(column => column.columnValue.toLowerCase() === "id");
    return hasId ? true : false;
  }

  guessColumn(col) {
    if (!col) {
      return col;
    }
    let columnName = col.split(".");
    if (columnName.length == 2) {
      let externalIdColumn = this.columnList().find(s => s.toLowerCase().startsWith(columnName[0].toLowerCase()) && s.toLowerCase().endsWith(columnName[1].toLowerCase()));
      if (externalIdColumn) {
        return externalIdColumn;
      }
    }
    return col.trim();
  }

  refreshColumn() {
    if (!this.importData.importTable) {
      return;
    }
    if (!this.importData.importTable.header) {
      return;
    }
    this.importData.importTable.header = this.importData.importTable.header.map(c => {
      if (!c) {
        return c;
      }
      c.columnValue = this.guessColumn(c.columnOriginalValue);
      return c;
    });

  }
  makeColumn(column, index) {
    let self = this;
    let xmlName = /^[a-zA-Z_][a-zA-Z0-9_]*$/; // A (subset of a) valid XML name
    let columnVm = {
      columnIndex: index,
      columnValue: column.trim(),
      columnOriginalValue: column,
      columnIgnore() { return columnVm.columnValue.startsWith("_"); },
      columnSkip() {
        columnVm.columnValue = "_" + columnVm.columnValue;
        self.updateImportTableResult();
      },
      columnValid() {
        let columnName = columnVm.columnValue.split(":");
        if (columnName.length != 1 && columnName.length != 3) return false;
        const first = columnName[0];
        if (first.includes(".")) {
          return first.split(".").every(p => xmlName.test(p)) && columnName.length === 1;
        }
        if (!xmlName.test(first)) return false;
        if (columnName.length == 3 && !xmlName.test(columnName[2])) return false;
        return true;
      },
      columnError() {
        if (columnVm.columnIgnore()) return "";
        if (!columnVm.columnValid()) return "Invalid field name";
        const v = columnVm.columnValue;
        if (v.includes(".") && !v.includes(":")) return "";
        if (!self.columnList().some(s => s.toLowerCase() == v.toLowerCase())) return "Unknown field";
        return "";
      },
      columnUnknownField() {
        return columnVm.columnError() === "Unknown field";

      },
      isColumnSkipped() {
        return columnVm.columnValue.startsWith("_");
      }
    };
    return columnVm;
  }

  // Called once whenever any value is changed such that a new batch might be started (this.isProcessingQueue, this.batchSize, this.batchConcurrency, this.activeBatches or this.importData/updateResult)
  executeBatch() {
    if (!this.isProcessingQueue) {
      return;
    }

    let batchSize = +this.batchSize;
    if (!(batchSize > 0)) { // This also handles NaN
      return;
    }

    let batchConcurrency = +this.batchConcurrency;
    if (!(batchConcurrency > 0)) { // This also handles NaN
      return;
    }

    if (batchConcurrency <= this.activeBatches) {
      return;
    }

    let { statusColumnIndex, resultIdColumnIndex, actionColumnIndex, errorColumnIndex, importAction, sobjectType, idFieldName, inputIdColumnIndex } = this.importState;
    let data = this.importData.importTable.data;
    let header = this.importData.importTable.header.map(c => c.columnValue);
    let batchRows = [];
    let importArgs = {};
    if (importAction == "upsert") {
      importArgs.externalIDFieldName = idFieldName;
    }
    if (importAction == "delete" || importAction == "undelete") {
      importArgs.ID = [];
    } else if (importAction == "deleteMetadata") {
      importArgs["met:type"] = "CustomMetadata";
      importArgs["met:fullNames"] = [];
    } else if (importAction == "upsertMetadata") {
      importArgs["met:metadata"] = [];
    } else {
      importArgs.sObjects = [];
    }

    for (let row of data) {
      if (batchRows.length == batchSize) {
        break;
      }
      if (row[statusColumnIndex] != "Queued") {
        continue;
      }
      batchRows.push(row);
      row[statusColumnIndex] = "Processing";
      if (importAction == "delete" || importAction == "undelete") {
        importArgs.ID.push(row[inputIdColumnIndex]);
      } else if (importAction == "deleteMetadata") {
        importArgs["met:fullNames"].push(`${sobjectType}.${row[inputIdColumnIndex]}`);
      } else if (importAction == "upsertMetadata") {

        let fieldTypes = {};
        let selectedObjectFields = this.describeInfo.describeSobject(false, sobjectType).sobjectDescribe?.fields || [];
        selectedObjectFields.forEach(field => {
          let soapType = field.soapType;
          // The tns:ID represents a Metadata Relationship. Although not documented, in practice it works only when setting it to xsd:string
          if (soapType == "tns:ID") {
            soapType = "xsd:string";
          }
          fieldTypes[field.name] = soapType;
        });

        let sobject = {};
        sobject["$xsi:type"] = "met:CustomMetadata";
        sobject["met:values"] = [];

        for (let c = 0; c < row.length; c++) {
          let fieldName = header[c];
          let fieldValue = row[c];

          if (fieldName.startsWith("_")) {
            continue;
          }

          if (fieldName == "DeveloperName") {
            sobject["met:fullName"] = `${sobjectType}.${fieldValue}`;
          } else if (fieldName == "MasterLabel") {
            sobject["met:label"] = fieldValue;
          } else {
            if (stringIsEmpty(fieldValue)) {
              fieldValue = null;
            }

            let field = {
              "met:field": fieldName,
              "met:value": {
                "_": fieldValue
              }
            };

            if (fieldTypes[fieldName]) {
              field["met:value"]["$xsi:type"] = fieldTypes[fieldName];
            }

            sobject["met:values"].push(field);
          }
        }

        importArgs["met:metadata"].push(sobject);
      } else {
        let sobject = {};
        sobject["$xsi:type"] = sobjectType;
        sobject.fieldsToNull = [];
        const isTooling = this.apiType === "Tooling";
        const val = v => isTooling ? convertValueForApi(v) : v;
        for (let c = 0; c < row.length; c++) {
          if (header[c][0] != "_") {
            let columnName = header[c].split(":");
            let [fieldName] = columnName;
            const isId = c === inputIdColumnIndex || fieldName.toLowerCase() === "id";
            if (row[c].trim() == "") {
              if (!isId) {
                const field = columnName.length == 1
                  ? (fieldName.includes(".") ? fieldName.split(".")[0] : fieldName)
                  : (/__r$/.test(fieldName) ? fieldName.replace(/__r$/, "__c") : fieldName + "Id");
                sobject.fieldsToNull.push(field);
              }
            } else if (columnName.length == 1) {
              if (isTooling && fieldName.includes(".")) {
                setNestedValue(sobject, fieldName, val(row[c]));
              } else {
                sobject[fieldName] = val(row[c]);
              }
            } else {
              let [relFieldName, typeName, subFieldName] = columnName;
              sobject[relFieldName] = { "$xsi:type": typeName, [subFieldName]: val(row[c]) };
            }
          }
        }
        importArgs.sObjects.push(sobject);
      }
    }
    if (batchRows.length == 0) {
      if (this.activeBatches == 0) {
        this.isProcessingQueue = false;
      }
      return;
    }
    this.activeBatches++;
    this.updateResult(this.importData.importTable);

    // When receiving invalid input, Salesforce will respond with HTTP status 500.
    // Chrome misinterprets that as the server being overloaded,
    // and will block the connection if it receives too many such errors too quickly.
    // See http://dev.chromium.org/throttling
    // To avoid that, we delay each batch a little at the beginning,
    // and we stop processing when we receive too many consecutive batch level errors.
    // Note: When a batch finishes successfully, it will start a timeout parallel to any existing timeouts,
    // so we will reach full batchConcurrency faster that timeoutDelay*batchConcurrency,
    // unless batches are slower than timeoutDelay.
    setTimeout(this.executeBatch.bind(this), 2500);

    let wsdl = sfConn.wsdl(apiVersion, this.apiType);
    let headers = this.customHeaders?.length > 0 ? { headers: JSON.parse(this.customHeaders) } : {};

    this.spinFor(sfConn.soap(wsdl, importAction, importArgs, headers).then(res => {

      let results = sfConn.asArray(res);
      for (let i = 0; i < results.length; i++) {
        let result = results[i];
        let row = batchRows[i];
        if (result.success == "true") {
          row[statusColumnIndex] = "Succeeded";
          row[actionColumnIndex]
            = importAction == "create" ? "Inserted"
              : importAction == "update" ? "Updated"
                : importAction == "upsert" || importAction == "upsertMetadata" ? (result.created == "true" ? "Inserted" : "Updated")
                  : importAction == "delete" || importAction == "deleteMetadata" ? "Deleted"
                    : importAction == "undelete" ? "Undeleted"
                      : "Unknown";
        } else {
          row[statusColumnIndex] = "Failed";
          row[actionColumnIndex] = "";
        }
        row[resultIdColumnIndex] = result.id || "";
        row[errorColumnIndex] = sfConn.asArray(result.errors).map(errorNode =>
          errorNode.statusCode
          + ": " + errorNode.message
          + " [" + sfConn.asArray(errorNode.fields).join(", ") + "]"
        ).join(", ");
      }
      this.consecutiveFailures = 0;
    }, err => {
      if (err.name != "SalesforceSoapError") {
        throw err; // Not an HTTP error response
      }
      let errorText = err.message;
      for (let row of batchRows) {
        row[statusColumnIndex] = "Failed";
        row[resultIdColumnIndex] = "";
        row[actionColumnIndex] = "";
        row[errorColumnIndex] = errorText;
      }
      this.consecutiveFailures++;
      // If a whole batch has failed (as opposed to individual records failing),
      // too many times in a row, we stop the import.
      // This is useful when an error will affect all batches, for example a field name being misspelled.
      // This also helps prevent throtteling in Chrome.
      // A batch failing might not affect all batches, so we wait for a few consecutive errors before we stop.
      // For example, a whole batch will fail if one of the field values is of an incorrect type or format.
      if (this.consecutiveFailures >= 3) {
        this.isProcessingQueue = false;
      }
    }).then(() => {
      this.activeBatches--;
      this.updateResult(this.importData.importTable);
      this.executeBatch();
    }).catch(error => {
      console.error("Unexpected exception", error);
      this.isProcessingQueue = false;
    }));
  }

}

function csvSerialize(table, separator) {
  return table.map(row => row.map(text => "\"" + ("" + (text == null ? "" : text)).split("\"").join("\"\"") + "\"").join(separator)).join("\r\n");
}

let h = React.createElement;

class App extends React.Component {
  constructor(props) {
    super(props);
    this.onApiTypeChange = this.onApiTypeChange.bind(this);
    this.onImportActionChange = this.onImportActionChange.bind(this);
    this.onImportTypeChange = this.onImportTypeChange.bind(this);
    this.onDataPaste = this.onDataPaste.bind(this);
    this.onExternalIdChange = this.onExternalIdChange.bind(this);
    this.onBatchSizeChange = this.onBatchSizeChange.bind(this);
    this.onCustomHeadersChange = this.onCustomHeadersChange.bind(this);
    this.onCustomHeadersBlur = this.onCustomHeadersBlur.bind(this);
    this.onCustomHeadersKeyPress = this.onCustomHeadersKeyPress.bind(this);
    this.onBatchConcurrencyChange = this.onBatchConcurrencyChange.bind(this);
    this.onToggleHelpClick = this.onToggleHelpClick.bind(this);
    this.onDoImportClick = this.onDoImportClick.bind(this);
    this.onToggleProcessingClick = this.onToggleProcessingClick.bind(this);
    this.onRetryFailedClick = this.onRetryFailedClick.bind(this);
    this.onCopyAsExcelClick = this.onCopyAsExcelClick.bind(this);
    this.onCopyAsCsvClick = this.onCopyAsCsvClick.bind(this);
    this.onDownloadAsCsvClick = this.onDownloadAsCsvClick.bind(this);
    this.onCopyOptionsClick = this.onCopyOptionsClick.bind(this);
    this.onSkipAllUnknownFieldsClick = this.onSkipAllUnknownFieldsClick.bind(this);
    this.onConfirmPopupYesClick = this.onConfirmPopupYesClick.bind(this);
    this.onConfirmPopupNoClick = this.onConfirmPopupNoClick.bind(this);
    this.onStartNewImportClick = this.onStartNewImportClick.bind(this);
    this.onContinuePreviousImportClick = this.onContinuePreviousImportClick.bind(this);
    this.onClipboardPasteClick = this.onClipboardPasteClick.bind(this);
    this.unloadListener = null;
    this.state = { templateValueIndex: -1 };
  }
  onApiTypeChange(e) {
    let { model } = this.props;
    model.apiType = e.target.value;
    model.updateAvailableActions();
    model.importAction = model.availableActions[0].value;
    model.importActionName = allActions.find(action => action.value == model.importAction).label;
    model.updateImportTableResult();
    model.didUpdate();
  }
  onImportActionChange(e) {
    let { model } = this.props;
    model.importAction = e.target.value;
    model.importActionName = e.target.options[e.target.selectedIndex].text;
    model.importActionSelected = true;
    if (model.importAction === "undelete") {
      this.onImportUndelete(model);
    }
    model.didUpdate();
  }
  onImportTypeChange(e) {
    let { model } = this.props;
    model.importType = e.target.value;
    model.refreshColumn();
    model.didUpdate();
  }
  onDataPaste(e) {
    let { model } = this.props;
    let text = e.clipboardData.getData("text/plain");
    model.setData(text);
    model.didUpdate();
  }
  onClipboardPasteClick(e) {
    e.preventDefault();
    navigator.clipboard.readText().then(text => {
      this.onDataPaste({ clipboardData: { getData: () => text } });
    }, () => {
      // Clipboard read failed (permission denied or not supported); nothing to paste.
    });
  }
  onExternalIdChange(e) {
    let { model } = this.props;
    model.externalId = e.target.value;
    model.didUpdate();
  }
  onBatchSizeChange(e) {
    let { model } = this.props;
    model.batchSize = e.target.value;
    model.executeBatch();
    model.didUpdate();
  }
  onCustomHeadersKeyPress(e) {
    if (e.key == "ArrowDown" || e.key == "ArrowUp") {
      let { model } = this.props;
      let { templateValueIndex } = this.state;
      let down = e.key == "ArrowDown" ? true : false;
      down ? templateValueIndex++ : templateValueIndex--;
      if (0 <= templateValueIndex && templateValueIndex < headersTemplates.length) {
        model.customHeaders = headersTemplates[templateValueIndex];
        this.setState({ templateValueIndex });
        model.didUpdate();
      }
    }
  }
  onCustomHeadersChange(e) {
    let { model } = this.props;
    model.customHeaders = e.target.value;
    model.showCustomHeadersError = false;
    model.didUpdate();
  }
  onCustomHeadersBlur() {
    let { model } = this.props;
    model.showCustomHeadersError = true;
    model.didUpdate();
  }
  onBatchConcurrencyChange(e) {
    let { model } = this.props;
    model.batchConcurrency = e.target.value;
    model.executeBatch();
    model.didUpdate();
  }
  onToggleHelpClick(e) {
    e.preventDefault();
    let { model } = this.props;
    model.showHelp = !model.showHelp;
    model.didUpdate(() => {
      this.scrollTable.viewportChange();
    });
  }
  onDoImportClick(e) {
    e.preventDefault();
    let { model } = this.props;
    model.doImport();
    model.didUpdate();
  }
  onToggleProcessingClick(e) {
    e.preventDefault();
    let { model } = this.props;
    model.isProcessingQueue = !model.isProcessingQueue;
    model.executeBatch();
    model.didUpdate();
  }
  onRetryFailedClick(e) {
    e.preventDefault();
    let { model } = this.props;
    model.retryFailed();
    model.didUpdate();
  }
  onCopyAsExcelClick(e) {
    e.preventDefault();
    let { model } = this.props;
    model.copyResult("\t");
  }
  onCopyAsCsvClick(e) {
    e.preventDefault();
    let { model } = this.props;
    let separator = ",";
    if (localStorage.getItem("csvSeparator")) {
      separator = localStorage.getItem("csvSeparator");
    }
    model.copyResult(separator);
  }
  onDownloadAsCsvClick(e) {
    e.preventDefault();
    let { model } = this.props;
    let separator = ",";
    if (localStorage.getItem("csvSeparator")) {
      separator = localStorage.getItem("csvSeparator");
    }
    model.downloadResult(separator);
  }
  onCopyOptionsClick(e) {
    e.preventDefault();
    let { model } = this.props;
    model.copyOptions();
  }
  onSkipAllUnknownFieldsClick(e) {
    e.preventDefault();
    let { model } = this.props;
    model.skipAllUnknownFields();
  }
  onConfirmPopupYesClick(e) {
    e.preventDefault();
    let { model } = this.props;
    model.confirmPopupYes();
    model.didUpdate();
  }
  onConfirmPopupNoClick(e) {
    e.preventDefault();
    let { model } = this.props;
    model.confirmPopupNo();
    model.didUpdate();
  }
  onStartNewImportClick(e) {
    e.preventDefault();
    let { model } = this.props;
    model.resetPreviousImportStatuses();
    model.didUpdate();
  }
  onContinuePreviousImportClick(e) {
    e.preventDefault();
    let { model } = this.props;
    model.continuePreviousImport();
    model.didUpdate();
  }
  onImportUndelete(model) {
    //reinit import table to remove __Status column to be able to undelete rows after deleting it
    if (model.importData.importTable && model.importData.importTable.header.find(c => c.columnValue == "__Status")) {
      //get indexes to remove
      const indices = model.importData.importTable.header.map((element, index) => element.columnValue.startsWith("__") ? index : undefined).filter(index => index !== undefined);
      //remove indexes from header and data
      model.importData.importTable.header = model.importData.importTable.header.filter((element, index) => !indices.includes(index));
      model.importData.importTable.data = model.importData.importTable.data.map(innerArray => innerArray.filter((element, index) => !indices.includes(index)));

      model.importCounts().Queued = model.importData.importTable.data.length;
      model.updateImportTableResult();
    }
  }
  componentDidMount() {
    let { model } = this.props;

    this.onSobjectsListRefreshed = (e) => {
      if (e.detail?.sfHost === model.sfHost) {
        model.sobjectsList = e.detail.sobjectsList;
        model.didUpdate();
      }
    };
    window.addEventListener(Constants.SOBJECTS_LIST_REFRESHED_EVENT, this.onSobjectsListRefreshed);

    addEventListener("resize", () => { this.scrollTable.viewportChange(); });

    this.scrollTable = initScrollTable(this.refs.scroller);
    model.resultTableCallback = this.scrollTable.dataChange;
    model.updateImportTableResult();
  }
  componentWillUnmount() {
    window.removeEventListener(Constants.SOBJECTS_LIST_REFRESHED_EVENT, this.onSobjectsListRefreshed);
  }
  componentDidUpdate() {
    let { model } = this.props;

    // We completely remove the listener when not needed (as opposed to just not setting returnValue in the listener),
    // because having the listener disables BFCache in Firefox (even if the listener does nothing).
    // Chrome does not have a BFCache.
    if (model.isWorking()) {
      if (!this.unloadListener) {
        this.unloadListener = e => {
          // Ask the user for confirmation before leaving
          e.returnValue = "The import will be stopped";
        };
        console.log("added listener");
        addEventListener("beforeunload", this.unloadListener);
      }
    } else if (this.unloadListener) {
      console.log("removed listener");
      removeEventListener("beforeunload", this.unloadListener);
    }
  }
  render() {
    let { model } = this.props;
    let customHeadersError = model.showCustomHeadersError ? model.customHeadersError() : "";

    // Build utility items for PageHeader
    let utilityItems = [
      h("div", {
        key: "help-btn",
        className: "slds-builder-header__utilities-item slds-p-top_x-small slds-p-horizontal_x-small sfir-border-none"
      },
        h("button", {
          className: "slds-button slds-button_icon slds-button_icon-border-filled",
          title: "Data Import Help",
          onClick: this.onToggleHelpClick
        },
          h("svg", { className: "slds-button__icon", "aria-hidden": "true" },
            h("use", { xlinkHref: "symbols.svg#question" })
          )
        )
      )
    ];

    return h("div", {},
      h(PageHeader, {
        pageTitle: "Data Import",
        orgName: model.orgName,
        sfLink: model.sfLink,
        sfHost: model.sfHost,
        spinnerCount: model.spinnerCount,
        ...model.userInfoModel.getProps(),
        utilityItems
      }),
      h("div", { className: "slds-m-top_xx-large sfir-page-container" },
        h("div", { className: "slds-m-around_medium" },
          h("div", { className: "slds-grid slds-gutters" },
            h("div", { className: "slds-col slds-size_1-of-2" },
              h("div", { className: "slds-card" },
                h("div", { className: "slds-card__header" },
                  h("h3", { className: "slds-text-heading_small" }, "Configure Import")
                ),
                h("div", { className: "slds-card__body slds-card__body_inner" },
                  h("fieldset", { className: "slds-form-element slds-form-element_compound slds-p-horizontal_xx-small" },
                    h("div", { className: "slds-form-element__control" },
                      h("div", { className: "slds-form-element__row" },
                        h("div", { className: "slds-size_3-of-6 slds-p-horizontal_x-small" },
                          h("div", { className: "slds-form-element " },
                            h("span", { className: "slds-form-element__label", htmlFor: "form-api-type", title: "With the tooling API you can import more metadata, but you cannot import regular data. With the metadata API you can import custom metadata types." }, "API Type"),
                            h("div", { className: "slds-form-element__control" },
                              h("div", { className: "slds-select_container" },
                                h("select", { className: "slds-select", id: "form-api-type", value: model.apiType, onChange: this.onApiTypeChange, disabled: model.isWorking() },
                                  ...allApis.map((api, index) => h("option", { key: index, value: api.value }, api.label))
                                )
                              )
                            )
                          )
                        ),
                        h("div", { className: "slds-size_3-of-6 slds-p-horizontal_x-small" },
                          h("div", { className: "slds-form-element " },
                            h("span", { className: "slds-form-element__label", htmlFor: "form-import-action" }, "Action"),
                            h("div", { className: "slds-form-element__control" },
                              h("div", { className: "slds-select_container" },
                                h("select", { className: "slds-select", id: "form-import-action", value: model.importAction, onChange: this.onImportActionChange, disabled: model.isWorking() },
                                  ...model.availableActions.map((action, index) => h("option", { key: index, value: action.value }, action.label))
                                )
                              )
                            )
                          )
                        ),
                      ),
                      h("div", { className: "slds-form-element__row" },
                        h("div", { className: "slds-size_2-of-4 slds-p-horizontal_x-small" },
                          h("div", { className: "slds-form-element " },
                            h("span", { className: "slds-form-element__label", htmlFor: "form-search-object" }, "Object"),
                            h("div", { className: "slds-form-element__control" },
                              h("div", { className: "slds-grid slds-grid_align-spread" },
                                h("div", { className: "slds-size_11-of-12 slds-p-right_xx-small" },
                                  h("input", { id: "form-search-object", className: model.importTypeError() ? "slds-input slds-has-error" : "slds-input", type: "search", value: model.importType, onChange: this.onImportTypeChange, disabled: model.isWorking(), list: "sobjectlist" }),
                                  h("div", { id: "error-search-object", className: "slds-form-element__help slds-text-color_error slds-m-left_none", hidden: !model.importTypeError() }, model.importTypeError())
                                ),
                                h("div", { className: "slds-size_1-of-12 slds-text-align_right" },
                                  h("a", { className: "slds-button slds-button_icon slds-button_icon-border-filled", href: model.showDescribeUrl(), target: "_blank", title: "Show field info for the selected object" },
                                    h("svg", { className: "slds-button__icon", "aria-hidden": "true" },
                                      h("use", { xlinkHref: "symbols.svg#search" })
                                    ),
                                  )
                                ),
                              )
                            ),
                          )
                        ),
                        h("div", { className: "slds-size_3-of-6 slds-p-horizontal_x-small", hidden: model.importAction != "upsert" },
                          h("div", { className: "slds-form-element" },
                            h("span", { className: "slds-form-element__label", htmlFor: "form-external-id", title: "Used in upserts to determine if an existing record should be updated or a new record should be created" }, "External ID"),
                            h("div", { className: "slds-form-element__control" },
                              h("input", { id: "form-external-id", className: model.externalIdError() ? "slds-input slds-has-error" : "slds-input", type: "text", value: model.externalId, onChange: this.onExternalIdChange, disabled: model.isWorking(), list: "idlookuplist" }),
                              h("div", { id: "error-external-id", className: "slds-form-element__help slds-text-color_error slds-m-left_none", hidden: !model.externalIdError() }, model.externalIdError())
                            )
                          )
                        ),
                      ),
                      h("div", { className: "slds-form-element__row" },
                        h("div", { className: "slds-size_2-of-4 slds-p-horizontal_x-small" },
                          h("div", { className: "slds-form-element" },
                            h("span", { className: "slds-form-element__label", htmlFor: "form-import-data" }, "Data"),
                            h("div", { className: "slds-form-element__control" },
                              h("div", { className: "sfir-data-paste-wrapper" },
                                h("textarea", { id: "data-paste", "aria-describedby": "error-data-paste", placeholder: "Paste data here", onPaste: this.onDataPaste, className: model.dataError ? "slds-textarea slds-has-error" : "slds-textarea", disabled: model.isWorking(), readOnly: true, rows: 2 }),
                                model.showPasteButton ? h("button", { className: "slds-button slds-button_neutral sfir-data-paste-button", onClick: this.onClipboardPasteClick, title: "Paste clipboard content", disabled: model.isWorking() },
                                  h("svg", { className: "slds-button__icon slds-button__icon_left", "aria-hidden": "true" }, h("use", { xlinkHref: "symbols.svg#paste" })),
                                  h("span", { className: "sfir-paste-button-text" }, "Paste")
                                ) : null
                              ),
                              h("div", { id: "error-data-paste", className: "slds-form-element__help slds-text-color_error slds-m-left_none", hidden: !model.dataError }, model.dataError)
                            )
                          )
                        ),
                        h("div", { className: "slds-size_1-of-4 slds-p-horizontal_x-small" },
                          h("div", { className: "slds-form-element" },
                            h("span", { className: "slds-form-element__label", htmlFor: "form-batch-size" }, "Batch size"),
                            h("div", { className: "slds-form-element__control" },
                              h("input", { id: "form-batch-size", className: model.batchSizeError() ? "slds-input slds-has-error" : "slds-input", type: "number", value: model.batchSize, onChange: this.onBatchSizeChange }),
                              h("div", { id: "error-batch-size", className: "slds-form-element__help slds-text-color_error slds-m-left_none", hidden: !model.batchSizeError() }, model.batchSizeError())
                            )
                          )
                        ),
                        h("div", { className: "slds-size_1-of-4 slds-p-horizontal_x-small" },
                          h("div", { className: "slds-form-element" },
                            h("span", { className: "slds-form-element__label", htmlFor: "form-threads" }, "Threads"),
                            h("div", { className: "slds-form-element__control" },
                              h("input", { id: "form-threads", className: model.batchConcurrencyError() ? "slds-input slds-has-error" : "slds-input", type: "number", value: model.batchConcurrency, onChange: this.onBatchConcurrencyChange }),
                              h("div", { id: "error-threads", className: "slds-form-element__help slds-text-color_error slds-m-left_none", hidden: !model.batchConcurrencyError() }, model.batchConcurrencyError())
                            )
                          )
                        ),
                      ),
                      h("div", { className: "slds-form-element__row" },
                        h("div", { className: "slds-size_6-of-6 slds-p-horizontal_x-small" },
                          h("div", { className: "slds-form-element" },
                            h("span", { className: "slds-form-element__label", htmlFor: "form-custom-headers" }, "Custom Headers"),
                            h("div", { className: "slds-form-element__control" },
                              h("textarea", { id: "form-custom-headers", className: customHeadersError ? "slds-textarea slds-has-error" : "slds-textarea", type: "textarea", rows: 1, placeholder: "Press ↓ for suggestions", value: model.customHeaders, onKeyDown: this.onCustomHeadersKeyPress, onChange: this.onCustomHeadersChange, onBlur: this.onCustomHeadersBlur }),
                              h("div", { id: "error-custom-headers", className: "slds-form-element__help slds-text-color_error slds-m-left_none", hidden: !customHeadersError }, customHeadersError)
                            )
                          )
                        ),
                      )
                    )
                  ),
                  h("datalist", { id: "sobjectlist" }, model.sobjectList().map(data => h("option", { key: data.name, value: data.name }))),
                  h("datalist", { id: "idlookuplist" }, model.idLookupList().map(data => h("option", { key: data, value: data }))),
                  h("datalist", { id: "columnlist" }, model.columnList().map(data => h("option", { key: data, value: data })))
                )),
            ),
            h("div", { className: "slds-col slds-size_1-of-2" },
              h("div", { className: "slds-card" },
                h("div", { className: "slds-card__header" },
                  h("h3", { className: "slds-text-heading_small" }, "Field Mapping")
                ),
                h("div", { className: "slds-card__body slds-card__body_inner", style: { maxHeight: "325px", overflowY: "auto" } },
                  h("div", { className: "slds-p-horizontal_medium" },
                    model.getRequiredMissingFields().map((field, index) => h("div", { key: index, className: "slds-text-color_error" }, `The field mapping has no '${field}' column`)),
                    model.columns().map((column, index) => h(ColumnMapper, { key: index, model, column }))
                  )
                )
              )
            )
          )),
        h("div", { className: "slds-card slds-m-horizontal_medium slds-p-around_small" },
          h("div", { className: "slds-grid slds-grid_align-spread slds-grid_vertical-align-center" },
            h("div", { className: "slds-col" },
              h("button", { onClick: this.onDoImportClick, disabled: model.invalidInput() || model.isWorking() || model.previousImportDetected || model.importCounts().Queued == 0, className: "slds-button slds-button_brand" }, "Run " + model.importActionName),
              h("button", { disabled: !model.isWorking(), onClick: this.onToggleProcessingClick, className: model.isWorking() && !model.isProcessingQueue ? "slds-button slds-button_neutral" : "slds-button slds-button_neutral" }, model.isWorking() && !model.isProcessingQueue ? "Resume Queued" : "Cancel Queued"),
              h("button", { disabled: !model.importCounts().Failed > 0, onClick: this.onRetryFailedClick, className: "slds-button slds-button_neutral" }, "Retry Failed"),
              h("div", { className: "slds-button-group" },
                h("button", { disabled: !model.canCopy(), onClick: this.onCopyAsExcelClick, title: "Copy import result to clipboard for pasting into Excel or similar", className: "slds-button slds-button_neutral slds-m-horizontal_none" }, "Copy (Excel)"),
                h("button", { disabled: !model.canCopy(), onClick: this.onCopyAsCsvClick, title: "Copy import result to clipboard for saving as a CSV file", className: "slds-button slds-button_neutral" }, "Copy (CSV)"),
                h("button", { className: "slds-button slds-button_neutral", disabled: !model.canCopy(), onClick: this.onDownloadAsCsvClick, title: "Download as a CSV file" },
                  h("svg", { className: "slds-button__icon" },
                    h("use", { xlinkHref: "symbols.svg#download" })
                  )
                )
              ),
            ),
            h("div", { className: "slds-col" },
              h("div", { className: "slds-grid slds-grid_align-spread" },
                h(StatusBox, { model, name: "Queued" }),
                h(StatusBox, { model, name: "Processing" }),
                h(StatusBox, { model, name: "Succeeded" }),
                h(StatusBox, { model, name: "Failed" })
              ),
            ),
            h("div", { className: "slds-col slds-text-align_right" },
              h("button", { onClick: this.onCopyOptionsClick, title: "Save these import options by pasting them into Excel in the top left cell, just above the header row", className: "slds-button slds-button_neutral" }, "Copy Options"),
              h("button", { onClick: this.onSkipAllUnknownFieldsClick, disabled: !model.canSkipAllUnknownFields() || model.isWorking() || model.importCounts().Queued == 0, className: "slds-button slds-button_neutral" }, "Skip all unknown fields")
            ),
          ),
          !model.showHelp ? null : h("div", { className: "slds-box slds-theme_info slds-m-top_medium" },
            h("h3", { className: "slds-text-heading_small slds-m-bottom_small" }, "Import Help"),
            h("p", { className: "slds-m-bottom_x-small" }, "Use for quick one-off data imports."),
            h("ul", { className: "slds-list_dotted slds-m-bottom_x-small" },
              h("li", {}, "Enter your CSV or Excel data in the box above.",
                h("ul", { className: "slds-list_dotted" },
                  h("li", {}, "The input must contain a header row with field API names."),
                  h("li", {}, "To use an external ID for a lookup field, the header row should contain the lookup relation name, the target sobject name and the external ID name separated by colons, e.g. \"MyLookupField__r:MyObject__c:MyExternalIdField__c\"."),
                  h("li", {}, "Empty cells insert null values."),
                  h("li", {}, "Number, date, time and checkbox values must conform to the relevant ",
                    h("a", { href: "http://www.w3.org/TR/xmlschema-2/#built-in-primitive-datatypes", target: "_blank" }, "XSD datatypes"), "."),
                  h("li", {}, "Columns starting with an underscore are ignored."),
                  h("li", {}, "If your input includes a \"__Status\" column with completed results (e.g. copied from a previous import), you'll be asked whether to start a new import or continue the previous one."),
                  h("li", {}, "You can supply the other import options by clicking \"Copy options\" and pasting the options into Excel in the top left cell, just above the header row.")
                )
              ),
              h("li", {}, "Select your input format"),
              h("li", {}, "Select an action (insert, update, upsert or delete)"),
              h("li", {}, "Enter the API name of the object to import"),
              h("li", {}, "Press the Run button")
            ),
            h("p", { className: "slds-m-bottom_x-small" }, "Bulk API is not supported. Large data volumes may freeze or crash your browser.")
          )
        ),
        h(
          "div",
          {
            className: "slds-card slds-m-horizontal_medium slds-m-bottom_medium",
            style: {
              flex: "1 1 0",
              minHeight: 0,
              display: "flex",
              flexDirection: "column"
            }
          },
          h(
            "div",
            {
              ref: "scroller",
              style: {
                flex: "1 1 0",
                minHeight: 0,
                maxHeight: "100%",
                overflowY: "auto"
              }
            }
          ),
          model.confirmPopup ? h("div", {},
            h("section",
              {
                role: "dialog",
                tabIndex: -1,
                className: "slds-modal slds-fade-in-open slds-modal_small"
              },
              h("div", { className: "slds-modal__container" },
                h(
                  "button",
                  { className: "slds-button slds-button_icon slds-modal__close", onClick: this.onConfirmPopupNoClick },
                  h(
                    "svg",
                    { className: "slds-button__icon slds-button__icon_large", "aria-hidden": "true" },
                    h("use", { xlinkHref: "symbols.svg#close" })
                  ),
                  h("span", { className: "slds-assistive-text" }, "Cancel and close")
                ),
                h(
                  "div",
                  { className: "slds-modal__content slds-p-around_medium slds-modal__content_headless slds-text-align_center", id: "modal-content-id-1" },
                  h("div", { className: "slds-notify_container slds-is-relative" },
                    h("div", { className: "slds-notify slds-notify_toast slds-theme_warning", role: "status" },
                      h("span", { className: "slds-assistive-text" }, "warning"),
                      h("span", { className: "slds-icon_container slds-icon-utility-warning slds-m-right_small slds-no-flex slds-align-top" },
                        h("svg", { className: "slds-icon slds-icon_small", "aria-hidden": "true" },
                          h("use", { xlinkHref: "/symbols.svg#warning" })
                        )
                      ),
                      h("div", { className: "slds-notify__content slds-text-align_center" },
                        h("h2", { className: "slds-text-heading_small" }, "You are about to modify your data in Salesforce. This action cannot be undone.")
                      )
                    )
                  ),
                  h("br", {}),
                  h("p", { className: "slds-text-heading_medium" }, model.confirmPopup.text),
                ),
                h(
                  "div",
                  { className: "slds-modal__footer" },
                  h(
                    "button",
                    { className: "slds-button slds-button_neutral", "aria-label": "Cancel and close", onClick: this.onConfirmPopupNoClick },
                    "Cancel"
                  ),
                  h(
                    "button",
                    { className: "slds-button slds-button_brand", onClick: this.onConfirmPopupYesClick },
                    model.importActionName
                  )
                )
              ),
            ),
            h("div", { className: "slds-backdrop slds-backdrop_open", role: "presentation" }))
            : null
        ),
        model.previousImportDetected ? h("div", {},
          h("section",
            {
              role: "dialog",
              tabIndex: -1,
              className: "slds-modal slds-fade-in-open slds-modal_small"
            },
            h("div", { className: "slds-modal__container" },
              h(
                "button",
                { className: "slds-button slds-button_icon slds-modal__close", onClick: this.onStartNewImportClick },
                h(
                  "svg",
                  { className: "slds-button__icon slds-button__icon_large", "aria-hidden": "true" },
                  h("use", { xlinkHref: "symbols.svg#close" })
                ),
                h("span", { className: "slds-assistive-text" }, "Cancel and close")
              ),
              h(
                "div",
                { className: "slds-modal__content slds-p-around_medium slds-modal__content_headless slds-text-align_center", id: "modal-content-id-2" },
                h("div", { className: "slds-notify_container slds-is-relative" },
                  h("div", { className: "slds-notify slds-notify_toast slds-theme_info", role: "status" },
                    h("span", { className: "slds-assistive-text" }, "info"),
                    h("span", { className: "slds-icon_container slds-icon-utility-info slds-m-right_small slds-no-flex slds-align-top" },
                      h("svg", { className: "slds-icon slds-icon_small", "aria-hidden": "true" },
                        h("use", { xlinkHref: "/symbols.svg#info" })
                      )
                    ),
                    h("div", { className: "slds-notify__content slds-text-align_center" },
                      h("h2", { className: "slds-text-heading_small" }, "This data contains previous import results.")
                    )
                  )
                ),
                h("br", {}),
                h("p", { className: "slds-text-heading_medium slds-p-horizontal_x-large slds-p-bottom_small", style: { fontSize: "1.15rem" } }, "Some rows already have a \"__Status\" of Succeeded or Failed. Start a new import to make every row eligible again, or continue processing where the previous run left off."),
              ),
              h(
                "div",
                { className: "slds-modal__footer" },
                h(
                  "button",
                  { className: "slds-button slds-button_neutral", "aria-label": "Start New Import", onClick: this.onStartNewImportClick },
                  "Start New Import"
                ),
                h(
                  "button",
                  { className: "slds-button slds-button_brand", onClick: this.onContinuePreviousImportClick },
                  "Continue Previous Import"
                )
              )
            ),
          ),
          h("div", { className: "slds-backdrop slds-backdrop_open", role: "presentation" }))
          : null
      )
    );
  }
}

class ColumnMapper extends React.Component {
  constructor(props) {
    super(props);
    this.onColumnValueChange = this.onColumnValueChange.bind(this);
    this.onColumnSkipClick = this.onColumnSkipClick.bind(this);
  }
  onColumnValueChange(e) {
    let { model, column } = this.props;
    column.columnValue = e.target.value;
    model.didUpdate();
  }
  onColumnSkipClick(e) {
    let { model, column } = this.props;
    e.preventDefault();
    column.columnSkip();
    model.didUpdate();
  }
  render() {
    let { model, column } = this.props;
    let inputClassName = column.columnError() ? "slds-input slds-has-error slds-size_8-of-12" : ((column.isColumnSkipped() && model.greyOutSkippedColumns) ? "slds-input slds-disabled slds-input slds-size_12-of-12" : "slds-input slds-size_12-of-12");
    return h("div", { className: "slds-form-element__row" },
      h("div", { className: "slds-form-element" },
        h("span", { className: "slds-form-element__label", htmlFor: "col-" + column.columnIndex }, column.columnOriginalValue),
        h("div", { className: "slds-form-element__control slds-grid" },
          h("input", { type: "search", list: "columnlist", value: column.columnValue, onChange: this.onColumnValueChange, className: inputClassName, disabled: model.isWorking(), id: "col-" + column.columnIndex }),
          h("div", { className: "slds-size_4-of-12 slds-text-align_right", hidden: !column.columnError() },
            h("span", { className: "slds-text-color_error" }, column.columnError()), " ",
            h("button", { className: "slds-button slds-button_neutral", onClick: this.onColumnSkipClick, hidden: model.isWorking(), title: "Don't import this column" }, "Skip")
          )
        )
      )
    );
  }
}

class StatusBox extends React.Component {
  constructor(props) {
    super(props);
    this.onShowStatusChange = this.onShowStatusChange.bind(this);
  }
  onShowStatusChange(e) {
    let { model, name } = this.props;
    model.showStatus[name] = e.target.checked;
    model.updateImportTableResult();
    model.didUpdate();
  }
  render() {
    let { model, name } = this.props;
    return h("div", { className: "slds-checkbox slds-m-right_x-small" },
      h("input", { id: `status-${name}`, type: "checkbox", checked: model.showStatus[name], onChange: this.onShowStatusChange }),
      h("label", { className: "slds-checkbox__label", htmlFor: `status-${name}` },
        h("span", { className: "slds-checkbox_faux slds-m-right_xx-small" }, ""),
        h("span", { className: model.importCounts()[name] == 0 ? "slds-form-element__label sfir-lightgray-color" : "slds-form-element__label" }, model.importCounts()[name] + " " + name)
      )
    );
  }
}

{
  let args = new URLSearchParams(location.search.slice(1));
  let sfHost = args.get("host");
  initButton(sfHost, true);
  sfConn.getSession(sfHost).then(() => {

    let root = document.getElementById("root");
    let model = new Model(sfHost, args);
    model.reactCallback = cb => {
      ReactDOM.render(h(App, { model }), root, cb);
    };
    ReactDOM.render(h(App, { model }), root);
  });
}

function stringIsEmpty(str) {
  return str == null || str == undefined || str.trim() == "";
}

function convertValueForApi(value) {
  const s = String(value ?? "").trim();
  if (!s) return null;
  if (s.toLowerCase() === "true") return true;
  if (s.toLowerCase() === "false") return false;
  const n = Number(s);
  return !Number.isNaN(n) && String(n) === s ? n : s;
}

function isUnsafeKey(key) {
  return key === "__proto__" || key === "constructor" || key === "prototype";
}

function setNestedValue(obj, path, value) {
  const parts = path.split(".");
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const k = parts[i];
    if (isUnsafeKey(k)) {
      throw new Error(`Invalid field path "${path}"`);
    }
    if (!(cur[k] && typeof cur[k] === "object")) cur[k] = {};
    cur = cur[k];
  }
  const lastKey = parts[parts.length - 1];
  if (isUnsafeKey(lastKey)) {
    throw new Error(`Invalid field path "${path}"`);
  }
  cur[lastKey] = value;
}

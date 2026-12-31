/* global React ReactDOM */
import {sfConn, apiVersion} from "./inspector.js";
import {getLinkTarget, nullToEmptyString, isOptionEnabled, PromptTemplate, Constants, UserInfoModel, createSpinForMethod, createChangeGuard, copyToClipboard, downloadCsvFile, StorageHistory, BulkJobStore, BULK_STATE, isBulkJobTerminal, formatDurationMs} from "./utils.js";
/* global initButton */
import {Enumerable, DescribeInfo, initScrollTable, s} from "./data-load.js";
import {PageHeader} from "./components/PageHeader.js";
import {csvParse} from "./csv-parse.js";
import {QueryToolbar} from "./components/SldsCombobox.js";
import {SaveQueryFlow, ToastController} from "./query-save-flow.js";
import {dropdownEntries, isGraphqlQuery, queryLanguage, renderHighlightedText, renderQueryItem, splitSavedQuery} from "./query-search-utils.js";

// Prism re-tokenizes and rewrites the whole highlight layer on every keystroke. Past this length the
// cost (mostly the innerHTML write/layout, not the tokenizing itself) makes typing feel unresponsive,
// so we fall back to plain (uncolored) text instead of colorizing on every keystroke.
const MAX_HIGHLIGHT_LENGTH = 100000;

// Mutually exclusive query execution modes
const API_MODE = {
  STANDARD: "Standard",
  TOOLING: "Tooling",
  BULK: "Bulk"
};
const apiModeOptions = [
  {value: API_MODE.STANDARD, label: "Standard", title: "Query regular data through the REST API"},
  {value: API_MODE.TOOLING, label: "Tooling API", title: "With the tooling API you can query more metadata, but you cannot query regular data"},
  {value: API_MODE.BULK, label: "Bulk API", title: "Run the query asynchronously and download the result as a CSV file. Best for large result sets"}
];

// Gets API mode for history entries, falling back to useToolingApi for older saves.
function historyApiMode(entry) {
  if (entry && apiModeOptions.some(o => o.value === entry.apiMode)) {
    return entry.apiMode;
  }
  return entry && entry.useToolingApi ? API_MODE.TOOLING : API_MODE.STANDARD;
}

function createQueryHistory(storageKey, max) {
  const isSaved = storageKey === "insextSavedQueryHistory";
  return new StorageHistory(storageKey, max, {
    isValidNewEntry: (e) => typeof e === "object" && e !== null && typeof e.query === "string" && e.query.trim().length > 0,
    matchAdd: (e, ent) => e.query === ent.query && historyApiMode(e) === historyApiMode(ent),
    matchRemove: (e, ent) => e.query === ent.query && historyApiMode(e) === historyApiMode(ent),
    sortComparator: isSaved ? (a, b) => (a.query > b.query ? 1 : b.query > a.query ? -1 : 0) : null,
    addToFront: true
  });
}

class Model {
  static QUERY_TAB_PREFIX = "Query";
  static BULK_POLL_INTERVAL_MS = 10000;
  static BULK_POLL_MAX_FAILURES = 5; // Stop polling after consecutive failures

  constructor({sfHost, args}) {
    this.sfHost = sfHost;
    this.customFaviconColor = localStorage.getItem(this.sfHost + "_customFavicon") || "";
    this.orgName = this.sfHost.split(".")[0]?.toUpperCase() || "";
    this.queryInput = null;
    this.filterColumn = ""; // Default filter column
    this.initialQuery = "";
    this.spinnerCount = 0;

    // Initialize spinFor method early - needed by describeInfo and userInfoModel
    this.spinFor = createSpinForMethod(this);

    this.describeInfo = new DescribeInfo(this.spinFor.bind(this), () => {
      this.queryAutocompleteHandler({newDescribe: true});
      this.didUpdate();
    });
    this.sfLink = "https://" + sfHost;
    this.showHelp = false;
    this.winInnerHeight = 0;
    this.queryAll = false;
    this.queryApiMode = API_MODE.STANDARD;
    this.prefHideRelations = localStorage.getItem("hideObjectNameColumnsDataExport") == "true"; // default to false
    this.prefPreventLineWrap = localStorage.getItem("preventLineWrapDataExport") !== "false"; // default to true (matches v1.27 behavior)
    this.autocompleteResults = {sobjectName: "", title: "\u00A0", results: []};
    this.autocompleteClick = null;
    this.isWorking = false;
    this.isBulkWorking = false; // Separate flag so bulk jobs don't block Standard/Tooling queries in other tabs
    this.bulkJobStore = new BulkJobStore(`${this.sfHost}_bulkExportJob`, {historyMax: this.bulkJobHistoryMax()});
    this.bulkJob = this.bulkJobStore.get();
    this.bulkPollTimer = null;
    this.bulkPollFailures = 0;
    this.bulkPreview = null;
    this.bulkMessage = null;
    this.exportStatus = "Ready";
    this.exportError = null;
    this.exportedData = null;
    this.isQueryPlanShown = false; // Lets the plan table render in Bulk mode, where the results table is otherwise hidden
    let historyNb = localStorage.getItem("numberOfQueriesInHistory");
    this.queryHistory = createQueryHistory("insextQueryHistory", historyNb ? historyNb : 100);
    this.selectedHistoryEntry = null;
    let savedNb = localStorage.getItem("numberOfQueriesSaved");
    this.savedHistory = createQueryHistory("insextSavedQueryHistory", savedNb ? savedNb : 50);
    this.selectedSavedEntry = null;
    // The Options page can clear these lists while this page is open
    this.queryHistory.watchExternalChanges(() => this.didUpdate());
    this.savedHistory.watchExternalChanges(() => this.didUpdate());
    this.toaster = new ToastController(() => this.didUpdate());
    this.showAutocomplete = false;
    this.expandAutocomplete = false;
    this.resultsFilter = "";
    this.displayPerformance = localStorage.getItem("displayQueryPerformance") !== "false"; // default to true
    this.performancePoints = [];
    this.startTime = null;
    this.lastStartTime = null;
    this.totalTime = 0;
    this.autocompleteState = "";
    this.autocompleteProgress = {};
    this.exportProgress = {};
    this.queryName = "";
    this.queryTemplates = localStorage.getItem("queryTemplates") ? this.queryTemplates = localStorage.getItem("queryTemplates").split("//") : [
      "SELECT Id FROM ",
      'FIND {""}\nIN Name Fields\nRETURNING Contact(Name, Phone)',
      "{\n\tuiapi {\n\t\tquery {\n\t\t\tContact {\n\t\t\t\tedges {\n\t\t\t\t\t node {\n\t\t\t\t\t\tId\n\t\t\t\t\t\tName { value }\n\t\t\t\t\t}\n\t\t\t\t}\n\t\t\t}\n\t\t}\n\t}\n}",
      "SELECT Id FROM WHERE",
      "SELECT Id FROM WHERE IN",
      "SELECT Id FROM WHERE LIKE",
      "SELECT Id FROM WHERE ORDER BY"
    ];
    this.separator = getSeparator();
    this.soqlPrompt = "";
    this.enableQueryTypoFix = localStorage.getItem("enableQueryTypoFix") == "true";

    // Initialize user info model - handles all user-related properties
    this.userInfoModel = new UserInfoModel(this.spinFor.bind(this));

    let queryFromUrl = false;
    if (args.has("query")) {
      this.initialQuery = args.get("query");
      this.queryApiMode = apiModeOptions.some(o => o.value === args.get("apiMode"))
        ? args.get("apiMode")
        : args.has("useToolingApi") ? API_MODE.TOOLING : API_MODE.STANDARD;
      queryFromUrl = true;
    } else if (this.queryHistory.list[0]) {
      this.initialQuery = this.queryHistory.list[0].query;
      this.queryApiMode = historyApiMode(this.queryHistory.list[0]);
    } else {
      this.initialQuery = "SELECT Id FROM Account LIMIT 200";
      this.queryApiMode = API_MODE.STANDARD;
    }

    if (args.has("error")) {
      this.exportError = args.get("error") + " " + args.get("error_description");
    }

    this.queryTabs = [];
    this.activeTabIndex = 0;
    this.loadQueryTabs(queryFromUrl);
    this.resumeBulkExport();
  }

  isTooling() {
    return this.queryApiMode === API_MODE.TOOLING;
  }
  isBulk() {
    return this.queryApiMode === API_MODE.BULK;
  }
  // True when the results table has nothing to show (Bulk mode, unless a query plan is displayed)
  isResultTableHidden() {
    return this.isBulk() && !this.isQueryPlanShown;
  }
  isBulkJobRunning() {
    return this.isBulkWorking || (this.bulkJob && !isBulkJobTerminal(this.bulkJob.state));
  }
  // Tooling API has no queryAll equivalent
  supportsQueryAll() {
    return !this.isTooling();
  }
  updatedExportedData() {
    if (this.exportedData) {
      this.exportedData.updateColumnsVisibility();
    }
    this.resultTableCallback(this.exportedData);
  }
  setResultsFilter(value) {
    this.resultsFilter = value;
    if (this.exportedData == null) {
      return;
    }
    // Recalculate visibility
    this.exportedData.updateVisibility();
    this.updatedExportedData();
  }
  setQueryMethod(data, query, vm){
    let method;
    let queryParams = "/?q=" + encodeURIComponent(query);
    const baseParams = {progressHandler: vm.exportProgress};
    let params = baseParams;

    if (data.isTooling){
      method = "tooling/query";
    } else if (this.queryAll){
      method = "queryAll";
    } else if (this.queryInput.value.toLowerCase().startsWith("find")){
      method = "search";
    } else if (isGraphqlQuery(query)){
      method = "graphql";
      queryParams = "";
      // The "{ ... }" shorthand of the query templates gets an operation name, a full "query accounts { ... }" is sent as is
      const operation = query.trimStart().startsWith("{") ? "query objects " + query : query;
      params = {...baseParams, method: "POST", body: {"query": operation}};
    } else {
      method = "query";
    }
    data.endpoint = "/services/data/v" + apiVersion + "/" + method + queryParams;
    data.params = params;
    data.queryMethod = method;
  }
  setQueryApiMode(mode) {
    if (!apiModeOptions.some(o => o.value === mode)) {
      return;
    }
    this.queryApiMode = mode;
    this.isQueryPlanShown = false;
    if (!this.supportsQueryAll()) {
      this.queryAll = false;
      this.updateCurrentTabProperty("queryAll", false);
    }
    this.updateCurrentTabProperty("queryApiMode", mode);
  }
  setQueryName(value) {
    this.queryName = value;
  }
  setQueryInput(queryInput) {
    this.queryInput = queryInput;
    queryInput.value = this.initialQuery;
    this.initialQuery = null;
    this.queryAutocompleteHandler();
  }
  toggleHelp() {
    this.showHelp = !this.showHelp;
  }
  toggleAI() {
    this.showAI = !this.showAI;
  }
  hideAutocomplete() {
    this.showAutocomplete = false;
    this.expandAutocomplete = false;
  }
  toggleExpand() {
    if (!this.showAutocomplete) {
      this.showAutocomplete = true;
      this.expandAutocomplete = true;
      this.queryAutocompleteHandler();
    } else {
      this.expandAutocomplete = !this.expandAutocomplete;
    }
  }
  showDescribeUrl() {
    let args = new URLSearchParams();
    args.set("host", this.sfHost);
    args.set("objectType", this.autocompleteResults.sobjectName);
    if (this.isTooling()) {
      args.set("useToolingApi", "1");
    }
    return "inspect.html?" + args;
  }
  selectHistoryEntry() {
    if (this.selectedHistoryEntry != null) {
      this.queryName = "";
      this.queryInput.value = this.selectedHistoryEntry.query;
      this.setQueryApiMode(historyApiMode(this.selectedHistoryEntry));
      this.hideAutocomplete();
      this.queryAutocompleteHandler();
      this.selectedHistoryEntry = null;
    }
  }
  selectQueryTemplate() {
    this.queryName = "";
    this.queryInput.value = this.selectedQueryTemplate.trimStart();
    this.hideAutocomplete();
    this.queryAutocompleteHandler();
    this.queryInput.focus();
    let indexPos = this.queryInput.value.toLowerCase().indexOf("from ");
    if (indexPos !== -1) {
      this.queryInput.setRangeText("", indexPos + 5, indexPos + 5, "end");
    }
  }
  initPerf() {
    if (!this.displayPerformance) {
      return;
    }
    this.performancePoints = [];
    this.startTime = performance.now();
    this.lastStartTime = this.startTime;
  }
  markPerf() {
    if (!this.displayPerformance) {
      return;
    }
    const now = performance.now();
    const perfPoint = now - this.lastStartTime;
    this.lastStartTime = now;
    this.performancePoints.push(perfPoint);
    this.totalTime = now - this.startTime;
  }
  perfStatus() {
    if (!this.displayPerformance || !this.startTime || this.performancePoints.length === 0) {
      return null;
    }
    const batches = this.performancePoints.length;
    let batchStats = "";
    let batchCount = "";
    if (batches > 1) {
      const avgTime = this.performancePoints.reduce((a, b) => a + b, 0) / batches;
      const maxTime = Math.max(...this.performancePoints);
      const minTime = Math.min(...this.performancePoints);
      const avg = `Avg ${formatDurationMs(avgTime)}`;
      const max = `Max ${formatDurationMs(maxTime)}`;
      const min = `Min ${formatDurationMs(minTime)}`;
      batchStats = `Batch Performance: ${avg}, ${min}, ${max}`;
      batchCount = `${batches} Batches / `;
    }
    return {text: `${batchCount}${formatDurationMs(this.totalTime)}`, batchStats};
  }
  selectSavedEntry() {
    if (this.selectedSavedEntry != null) {
      const {label, query} = splitSavedQuery(this.selectedSavedEntry.query);
      this.queryName = label ?? "";
      this.queryInput.value = query;
      this.setQueryApiMode(historyApiMode(this.selectedSavedEntry));
      this.hideAutocomplete();
      this.queryAutocompleteHandler();
      this.selectedSavedEntry = null;
    }
  }
  addToHistory() {
    if (!this.queryInput?.value.trim()) {
      return false;
    }
    const entry = this.historyEntryFor(this.getQueryToSave());
    if (!this.savedHistory.add(entry)) {
      return false;
    }
    this.queryName = "";
    return true;
  }
  removeFromHistory() {
    this.savedHistory.remove(this.historyEntryFor(this.getQueryToSave()));
  }
  // `useToolingApi` is kept for backwards compatibility with older history entries.
  historyEntryFor(query) {
    return {query, apiMode: this.queryApiMode, useToolingApi: this.isTooling()};
  }
  getQueryToSave() {
    return this.queryName != "" ? this.queryName + ":" + this.queryInput.value.trim() : this.queryInput.value.trim();
  }
  autocompleteReload() {
    this.describeInfo.reloadAll();
  }
  canCopy() {
    return this.exportedData != null && this.exportedData.table.length > 0;
  }
  canDelete() {
    //In order to allow deletion, we should have at least 1 element and the Id field should have been included in the query
    return this.exportedData
          && (this.exportedData.countOfVisibleRecords === null /* no filtering has been done yet*/ || this.exportedData.countOfVisibleRecords > 0)
          && this.exportedData.records.length < 20001 && !this.exportStatus.includes("Exporting") && this.exportedData?.table?.at(0)?.find(header => header.toLowerCase() === "id");
  }
  copyAsExcel() {
    copyToClipboard(this.exportedData.csvSerialize("\t"));
  }
  copyAsCsv() {
    copyToClipboard(this.exportedData.csvSerialize(this.separator));
  }
  copyAsJson() {
    const rt = this.exportedData;
    const records = rt.table.slice(1)
      .filter((_, i) => rt.rowVisibilities[i + 1])
      .map(row => row[0]);
    copyToClipboard(JSON.stringify(records, null, "  "));
  }
  downloadAsCsv(){
    const csvContent = this.exportedData.csvSerialize(this.separator);
    const filename = `${this.exportedData.records[0]?.attributes.type}-${new Date().toLocaleDateString()}.csv`;
    downloadCsvFile(csvContent, filename);
  }
  deleteRecords(e) {
    let data = this.exportedData.csvSerialize(this.separator);
    let encodedData = btoa(data);

    let args = new URLSearchParams();
    args.set("host", this.sfHost);
    args.set("data", encodedData);
    if (this.exportedData && this.exportedData.isTooling) {
      args.set("apitype", "Tooling");
    }

    window.open("data-import.html?" + args, getLinkTarget(e, false));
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
  /**
   * SOQL query autocomplete handling.
   * Put caret at the end of a word or select some text to autocomplete it.
   * Searches for both label and API name.
   * Autocompletes sobject names after the "from" keyword.
   * Autocompletes field names, if the "from" keyword exists followed by a valid object name.
   * Supports relationship fields.
   * Autocompletes field values (picklist values, date constants, boolean values).
   * Autocompletes any textual field value by performing a Salesforce API query when Ctrl+Space is pressed.
   * Inserts all autocomplete field suggestions when Ctrl+Space is pressed.
   * Supports subqueries in where clauses, but not in select clauses.
   */
  queryAutocompleteHandler(e = {}) {
    let vm = this; // eslint-disable-line consistent-this
    let useToolingApi = vm.isTooling();
    let query = vm.queryInput.value;
    let selStart = vm.queryInput.selectionStart;
    let selEnd = vm.queryInput.selectionEnd;
    let ctrlSpace = e.ctrlSpace;

    // Skip the calculation when no change is made. This improves performance and prevents async operations (Ctrl+Space) from being canceled when they should not be.
    let newAutocompleteState = [useToolingApi, query, selStart, selEnd, vm.showAutocomplete].join("$");
    if (newAutocompleteState == vm.autocompleteState && !ctrlSpace && !e.newDescribe) {
      return;
    }
    vm.autocompleteState = newAutocompleteState;

    // Cancel any async operation since its results will no longer be relevant.
    if (vm.autocompleteProgress.abort) {
      vm.autocompleteProgress.abort();
    }

    vm.autocompleteClick = ({value, suffix, link}) => {
      if (link){
        window.open(link, "_blank");
      } else {
        vm.queryInput.focus();
        //handle when selected field is the last one before "FROM" keyword, or if an existing comma is present after selection
        let indexFrom = query.toLowerCase().indexOf("from");
        if (suffix.trim() == "," && (query.substring(selEnd + 1, indexFrom).trim().length == 0 || query.substring(selEnd).trim().startsWith(",") || query.substring(selEnd).trim().toLowerCase().startsWith("from"))) {
          suffix = "";
        }
        vm.queryInput.setRangeText(value + suffix, selStart, selEnd, "end");
        //add query suffix if needed
        if (value.startsWith("FIELDS") && !query.toLowerCase().includes("limit")) {
          vm.queryInput.value += " LIMIT 200";
        }
        // Persist the updated query to the current tab
        vm.updateCurrentTabQuery(vm.queryInput.value);
        vm.queryAutocompleteHandler();
      }
    };

    // Find the token we want to autocomplete. This is the selected text, or the last word before the cursor.
    let searchTerm = selStart != selEnd
      ? query.substring(selStart, selEnd)
      : query.substring(0, selStart).match(/[a-zA-Z0-9_]*$/)[0];
    selStart = selEnd - searchTerm.length;

    function sortRank({value, title}) {
      let i = 0;
      if (value.toLowerCase() == searchTerm.toLowerCase()) {
        return i;
      }
      i++;
      if (title.toLowerCase() == searchTerm.toLowerCase()) {
        return i;
      }
      i++;
      if (value.toLowerCase().startsWith(searchTerm.toLowerCase())) {
        return i;
      }
      i++;
      if (title.toLowerCase().startsWith(searchTerm.toLowerCase())) {
        return i;
      }
      i++;
      if (value.toLowerCase().includes("__" + searchTerm.toLowerCase())) {
        return i;
      }
      i++;
      if (value.toLowerCase().includes("_" + searchTerm.toLowerCase())) {
        return i;
      }
      i++;
      if (title.toLowerCase().includes(" " + searchTerm.toLowerCase())) {
        return i;
      }
      i++;
      return i;
    }
    function resultsSort(a, b) {
      return sortRank(a) - sortRank(b) || a.rank - b.rank || a.value.localeCompare(b.value);
    }

    // If we are just after the "from" keyword, autocomplete the sobject name
    if ((vm.showAutocomplete || !searchTerm) && query.substring(0, selStart).match(/(^|\s)from\s*$/i)) {
      let {globalStatus, globalDescribe} = vm.describeInfo.describeGlobal(useToolingApi);
      if (!globalDescribe) {
        switch (globalStatus) {
          case "loading":
            vm.autocompleteResults = {
              sobjectName: "",
              title: "Loading metadata...",
              results: []
            };
            return;
          case "loadfailed":
            vm.autocompleteResults = {
              sobjectName: "",
              title: "Loading metadata failed.",
              results: [{value: "Retry", title: "Retry"}]
            };
            vm.autocompleteClick = vm.autocompleteReload.bind(vm);
            return;
          default:
            vm.autocompleteResults = {
              sobjectName: "",
              title: "Unexpected error: " + globalStatus,
              results: []
            };
            return;
        }
      }
      vm.autocompleteResults = {
        sobjectName: "",
        title: "Objects suggestions:",
        results: new Enumerable(globalDescribe.sobjects)
          .filter(sobjectDescribe => sobjectDescribe.name.toLowerCase().includes(searchTerm.toLowerCase()) || sobjectDescribe.label.toLowerCase().includes(searchTerm.toLowerCase()))
          .map(sobjectDescribe => ({value: sobjectDescribe.name, title: sobjectDescribe.label, suffix: " ", rank: 1, autocompleteType: "object", dataType: ""}))
          .toArray()
          .sort(resultsSort)
      };
      return;
    }

    let sobjectName, isAfterFrom;
    // Find out what sobject we are querying, by using the word after the "from" keyword.
    // Assuming no subqueries in the select clause, we should find the correct sobjectName. There should be only one "from" keyword, and strings (which may contain the word "from") are only allowed after the real "from" keyword.
    let fromKeywordMatch = /(^|\s)from\s+([a-z0-9_]*)/i.exec(query);
    let findKeywordMatch = /(^|\s)find\s+([a-z0-9_]*)/i.exec(query);
    let graphKeywordMatch = /(^|\s)uiapi\s+([a-z0-9_]*)/i.exec(query);
    if (fromKeywordMatch) {
      sobjectName = fromKeywordMatch[2];
      isAfterFrom = selStart > fromKeywordMatch.index + 1;
    } else {
      // We still want to find the from keyword if the user is typing just before the keyword, and there is no space.
      fromKeywordMatch = /^from\s+([a-z0-9_]*)/i.exec(query.substring(selEnd));
      if (fromKeywordMatch) {
        sobjectName = fromKeywordMatch[1];
        isAfterFrom = false;
      } else {
        let title = findKeywordMatch || graphKeywordMatch ? "" : "\"from\" keyword not found";
        vm.autocompleteResults = {
          sobjectName: "",
          title,
          results: []
        };
        return;
      }
    }
    // If we are in a subquery, try to detect that.
    fromKeywordMatch = /\(\s*select.*\sfrom\s+([a-z0-9_]*)/i.exec(query);
    if (fromKeywordMatch && fromKeywordMatch.index < selStart) {
      let subQuery = query.substring(fromKeywordMatch.index, selStart);
      // Try to detect if the subquery ends before the selection
      if (subQuery.split(")").length < subQuery.split("(").length) {
        sobjectName = fromKeywordMatch[1];
        isAfterFrom = selStart > fromKeywordMatch.index + fromKeywordMatch[0].length;
      }
    }
    vm.updateCurrentTabName(sobjectName);
    let {sobjectStatus, sobjectDescribe} = vm.describeInfo.describeSobject(useToolingApi, sobjectName);
    if (!sobjectDescribe) {
      switch (sobjectStatus) {
        case "loading":
          vm.autocompleteResults = {
            sobjectName,
            title: "Loading " + sobjectName + " metadata...",
            results: []
          };
          return;
        case "loadfailed":
          vm.autocompleteResults = {
            sobjectName,
            title: "Loading " + sobjectName + " metadata failed.",
            results: [{value: "Retry", title: "Retry"}]
          };
          vm.autocompleteClick = vm.autocompleteReload.bind(vm);
          return;
        case "notfound":
          vm.autocompleteResults = {
            sobjectName,
            title: "Unknown object: " + sobjectName,
            results: []
          };
          return;
        default:
          vm.autocompleteResults = {
            sobjectName,
            title: "Unexpected error for object: " + sobjectName + ": " + sobjectStatus,
            results: []
          };
          return;
      }
    }

    /*
     * The context of a field is used to support queries on relationship fields.
     *
     * For example: If the cursor is at the end of the query "select Id from Contact where Account.Owner.Usern"
     * then the the searchTerm we want to autocomplete is "Usern", the contextPath is "Account.Owner." and the sobjectName is "Contact"
     *
     * When autocompleting field values in the query "select Id from Contact where Account.Type = 'Cus"
     * then the searchTerm we want to autocomplete is "Cus", the fieldName is "Type", the contextPath is "Account." and the sobjectName is "Contact"
     */

    let contextEnd = selStart;

    // If we are on the right hand side of a comparison operator, autocomplete field values
    let isFieldValue = query.substring(0, selStart).match(/\s*[<>=!]+\s*('?[^'\s]*)$/);

    // In clause on picklist field
    let isInWithValues = query.substring(0, selStart).match(/\s*in\s*\(\s*(?:(?:'[^']*'\s*,\s*)+|')('?[^'\s]*)$/i);
    let inValuesUtilized = "";
    if (isInWithValues){
      if (isInWithValues[0] && isInWithValues[0].match(/\s*in\s*\(\s*(?:')$/i)){ // extra single quote
        selStart -= 1;
        isInWithValues[0] = isInWithValues[0].substring(0, isInWithValues[0].length - 1);
      }
      isFieldValue = isInWithValues;
      inValuesUtilized = isInWithValues[0].toLowerCase();
    }

    let fieldName = null;
    if (isFieldValue) {
      let fieldEnd = selStart - isFieldValue[0].length;
      fieldName = query.substring(0, fieldEnd).match(/[a-zA-Z0-9_]*$/)[0];
      contextEnd = fieldEnd - fieldName.length;
      selStart -= isFieldValue[1].length;
    }

    /*
    contextSobjectDescribes is a set of describe results for the relevant context sobjects.
    Example: "select Subject, Who.Name from Task"
    The context sobjects for "Subject" is {"Task"}.
    The context sobjects for "Who" is {"Task"}.
    The context sobjects for "Name" is {"Contact", "Lead"}.
    */
    let contextSobjectDescribes = new Enumerable([sobjectDescribe]);
    let contextPath = query.substring(0, contextEnd).match(/[a-zA-Z0-9_.]*$/)[0];
    let sobjectStatuses = new Map(); // Keys are error statuses, values are an object name with that status. Only one object name in the value, since we only show one error message.
    if (contextPath) {
      let contextFields = contextPath.split(".");
      contextFields.pop(); // always empty
      for (let referenceFieldName of contextFields) {
        let newContextSobjectDescribes = new Set();
        for (let referencedSobjectName of contextSobjectDescribes
          .flatMap(contextSobjectDescribe => contextSobjectDescribe.fields)
          .filter(field => field.relationshipName && field.relationshipName.toLowerCase() == referenceFieldName.toLowerCase())
          .flatMap(field => field.referenceTo)
        ) {
          let {sobjectStatus, sobjectDescribe} = vm.describeInfo.describeSobject(useToolingApi, referencedSobjectName);
          if (sobjectDescribe) {
            newContextSobjectDescribes.add(sobjectDescribe);
          } else {
            sobjectStatuses.set(sobjectStatus, referencedSobjectName);
          }
        }
        contextSobjectDescribes = new Enumerable(newContextSobjectDescribes);
      }
    }

    if (!contextSobjectDescribes.some()) {
      if (sobjectStatuses.has("loading")) {
        vm.autocompleteResults = {
          sobjectName,
          title: "Loading " + sobjectStatuses.get("loading") + " metadata...",
          results: []
        };
        return;
      }
      if (sobjectStatuses.has("loadfailed")) {
        vm.autocompleteResults = {
          sobjectName,
          title: "Loading " + sobjectStatuses.get("loadfailed") + " metadata failed.",
          results: [{value: "Retry", title: "Retry"}]
        };
        vm.autocompleteClick = vm.autocompleteReload.bind(vm);
        return;
      }
      if (sobjectStatuses.has("notfound")) {
        vm.autocompleteResults = {
          sobjectName,
          title: "Unknown object: " + sobjectStatuses.get("notfound"),
          results: []
        };
        return;
      }
      if (sobjectStatuses.size > 0) {
        vm.autocompleteResults = {
          sobjectName,
          title: "Unexpected error: " + sobjectStatus,
          results: []
        };
        return;
      }
      vm.autocompleteResults = {
        sobjectName,
        title: "Unknown field: " + sobjectName + "." + contextPath,
        results: []
      };
      return;
    }

    if (isFieldValue) {
      // Autocomplete field values
      let contextValueFields = contextSobjectDescribes
        .flatMap(sobjectDescribe => sobjectDescribe.fields
          .filter(field => field.name.toLowerCase() == fieldName.toLowerCase())
          .map(field => ({sobjectDescribe, field}))
        )
        .toArray();
      if (contextValueFields.length == 0) {
        vm.autocompleteResults = {
          sobjectName,
          title: "Unknown field: " + sobjectDescribe.name + "." + contextPath + fieldName,
          results: []
        };
        return;
      }
      let fieldNames = contextValueFields.map(contextValueField => contextValueField.sobjectDescribe.name + "." + contextValueField.field.name).join(", ");
      if (ctrlSpace) {
        // Since this performs a Salesforce API call, we ask the user to opt in by pressing Ctrl+Space
        if (contextValueFields.length > 1) {
          vm.autocompleteResults = {
            sobjectName,
            title: "Multiple possible fields: " + fieldNames,
            results: []
          };
          return;
        }
        let contextValueField = contextValueFields[0];
        let queryMethod = useToolingApi ? "tooling/query" : vm.queryAll ? "queryAll" : "query";
        let whereClause = contextValueField.field.name + " like '%" + searchTerm.replace(/([\\'])/g, "\\$1") + "%'";
        if (contextValueField.sobjectDescribe.name.toLowerCase() === "recordtype"){
          let sobject = contextPath.split(".")[0];
          sobject = sobject.toLowerCase() === "recordtype" ? vm.autocompleteResults.sobjectName : sobject;
          whereClause += vm.autocompleteResults.sobjectName ? " AND SobjectType = '" + sobject + "'" : "";
        }
        let acQuery = "SELECT " + contextValueField.field.name + " FROM " + contextValueField.sobjectDescribe.name + " WHERE " + whereClause + " GROUP BY " + contextValueField.field.name + " LIMIT 100";

        vm.spinFor(sfConn.rest("/services/data/v" + apiVersion + "/" + queryMethod + "/?q=" + encodeURIComponent(acQuery), {progressHandler: vm.autocompleteProgress})
          .catch(err => {
            if (err.name != "AbortError") {
              vm.autocompleteResults = {
                sobjectName,
                title: "Error: " + err.message,
                results: []
              };
            }
            return null;
          })
          .then(data => {
            vm.autocompleteProgress = {};
            if (!data) {
              return;
            }
            vm.autocompleteResults = {
              sobjectName,
              title: fieldNames + " values suggestions:",
              results: new Enumerable(data.records)
                .map(record => record[contextValueField.field.name])
                .filter(value => value)
                .map(value => ({value: "'" + value + "'", title: value, suffix: " ", rank: 1, autocompleteType: "fieldValue"}))
                .toArray()
                .sort(resultsSort)
            };
          }));
        vm.autocompleteResults = {
          sobjectName,
          title: "Loading " + fieldNames + " values...",
          results: []
        };
        return;
      }
      let ar = new Enumerable(contextValueFields).flatMap(function* ({field}) {
        yield* field.picklistValues.filter(
          pickVal => !inValuesUtilized.includes(pickVal.value.toLowerCase())
        ).map(
          pickVal => ({value: "'" + pickVal.value + "'", title: pickVal.label, suffix: " ", rank: 1, autocompleteType: "picklistValue", dataType: ""})
        );
        if (field.type == "boolean") {
          yield {value: "true", title: "true", suffix: " ", rank: 1};
          yield {value: "false", title: "false", suffix: " ", rank: 1};
        }
        if (field.type == "date" || field.type == "datetime") {
          let pad = (n, d) => ("000" + n).slice(-d);
          let d = new Date();
          if (field.type == "date") {
            yield {value: pad(d.getFullYear(), 4) + "-" + pad(d.getMonth() + 1, 2) + "-" + pad(d.getDate(), 2), title: "Today", suffix: " ", rank: 1};
          }
          if (field.type == "datetime") {
            yield {
              value: pad(d.getFullYear(), 4) + "-" + pad(d.getMonth() + 1, 2) + "-" + pad(d.getDate(), 2) + "T"
                + pad(d.getHours(), 2) + ":" + pad(d.getMinutes(), 2) + ":" + pad(d.getSeconds(), 2) + "." + pad(d.getMilliseconds(), 3)
                + (d.getTimezoneOffset() <= 0 ? "+" : "-") + pad(Math.floor(Math.abs(d.getTimezoneOffset()) / 60), 2)
                + ":" + pad(Math.abs(d.getTimezoneOffset()) % 60, 2),
              title: "Now",
              suffix: " ",
              rank: 1
            };
          }
          // from https://developer.salesforce.com/docs/atlas.en-us.soql_sosl.meta/soql_sosl/sforce_api_calls_soql_select_dateformats.htm Winter 24
          yield {value: "YESTERDAY", title: "Starts 12:00:00 the day before and continues for 24 hours.", suffix: " ", rank: 1, autocompleteType: "variable", dataType: ""};
          yield {value: "TODAY", title: "Starts 12:00:00 of the current day and continues for 24 hours.", suffix: " ", rank: 1, autocompleteType: "variable", dataType: ""};
          yield {value: "TOMORROW", title: "Starts 12:00:00 after the current day and continues for 24 hours.", suffix: " ", rank: 1, autocompleteType: "variable", dataType: ""};
          yield {value: "LAST_WEEK", title: "Starts 12:00:00 on the first day of the week before the most recent first day of the week and continues for seven full days. First day of the week is determined by your locale.", suffix: " ", rank: 1, autocompleteType: "variable", dataType: ""};
          yield {value: "THIS_WEEK", title: "Starts 12:00:00 on the most recent first day of the week before the current day and continues for seven full days. First day of the week is determined by your locale.", suffix: " ", rank: 1, autocompleteType: "variable", dataType: ""};
          yield {value: "NEXT_WEEK", title: "Starts 12:00:00 on the most recent first day of the week after the current day and continues for seven full days. First day of the week is determined by your locale.", suffix: " ", rank: 1, autocompleteType: "variable", dataType: ""};
          yield {value: "LAST_MONTH", title: "Starts 12:00:00 on the first day of the month before the current day and continues for all the days of that month.", suffix: " ", rank: 1, autocompleteType: "variable", dataType: ""};
          yield {value: "THIS_MONTH", title: "Starts 12:00:00 on the first day of the month that the current day is in and continues for all the days of that month.", suffix: " ", rank: 1, autocompleteType: "variable", dataType: ""};
          yield {value: "NEXT_MONTH", title: "Starts 12:00:00 on the first day of the month after the month that the current day is in and continues for all the days of that month.", suffix: " ", rank: 1, autocompleteType: "variable", dataType: ""};
          yield {value: "LAST_90_DAYS", title: "Starts 12:00:00 of the current day and continues for the last 90 days.", suffix: " ", rank: 1, autocompleteType: "variable", dataType: ""};
          yield {value: "NEXT_90_DAYS", title: "Starts 12:00:00 of the current day and continues for the next 90 days.", suffix: " ", rank: 1, autocompleteType: "variable", dataType: ""};
          yield {value: "LAST_N_DAYS:n", title: "For the number n provided, starts 12:00:00 of the current day and continues for the last n days.", suffix: " ", rank: 1, autocompleteType: "variable", dataType: ""};
          yield {value: "NEXT_N_DAYS:n", title: "For the number n provided, starts 12:00:00 of the current day and continues for the next n days.", suffix: " ", rank: 1, autocompleteType: "variable", dataType: ""};
          yield {value: "NEXT_N_WEEKS:n", title: "For the number n provided, starts 12:00:00 of the first day of the next week and continues for the next n weeks.", suffix: " ", rank: 1, autocompleteType: "variable", dataType: ""};
          yield {value: "N_DAYS_AGO:n", title: "Starts at 12:00:00 AM on the day n days before the current day and continues for 24 hours. (The range doesn't include today.)", suffix: " ", rank: 1, autocompleteType: "variable", dataType: ""};
          yield {value: "LAST_N_WEEKS:n", title: "For the number n provided, starts 12:00:00 of the last day of the previous week and continues for the last n weeks.", suffix: " ", rank: 1, autocompleteType: "variable", dataType: ""};
          yield {value: "N_WEEKS_AGO:n", title: "Starts at 12:00:00 AM on the first day of the month that started n months before the start of the current month and continues for all the days of that month.", suffix: " ", rank: 1, autocompleteType: "variable", dataType: ""};
          yield {value: "NEXT_N_MONTHS:n", title: "For the number n provided, starts 12:00:00 of the first day of the next month and continues for the next n months.", suffix: " ", rank: 1, autocompleteType: "variable", dataType: ""};
          yield {value: "LAST_N_MONTHS:n", title: "For the number n provided, starts 12:00:00 of the last day of the previous month and continues for the last n months.", suffix: " ", rank: 1, autocompleteType: "variable", dataType: ""};
          yield {value: "N_MONTHS_AGO:n", title: "For the number n provided, starts 12:00:00 of the last day of the previous month and continues for the last n months.", suffix: " ", rank: 1, autocompleteType: "variable", dataType: ""};
          yield {value: "THIS_QUARTER", title: "Starts 12:00:00 of the current quarter and continues to the end of the current quarter.", suffix: " ", rank: 1, autocompleteType: "variable", dataType: ""};
          yield {value: "LAST_QUARTER", title: "Starts 12:00:00 of the previous quarter and continues to the end of that quarter.", suffix: " ", rank: 1, autocompleteType: "variable", dataType: ""};
          yield {value: "NEXT_QUARTER", title: "Starts 12:00:00 of the next quarter and continues to the end of that quarter.", suffix: " ", rank: 1, autocompleteType: "variable", dataType: ""};
          yield {value: "NEXT_N_QUARTERS:n", title: "Starts 12:00:00 of the next quarter and continues to the end of the nth quarter.", suffix: " ", rank: 1, autocompleteType: "variable", dataType: ""};
          yield {value: "LAST_N_QUARTERS:n", title: "Starts 12:00:00 of the previous quarter and continues to the end of the previous nth quarter.", suffix: " ", rank: 1, autocompleteType: "variable", dataType: ""};
          yield {value: "N_QUARTERS_AGO:n", title: "Starts at 12:00:00 AM on the first day of the calendar quarter n quarters before the current calendar quarter and continues to the end of that quarter.", suffix: " ", rank: 1, autocompleteType: "variable", dataType: ""};
          yield {value: "THIS_YEAR", title: "Starts 12:00:00 on January 1 of the current year and continues through the end of December 31 of the current year.", suffix: " ", rank: 1, autocompleteType: "variable", dataType: ""};
          yield {value: "LAST_YEAR", title: "Starts 12:00:00 on January 1 of the previous year and continues through the end of December 31 of that year.", suffix: " ", rank: 1, autocompleteType: "variable", dataType: ""};
          yield {value: "NEXT_YEAR", title: "Starts 12:00:00 on January 1 of the following year and continues through the end of December 31 of that year.", suffix: " ", rank: 1, autocompleteType: "variable", dataType: ""};
          yield {value: "NEXT_N_YEARS:n", title: "Starts 12:00:00 on January 1 of the following year and continues through the end of December 31 of the nth year.", suffix: " ", rank: 1, autocompleteType: "variable", dataType: ""};
          yield {value: "LAST_N_YEARS:n", title: "Starts 12:00:00 on January 1 of the previous year and continues through the end of December 31 of the previous nth year.", suffix: " ", rank: 1, autocompleteType: "variable", dataType: ""};
          yield {value: "N_YEARS_AGO:n", title: "Starts at 12:00:00 AM on January 1 of the calendar year n years before the current calendar year and continues through the end of December 31 of that year.", suffix: " ", rank: 1, autocompleteType: "variable", dataType: ""};
          yield {value: "THIS_FISCAL_QUARTER", title: "Starts 12:00:00 on the first day of the current fiscal quarter and continues through the end of the last day of the fiscal quarter. The fiscal year is defined in the company profile under Setup at Company Profile | Fiscal Year.", suffix: " ", rank: 1, autocompleteType: "variable", dataType: ""};
          yield {value: "LAST_FISCAL_QUARTER", title: "Starts 12:00:00 on the first day of the last fiscal quarter and continues through the end of the last day of that fiscal quarter. The fiscal year is defined in the company profile under Setup at Company Profile | Fiscal Year.", suffix: " ", rank: 1, autocompleteType: "variable", dataType: ""};
          yield {value: "NEXT_FISCAL_QUARTER", title: "Starts 12:00:00 on the first day of the next fiscal quarter and continues through the end of the last day of that fiscal quarter. The fiscal year is defined in the company profile under Setup at Company Profile | Fiscal Year.", suffix: " ", rank: 1, autocompleteType: "variable", dataType: ""};
          yield {value: "NEXT_N_FISCAL_QUARTERS:n", title: "Starts 12:00:00 on the first day of the next fiscal quarter and continues through the end of the last day of the nth fiscal quarter. The fiscal year is defined in the company profile under Setup atCompany Profile | Fiscal Year.", suffix: " ", rank: 1, autocompleteType: "variable", dataType: ""};
          yield {value: "LAST_N_FISCAL_QUARTERS:n", title: "Starts 12:00:00 on the first day of the last fiscal quarter and continues through the end of the last day of the previous nth fiscal quarter. The fiscal year is defined in the company profile under Setup at Company Profile | Fiscal Year.", suffix: " ", rank: 1, autocompleteType: "variable", dataType: ""};
          yield {value: "N_FISCAL_QUARTERS_AGO:n", title: "Starts at 12:00:00 AM on the first day of the fiscal quarter n fiscal quarters before the current fiscal quarter and continues through the end of the last day of that fiscal quarter.", suffix: " ", rank: 1, autocompleteType: "variable", dataType: ""};
          yield {value: "THIS_FISCAL_YEAR", title: "Starts 12:00:00 on the first day of the current fiscal year and continues through the end of the last day of the fiscal year. The fiscal year is defined in the company profile under Setup at Company Profile | Fiscal Year.", suffix: " ", rank: 1, autocompleteType: "variable", dataType: ""};
          yield {value: "LAST_FISCAL_YEAR", title: "Starts 12:00:00 on the first day of the last fiscal year and continues through the end of the last day of that fiscal year. The fiscal year is defined in the company profile under Setup at Company Profile | Fiscal Year.", suffix: " ", rank: 1, autocompleteType: "variable", dataType: ""};
          yield {value: "NEXT_FISCAL_YEAR", title: "Starts 12:00:00 on the first day of the next fiscal year and continues through the end of the last day of that fiscal year. The fiscal year is defined in the company profile under Setup at Company Profile | Fiscal Year.", suffix: " ", rank: 1, autocompleteType: "variable", dataType: ""};
          yield {value: "NEXT_N_FISCAL_YEARS:n", title: "Starts 12:00:00 on the first day of the next fiscal year and continues through the end of the last day of the nth fiscal year. The fiscal year is defined in the company profile under Setup at Company Profile | Fiscal Year.", suffix: " ", rank: 1, autocompleteType: "variable", dataType: ""};
          yield {value: "LAST_N_FISCAL_YEARS:n", title: "Starts 12:00:00 on the first day of the last fiscal year and continues through the end of the last day of the previous nth fiscal year. The fiscal year is defined in the company profile under Setup at Company Profile | Fiscal Year.", suffix: " ", rank: 1, autocompleteType: "variable", dataType: ""};
          yield {value: "N_FISCAL_YEARS_AGO:n", title: "Starts at 12:00:00 AM on the first day of the fiscal year n fiscal years ago and continues through the end of the last day of that fiscal year.", suffix: " ", rank: 1, autocompleteType: "variable", dataType: ""};
        }
        if (field.nillable) {
          yield {value: "null", title: "null", suffix: " ", rank: 1, autocompleteType: "null", dataType: ""};
        }
      })
        .filter(res => res.value.toLowerCase().includes(searchTerm.toLowerCase()) || res.title.toLowerCase().includes(searchTerm.toLowerCase()))
        .toArray()
        .sort(resultsSort);
      vm.autocompleteResults = {
        sobjectName,
        title: fieldNames + (ar.length == 0 ? " values (Press Ctrl+Space to load suggestions):" : " values:"),
        results: ar
      };
      return;
    } else {
      // Autocomplete field names and functions
      if (ctrlSpace) {
        let includeFormula = localStorage.getItem("includeFormulaFieldsFromExportAutocomplete") !== "false";
        let ar = contextSobjectDescribes
          .flatMap(sobjectDescribe => sobjectDescribe.fields)
          .filter(field => (field.name.toLowerCase().includes(searchTerm.toLowerCase()) || field.label.toLowerCase().includes(searchTerm.toLowerCase())) && (includeFormula || !field.calculated))
          .map(field => contextPath + field.name)
          .toArray();
        if (ar.length > 0) {
          vm.queryInput.focus();
          vm.queryInput.setRangeText(ar.join(", ") + (isAfterFrom ? " " : ""), selStart - contextPath.length, selEnd, "end");
          vm.updateCurrentTabQuery(vm.queryInput.value);
        }
        vm.queryAutocompleteHandler();
        return;
      }
      vm.autocompleteResults = {
        sobjectName,
        title: contextSobjectDescribes.map(sobjectDescribe => sobjectDescribe.name).toArray().join(", ") + " fields suggestions:",
        results: contextSobjectDescribes
          .flatMap(sobjectDescribe => sobjectDescribe.fields)
          .filter(field => field.name.toLowerCase().includes(searchTerm.toLowerCase()) || field.label.toLowerCase().includes(searchTerm.toLowerCase()))
          .flatMap(function* (field) {
            yield {value: field.name, title: field.label, suffix: isAfterFrom ? " " : ", ", rank: 1, autocompleteType: "fieldName", dataType: field.type};
            if (field.relationshipName) {
              yield {value: field.relationshipName + ".", title: field.label, suffix: "", rank: 1, autocompleteType: "relationshipName", dataType: ""};
            }
          })
          .concat(
            new Enumerable(["FIELDS(ALL)", "FIELDS(STANDARD)", "FIELDS(CUSTOM)", "AVG", "COUNT", "COUNT_DISTINCT", "MIN", "MAX", "SUM", "CALENDAR_MONTH", "CALENDAR_QUARTER", "CALENDAR_YEAR", "DAY_IN_MONTH", "DAY_IN_WEEK", "DAY_IN_YEAR", "DAY_ONLY", "FISCAL_MONTH", "FISCAL_QUARTER", "FISCAL_YEAR", "HOUR_IN_DAY", "WEEK_IN_MONTH", "WEEK_IN_YEAR", "toLabel", "convertTimezone", "convertCurrency", "FORMAT", "GROUPING"])
              .filter(fn => fn.toLowerCase().startsWith(searchTerm.toLowerCase()))
              .map(fn => {
                if (fn.includes(")")) { //Exception to easily support functions with hardcoded parameter options
                  return {value: fn, title: fn, suffix: "", rank: 2, autocompleteType: "variable", dataType: ""};
                } else {
                  return {value: fn, title: fn + "()", suffix: "(", rank: 2, autocompleteType: "variable", dataType: ""};
                }
              })
          )
          .toArray()
          .sort(resultsSort)
      };
      return;
    }
  }
  removeTypo(query) {
    // Remove double commas
    query = query.replace(/,\s*,/g, ",");
    // Remove comma before FROM
    query = query.replace(/,\s+FROM\s+/gi, " FROM ");
    // Remove trailing comma before FROM
    query = query.replace(/,\s*FROM\s+/gi, " FROM ");
    // Remove multiple spaces
    query = query.replace(/\s+/g, " ");

    return query.trim();
  }
  doExport() {
    if (this.isBulk()) {
      this.doBulkExport();
      return;
    }
    if (this.isWorking) {
      return; // Prevent duplicate standard export calls while one is running
    }
    let vm = this; // eslint-disable-line consistent-this
    vm.hideAutocomplete();
    let exportedData = new RecordTable(vm);
    exportedData.isTooling = vm.isTooling();
    exportedData.describeInfo = vm.describeInfo;
    exportedData.sfHost = vm.sfHost;
    vm.initPerf();
    let query = vm.enableQueryTypoFix ? vm.removeTypo(vm.queryInput.value) : vm.queryInput.value;
    vm.queryInput.value = query; // Update the input value with the cleaned query

    function batchHandler(batch) {
      return batch.catch(err => {
        if (err.name == "AbortError") {
          return {records: [], done: true, totalSize: -1, aborted: true};
        }
        throw err;
      }).then(data => {
        let fieldsResponses = {query: "records", queryAll: "records", "tooling/query": "records", search: "searchRecords", graphql: "data"};
        let isSoql = fieldsResponses[exportedData.queryMethod] === "records";
        if (exportedData.queryMethod === "graphql"){
          exportedData.sobject = Object.keys(data.data.uiapi.query)[0];
          let dataGraph = data.data.uiapi.query[exportedData.sobject].edges.map(record => {
            const firstProperty = Object.keys(record.node)[0];

            const transformed = {};
            if (firstProperty) {
              for (const key in record.node) {
                if (Object.prototype.hasOwnProperty.call(record.node, key)) {
                  transformed[key] = (typeof record.node[key] === "object" && "value" in record.node[key]) ? record.node[key].value : record.node[key];
                  transformed.attributes = {type: exportedData.sobject};
                }
              }
            }
            return transformed;
          });
          exportedData.addToTable(dataGraph);
        } else {
          exportedData.addToTable(data[fieldsResponses[exportedData.queryMethod]]);
        }

        let recs = exportedData.records.length;
        let total = exportedData.totalSize;
        if (data.totalSize != -1) {
          exportedData.totalSize = isSoql ? data.totalSize : recs;
          total = exportedData.totalSize;
        }
        if (!data.done && isSoql) {
          let pr = batchHandler(sfConn.rest(data.nextRecordsUrl, {progressHandler: vm.exportProgress}));
          vm.isWorking = true;
          vm.exportStatus = `Exporting... Completed ${recs} of ${total} record${s(total)}.`;
          vm.exportError = null;
          vm.exportedData = exportedData;
          vm.markPerf();
          vm.updatedExportedData();
          vm.didUpdate();
          return pr;
        }
        // Only completed exports are kept in the history, not failed or aborted ones.
        if (!data.aborted) {
          vm.queryHistory.add(vm.historyEntryFor(query));
        }
        if (recs == 0) {
          vm.isWorking = false;
          vm.exportStatus = "No data exported." + (total > 0 ? ` ${total} record${s(total)}.` : "");
          vm.exportError = null;
          vm.exportedData = exportedData;
          vm.markPerf();
          vm.updatedExportedData();
          return null;
        } else {
          vm.updateCurrentTabName(exportedData.records[0].attributes.type);
        }
        vm.isWorking = false;
        vm.exportStatus = `Exported ${recs}${recs !== total ? (" of " + total) : ""} record${s(recs)}`;
        vm.exportError = null;
        vm.exportedData = exportedData;
        vm.markPerf();
        vm.updatedExportedData();
        // Store the results in the current tab
        if (vm.queryTabs[vm.activeTabIndex]) {
          vm.queryTabs[vm.activeTabIndex].results = exportedData;
          vm.saveQueryTabs();
        }
        return null;
      }, err => {
        if (err.name != "SalesforceRestError") {
          throw err; // not a SalesforceRestError
        }
        let recs = exportedData.records.length;
        let total = exportedData.totalSize;
        if (total != -1) {
          // We already got some data. Show it, and indicate that not all data was exported
          vm.isWorking = false;
          vm.exportStatus = `Exported ${recs} of ${total} record${s(total)}. Stopped by error.`;
          vm.exportError = null;
          vm.exportedData = exportedData;
          vm.updatedExportedData();
          vm.markPerf();
          return null;
        }
        vm.isWorking = false;
        vm.exportStatus = "Error";
        vm.exportError = err.message;
        vm.exportedData = null;
        vm.updatedExportedData();
        return null;
      });
    }
    this.setQueryMethod(exportedData, query, vm);
    vm.spinFor(batchHandler(sfConn.rest(exportedData.endpoint, exportedData.params))
      .catch(error => {
        console.error(error);
        vm.isWorking = false;
        vm.exportStatus = "Error";
        vm.exportError = "UNEXPECTED EXCEPTION:" + error;
        vm.exportedData = null;
        vm.markPerf();
        vm.updatedExportedData();
      }));
    vm.setResultsFilter("");
    vm.isWorking = true;
    vm.exportStatus = "Exporting...";
    vm.exportError = null;
    vm.exportedData = exportedData;
    vm.updatedExportedData();
  }
  async generateSoql() {
    this.isWorking = true;
    let promptTemplateName = localStorage.getItem(this.sfHost + "_exportAgentForcePrompt");
    const promptTemplate = new PromptTemplate(promptTemplateName ? promptTemplateName : Constants.PromptTemplateSOQL);

    this.spinFor(
      promptTemplate.generate({
        Description: this.soqlPrompt.value
      }).then(result => {
        if (result.result){
          // Extract SOQL from the result
          const soqlMatch = result.result.match(/<soql>(.*?)<\/soql>/);
          const extractedSoql = soqlMatch ? soqlMatch[1] : result.result;
          this.updateCurrentTabQuery(extractedSoql);
          this.queryAutocompleteHandler();
          if (this.queryInput) {
            this.queryInput.value = extractedSoql;
          }
          this.saveQueryTabs();
          this.isWorking = false;
          this.didUpdate();
        } else {
          throw new Error(result.error);
        }
      }).catch(error => {
        console.error(error);
        this.isWorking = false;
        this.exportStatus = "Error";
        this.exportError = "Failed to generate SOQL: " + error;
        this.didUpdate();
      })
    );
  }
  stopExport() {
    this.exportProgress.abort();
  }

  // ---------------------------------------------------------------------------
  // Bulk API 2.0 export
  // Creates a query job, polls status, and streams results directly to a CSV
  // to prevent DOM freezing on massive datasets.
  // ---------------------------------------------------------------------------

  // Pins the API version to the job record to prevent 409 errors if the user
  // changes the extension's API version while a job is running.
  bulkEndpoint(suffix = "", version = apiVersion) {
    return `/services/data/v${version}/jobs/query${suffix}`;
  }

  bulkJobEndpoint(job, suffix = "") {
    return this.bulkEndpoint(`/${job.jobId}${suffix}`, job.apiVersion || apiVersion);
  }

  // Wrapper for bulk REST calls. Disables cache-busting because Bulk API 2.0
  // strictly rejects undefined query parameters.
  bulkRest(url, options = {}, rawResponse) {
    return sfConn.rest(url, {...options, useCache: false}, rawResponse);
  }

  bulkDownloadBatchSize() {
    const configured = parseInt(localStorage.getItem("bulkExportBatchSize"), 10);
    return configured > 0 ? configured : 500000;
  }

  bulkJobHistoryMax() {
    const configured = parseInt(localStorage.getItem("numberOfBulkExportJobsInHistory"), 10);
    return (configured > 0 ? configured : 10) + 1;
  }

  // Re-attach to a job left behind by a previous page load, tab, or session
  resumeBulkExport() {
    const job = this.bulkJobStore.get();
    if (!job) {
      return;
    }
    this.bulkJob = job;
    if (!isBulkJobTerminal(job.state)) {
      this.isBulkWorking = true;
      this.startBulkPolling();
    }
  }

  startBulkPolling() {
    this.stopBulkPolling();
    this.bulkPollFailures = 0;
    this.bulkPollTimer = setInterval(() => this.pollBulkJob(), Model.BULK_POLL_INTERVAL_MS);
    this.pollBulkJob();
  }

  // Manually re-check a job whose polling gave up or was never resumed
  refreshBulkStatus() {
    if (!this.bulkJob || isBulkJobTerminal(this.bulkJob.state)) {
      return;
    }
    this.exportError = null;
    this.bulkMessage = null;
    this.isBulkWorking = true;
    this.startBulkPolling();
  }

  stopBulkPolling() {
    if (this.bulkPollTimer) {
      clearInterval(this.bulkPollTimer);
      this.bulkPollTimer = null;
    }
  }

  // Pick up a change another tab made to the shared job state
  syncBulkJobFromStorage() {
    const job = this.bulkJobStore.get();
    this.bulkJob = job;
    if (!job || isBulkJobTerminal(job.state)) {
      this.isBulkWorking = false;
      this.stopBulkPolling();
    } else if (!this.bulkPollTimer) {
      this.isBulkWorking = true;
      this.startBulkPolling();
    }
  }

  doBulkExport() {
    // Enforce one active bulk job across all query tabs
    if (this.bulkJob && !isBulkJobTerminal(this.bulkJob.state)) {
      this.bulkMessage = "A bulk export is already running - wait for it to finish or cancel it first.";
      return;
    }
    const query = this.enableQueryTypoFix ? this.removeTypo(this.queryInput.value) : this.queryInput.value;
    this.queryInput.value = query;
    this.bulkMessage = null;
    this.bulkPreview = null;
    this.isQueryPlanShown = false;
    if (this.isBulk()) {
      this.exportError = null;
      this.exportStatus = "Submitting bulk job...";
    }
    this.isBulkWorking = true;

    this.spinFor(this.bulkRest(this.bulkEndpoint(), {
      method: "POST",
      body: {
        operation: this.queryAll ? "queryAll" : "query",
        query: query.trim(),
        contentType: "CSV",
        lineEnding: "LF"
      }
    }).then(res => {
      this.bulkJob = this.bulkJobStore.set({
        jobId: res.id,
        query: query.trim(),
        operation: res.operation,
        object: res.object || "",
        state: res.state || BULK_STATE.UPLOAD_COMPLETE,
        apiVersion,
        submittedAt: new Date().toISOString(),
        completedAt: null,
        recordCount: null,
        errorMessage: null
      });
      if (this.isBulk()) {
        this.exportStatus = "Bulk job queued";
      }
      this.queryHistory.add(this.historyEntryFor(query));
      this.startBulkPolling();
      this.didUpdate();
    }).catch(error => {
      console.error(error);
      this.isBulkWorking = false;
      if (this.isBulk()) {
        this.exportStatus = "Error";
        this.exportError = "Could not create bulk job: " + error.message;
      }
      this.didUpdate();
    }));
  }

  pollBulkJob() {
    const job = this.bulkJob;
    if (!job) {
      this.stopBulkPolling();
      return;
    }
    this.bulkRest(this.bulkJobEndpoint(job)).then(res => {
      this.bulkPollFailures = 0;
      if (this.isBulk()) {
        this.exportError = null;
      }
      const terminal = isBulkJobTerminal(res.state);
      this.bulkJob = this.bulkJobStore.set({
        ...job,
        state: res.state,
        object: res.object || job.object,
        recordCount: res.numberRecordsProcessed != null && (terminal || res.numberRecordsProcessed > 0)
          ? res.numberRecordsProcessed
          : job.recordCount,
        serverStartTime: res.createdDate || job.serverStartTime,
        serverEndTime: terminal ? (res.systemModstamp || null) : null,
        // Surface Salesforce-provided error messages (e.g., if aborted by an admin)
        errorMessage: res.errorMessage || null,
        completedAt: terminal ? new Date().toISOString() : null
      });
      if (terminal) {
        this.isBulkWorking = false;
        this.stopBulkPolling();
        if (this.isBulk()) {
          this.exportStatus = res.state === BULK_STATE.JOB_COMPLETE
            ? `Bulk job complete${this.bulkJob.recordCount != null ? ` - ${this.bulkJob.recordCount} record${s(this.bulkJob.recordCount)}` : ""}`
            : `Bulk job ${res.state.toLowerCase()}`;
        }
      } else if (this.isBulk()) {
        this.exportStatus = `Bulk job ${res.state}...`;
      }
      this.didUpdate();
    }).catch(error => {
      console.error(error);
      this.bulkPollFailures++;
      if (this.isBulk()) {
        this.exportError = "Could not read bulk job status: " + error.message;
      }
      // Tolerate transient network errors up to the failure limit
      if (this.bulkPollFailures >= Model.BULK_POLL_MAX_FAILURES) {
        this.stopBulkPolling();
        this.isBulkWorking = false;
        this.bulkMessage = "Stopped checking this job after repeated errors. It is still running in Salesforce - use Refresh status to check again.";
      }
      this.didUpdate();
    });
  }

  abortBulkJob() {
    const job = this.bulkJob;
    if (!job || isBulkJobTerminal(job.state)) {
      return;
    }
    this.spinFor(this.bulkRest(this.bulkJobEndpoint(job), {
      method: "PATCH",
      body: {state: BULK_STATE.ABORTED}
    }).then(() => {
      this.bulkJob = this.bulkJobStore.set({...job, state: BULK_STATE.ABORTED, completedAt: new Date().toISOString()});
      this.isBulkWorking = false;
      this.stopBulkPolling();
      this.exportStatus = "Bulk job aborted";
      this.didUpdate();
    }).catch(error => {
      console.error(error);
      this.exportError = "Could not abort bulk job: " + error.message;
      this.didUpdate();
    }));
  }

  // Fetches paginated job results into a single CSV string using Sforce-Locator
  async fetchBulkResults(job) {
    const maxRecords = this.bulkDownloadBatchSize();
    let locator = null;
    let pages = [];
    do {
      let url = this.bulkJobEndpoint(job, `/results?maxRecords=${maxRecords}`);
      if (locator) {
        url += `&locator=${encodeURIComponent(locator)}`;
      }
      const xhr = await this.bulkRest(url, {
        headers: {Accept: "text/csv"},
        responseType: "text"
      }, true);
      if (xhr.status === 404) {
        const err = new Error("Results are no longer available for this job.");
        err.name = "BulkResultsExpired";
        throw err;
      }
      if (xhr.status === 204) {
        throw new Error("Salesforce returned no content for this result page.");
      }
      if (xhr.status < 200 || xhr.status >= 400) {
        throw new Error(`HTTP ${xhr.status} ${xhr.statusText} while downloading results`);
      }
      const body = xhr.response || "";
      // Drop header rows from subsequent pages
      pages.push(pages.length === 0 ? body : stripCsvHeaderRow(body));
      locator = xhr.getResponseHeader("Sforce-Locator");
    } while (locator && locator !== "null");
    return pages.map((page, i) => (i === pages.length - 1 || page.endsWith("\n") ? page : page + "\n")).join("");
  }

  downloadBulkResults(jobId = this.bulkJob?.jobId) {
    if (!jobId) {
      return;
    }
    const job = this.bulkJob?.jobId === jobId ? this.bulkJob : this.bulkJobStore.history.list.find(e => e.jobId === jobId);
    if (!job) {
      this.bulkMessage = "That job is no longer being tracked.";
      return;
    }
    this.bulkMessage = null;
    if (this.isBulk()) {
      this.exportStatus = "Downloading bulk results...";
    }
    this.spinFor(this.fetchBulkResults(job).then(csv => {
      const label = job.object || "bulk-export";
      downloadCsvFile(csv, `${label}-${new Date().toISOString().slice(0, 10)}.csv`);
      this.bulkPreview = buildCsvPreview(csv);
      if (this.isBulk()) {
        this.exportStatus = `Downloaded${job.recordCount != null ? ` ${job.recordCount} record${s(job.recordCount)}` : ""}`;
      }
      this.didUpdate();
    }).catch(error => {
      console.error(error);
      if (error.name === "BulkResultsExpired") {
        // Salesforce has already deleted this job, so stop offering it.
        this.bulkJobStore.forget(jobId);
        this.bulkJob = this.bulkJobStore.get();
        this.bulkMessage = "Results are no longer available for that job - Salesforce keeps them for 7 days.";
      } else if (this.isBulk()) {
        this.exportError = "Could not download bulk results: " + error.message;
      } else {
        this.bulkMessage = "Could not download bulk results: " + error.message;
      }
      if (this.isBulk()) {
        this.exportStatus = "Error";
      }
      this.didUpdate();
    }));
  }

  dismissBulkJob() {
    this.stopBulkPolling();
    this.bulkJobStore.clear();
    this.bulkJob = null;
    this.bulkPreview = null;
    this.bulkMessage = null;
    this.isBulkWorking = false;
    if (this.isBulk()) {
      this.exportStatus = "Ready";
    }
  }

  bulkJobUrl(jobId) {
    return `https://${this.sfHost}/lightning/setup/AsyncApiJobStatus/page?address=%2F${encodeURIComponent(jobId)}`;
  }

  bulkElapsed(job = this.bulkJob) {
    if (!job) {
      return "";
    }
    const from = Date.parse(job.serverStartTime || job.submittedAt);
    if (isNaN(from)) {
      return "";
    }
    const to = job.serverEndTime ? Date.parse(job.serverEndTime) : (job.completedAt ? Date.parse(job.completedAt) : Date.now());
    const seconds = Math.max(0, Math.round((to - from) / 1000));
    if (seconds < 60) {
      return `${seconds}s`;
    }
    if (seconds < 3600) {
      return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
    }
    return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m ${seconds % 60}s`;
  }
  doQueryPlan(){
    let vm = this; // eslint-disable-line consistent-this
    vm.hideAutocomplete();
    let exportedData = new RecordTable(vm);

    vm.spinFor(sfConn.rest("/services/data/v" + apiVersion + "/query/?explain=" + encodeURIComponent(vm.queryInput.value)).then(res => {
      exportedData.addToTable(res.plans);
      if (!vm.isBulk()) {
        vm.exportStatus = "";
      }
      vm.exportError = null; // A previous error would otherwise keep the plan hidden
      vm.isQueryPlanShown = true;
      vm.performancePoints = [];
      vm.exportedData = exportedData;
      vm.updatedExportedData();
      vm.didUpdate();
    }, () => {
      vm.isWorking = false;
    }));
    vm.autocompleteResults = {
      sobjectName: "",
      title: "Query Plan Tool:",
      results: [{value: "Developer Console Query Plan Tool FAQ", title: "Developer Console Query Plan Tool FAQ", rank: 1, autocompleteType: "fieldName", dataType: "", link: "https://help.salesforce.com/s/articleView?id=000386864&type=1"},
        {value: "Get Feedback on Query Performance", title: "Get Feedback on Query Performance", suffix: " ", rank: 1, autocompleteType: "fieldName", dataType: "", link: "https://developer.salesforce.com/docs/atlas.en-us.api_rest.meta/api_rest/dome_query_explain.htm"},
      ]
    };
  }

  loadQueryTabs(queryFromUrl) {
    const savedTabs = localStorage.getItem(`${this.sfHost}_queryTabs`);
    if (savedTabs) {
      this.queryTabs = JSON.parse(savedTabs);
      // Migrate legacy queryTooling boolean to queryApiMode
      for (const tab of this.queryTabs) {
        if (!apiModeOptions.some(o => o.value === tab.queryApiMode)) {
          tab.queryApiMode = tab.queryTooling ? API_MODE.TOOLING : API_MODE.STANDARD;
        }
        delete tab.queryTooling;
      }
      if (queryFromUrl) {
        const newTabName = `${Model.QUERY_TAB_PREFIX} ${this.queryTabs.length + 1}`;
        this.queryTabs.push({name: newTabName, query: this.initialQuery, queryApiMode: this.queryApiMode, queryAll: this.queryAll, results: null, isManuallyRenamed: false});
        this.activeTabIndex = this.queryTabs.length - 1;
        this.saveQueryTabs();
      } else {
        this.activeTabIndex = 0;
      }
    } else {
      this.queryTabs = [{name: `${Model.QUERY_TAB_PREFIX} 1`, query: this.initialQuery, queryApiMode: this.queryApiMode, queryAll: this.queryAll, results: null, isManuallyRenamed: false}];
      this.activeTabIndex = 0;
    }
  }

  saveQueryTabs() {
    // Create a copy of the tabs without the results property
    const tabsToSave = this.queryTabs.map(tab => ({
      name: tab.name,
      query: tab.query,
      queryApiMode: tab.queryApiMode,
      queryAll: tab.queryAll,
      isManuallyRenamed: tab.isManuallyRenamed || false
    }));
    localStorage.setItem(`${this.sfHost}_queryTabs`, JSON.stringify(tabsToSave));
  }

  addQueryTab(previousTab = this.queryTabs[this.activeTabIndex]) {
    const newTabName = `${Model.QUERY_TAB_PREFIX} ${this.getNextQueryTabIndex()}`;
    this.queryTabs.push({name: newTabName, query: "", queryApiMode: API_MODE.STANDARD, queryAll: false, results: null, isManuallyRenamed: false});
    this.setActiveTab(this.queryTabs.length - 1, previousTab);
    this.saveQueryTabs();
  }

  removeQueryTab(index) {
    if (this.queryTabs.length > 1) {
      const previousTab = this.queryTabs[this.activeTabIndex];
      this.queryTabs.splice(index, 1);
      if (this.activeTabIndex >= index) {
        this.activeTabIndex = Math.max(0, this.activeTabIndex - 1);
      }
      this.setActiveTab(this.activeTabIndex, previousTab);
      this.saveQueryTabs();
      this.didUpdate();
    }
  }

  removeOtherQueryTabs(index) {
    if (this.queryTabs.length > 1) {
      const previousTab = this.queryTabs[this.activeTabIndex];
      const tabToKeep = this.queryTabs[index];
      this.queryTabs = [tabToKeep];
      this.activeTabIndex = 0;
      this.setActiveTab(this.activeTabIndex, previousTab);
      this.saveQueryTabs();
      this.didUpdate();
    }
  }

  removeRightQueryTabs(index) {
    if (this.queryTabs.length > index + 1) {
      const previousTab = this.queryTabs[this.activeTabIndex];
      this.queryTabs.splice(index + 1);
      if (this.activeTabIndex > index) {
        this.activeTabIndex = index;
      }
      this.setActiveTab(this.activeTabIndex, previousTab);
      this.saveQueryTabs();
      this.didUpdate();
    }
  }

  removeAllQueryTabs() {
    const previousTab = this.queryTabs[this.activeTabIndex];
    this.queryTabs = [];
    this.addQueryTab(previousTab);
  }

  setActiveTab(index, previousTab = this.queryTabs[this.activeTabIndex]) {
    this.activeTabIndex = index;
    if (this.queryTabs[index] !== previousTab) {
      this.queryName = "";
      this.hideAutocomplete();
    }
    // Update the query input value to match the current tab's query
    if (this.queryInput) {
      this.queryInput.value = this.queryTabs[index].query;
    }
    this.queryApiMode = this.queryTabs[index].queryApiMode || API_MODE.STANDARD;
    this.queryAll = this.queryTabs[index].queryAll;
    if (this.queryInput) {
      this.queryAutocompleteHandler();
    }
    // Update the exported data with the tab's results
    this.exportedData = this.queryTabs[index].results;
    this.exportError = null;
    // Update the UI with the new data
    if (this.exportedData) {
      this.exportStatus = `Loaded ${this.exportedData.records.length} record${s(this.exportedData.records.length)}`;
    } else {
      this.exportStatus = "";
    }
    this.updatedExportedData();
    this.didUpdate();
  }
  /*
  Returns the next available index number for query tabs
  */
  getNextQueryTabIndex() {
    let maxIndex = 0;
    const prefix = Model.QUERY_TAB_PREFIX;

    this.queryTabs.forEach(tab => {
      if (tab.name.startsWith(prefix)) {
        // Extract number from tab name (e.g., "Query 1" -> 1, "Query 2" -> 2)
        const escapedPrefix = prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const match = tab.name.match(new RegExp(`^${escapedPrefix}\\s+(\\d+)`));
        if (match) {
          const index = parseInt(match[1], 10);
          if (index > maxIndex) {
            maxIndex = index;
          }
        }
      }
    });
    return maxIndex + 1;
  }
  updateCurrentTabQuery(query) {
    if (this.queryTabs[this.activeTabIndex]) {
      this.queryTabs[this.activeTabIndex].query = query;
      this.saveQueryTabs();
    }
  }

  updateCurrentTabProperty(propertyName, value) {
    if (this.queryTabs[this.activeTabIndex]) {
      this.queryTabs[this.activeTabIndex][propertyName] = value;
      this.saveQueryTabs();
    }
  }

  updateCurrentTabName(name) {
    if (this.queryTabs[this.activeTabIndex]
        && !this.queryTabs[this.activeTabIndex].name.includes(name)
        && !this.queryTabs[this.activeTabIndex].isManuallyRenamed) {
      // Check if there are any other tabs with the same name
      let count = 1;
      let newName = name;
      while (this.queryTabs.some(tab => tab.name === newName)) {
        newName = `${name} (${count})`;
        count++;
      }
      this.queryTabs[this.activeTabIndex].name = newName;
      this.saveQueryTabs();
    }
  }

  updateTabName(index, newName) {
    if (this.queryTabs[index] && newName.trim()) {
      let trimmedName = newName.trim();
      // Check if there are any other tabs with the same name
      let count = 1;
      let finalName = trimmedName;
      while (this.queryTabs.some((tab, i) => i !== index && tab.name === finalName)) {
        finalName = `${trimmedName} (${count})`;
        count++;
      }
      this.queryTabs[index].name = finalName;
      this.queryTabs[index].isManuallyRenamed = true;
      this.saveQueryTabs();
      this.didUpdate();
    }
  }

  reorderTabs(fromIndex, toIndex) {
    if (fromIndex >= 0 && toIndex >= 0 && fromIndex < this.queryTabs.length && toIndex < this.queryTabs.length && fromIndex !== toIndex) {
      const [movedTab] = this.queryTabs.splice(fromIndex, 1);
      this.queryTabs.splice(toIndex, 0, movedTab);

      // Update active tab index if the active tab was moved
      if (this.activeTabIndex === fromIndex) {
        this.activeTabIndex = toIndex;
      } else if (this.activeTabIndex > fromIndex && this.activeTabIndex <= toIndex) {
        this.activeTabIndex--;
      } else if (this.activeTabIndex < fromIndex && this.activeTabIndex >= toIndex) {
        this.activeTabIndex++;
      }

      this.saveQueryTabs();
      this.didUpdate();
    }
  }

  getCurrentTabQuery() {
    return this.queryTabs[this.activeTabIndex]?.query || "";
  }
}

function RecordTable(vm) {
  /*
  We don't want to build our own SOQL parser, so we discover the columns based on the data returned.
  This means that we cannot find the columns of cross-object relationships, when the relationship field is null for all returned records.
  We don't care, because we don't need a stable set of columns for our use case.
  */
  let columnIdx = new Map();
  let header = ["_"];
  function discoverColumns(record, prefix, row) {
    for (const field of Object.keys(record)) {
      if (field === "attributes") {
        continue;
      }
      let column = prefix + field;
      let c;
      if (columnIdx.has(column)) {
        c = columnIdx.get(column);
      } else {
        c = header.length;
        columnIdx.set(column, c);
        for (let row of rt.table) {
          row.push(undefined);
        }
        header[c] = column;
        if (typeof record[field] == "object" && record[field] != null && vm.prefHideRelations) {
          rt.colVisibilities.push(false);
        } else { rt.colVisibilities.push(true); }
      }
      row[c] = record[field];
      if (typeof record[field] == "object" && record[field] != null) {
        discoverColumns(record[field], column + ".", row);
      }
    }
  }
  function cellToString(cell) {
    if (cell == null) {
      return "";
    } else if (typeof cell == "object" && cell.attributes && cell.attributes.type) {
      return "[" + cell.attributes.type + "]";
    } else {
      return "" + cell;
    }
  }

  let isVisible = (row, filter) => {
    // If no filter is applied, show all rows
    if (!filter) {
      return true;
    }
    // If no columns are selected, search all columns
    if (!vm.filterColumns || vm.filterColumns.length === 0) {
      return row.some(cell => {
        if (cell == null) {
          return false;
        }
        return cellToString(cell).toLowerCase().includes(filter.toLowerCase());
      });
    }

    // Search in all selected columns
    return vm.filterColumns.some(column => {
      const columnIndex = header.findIndex(col => col === column);
      if (columnIndex === -1) {
        return false;
      }

      const cellValue = String(row[columnIndex]);
      return cellValue
        ? cellToString(cellValue).toLowerCase().includes(filter.toLowerCase())
        : false;
    });
  };

  let rt = {
    records: [],
    table: [],
    rowVisibilities: [],
    colVisibilities: [!vm.prefHideRelations],
    countOfVisibleRecords: null,
    isTooling: false,
    totalSize: -1,
    preventLineWrap: vm.prefPreventLineWrap,
    addToTable(expRecords) {
      rt.records = rt.records.concat(expRecords);
      if (rt.table.length == 0 && expRecords.length > 0) {
        rt.table.push(header);
        rt.rowVisibilities.push(true);
      }
      let filter = vm.resultsFilter;
      for (let record of expRecords) {
        let row = new Array(header.length);
        row[0] = record;
        rt.table.push(row);
        rt.rowVisibilities.push(isVisible(row, filter));
        discoverColumns(record, "", row);
      }
    },
    csvSerialize: separator => rt.getVisibleTable().map(row => row.map(cell => "\"" + cellToString(cell).split("\"").join("\"\"") + "\"").join(separator)).join("\r\n"),
    updateVisibility() {
      let filter = vm.resultsFilter;
      let countOfVisibleRecords = 0;
      for (let r = 1/* always show header */; r < rt.table.length; r++) {
        rt.rowVisibilities[r] = isVisible(rt.table[r], filter);
        if (isVisible(rt.table[r], filter)) countOfVisibleRecords++;
      }
      this.countOfVisibleRecords = countOfVisibleRecords;
      vm.exportStatus = "Filtered " + countOfVisibleRecords + " records out of " + rt.records.length + " records";
    },
    filterColumns(table, colVis) {
      let filteredArray = table.map(row => row.filter((_, index) => colVis[index]));
      return filteredArray;
    },
    updateColumnsVisibility() {
      if (rt.table.length > 1) {
        rt.colVisibilities = rt.table[1].map(cell => !(typeof cell == "object" && cell !== null && vm.prefHideRelations));
      }
    },
    getVisibleTable() {
      if (vm.resultsFilter) {
        let filteredTable = [];
        for (let i = 0; i < rt.table.length; i++) {
          if (rt.rowVisibilities[i]) { filteredTable.push(rt.table[i]); }
        }
        if (vm.prefHideRelations) { return rt.filterColumns(filteredTable, rt.colVisibilities); } else { return filteredTable; }

      }
      if (vm.prefHideRelations) { return rt.filterColumns(rt.table, rt.colVisibilities); } else { return rt.table; }
    }
  };
  return rt;
}

let h = React.createElement;

class App extends React.Component {
  constructor(props) {
    super(props);
    this.onQueryAllChange = this.onQueryAllChange.bind(this);
    this.onQueryApiModeChange = this.onQueryApiModeChange.bind(this);
    this.onAbortBulkJob = this.onAbortBulkJob.bind(this);
    this.onDownloadBulkResults = this.onDownloadBulkResults.bind(this);
    this.onDismissBulkJob = this.onDismissBulkJob.bind(this);
    this.onRefreshBulkStatus = this.onRefreshBulkStatus.bind(this);
    this.onToggleBulkHistory = this.onToggleBulkHistory.bind(this);
    this.onToggleBulkPanel = this.onToggleBulkPanel.bind(this);
    this.onPrefHideRelationsChange = this.onPrefHideRelationsChange.bind(this);
    this.saveFlow = new SaveQueryFlow(this, {noun: "query", isEmpty: model => !model.queryInput?.value.trim()});
    this.onToggleHelp = this.onToggleHelp.bind(this);
    this.onToggleAI = this.onToggleAI.bind(this);
    this.onToggleExpand = this.onToggleExpand.bind(this);
    this.onExport = this.onExport.bind(this);
    this.onGenerateSoql = this.onGenerateSoql.bind(this);
    this.onCopyQuery = this.onCopyQuery.bind(this);
    this.onQueryPlan = this.onQueryPlan.bind(this);
    this.onCopyAsExcel = this.onCopyAsExcel.bind(this);
    this.onCopyAsCsv = this.onCopyAsCsv.bind(this);
    this.onDownloadAsCsv = this.onDownloadAsCsv.bind(this);
    this.onCopyAsJson = this.onCopyAsJson.bind(this);
    this.onDeleteRecords = this.onDeleteRecords.bind(this);
    this.onResultsFilterInput = this.onResultsFilterInput.bind(this);
    this.onStopExport = this.onStopExport.bind(this);
    this.state = {
      hideButtonsOption: JSON.parse(localStorage.getItem("hideExportButtonsOption")),
      isDropdownOpen: false,
      isSaveModalOpen: false
    };
    this.filterColumns = []; // Initialize as an empty array
    this.onAddTab = this.onAddTab.bind(this);
    this.onRemoveTab = this.onRemoveTab.bind(this);
    this.onRemoveOtherTabs = this.onRemoveOtherTabs.bind(this);
    this.onRemoveRightTabs = this.onRemoveRightTabs.bind(this);
    this.onRemoveAllTabs = this.onRemoveAllTabs.bind(this);
    this.onTabClick = this.onTabClick.bind(this);
    this.onQueryInput = this.onQueryInput.bind(this);
    this.updateQueryHighlight = this.updateQueryHighlight.bind(this);
    this.highlightGuard = createChangeGuard();
    this.onTabNameEdit = this.onTabNameEdit.bind(this);
    this.onTabNameSubmit = this.onTabNameSubmit.bind(this);
    this.onTabDragStart = this.onTabDragStart.bind(this);
    this.onTabDragOver = this.onTabDragOver.bind(this);
    this.onTabDrop = this.onTabDrop.bind(this);
    this.onTabDragLeave = this.onTabDragLeave.bind(this);
    this.onTabDragEnd = this.onTabDragEnd.bind(this);
    this.onTabContextMenu = this.onTabContextMenu.bind(this);
    this.onOverlayContextMenu = this.onOverlayContextMenu.bind(this);
    this.onCloseContextMenu = this.onCloseContextMenu.bind(this);

    // Tab editing state
    this.state = {
      ...this.state,
      // null follows selected API mode; boolean is an explicit user override
      bulkPanelOpen: null,
      showBulkHistory: false,
      editingTabIndex: -1,
      editingTabName: "",
      draggedTabIndex: -1,
      dropTargetIndex: -1,
      contextMenu: null
    };
    this.handleDocumentMouseDown = this.handleDocumentMouseDown.bind(this);
  }
  handleDocumentMouseDown(e) {
    let {model} = this.props;
    if (!model.showAutocomplete) {
      return;
    }
    if (e.target.closest(".query-editor") || e.target.closest(".autocomplete-box")) {
      return;
    }
    model.hideAutocomplete();
    model.didUpdate();
  }
  onQueryAllChange(e) {
    let {model} = this.props;
    model.queryAll = e.target.checked;
    model.updateCurrentTabProperty("queryAll", model.queryAll);
    model.didUpdate();
  }
  onQueryApiModeChange(e) {
    let {model} = this.props;
    model.setQueryApiMode(e.target.value);
    model.queryAutocompleteHandler();
    this.setState({bulkPanelOpen: null});
    model.didUpdate();
  }
  onAbortBulkJob() {
    let {model} = this.props;
    model.abortBulkJob();
    model.didUpdate();
  }
  onDownloadBulkResults(e, jobId) {
    e.preventDefault();
    let {model} = this.props;
    model.downloadBulkResults(jobId);
    model.didUpdate();
  }
  onDismissBulkJob() {
    let {model} = this.props;
    if (model.bulkJob && !isBulkJobTerminal(model.bulkJob.state)) {
      this.setState({bulkPanelOpen: false});
      return;
    }
    model.dismissBulkJob();
    this.setState({bulkPanelOpen: false});
    model.didUpdate();
  }
  onRefreshBulkStatus() {
    let {model} = this.props;
    model.refreshBulkStatus();
    model.didUpdate();
  }
  onToggleBulkHistory() {
    this.setState({showBulkHistory: !this.state.showBulkHistory});
  }
  onToggleBulkPanel() {
    let {model} = this.props;
    const open = this.state.bulkPanelOpen === null
      ? Boolean(model.bulkJob && model.isBulk())
      : this.state.bulkPanelOpen;
    this.setState({bulkPanelOpen: !open});
  }
  onPrefHideRelationsChange() {
    let {model} = this.props;
    model.prefHideRelations = !model.prefHideRelations;
    model.updatedExportedData();
    model.didUpdate();
  }
  onToggleHelp(e) {
    e.preventDefault();
    let {model} = this.props;
    model.toggleHelp();
    model.didUpdate();
  }
  onToggleAI(e) {
    e.preventDefault();
    let {model} = this.props;
    model.toggleAI();
    model.didUpdate();
  }
  onToggleExpand(e) {
    e.preventDefault();
    let {model} = this.props;
    model.toggleExpand();
    model.didUpdate();
  }
  onExport() {
    let {model} = this.props;
    model.doExport();
    model.didUpdate();
  }
  onGenerateSoql() {
    let {model} = this.props;
    model.generateSoql();
    model.didUpdate();
  }
  onCopyQuery() {
    let {model} = this.props;
    let url = new URL(window.location.href);
    let searchParams = url.searchParams;
    searchParams.set("query", model.queryInput.value);
    url.search = searchParams.toString();
    navigator.clipboard.writeText(url.toString());
    model.didUpdate();
  }
  onQueryPlan(){
    let {model} = this.props;
    model.doQueryPlan();
    model.didUpdate();
  }
  onCopyAsExcel() {
    let {model} = this.props;
    model.copyAsExcel();
    model.didUpdate();
  }
  onCopyAsCsv() {
    let {model} = this.props;
    model.copyAsCsv();
    model.didUpdate();
  }
  onDownloadAsCsv(){
    let {model} = this.props;
    model.downloadAsCsv();
    model.didUpdate();
  }
  onCopyAsJson() {
    let {model} = this.props;
    model.copyAsJson();
    model.didUpdate();
  }
  onDeleteRecords(e) {
    let {model} = this.props;
    model.deleteRecords(e);
    model.didUpdate();
  }
  onResultsFilterInput(e) {
    let {model} = this.props;
    model.setResultsFilter(e.target.value);
    if (e.target.value.length == 0){
      this.setState({isDropdownOpen: false});
    }
    model.didUpdate();
  }
  onStopExport() {
    let {model} = this.props;
    model.stopExport();
    model.didUpdate();
  }
  onAddTab(e) {
    e.preventDefault();
    let {model} = this.props;
    model.addQueryTab();
  }
  onRemoveTab(e, index) {
    e.preventDefault();
    e.stopPropagation();
    let {model} = this.props;
    model.removeQueryTab(index);
  }

  onRemoveOtherTabs() {
    let {model} = this.props;
    if (this.state.contextMenu) {
      model.removeOtherQueryTabs(this.state.contextMenu.index);
    }
    this.onCloseContextMenu();
  }

  onRemoveRightTabs() {
    let {model} = this.props;
    if (this.state.contextMenu) {
      model.removeRightQueryTabs(this.state.contextMenu.index);
    }
    this.onCloseContextMenu();
  }

  onRemoveAllTabs() {
    let {model} = this.props;
    model.removeAllQueryTabs();
    this.onCloseContextMenu();
  }

  onTabClick(e, index) {
    e.preventDefault();
    let {model} = this.props;
    model.setActiveTab(index);
  }

  onQueryInput(e) {
    let {model} = this.props;
    model.showAutocomplete = true;
    model.updateCurrentTabQuery(e.target.value);
    model.queryAutocompleteHandler();
    model.didUpdate();
  }

  // Re-highlights the query text. Called after every render since many model
  // methods write directly to queryInput.value (history, templates, autocomplete,
  // AI generation, tab switching, typo fixing) without going through onQueryInput.
  updateQueryHighlight() {
    let queryInput = this.refs.query;
    let queryHighlightCode = this.refs.queryHighlightCode;
    if (!queryInput || !queryHighlightCode) {
      return;
    }
    let code = queryInput.value;
    // Textareas render an extra blank line when the value ends with "\n". Mirror that here so the highlight layer does not fall one line short and drift out of alignment.
    if (code === "" || code.endsWith("\n")) {
      code += " ";
    }
    if (code.length > MAX_HIGHLIGHT_LENGTH) {
      queryInput.classList.add("query-plain");
      // Signature stays constant while oversized, so this clears the (now stale) backdrop only once instead of on every keystroke.
      this.highlightGuard("__plain__", () => {
        queryHighlightCode.textContent = "";
      });
      return;
    }
    queryInput.classList.remove("query-plain");
    // Skip re-highlighting when the query text itself hasn't changed, since componentDidUpdate fires on every unrelated state change too.
    this.highlightGuard(code, () => {
      const language = queryLanguage(code);
      queryHighlightCode.innerHTML = window.Prism.highlight(code, window.Prism.languages[language], language);
    });
  }

  onTabNameEdit(e, index) {
    e.stopPropagation();
    let {model} = this.props;
    this.setState({
      editingTabIndex: index,
      editingTabName: model.queryTabs[index].name
    });
  }

  onTabNameSubmit(e, index) {
    e.preventDefault();
    e.stopPropagation();
    let {model} = this.props;
    if (this.state.editingTabName.trim()) {
      model.updateTabName(index, this.state.editingTabName);
    }
    this.setState({
      editingTabIndex: -1,
      editingTabName: ""
    });
  }

  onTabDragStart(e, index) {
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/html", e.target);
    this.setState({draggedTabIndex: index, dropTargetIndex: -1});
  }

  onTabDragOver(e, index) {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    // Update drop target index if different from current
    if (this.state.dropTargetIndex !== index && this.state.draggedTabIndex !== index) {
      this.setState({dropTargetIndex: index});
    }
  }

  onTabDragLeave(e) {
    // Only clear if we're leaving the tabs container entirely
    if (!e.currentTarget.contains(e.relatedTarget)) {
      this.setState({dropTargetIndex: -1});
    }
  }

  onTabDrop(e, index) {
    e.preventDefault();
    let {model} = this.props;
    const fromIndex = this.state.draggedTabIndex;
    if (fromIndex !== -1 && fromIndex !== index) {
      model.reorderTabs(fromIndex, index);
    }
    this.setState({draggedTabIndex: -1, dropTargetIndex: -1});
  }

  onTabDragEnd() {
    // Reset drag state when drag operation ends
    this.setState({draggedTabIndex: -1, dropTargetIndex: -1});
  }

  onTabContextMenu(e, index) {
    e.preventDefault();
    e.stopPropagation();
    this.setState({
      contextMenu: {
        x: e.clientX,
        y: e.clientY,
        index
      }
    });
  }

  onOverlayContextMenu(e) {
    e.preventDefault();
    e.target.style.visibility = "hidden";
    let target = document.elementFromPoint(e.clientX, e.clientY);
    e.target.style.visibility = "visible";

    if (target) {
      let event = new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        view: window,
        clientX: e.clientX,
        clientY: e.clientY
      });
      if (!target.dispatchEvent(event)) {
        return;
      }
    }
    this.onCloseContextMenu();
  }

  onCloseContextMenu() {
    this.setState({contextMenu: null});
  }

  querySources() {
    let {model} = this.props;
    const renderEntry = (renderItem) => (entry, searchValue, isObjectSuggest) => (isObjectSuggest
      ? h("span", {className: "slds-truncate", title: entry}, renderHighlightedText(entry, searchValue.slice(1)))
      : renderItem(entry, searchValue));
    return [
      {
        id: "history",
        label: "History",
        entries: model.queryHistory.list,
        getResults: dropdownEntries,
        renderEntry: renderEntry((entry, searchValue) => renderQueryItem({query: entry.query, useToolingApi: entry.useToolingApi, apiMode: historyApiMode(entry)}, searchValue)),
        select: (entry) => { model.selectedHistoryEntry = entry; model.selectHistoryEntry(); model.didUpdate(); },
        remove: this.saveFlow.deleteHistory
      },
      {
        id: "saved",
        label: "Saved",
        entries: model.savedHistory.list,
        getResults: dropdownEntries,
        renderEntry: renderEntry((entry, searchValue) => renderQueryItem({...splitSavedQuery(entry.query), useToolingApi: entry.useToolingApi, apiMode: historyApiMode(entry)}, searchValue)),
        select: (entry) => { model.selectedSavedEntry = entry; model.selectSavedEntry(); model.didUpdate(); },
        remove: this.saveFlow.deleteSaved
      },
      {
        id: "templates",
        label: "Templates",
        entries: model.queryTemplates.map(query => ({query})),
        getResults: dropdownEntries,
        renderEntry: renderEntry((entry, searchValue) => renderQueryItem({query: entry.query}, searchValue)),
        select: (entry) => { model.selectedQueryTemplate = entry.query; model.selectQueryTemplate(); model.didUpdate(); },
        remove: null
      }
    ];
  }

  componentDidMount() {
    let {model} = this.props;
    let queryInput = this.refs.query;
    model.setQueryInput(queryInput);
    model.soqlPrompt = this.refs.prompt;
    //Set the cursor focus on query text area
    if (localStorage.getItem("disableQueryInputAutoFocus") !== "true"){
      queryInput.focus();
    }
    this.updateQueryHighlight();
    document.addEventListener("mousedown", this.handleDocumentMouseDown);
    // Keep the highlight layer's scroll position in sync since it sits behind the (scrollable) real textarea.
    queryInput.addEventListener("scroll", () => {
      this.refs.queryHighlight.scrollTop = queryInput.scrollTop;
      this.refs.queryHighlight.scrollLeft = queryInput.scrollLeft;
    });

    function queryAutocompleteEvent() {
      model.showAutocomplete = true;
      model.queryAutocompleteHandler();
      model.didUpdate();
    }
    queryInput.addEventListener("input", queryAutocompleteEvent);
    queryInput.addEventListener("mousedown", queryAutocompleteEvent);

    // There is no event for when caret is moved without any selection or value change, so use keyup and mouseup for that.
    queryInput.addEventListener("keyup", queryAutocompleteEvent);
    queryInput.addEventListener("mouseup", queryAutocompleteEvent);

    // We do not want to perform Salesforce API calls for autocomplete on every keystroke, so we only perform these when the user pressed Ctrl+Space
    // Chrome on Linux does not fire keypress when the Ctrl key is down, so we listen for keydown. Might be https://code.google.com/p/chromium/issues/detail?id=13891#c50
    queryInput.addEventListener("keydown", e => {
      if (e.ctrlKey && e.key == " ") {
        e.preventDefault();
        model.showAutocomplete = true;
        model.queryAutocompleteHandler({ctrlSpace: true});
        model.didUpdate();
      }
    });
    addEventListener("message", e => {
      if (e.data.command === "open-export-autocomplete") {
        model.showAutocomplete = true;
        model.queryAutocompleteHandler({ctrlSpace: true});
        model.didUpdate();
      } else if (e.data.command === "open-export-execute"){
        model.doExport();
        model.didUpdate();
      }
    });

    addEventListener("keydown", e => {
      if ((e.ctrlKey && e.key == "Enter") || e.key == "F5") {
        e.preventDefault();
        model.doExport();
        model.didUpdate();
      }
    });

    this.scrollTable = initScrollTable(this.refs.scroller);
    model.resultTableCallback = this.scrollTable.dataChange;

    // Sync cross-tab bulk job updates immediately (bypasses poll timer)
    this.removeBulkStorageListener = model.bulkJobStore.onExternalChange(() => {
      model.syncBulkJobFromStorage();
      model.didUpdate();
    });

    let recalculateHeight = this.recalculateSize.bind(this);
    if (!window.webkitURL) {
      // Firefox
      // Firefox does not fire a resize event. The next best thing is to listen to when the browser changes the style.height attribute.
      new MutationObserver(recalculateHeight).observe(queryInput, {attributes: true});
    } else {
      // Chrome
      // Chrome does not fire a resize event and does not allow us to get notified when the browser changes the style.height attribute.
      // Instead we listen to a few events which are often fired at the same time.
      // This is not required in Firefox, and Mozilla reviewers don't like it for performance reasons, so we only do this in Chrome via browser detection.
      queryInput.addEventListener("mousemove", recalculateHeight);
      addEventListener("mouseup", recalculateHeight);
    }
    function resize() {
      model.winInnerHeight = innerHeight;
      model.didUpdate(); // Will call recalculateSize
    }
    addEventListener("resize", resize);
    resize();
  }
  componentWillUnmount() {
    let {model} = this.props;
    document.removeEventListener("mousedown", this.handleDocumentMouseDown);
    if (this.removeBulkStorageListener) {
      this.removeBulkStorageListener();
    }
    model.stopBulkPolling();
  }
  componentDidUpdate() {
    this.recalculateSize();
    this.updateQueryHighlight();
  }
  recalculateSize() {
    // Investigate if we can use the IntersectionObserver API here instead, once it is available.
    this.scrollTable.viewportChange();
  }
  toggleQueryMoreMenu(){
    this.refs.buttonQueryMenu.classList.toggle("slds-is-open");
  }

  /**
   * Page-level bulk job status panel. Renders outside per-tab content.
   * Auto-expands when Bulk API is selected, otherwise collapses to a single line.
   */
  renderBulkPanel(model) {
    const job = model.bulkJob;
    if (!job && !this.state.bulkPanelOpen) {
      return null;
    }
    const historyMax = job ? model.bulkJobHistoryMax() - 1 : model.bulkJobHistoryMax();
    const history = model.bulkJobStore.history.list
      .filter(e => !job || e.jobId !== job.jobId)
      .slice(0, historyMax);
    const historyList = history.length === 0
      ? h("p", {className: "slds-text-body_small slds-text-color_weak slds-m-top_xx-small"}, job ? "No other bulk jobs from the last 7 days." : "No bulk jobs from the last 7 days.")
      : h("ul", {className: "slds-has-dividers_bottom-space slds-m-top_xx-small sfir-bulk-history-list"},
        history.map(entry => {
          const entryComplete = entry.state === BULK_STATE.JOB_COMPLETE;
          const entryFailed = entry.state === BULK_STATE.FAILED || entry.state === BULK_STATE.ABORTED;
          const entryTheme = entryComplete ? "success" : entryFailed ? "error" : "warning";
          const entryElapsed = entry.completedAt ? model.bulkElapsed(entry) : "";
          return h("li", {key: entry.jobId, className: "slds-item slds-text-body_small sfir-bulk-history-item"},
            h("div", {className: "slds-grid slds-grid_align-spread slds-grid_vertical-align-center"},
              h("div", {className: "slds-truncate slds-p-right_small", title: entry.query},
                entry.query ? h("code", {className: "slds-truncate sfir-bulk-history-query"}, entry.query) : null,
                h("div", {className: "sfir-bulk-history-meta slds-m-top_xxx-small slds-text-color_weak"},
                  h("a", {
                    className: "slds-truncate",
                    href: model.bulkJobUrl(entry.jobId),
                    target: getLinkTarget(),
                    rel: "noopener noreferrer",
                    title: "Open Bulk Data Load Job in Salesforce Setup"
                  }, entry.jobId),
                  h("span", {className: "slds-truncate"}, new Date(entry.submittedAt).toLocaleString()),
                  h("span", {className: "slds-truncate"}, entryElapsed || ""),
                  h("span", {className: "slds-truncate"}, entry.recordCount != null ? `${entry.recordCount.toLocaleString()} record${s(entry.recordCount)}` : ""),
                  h("span", {className: `slds-badge slds-theme_${entryTheme} sfir-bulk-history-badge`}, entry.state)
                )
              ),
              entryComplete
                ? h("a", {className: "slds-no-flex", href: "#", onClick: e => this.onDownloadBulkResults(e, entry.jobId)}, "Download")
                : null
            )
          );
        })
      );

    if (!job) {
      return h("div", {className: "slds-box slds-box_x-small slds-m-horizontal_medium slds-m-top_small slds-m-bottom_small slds-theme_default"},
        h("div", {className: "slds-grid slds-grid_align-spread slds-grid_vertical-align-center slds-m-bottom_x-small"},
          h("div", {className: "slds-grid slds-grid_vertical-align-center"},
            h("span", {className: "slds-text-title"}, "Bulk API 2.0 export"),
            h("span", {className: "slds-text-body_small slds-text-color_weak slds-m-horizontal_xx-small"}, "\u2022"),
            h("span", {className: "slds-text-body_small slds-text-color_weak"}, "No active job")
          ),
          h("button", {type: "button", className: "slds-button slds-button_neutral", onClick: this.onToggleBulkPanel}, "Close")
        ),
        h("div", {className: "slds-m-top_x-small"},
          h("button", {
            type: "button",
            className: "slds-button slds-button_neutral slds-button_stretch-none",
            onClick: this.onToggleBulkHistory
          }, this.state.showBulkHistory ? "Hide past bulk jobs" : `Show past bulk jobs (${history.length})`)
        ),
        !this.state.showBulkHistory ? null : historyList
      );
    }
    const complete = job.state === BULK_STATE.JOB_COMPLETE;
    const failed = job.state === BULK_STATE.FAILED || job.state === BULK_STATE.ABORTED;
    const theme = complete ? "success" : failed ? "error" : "warning";
    const open = this.state.bulkPanelOpen === null ? model.isBulk() : this.state.bulkPanelOpen;

    // Always reachable to allow clearing stuck or externally aborted jobs
    const dismissButton = h("button", {
      key: "dismiss",
      type: "button",
      className: "slds-button slds-button_neutral",
      onClick: this.onDismissBulkJob,
      title: complete || failed
        ? "Stop tracking this job. Does not delete it in Salesforce"
        : "Hide this panel. The job keeps running and stays tracked"
    }, "Dismiss");

    const titleBar = h("div", {className: "slds-grid slds-grid_vertical-align-center"},
      h("span", {className: "slds-text-title slds-m-right_x-small"}, "Bulk API 2.0 export"),
      h("span", {className: `slds-badge slds-theme_${theme}`}, job.state),
      job.object ? h("span", {className: "slds-text-body_small slds-text-color_weak slds-m-left_x-small"}, job.object) : null
    );

    if (!open) {
      return h("div", {className: "slds-box slds-box_x-small slds-m-horizontal_medium slds-m-top_small slds-m-bottom_small slds-theme_default"},
        h("div", {className: "slds-grid slds-grid_align-spread slds-grid_vertical-align-center"},
          titleBar,
          h("div", {className: "slds-button-group"},
            h("button", {key: "toggle", type: "button", className: "slds-button slds-button_neutral", onClick: this.onToggleBulkPanel, title: "Show the full job status"}, "Show details"),
            dismissButton
          )
        )
      );
    }

    const field = (label, value) => h("div", {key: label, className: "slds-col slds-p-right_large slds-p-bottom_xx-small"},
      h("dt", {className: "slds-text-title slds-truncate"}, label),
      h("dd", {className: "slds-text-body_small slds-truncate", title: typeof value === "string" || typeof value === "number" ? String(value) : undefined}, value)
    );

    return h("div", {className: "slds-box slds-box_x-small slds-m-horizontal_medium slds-m-top_small slds-m-bottom_small slds-theme_default"},
      h("div", {className: "slds-grid slds-grid_align-spread slds-grid_vertical-align-center slds-m-bottom_x-small"},
        titleBar,
        h("div", {className: "slds-button-group"},
          h("button", {
            key: "download",
            type: "button",
            className: "slds-button slds-button_brand",
            disabled: !complete,
            onClick: e => this.onDownloadBulkResults(e, job.jobId),
            title: complete ? "Download the full result set as a CSV file" : "Available once the job completes"
          }, complete && job.recordCount != null ? `Download CSV (${job.recordCount.toLocaleString()} record${s(job.recordCount)})` : "Download CSV"),
          h("button", {
            key: "refresh",
            type: "button",
            className: "slds-button slds-button_neutral",
            hidden: complete || failed,
            onClick: this.onRefreshBulkStatus,
            title: "Check this job's status now"
          }, "Refresh status"),
          h("button", {
            key: "abort",
            type: "button",
            className: "slds-button slds-button_destructive",
            hidden: complete || failed,
            onClick: this.onAbortBulkJob,
            title: "Ask Salesforce to cancel this job"
          }, "Abort"),
          h("button", {
            key: "toggle",
            type: "button",
            className: "slds-button slds-button_neutral",
            onClick: this.onToggleBulkPanel,
            title: "Collapse this panel to a single line"
          }, "Hide details"),
          dismissButton
        )
      ),
      h("dl", {className: "slds-grid slds-wrap"},
        field("Job ID", h("a", {
          href: model.bulkJobUrl(job.jobId),
          target: getLinkTarget(),
          rel: "noopener noreferrer",
          title: "Open Bulk Data Load Job in Salesforce Setup"
        }, job.jobId)),
        field("Submitted", new Date(job.submittedAt).toLocaleString()),
        field("Elapsed", model.bulkElapsed()),
        field("Records", job.recordCount != null ? job.recordCount.toLocaleString() : "-")
      ),
      job.query ? h("p", {className: "slds-text-body_small slds-text-color_weak slds-truncate slds-m-top_xx-small", title: job.query}, job.query) : null,
      job.errorMessage ? h("div", {className: "slds-text-color_error slds-text-body_small slds-m-top_x-small"}, job.errorMessage) : null,
      model.bulkMessage ? h("div", {className: "slds-text-color_weak slds-text-body_small slds-m-top_x-small"}, model.bulkMessage) : null,
      model.bulkPreview ? h("div", {className: "slds-m-top_small"},
        h("p", {className: "slds-text-title slds-m-bottom_xx-small"}, `Preview - first ${model.bulkPreview.rows.length} row${s(model.bulkPreview.rows.length)} of the downloaded file`),
        h("div", {style: {overflowX: "auto"}},
          h("table", {className: "slds-table slds-table_bordered slds-table_fixed-layout slds-table_col-bordered bulk-preview-table"},
            h("thead", {},
              h("tr", {className: "slds-line-height_reset"},
                model.bulkPreview.header.map((col, i) => h("th", {key: i, scope: "col"},
                  h("div", {className: "slds-truncate"}, col)
                ))
              )
            ),
            h("tbody", {},
              model.bulkPreview.rows.map((row, i) => h("tr", {key: i, className: "slds-hint-parent"},
                row.map((cell, j) => h("td", {key: j},
                  h("div", {className: "slds-truncate"}, cell)
                ))
              ))
            )
          )
        )
      ) : null,
      h("div", {className: "slds-m-top_x-small"},
        h("button", {
          type: "button",
          className: "slds-button slds-button_neutral slds-button_stretch-none",
          onClick: this.onToggleBulkHistory
        }, this.state.showBulkHistory ? "Hide past bulk jobs" : `Show past bulk jobs (${history.length})`)
      ),
      !this.state.showBulkHistory ? null : historyList
    );
  }

  renderQuerySection() {
    return h(QueryToolbar, {
      storageKey: "queryToolbarSourceDataExport",
      sources: this.querySources()
    });
  }

  render() {
    let {model} = this.props;
    const perf = model.perfStatus();
    const isQueryEmpty = !model.queryInput?.value.trim();
    const isAutocompleteError = model.autocompleteResults.results.some(r => r.value === "Retry");
    const showSuggestions = model.showAutocomplete || isAutocompleteError;
    const visibleSuggestions = showSuggestions ? model.autocompleteResults.results : [];
    const visibleTitle = showSuggestions ? model.autocompleteResults.title : "";

    const bulkJob = model.bulkJob;
    const bulkComplete = bulkJob?.state === BULK_STATE.JOB_COMPLETE;
    const bulkFailed = bulkJob?.state === BULK_STATE.FAILED || bulkJob?.state === BULK_STATE.ABORTED;
    const bulkDotTheme = bulkJob ? (bulkComplete ? "success" : bulkFailed ? "error" : "warning") : null;
    const bulkTitle = bulkJob ? `Toggle Bulk API 2.0 panel (${bulkJob.state})` : "Toggle Bulk API 2.0 panel";

    // Define utility items for this page (injected as "slots")
    const utilityItems = [
      // Agentforce button (conditional)
      isOptionEnabled("export-agentforce", this.state.hideButtonsOption) && h("div", {
        key: "agentforce-btn",
        className: "slds-builder-header__utilities-item slds-p-top_x-small slds-p-horizontal_x-small sfir-border-none"
      },
      h("button", {
        className: "slds-button slds-button_icon slds-button_icon-border-filled",
        title: "Agentforce",
        onClick: this.onToggleAI
      },
      h("svg", {className: "slds-button__icon", "aria-hidden": "true"},
        h("use", {xlinkHref: "symbols.svg#einstein"})
      )
      )
      ),
      // Bulk panel toggle button
      h("div", {
        key: "bulk-jobs-btn",
        className: "slds-builder-header__utilities-item slds-p-top_x-small slds-p-horizontal_x-small sfir-border-none"
      },
      h("button", {
        type: "button",
        className: "slds-button slds-button_icon slds-button_icon-border-filled sfir-bulk-jobs-btn",
        title: bulkTitle,
        "aria-label": bulkTitle,
        onClick: this.onToggleBulkPanel
      },
      h("svg", {className: "slds-button__icon", "aria-hidden": "true"},
        h("use", {xlinkHref: "symbols.svg#inspector_panel"})
      ),
      bulkDotTheme && h("span", {className: `sfir-bulk-status-dot sfir-bulk-status-dot_${bulkDotTheme}`})
      )
      ),
      // Help button
      h("div", {
        key: "help-btn",
        className: "slds-builder-header__utilities-item slds-p-top_x-small slds-p-horizontal_x-small sfir-border-none"
      },
      h("button", {
        className: "slds-button slds-button_icon slds-button_icon-border-filled",
        title: "Export Help",
        onClick: this.onToggleHelp
      },
      h("svg", {className: "slds-button__icon", "aria-hidden": "true"},
        h("use", {xlinkHref: "symbols.svg#help"})
      )
      )
      )
    ].filter(Boolean); // Remove null items

    return h("div", {},
      h(PageHeader, {
        pageTitle: "Data Export",
        orgName: model.orgName,
        sfLink: model.sfLink,
        sfHost: model.sfHost,
        spinnerCount: model.spinnerCount,
        ...model.userInfoModel.getProps(),
        utilityItems
      }),
      this.saveFlow.render(),

      h("div", {className: "slds-m-top_xx-large sfir-page-container"},
        h("div", {className: "slds-card slds-m-top_medium slds-m-horizontal_medium slds-m-bottom_small"},
          h("div", {className: "slds-card__body slds-card__body_inner"},
            h("div", {},
            ),
            h("div", {className: "query-controls"},
              h("h3", {className: "slds-text-heading_small slds-m-bottom_none slds-m-left_xxx-small"}, "Export Query"),
              h("div", {className: "query-history-controls"},
                this.renderQuerySection()
              ),
              h("div", {className: "slds-grid slds-grid_vertical-align-center slds-col_bump-left"},
                h("label", {className: "slds-checkbox_toggle slds-grid sfir-inline-toggle", title: model.supportsQueryAll() ? "Include deleted and archived records" : "The Tooling API has no queryAll equivalent"},
                  h("span", {className: "slds-form-element__label slds-m-bottom_none"}, "Deleted/Archived Records"),
                  h("input", {
                    type: "checkbox",
                    name: "checkbox-toggle-queryAll",
                    value: "checkbox-toggle-queryAll",
                    role: "switch",
                    checked: model.queryAll,
                    onChange: this.onQueryAllChange,
                    disabled: !model.supportsQueryAll()
                  }),
                  h("span", {id: "checkbox-toggle-queryAll", className: "slds-checkbox_faux_container"},
                    h("span", {className: "slds-checkbox_faux"}),
                    h("span", {className: "slds-checkbox_on"}, "Enabled"),
                    h("span", {className: "slds-checkbox_off"}, "Disabled")
                  )
                )
              )
            ),
            h("div", {
              className: "query-tabs",
              onDragLeave: this.onTabDragLeave
            },
            model.queryTabs.map((tab, index) =>
              h("div", {
                key: index,
                className: `query-tab ${index === model.activeTabIndex ? "active" : ""} ${this.state.draggedTabIndex === index ? "dragging" : ""} ${this.state.dropTargetIndex === index ? "drop-target" : ""}`,
                onClick: e => this.onTabClick(e, index),
                draggable: true,
                onDragStart: e => this.onTabDragStart(e, index),
                onDragOver: e => this.onTabDragOver(e, index),
                onDragLeave: e => this.onTabDragLeave(e),
                onDrop: e => this.onTabDrop(e, index),
                onDragEnd: e => this.onTabDragEnd(e),
                onContextMenu: e => this.onTabContextMenu(e, index)
              },
              this.state.editingTabIndex === index
                ? h("input", {
                  type: "text",
                  className: "query-tab-name-input",
                  value: this.state.editingTabName,
                  onChange: e => this.setState({editingTabName: e.target.value}),
                  onBlur: e => this.onTabNameSubmit(e, index),
                  onKeyPress: e => {
                    if (e.key === "Enter") {
                      this.onTabNameSubmit(e, index);
                    }
                  },
                  onKeyDown: e => {
                    if (e.key === "Escape") {
                      this.setState({
                        editingTabIndex: -1,
                        editingTabName: ""
                      });
                    }
                    e.stopPropagation();
                  },
                  autoFocus: true,
                  onClick: e => e.stopPropagation()
                })
                : h("span", {
                  className: "query-tab-name",
                  onDoubleClick: e => this.onTabNameEdit(e, index),
                  title: "Double-click to edit tab name"
                }, tab.name),
              h("span", {
                className: "query-tab-close",
                onClick: e => this.onRemoveTab(e, index),
                title: "Close tab"
              }, "×")
              )
            ),
            h("div", {
              className: "add-tab-button",
              onClick: this.onAddTab,
              title: "Add new query tab"
            }, "+")
            ),
            h("div", {className: "query-editor"},
              h("pre", {className: "query-highlight", ref: "queryHighlight", "aria-hidden": "true"},
                h("code", {className: "language-sql", ref: "queryHighlightCode"})
              ),
              h("textarea", {
                id: "query",
                ref: "query",
                spellCheck: false,
                style: {maxHeight: (model.winInnerHeight - 200) + "px"},
                onChange: this.onQueryInput
              })
            ),
            h("div", {className: "autocomplete-box" + (showSuggestions && model.expandAutocomplete ? " expanded" : "")},
              h("div", {className: "autocomplete-header"},
                h("span", {className: "slds-m-left_xx-small"}, visibleTitle),
                h("ul", {className: "slds-button-group-row flex-right"},
                  h("li", {className: "slds-button-group-item slds-m-right_x-small"},
                    h("div", {className: "slds-radio_button-group", role: "radiogroup", "aria-label": "Query API"},
                      apiModeOptions.map(option =>
                        h("span", {key: option.value, className: "slds-button slds-radio_button", title: option.title},
                          h("input", {
                            type: "radio",
                            name: "query-api-mode",
                            id: `query-api-mode-${option.value}`,
                            value: option.value,
                            tabIndex: 1,
                            checked: model.queryApiMode === option.value,
                            onChange: this.onQueryApiModeChange
                          }),
                          h("label", {className: "slds-radio_button__label", htmlFor: `query-api-mode-${option.value}`},
                            h("span", {className: "slds-radio_faux"}, option.label)
                          )
                        )
                      )
                    )
                  ),
                  h("li", {className: "slds-button-group-item"},
                    h("button", {
                      tabIndex: 2,
                      disabled: model.isBulk() ? model.isBulkJobRunning() : model.isWorking,
                      onClick: this.onExport,
                      title: "Ctrl+Enter / F5",
                      className: "slds-button slds-button_brand"
                    }, "Run Export")
                  ),
                  h("li", {className: "slds-button-group-item"},
                    h("button", {tabIndex: 3, type: "button", disabled: isQueryEmpty, onClick: this.saveFlow.open, title: "Add query to saved history", className: "slds-button slds-button_neutral"}, "Save Query")
                  ),
                  h("li", {className: "slds-button-group-item"},
                    isOptionEnabled("export-query", this.state.hideButtonsOption) ? h("button", {tabIndex: 4, onClick: this.onCopyQuery, title: "Copy query url", className: "slds-button slds-button_neutral copy-id"}, "Export Query") : null
                  ),
                  h("li", {className: "slds-button-group-item"},
                    h("button", {tabIndex: 5, onClick: this.onQueryPlan, title: "Run Query Plan", className: "slds-button slds-button_neutral"}, "Query Plan")
                  ),
                  h("li", {className: "slds-button-group-item"},
                    h("a", {tabIndex: 6, className: "slds-button slds-button_neutral", hidden: !model.autocompleteResults.sobjectName, href: model.showDescribeUrl(), target: "_blank", title: "Show field info for the " + model.autocompleteResults.sobjectName + " object"}, model.autocompleteResults.sobjectName + " Field Info")
                  ),
                  h("li", {className: "slds-button-group-item"},
                    h("div", {className: "slds-dropdown-trigger"},
                      h("button", {tabIndex: 7, href: "#", className: showSuggestions && model.expandAutocomplete ? "slds-button slds-button_icon slds-button_icon-more toggle contract" : "slds-button slds-button_icon slds-button_icon-more toggle expand", onClick: this.onToggleExpand, title: "Show all suggestions or only the first line"},
                        h("div", {className: "button-icon"}),
                        h("div", {className: "button-toggle-icon"})
                      )
                    ))
                ),
              ),
              visibleSuggestions.length > 0 && h("div", {className: "autocomplete-results slds-m-top_small"},
                visibleSuggestions.map(r => (
                  h("span", {className: "slds-pill slds-pill_link slds-m-vertical_xxx-small", key: r.value},
                    h("span", {className: "slds-pill__icon_container " + r.autocompleteType + " " + r.dataType},
                      h("span", {className: "sfir-autocomplete-icon"})
                    ),
                    h("a", {tabIndex: 0, title: r.title, onClick: e => { e.preventDefault(); model.autocompleteClick(r); model.didUpdate(); }, href: "#", className: "slds-pill__action slds-p-right_x-small"},
                      h("span", {className: "slds-pill__label field-suggestions-label"}, r.value)
                    )
                  )))
              ),
            ),
            !model.showHelp ? null : h("div", {className: "slds-box slds-theme_info slds-m-top_medium"},
              h("h3", {className: "slds-text-heading_small slds-m-bottom_small"}, "Export Help"),
              h("p", {className: "slds-m-bottom_x-small"}, "Use for quick one-off data exports. Enter a ",
                h("a", {href: "https://developer.salesforce.com/docs/atlas.en-us.soql_sosl.meta/soql_sosl/sforce_api_calls_soql.htm", target: "_blank"}, "SOQL"),
                h("a", {href: "https://developer.salesforce.com/docs/atlas.en-us.soql_sosl.meta/soql_sosl/sforce_api_calls_sosl.htm", target: "_blank"}, ", SOSL "),
                h("a", {href: "https://developer.salesforce.com/docs/platform/graphql/guide/query-record-examples.html", target: "_blank"}, ", GraphQL"),
                " query in the box above and press Export."
              ),
              h("p", {className: "slds-m-bottom_x-small"}, "Press Ctrl+Space to insert all field name autosuggestions or to load suggestions for field values."),
              h("p", {className: "slds-m-bottom_x-small"}, "Press Ctrl+Enter or F5 to execute the export."),
              h("p", {}, "Those shortcuts can be customized in chrome://extensions/shortcuts"),
              h("p", {className: "slds-m-bottom_x-small"}, "Supports the full SOQL language. The columns in the CSV output depend on the returned data. Using subqueries may cause the output to grow rapidly."),
              h("p", {className: "slds-m-bottom_x-small"}, "For large result sets, pick Bulk API 2.0. The query then runs asynchronously on Salesforce and the result is downloaded straight to a CSV file instead of being rendered into the table, which is what usually freezes the tab. The job keeps running if you close or reload this page, and is picked back up when you return. Threads do not apply, since Salesforce parallelises bulk queries server-side.")
            ),
            h("div", {hidden: !model.showAI},
              h("h3", {className: "slds-text-heading_small slds-m-top_medium slds-m-left_xxx-small"}, "Agentforce SOQL query builder"),
              h("p", {className: "slds-m-bottom_xx-small slds-m-left_xxx-small"}, "Enter a description of the SOQL you want to be generated"),
              h("textarea", {id: "prompt", ref: "prompt"}),
              h("div", {className: "slds-text-align_right slds-m-top_small"},
                h("button", {tabIndex: 1, onClick: this.onGenerateSoql, title: "Generate SOQL", className: "slds-button slds-button_brand"}, "Generate SOQL")
              )
            )
          )),
        this.renderBulkPanel(model),
        h(
          "div",
          {
            className: "slds-card slds-m-horizontal_medium slds-m-bottom_medium",
            id: "result-area",
            style: {
              flex: "1 1 0",
              minHeight: "110px",
              display: "flex",
              flexDirection: "column"
            }
          },
          h("div", {className: "slds-card__body slds-card__body_inner", style: {flex: "1 1 0", minHeight: 0, display: "flex", flexDirection: "column"}},
            h("div", {className: "result-bar"},
              h("h3", {className: "slds-text-heading_small"}, "Export Result"),
              h("div", {className: "slds-button-group slds-m-left_small"},
                h("button", {className: "slds-button slds-button_neutral", disabled: !model.canCopy() || model.isResultTableHidden(), onClick: this.onCopyAsExcel, title: "Copy exported data to clipboard for pasting into Excel or similar"}, "Copy (Excel)"),
                h("button", {className: "slds-button slds-button_neutral", disabled: !model.canCopy() || model.isResultTableHidden(), onClick: this.onCopyAsCsv, title: "Copy exported data to clipboard for saving as a CSV file"}, "Copy (CSV)"),
                h("button", {className: "slds-button slds-button_neutral", disabled: !model.canCopy() || model.isResultTableHidden(), onClick: this.onCopyAsJson, title: "Copy raw API output to clipboard"}, "Copy (JSON)"),
                h("button", {className: "slds-button slds-button_neutral", disabled: !model.canCopy() || model.isResultTableHidden(), onClick: this.onDownloadAsCsv, title: "Download as a CSV file"},
                  h("svg", {className: "slds-button__icon"},
                    h("use", {xlinkHref: "symbols.svg#download"})
                  )
                ),
                h("button", {className: "slds-button slds-button_neutral", disabled: !model.canCopy() || model.isResultTableHidden(), onClick: this.onPrefHideRelationsChange, title: `${model.prefHideRelations ? "Show" : "Hide"} Object Columns`},
                  h("svg", {className: `slds-button__icon ${model.prefHideRelations ? "" : "disabled"}`},
                    h("use", {xlinkHref: "symbols.svg#hide"})
                  )
                ),
                isOptionEnabled("delete", this.state.hideButtonsOption)
                  ? h("button", {className: "slds-button slds-button_destructive delete-btn", disabled: !model.canDelete() || model.isResultTableHidden(), onClick: this.onDeleteRecords, title: "Open the 'Data Import' page with preloaded records to delete (< 20k records). 'Id' field needs to be queried"}, "Delete Records") : null,
              ),
              model.exportedData && model.exportedData.table[0]?.length > 0 && !model.exportError && !model.isResultTableHidden() ? h("div", {className: "slds-form-element"},
                h("div", {className: "slds-form-element__control slds-input-has-icon slds-input-has-icon_left slds-m-left_small slds-button-group"},
                  h("input", {
                    className: "slds-input slds-button slds-m-around_none",
                    placeholder: model.filterColumns?.length > 0
                      ? `Filter by (${model.filterColumns.length})`
                      : "Filter",
                    type: "search",
                    value: model.resultsFilter,
                    onInput: this.onResultsFilterInput
                  }),
                  h("button", {className: "toggle expand slds-button slds-button_neutral" + (this.state.isDropdownOpen ? " contract" : " expand"), title: "Show More Filters", disabled: !model.exportedData, onClick: () => this.setState({isDropdownOpen: !this.state.isDropdownOpen})}, h("div", {className: "button-toggle-icon"})),
                  this.state.isDropdownOpen && h("div", {className: "dropdown-menu"},
                    model.exportedData?.table[0]
                      ?.filter(column => column !== "_")
                      .map(column =>
                        h("div", {
                          key: column,
                          className: `dropdown-item ${model.filterColumns?.includes(column) ? "selected" : ""}`,
                          onClick: () => {
                            if (model.filterColumns?.includes(column)) {
                              model.filterColumns = model.filterColumns.filter(c => c !== column);
                            } else {
                              model.filterColumns = [...(model.filterColumns || []), column];
                            }
                            model.setResultsFilter(model.resultsFilter);
                            this.setState({}); // Trigger re-render
                          }
                        },
                        h("input", {
                          type: "checkbox",
                          checked: model.filterColumns?.includes(column) || false,
                          readOnly: true
                        }),
                        column
                        )
                      )
                  )
                )
              ) : null,
              h("span", {className: "result-status flex-right"},
                h("span", {className: `slds-badge slds-theme_${model.exportError ? "error" : "success"}`}, model.exportStatus),
                perf && h("span", {className: "result-info", title: perf.batchStats}, perf.text),
                h("button", {className: "slds-button slds-button_destructive slds-m-left_small", disabled: !model.isWorking || model.isBulk(), onClick: this.onStopExport}, "Stop")
              ),
            ),
            h("textarea", {
              className: "slds-box slds-theme_error",
              readOnly: true,
              value: nullToEmptyString(model.exportError),
              hidden: model.exportError == null,
              style: {flex: "1 1 0", minHeight: 0, resize: "none"}
            }),
            h("div", {
              className: "slds-text-body_small slds-text-color_weak slds-p-around_medium",
              hidden: !model.isResultTableHidden() || model.exportError != null
            }, model.bulkJob || this.state.bulkPanelOpen
              ? "Bulk API 2.0 downloads the result as a CSV file rather than rendering it here. Use the panel above to track the job."
              : "Bulk API 2.0 downloads the result as a CSV file rather than rendering it here. Run a query to track the job, or use the Bulk API panel button in the header to view past jobs."),
            h("div", {
              ref: "scroller",
              hidden: model.exportError != null || model.isResultTableHidden(),
              style: {flex: "1 1 0", minHeight: 0, maxHeight: "100%", overflowY: "auto"}
            }
            )
          )
        ),
        this.state.contextMenu && h("div", {
          className: "context-menu-overlay",
          style: {position: "fixed", top: 0, left: 0, right: 0, bottom: 0, zIndex: 1000},
          onClick: this.onCloseContextMenu,
          onContextMenu: this.onOverlayContextMenu
        }),
        this.state.contextMenu && h("div", {
          className: "slds-dropdown slds-dropdown_left slds-dropdown_small",
          style: {position: "fixed", top: this.state.contextMenu.y, left: this.state.contextMenu.x, zIndex: 3000}
        },
        h("ul", {className: "slds-dropdown__list", role: "menu"},
          h("li", {className: "slds-dropdown__item", role: "presentation"},
            h("a", {href: "#", role: "menuitem", tabIndex: "-1", onClick: (e) => { e.preventDefault(); this.onRemoveTab(e, this.state.contextMenu.index); this.onCloseContextMenu(); }},
              h("span", {className: "slds-truncate", title: "Close"}, "Close")
            )
          ),
          h("li", {className: "slds-dropdown__item", role: "presentation"},
            h("a", {href: "#", role: "menuitem", tabIndex: "-1", onClick: (e) => { e.preventDefault(); this.onRemoveOtherTabs(); }},
              h("span", {className: "slds-truncate", title: "Close Others"}, "Close Others")
            )
          ),
          h("li", {className: "slds-dropdown__item", role: "presentation"},
            h("a", {href: "#", role: "menuitem", tabIndex: "-1", onClick: (e) => { e.preventDefault(); this.onRemoveRightTabs(); }},
              h("span", {className: "slds-truncate", title: "Close to the Right"}, "Close to the Right")
            )
          ),
          h("li", {className: "slds-dropdown__item", role: "presentation"},
            h("a", {href: "#", role: "menuitem", tabIndex: "-1", onClick: (e) => { e.preventDefault(); this.onRemoveAllTabs(); }},
              h("span", {className: "slds-truncate", title: "Close All"}, "Close All")
            )
          )
        )
        )
      )
    );
  }
}

{

  let args = new URLSearchParams(location.search);
  let sfHost = args.get("host");
  let hash = new URLSearchParams(location.hash); //User-agent OAuth flow
  if (!sfHost && hash) {
    sfHost = decodeURIComponent(hash.get("instance_url")).replace(/^https?:\/\//i, "");
  }
  initButton(sfHost, true);
  sfConn.getSession(sfHost).then(() => {

    let root = document.getElementById("root");
    let model = new Model({sfHost, args});
    model.reactCallback = cb => {
      ReactDOM.render(h(App, {model}), root, cb);
    };

    // Update host and sfLink after session is established (for OAuth redirect case)
    if (sfConn.instanceHostname && model.sfHost !== sfConn.instanceHostname) {
      model.sfHost = sfConn.instanceHostname;
      model.sfLink = "https://" + sfConn.instanceHostname;
      model.orgName = model.sfHost.split(".")[0]?.toUpperCase() || "";
    }

    ReactDOM.render(h(App, {model}), root);
  });

}

/**
 * Removes the header row from paginated Bulk 2.0 CSV results.
 * Safe to cut at the first newline since field names never contain them.
 */
function stripCsvHeaderRow(csv) {
  const firstBreak = csv.indexOf("\n");
  return firstBreak === -1 ? "" : csv.slice(firstBreak + 1);
}

/**
 * Fast, read-only preview of the first CSV rows.
 * Skips parsing gracefully if the arbitrary cut lands inside a quoted newline.
 */
function buildCsvPreview(csv, rowLimit = 20) {
  let cut = -1;
  for (let i = 0; i <= rowLimit; i++) {
    const next = csv.indexOf("\n", cut + 1);
    if (next === -1) {
      cut = -1;
      break;
    }
    cut = next;
  }
  const head = cut === -1 ? csv : csv.slice(0, cut);
  try {
    const rows = csvParse(head, ",");
    return rows.length > 1 ? {header: rows[0], rows: rows.slice(1)} : null;
  } catch {
    return null;
  }
}

function getSeparator() {
  let separator = ",";
  if (localStorage.getItem("csvSeparator")) {
    separator = localStorage.getItem("csvSeparator");
  }
  return separator;
}

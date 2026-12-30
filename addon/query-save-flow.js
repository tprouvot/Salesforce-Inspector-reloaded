/* global React */
import {SaveQueryModal} from "./components/SearchCombobox.js";
import Toast from "./components/Toast.js";

let h = React.createElement;

const TOAST_DURATION_MS = 2000;

/**
 * Holds the toast shown by a page model and clears it after a short delay.
 * The page renders `toast` when it is set and calls `didUpdate` through `onChange`.
 */
export class ToastController {
  constructor(onChange) {
    this.onChange = onChange;
    this.toast = null;
    this.timeout = null;
  }

  show(variant, title, message) {
    clearTimeout(this.timeout);
    this.toast = {variant, title, message};
    this.onChange();
    this.timeout = setTimeout(() => {
      this.toast = null;
      this.timeout = null;
      this.onChange();
    }, TOAST_DURATION_MS);
  }

  close() {
    clearTimeout(this.timeout);
    this.timeout = null;
    this.toast = null;
    this.onChange();
  }
}

/**
 * What Data Export and REST Explorer share around saving and deleting query history entries:
 * the Save Query modal, its confirmation toast and the delete handlers of the query toolbar.
 *
 * `page` is the page's React component. It must keep `isSaveModalOpen` in its state and
 * receive a `model` prop with `queryHistory`, `savedHistory`, `queryName`, `setQueryName`,
 * `addToHistory` and `toaster`.
 *
 * @param {React.Component} page
 * @param {{noun: string, isEmpty: function(object): boolean}} options `noun` is how the page
 *   calls a saved entry ("query" or "request"); `isEmpty` tells whether there is nothing to save yet.
 */
export class SaveQueryFlow {
  constructor(page, {noun, isEmpty}) {
    this.page = page;
    this.noun = noun;
    this.isEmpty = isEmpty;
    this.open = this.open.bind(this);
    this.confirm = this.confirm.bind(this);
    this.close = this.close.bind(this);
    this.deleteHistory = this.deleteHistory.bind(this);
    this.deleteSaved = this.deleteSaved.bind(this);
  }

  get model() {
    return this.page.props.model;
  }

  open(e) {
    e.preventDefault();
    if (this.isEmpty(this.model)) {
      return;
    }
    this.page.setState({isSaveModalOpen: true});
  }

  confirm(label) {
    const {model} = this;
    model.setQueryName(label);
    this.page.setState({isSaveModalOpen: false});
    if (model.addToHistory()) {
      model.toaster.show("success", "Saved", `${this.noun.charAt(0).toUpperCase()}${this.noun.slice(1)} saved successfully.`);
    } else {
      model.didUpdate();
    }
  }

  close() {
    this.page.setState({isSaveModalOpen: false});
  }

  deleteHistory(entry) {
    const {model} = this;
    model.queryHistory.remove(entry);
    model.didUpdate();
  }

  deleteSaved(entry) {
    if (!confirm(`Are you sure you want to remove this saved ${this.noun}?`)) {
      return;
    }
    const {model} = this;
    model.savedHistory.remove(entry);
    model.didUpdate();
  }

  /** The toast and the modal, as keyed children to include in the page's render output. */
  render() {
    const {model} = this;
    const {toast} = model.toaster;
    return [
      toast && h(Toast, {
        key: "toast",
        variant: toast.variant,
        title: toast.title,
        message: toast.message,
        onClose: () => model.toaster.close()
      }),
      h(SaveQueryModal, {
        key: "save-modal",
        isOpen: this.page.state.isSaveModalOpen,
        defaultLabel: model.queryName,
        onSave: this.confirm,
        onCancel: this.close
      })
    ];
  }
}

// Préchargé par bun test (bunfig.toml) : un DOM et une adresse qui n'est pas locale (le mode démo reste coupé).
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "https://cockpit.exemple.test/fichiers" });
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Un navigateur donne le focus au premier élément de la fenêtre à l'ouverture ; happy-dom ne le fait pas.
const showModal = HTMLDialogElement.prototype.showModal;
HTMLDialogElement.prototype.showModal = function () {
  showModal.call(this);
  this.querySelector<HTMLElement>("button, input")?.focus();
};

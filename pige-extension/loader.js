// Monde isolé de l'extension : indique à la page où trouver les données DVF/DPE embarquées.
(function set() {
  if (document.documentElement) document.documentElement.dataset.pigeBase = chrome.runtime.getURL('');
  else setTimeout(set, 10);
})();

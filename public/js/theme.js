(function () {
  'use strict';

  var STORAGE_KEY = 'epochgate-theme';

  function getPreferredTheme() {
    try {
      var saved = localStorage.getItem(STORAGE_KEY);
      if (saved === 'dark' || saved === 'light') return saved;
    } catch (_) {
      // Ignore storage errors in restricted browsing contexts.
    }
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches
      ? 'light'
      : 'dark';
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    var label = theme === 'dark' ? 'Light' : 'Dark';
    var nextMode = theme === 'dark' ? 'light' : 'dark';
    var buttons = document.querySelectorAll('[data-theme-toggle]');
    for (var i = 0; i < buttons.length; i++) {
      var btn = buttons[i];
      btn.setAttribute('aria-label', 'Switch to ' + nextMode + ' mode');
      btn.setAttribute('title', 'Switch to ' + nextMode + ' mode');
      var textEl = btn.querySelector('[data-theme-label]');
      if (textEl) textEl.textContent = label;
    }
  }

  function toggleTheme() {
    var current = document.documentElement.getAttribute('data-theme') || 'dark';
    var next = current === 'dark' ? 'light' : 'dark';
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch (_) {
      // Ignore storage errors.
    }
    applyTheme(next);
  }

  // Apply immediately in <head> before paint to avoid theme flash.
  applyTheme(getPreferredTheme());

  document.addEventListener('DOMContentLoaded', function () {
    applyTheme(document.documentElement.getAttribute('data-theme') || getPreferredTheme());
    var buttons = document.querySelectorAll('[data-theme-toggle]');
    for (var i = 0; i < buttons.length; i++) {
      buttons[i].addEventListener('click', toggleTheme);
    }
  });

  window.EpochTheme = { apply: applyTheme, toggle: toggleTheme };
})();

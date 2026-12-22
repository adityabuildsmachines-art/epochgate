(function () {
  'use strict';

  var api = window.EpochAPI;

  function safeNextPath(defaultPath) {
    var params = new URLSearchParams(window.location.search);
    var next = params.get('next');
    if (next && next.startsWith('/') && !next.startsWith('//')) {
      return next;
    }
    return defaultPath;
  }

  function initLogin() {
    var form = document.getElementById('login-form');
    if (!form) return;

    var alertEl = document.getElementById('auth-alert');
    var submitBtn = document.getElementById('login-submit');

    form.addEventListener('submit', async function (event) {
      event.preventDefault();
      api.hideAlert(alertEl);

      var email = document.getElementById('login-email').value.trim();
      var password = document.getElementById('login-password').value;

      if (!email || !password) {
        api.showAlert(alertEl, 'Please enter both email and password.', 'error');
        return;
      }

      submitBtn.disabled = true;
      var orig = submitBtn.textContent;
      submitBtn.textContent = 'Signing in...';

      try {
        var result = await api.request('/api/auth/login', {
          method: 'POST',
          body: { email: email, password: password },
        });
        var defaultDest = result.user && result.user.role === 'admin' ? '/admin' : '/dashboard';
        window.location.href = safeNextPath(defaultDest);
      } catch (err) {
        api.showAlert(alertEl, err.message || 'Sign in failed.', 'error');
        submitBtn.disabled = false;
        submitBtn.textContent = orig;
      }
    });
  }

  function initSignup() {
    var form = document.getElementById('signup-form');
    if (!form) return;

    var alertEl = document.getElementById('auth-alert');
    var submitBtn = document.getElementById('signup-submit');

    form.addEventListener('submit', async function (event) {
      event.preventDefault();
      api.hideAlert(alertEl);

      var name = document.getElementById('signup-name').value.trim();
      var email = document.getElementById('signup-email').value.trim();
      var password = document.getElementById('signup-password').value;

      if (name.length < 2) {
        api.showAlert(alertEl, 'Please enter your full name.', 'error');
        return;
      }
      if (password.length < 8) {
        api.showAlert(alertEl, 'Password must be at least 8 characters.', 'error');
        return;
      }

      submitBtn.disabled = true;
      var orig = submitBtn.textContent;
      submitBtn.textContent = 'Creating account...';

      try {
        await api.request('/api/auth/signup', {
          method: 'POST',
          body: { name: name, email: email, password: password },
        });
        window.location.href = safeNextPath('/dashboard');
      } catch (err) {
        api.showAlert(alertEl, err.message || 'Could not create account.', 'error');
        submitBtn.disabled = false;
        submitBtn.textContent = orig;
      }
    });
  }

  document.addEventListener('DOMContentLoaded', function () {
    initLogin();
    initSignup();
  });
})();

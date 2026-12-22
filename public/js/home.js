(function () {
  'use strict';

  var api = window.EpochAPI;

  var GPU_PRESETS = {
    'H200': 3.95,
    'H100 SXM': 3.10,
    'A100 80GB': 1.89,
    'L40S': 1.14,
    'A10G': 0.98,
    'L4': 0.44,
  };

  var RECOVERY_EFFICIENCY = 0.78; // Conservative share of idle GPU time recoverable via gatekeeping.

  async function hydrateNavAuth() {
    var container = document.getElementById('nav-auth-slot');
    if (!container) return;
    try {
      var data = await api.request('/api/auth/session');
      if (data && data.user) {
        var links = '';
        if (data.user.role === 'admin') {
          links += '<a class="btn btn-secondary btn-sm" href="/admin">Admin Console</a>';
        }
        links += '<a class="btn btn-primary btn-sm" href="/dashboard">Dashboard</a>';
        container.innerHTML = links;
      }
    } catch (_) {
      // Unauthenticated visitor keeps Login / Early Access buttons.
    }
  }

  function initEstimator() {
    var modelEl = document.getElementById('est-model');
    var rateEl = document.getElementById('est-rate');
    var countEl = document.getElementById('est-count');
    var hoursEl = document.getElementById('est-hours');
    var idleEl = document.getElementById('est-idle');

    if (!modelEl || !rateEl || !countEl || !hoursEl || !idleEl) return;

    var countDisplay = document.getElementById('est-count-val');
    var hoursDisplay = document.getElementById('est-hours-val');
    var idleDisplay = document.getElementById('est-idle-val');

    var monthlyOut = document.getElementById('est-monthly-spend');
    var wasteOut = document.getElementById('est-idle-waste');
    var savingsOut = document.getElementById('est-savings');
    var annualOut = document.getElementById('est-annual-savings');
    var barActive = document.getElementById('est-bar-active');
    var barIdle = document.getElementById('est-bar-idle');
    var activePctLabel = document.getElementById('est-active-pct');
    var idlePctLabel = document.getElementById('est-idle-pct');

    function recalculate() {
      var count = Math.max(1, Math.min(256, parseInt(countEl.value, 10) || 1));
      var hoursPerDay = Math.max(1, Math.min(24, parseFloat(hoursEl.value) || 1));
      var idlePct = Math.max(0, Math.min(80, parseFloat(idleEl.value) || 0));
      var rate = Math.max(0, parseFloat(rateEl.value) || 0);

      countDisplay.textContent = count + (count === 1 ? ' GPU' : ' GPUs');
      hoursDisplay.textContent = hoursPerDay + ' hrs/day';
      idleDisplay.textContent = idlePct + '%';

      var monthlyGpuHours = count * hoursPerDay * 30;
      var monthlySpend = monthlyGpuHours * rate;
      var idleWaste = monthlySpend * (idlePct / 100);
      var recoverable = idleWaste * RECOVERY_EFFICIENCY;

      monthlyOut.textContent = api.formatCurrency(monthlySpend, 0);
      wasteOut.textContent = api.formatCurrency(idleWaste, 0);
      savingsOut.textContent = api.formatCurrency(recoverable, 0);
      annualOut.textContent = api.formatCurrency(recoverable * 12, 0) + ' / yr projected';

      var activePct = Math.max(0, 100 - idlePct);
      barActive.style.width = activePct + '%';
      barIdle.style.width = idlePct + '%';
      activePctLabel.textContent = 'Productive compute: ' + activePct + '%';
      idlePctLabel.textContent = 'Idle waste: ' + idlePct + '%';
    }

    modelEl.addEventListener('change', function () {
      var preset = GPU_PRESETS[modelEl.value];
      if (typeof preset === 'number') {
        rateEl.value = preset.toFixed(2);
      }
      recalculate();
    });

    [rateEl, countEl, hoursEl, idleEl].forEach(function (el) {
      el.addEventListener('input', recalculate);
      el.addEventListener('change', recalculate);
    });

    recalculate();
  }

  function initWaitlistForm() {
    var form = document.getElementById('waitlist-form');
    if (!form) return;

    var alertEl = document.getElementById('waitlist-alert');
    var submitBtn = document.getElementById('waitlist-submit');

    form.addEventListener('submit', async function (event) {
      event.preventDefault();
      api.hideAlert(alertEl);

      var name = document.getElementById('wl-name').value.trim();
      var email = document.getElementById('wl-email').value.trim();
      var company = document.getElementById('wl-company').value.trim();
      var message = document.getElementById('wl-message').value.trim();

      if (!name || !email) {
        api.showAlert(alertEl, 'Please provide your name and work email.', 'error');
        return;
      }

      submitBtn.disabled = true;
      var originalLabel = submitBtn.textContent;
      submitBtn.textContent = 'Submitting...';

      try {
        var result = await api.request('/api/inquiries', {
          method: 'POST',
          body: { name: name, email: email, company: company, message: message },
        });
        form.reset();
        var refId = result && result.inquiry ? result.inquiry.id : '';
        api.showAlert(
          alertEl,
          'Early access request received' + (refId ? ' (Ref #' + refId + ')' : '') + '. Saved to EpochGate validation queue.',
          'success'
        );
      } catch (err) {
        api.showAlert(alertEl, err.message || 'Unable to submit request. Please try again.', 'error');
      } finally {
        submitBtn.disabled = false;
        submitBtn.textContent = originalLabel;
      }
    });
  }

  document.addEventListener('DOMContentLoaded', function () {
    hydrateNavAuth();
    initEstimator();
    initWaitlistForm();
  });
})();

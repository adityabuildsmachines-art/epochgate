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

  var RECOVERY_EFFICIENCY = 0.78;

  var SIM_SCENARIOS = {
    zombie: {
      jobName: 'eval-sandbox-night',
      severity: 'High',
      severityClass: 'badge-high',
      classification: 'Idle Zombie',
      warning: 'WARNING: GPU utilization held at 2.4% for 6h 42m after evaluation finished. Checkpoint verified.',
      disruptable: 54.43,
      avoidable: 308.45,
      note: '85% safely avoidable · 15% disruptable risk window',
      terminateOutcome: 'Approved Terminate: Reclaims ~$308.45 avoidable spend with minimal disruption ($54.43 buffer).',
      keepOutcome: 'Keep Running: Workload preserved at operator request. Logged to SQLite checkpoint history.',
    },
    sweep: {
      jobName: 'sweep-lr-grid-v3',
      severity: 'Critical',
      severityClass: 'badge-critical',
      classification: 'Runaway Sweep',
      warning: 'WARNING: Distributed hyperparameter sweep (16 × H100) exceeded baseline runtime by 4.2h with plateaued loss.',
      disruptable: 416.64,
      avoidable: 773.76,
      note: '65% avoidable runaway compute · 35% disruptable partial trial state',
      terminateOutcome: 'Approved Terminate: Halts runaway sweep, recovering ~$773.76 while flagging $416.64 partial trial risk.',
      keepOutcome: 'Keep Running: Allowed sweep to continue past human checkpoint. Re-evaluation scheduled.',
    },
    drift: {
      jobName: 'train-llm-v4-east',
      severity: 'Medium',
      severityClass: 'badge-medium',
      classification: 'Checkpoint Drift',
      warning: 'WARNING: Last saved checkpoint is 95 minutes old; terminating now risks losing active epoch progress.',
      disruptable: 476.16,
      avoidable: 119.04,
      note: '20% avoidable · 80% disruptable due to stale checkpoint',
      terminateOutcome: 'Approved Terminate (Caution): Forced stop saves $119.04 but exposes $476.16 of uncheckpointed epoch work.',
      keepOutcome: 'Keep Running (Recommended): Protected active training epoch until next checkpoint commit.',
    },
  };

  async function hydrateNavAuth() {
    var container = document.getElementById('nav-auth-slot');
    if (!container) return;
    try {
      var data = await api.request('/api/auth/session');
      if (data && data.user) {
        var links = '';
        if (data.user.role === 'admin') {
          links += '<a class="btn btn-cyan btn-sm" href="/admin">Admin Console</a>';
        }
        links += '<a class="btn btn-primary btn-sm" href="/dashboard">Dashboard</a>';
        container.innerHTML = links;
      }
    } catch (_) {
      // Unauthenticated visitor keeps Login / Get Access buttons.
    }
  }

  async function hydratePresentations() {
    var grid = document.getElementById('presentations-grid');
    if (!grid) return;

    try {
      var data = await api.request('/api/presentations');
      var items = (data && data.presentations) || [];
      if (items.length === 0) {
        grid.innerHTML =
          '<article class="presentation-card">' +
          '<div class="presentation-top"><span class="presentation-stage">Presentations</span></div>' +
          '<h4>No stage entries yet</h4>' +
          '<p>Add Hackathon and Pitch Stage appearances from the Admin Console.</p>' +
          '</article>';
        return;
      }

      grid.innerHTML = items.map(function (item) {
        var badge = item.status_badge ? '<span class="badge badge-new">' + api.escapeHtml(item.status_badge) + '</span>' : '';
        var metaLeft = item.date_label ? api.escapeHtml(item.date_label) : 'Date TBD';
        var metaRight = item.location ? api.escapeHtml(item.location) : 'Location TBD';
        return (
          '<article class="presentation-card">' +
          '<div class="presentation-top">' +
          '<span class="presentation-stage">' + api.escapeHtml(item.stage_type) + '</span>' +
          badge +
          '</div>' +
          '<h4>' + api.escapeHtml(item.event_name) + '</h4>' +
          '<p>' + api.escapeHtml(item.summary || 'EpochGate showcase presentation by The 6th Draft.') + '</p>' +
          '<div class="presentation-meta">' +
          '<span>' + metaLeft + '</span>' +
          '<span>' + metaRight + '</span>' +
          '</div>' +
          '</article>'
        );
      }).join('');
    } catch (_) {
      // Keep fallback message gracefully.
    }
  }

  function initGovernanceSimulator() {
    var selectEl = document.getElementById('sim-scenario');
    var btnTerminate = document.getElementById('sim-btn-terminate');
    var btnKeep = document.getElementById('sim-btn-keep');
    if (!selectEl || !btnTerminate || !btnKeep) return;

    var jobEl = document.getElementById('sim-job-name');
    var sevEl = document.getElementById('sim-severity');
    var clsEl = document.getElementById('sim-classification');
    var warnEl = document.getElementById('sim-warning');
    var statusEl = document.getElementById('sim-decision-status');
    var disEl = document.getElementById('sim-disruptable');
    var avoEl = document.getElementById('sim-avoidable');
    var barDis = document.getElementById('sim-bar-disrupt');
    var barAvo = document.getElementById('sim-bar-avoid');
    var noteEl = document.getElementById('sim-cost-note');

    function renderScenario(key) {
      var s = SIM_SCENARIOS[key] || SIM_SCENARIOS.zombie;
      jobEl.textContent = s.jobName;
      sevEl.textContent = s.severity;
      sevEl.className = 'badge ' + s.severityClass;
      clsEl.textContent = s.classification;
      warnEl.textContent = s.warning;
      disEl.textContent = api.formatCurrency(s.disruptable, 2);
      avoEl.textContent = api.formatCurrency(s.avoidable, 2);

      var total = s.disruptable + s.avoidable;
      var disPct = total > 0 ? Math.round((s.disruptable / total) * 100) : 50;
      var avoPct = 100 - disPct;
      barDis.style.width = disPct + '%';
      barAvo.style.width = avoPct + '%';
      noteEl.textContent = s.note;
      statusEl.textContent = 'Decision: Awaiting human checkpoint';
      statusEl.style.color = 'var(--accent-secondary)';
    }

    selectEl.addEventListener('change', function () {
      renderScenario(selectEl.value);
    });

    btnTerminate.addEventListener('click', function () {
      var s = SIM_SCENARIOS[selectEl.value] || SIM_SCENARIOS.zombie;
      statusEl.textContent = s.terminateOutcome;
      statusEl.style.color = 'var(--status-danger)';
    });

    btnKeep.addEventListener('click', function () {
      var s = SIM_SCENARIOS[selectEl.value] || SIM_SCENARIOS.zombie;
      statusEl.textContent = s.keepOutcome;
      statusEl.style.color = 'var(--accent)';
    });

    renderScenario(selectEl.value);
  }

  function initEstimator() {
    var modelEl = document.getElementById('est-model');
    var rateEl = document.getElementById('est-rate');
    var countEl = document.getElementById('est-count');
    var hoursEl = document.getElementById('est-hours');
    var idleEl = document.getElementById('est-idle');
    var shareEl = document.getElementById('est-share');

    if (!modelEl || !rateEl || !countEl || !hoursEl || !idleEl) return;

    var countDisplay = document.getElementById('est-count-val');
    var hoursDisplay = document.getElementById('est-hours-val');
    var idleDisplay = document.getElementById('est-idle-val');
    var shareDisplay = document.getElementById('est-share-val');

    var monthlyOut = document.getElementById('est-monthly-spend');
    var disruptableOut = document.getElementById('est-disruptable');
    var savingsOut = document.getElementById('est-savings');
    var annualOut = document.getElementById('est-annual-savings');
    var barActive = document.getElementById('est-bar-active');
    var barIdle = document.getElementById('est-bar-idle');
    var activePctLabel = document.getElementById('est-active-pct');
    var idlePctLabel = document.getElementById('est-idle-pct');
    var hybridNote = document.getElementById('est-hybrid-note');

    function recalculate() {
      var count = Math.max(1, Math.min(256, parseInt(countEl.value, 10) || 1));
      var hoursPerDay = Math.max(1, Math.min(24, parseFloat(hoursEl.value) || 1));
      var idlePct = Math.max(0, Math.min(80, parseFloat(idleEl.value) || 0));
      var rate = Math.max(0, parseFloat(rateEl.value) || 0);
      var sharePct = shareEl ? Math.max(5, Math.min(35, parseFloat(shareEl.value) || 15)) : 15;

      countDisplay.textContent = count + (count === 1 ? ' GPU' : ' GPUs');
      hoursDisplay.textContent = hoursPerDay + ' hrs/day';
      idleDisplay.textContent = idlePct + '%';
      if (shareDisplay) shareDisplay.textContent = sharePct + '%';

      var monthlyGpuHours = count * hoursPerDay * 30;
      var monthlySpend = monthlyGpuHours * rate;
      var idleWaste = monthlySpend * (idlePct / 100);
      var avoidable = idleWaste * RECOVERY_EFFICIENCY;
      var disruptable = Math.max(0, idleWaste - avoidable);
      var shareComponent = avoidable * (sharePct / 100);

      monthlyOut.textContent = api.formatCurrency(monthlySpend, 0);
      if (disruptableOut) disruptableOut.textContent = api.formatCurrency(disruptable, 0);
      savingsOut.textContent = api.formatCurrency(avoidable, 0);
      annualOut.textContent = api.formatCurrency(avoidable * 12, 0) + ' / yr recoverable';

      var activePct = Math.max(0, 100 - idlePct);
      barActive.style.width = activePct + '%';
      barIdle.style.width = idlePct + '%';
      activePctLabel.textContent = 'Productive compute: ' + activePct + '%';
      idlePctLabel.textContent = 'Idle waste: ' + idlePct + '%';

      if (hybridNote) {
        hybridNote.textContent =
          'Illustrative share component: ' +
          api.formatCurrency(shareComponent, 0) +
          '/mo (' + sharePct + '% of avoidable) + custom monthly base fee.';
      }
    }

    modelEl.addEventListener('change', function () {
      var preset = GPU_PRESETS[modelEl.value];
      if (typeof preset === 'number') {
        rateEl.value = preset.toFixed(2);
      }
      recalculate();
    });

    [rateEl, countEl, hoursEl, idleEl, shareEl].forEach(function (el) {
      if (!el) return;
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
          'Early access request received' + (refId ? ' (Ref #' + refId + ')' : '') + '. Saved to EpochGate SQLite queue.',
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
    hydratePresentations();
    initGovernanceSimulator();
    initEstimator();
    initWaitlistForm();
  });
})();

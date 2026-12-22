(function () {
  'use strict';

  var api = window.EpochAPI;

  var RATE_SUGGESTIONS = {
    'H200': 3.95,
    'H100 SXM': 3.10,
    'H100': 2.85,
    'A100 80GB': 1.89,
    'A100': 1.65,
    'L40S': 1.14,
    'A10G': 0.98,
    'L4': 0.44,
    'T4': 0.35,
  };

  var STATUSES = ['Running', 'Idle', 'Paused', 'Completed'];

  var statusFilterEl;
  var modelFilterEl;
  var tbodyEl;
  var alertEl;

  function statusBadgeClass(status) {
    return 'badge badge-' + String(status || '').toLowerCase();
  }

  function renderSummary(summary) {
    if (!summary) return;
    document.getElementById('kpi-hours').textContent = api.formatNumber(summary.totalGpuHours, 1) + ' hrs';
    document.getElementById('kpi-hours-sub').textContent = api.formatNumber(summary.runtimeHours, 1) + ' runtime hrs logged';

    document.getElementById('kpi-spend').textContent = api.formatCurrency(summary.estimatedMonthlySpend, 2);
    document.getElementById('kpi-spend-sub').textContent = api.formatCurrency(summary.activeHourlyBurn, 2) + '/hr active burn';

    document.getElementById('kpi-active').textContent = String(summary.activeJobs);
    document.getElementById('kpi-active-sub').textContent =
      summary.runningJobs + ' running · ' + summary.totalJobs + ' total';

    document.getElementById('kpi-idle').textContent = api.formatCurrency(summary.idleSpendAtRisk, 2);
    document.getElementById('kpi-idle-sub').textContent =
      summary.idleJobs + (summary.idleJobs === 1 ? ' idle workload flagged' : ' idle workloads flagged');
  }

  function renderJobsTable(jobs) {
    if (!tbodyEl) return;
    if (!jobs || jobs.length === 0) {
      tbodyEl.innerHTML =
        '<tr><td colspan="8"><div class="empty-state">' +
        '<strong>No GPU workloads logged</strong>' +
        'Log your first cluster job above to track compute hours, spend, and idle waste.' +
        '</div></td></tr>';
      return;
    }

    var rows = jobs.map(function (job) {
      var options = STATUSES.map(function (st) {
        return '<option value="' + st + '"' + (st === job.status ? ' selected' : '') + '>' + st + '</option>';
      }).join('');

      return (
        '<tr data-job-id="' + Number(job.id) + '">' +
        '<td><strong>' + api.escapeHtml(job.job_name) + '</strong>' +
          '<div class="subtle mono" style="font-size:11px;margin-top:2px;">#' + Number(job.id) + ' · ' + api.formatDate(job.created_at) + '</div></td>' +
        '<td class="mono">' + api.escapeHtml(job.gpu_model) + '</td>' +
        '<td class="mono">' + Number(job.gpu_count) + '</td>' +
        '<td class="mono">' + api.formatNumber(job.hours_used, 1) + '</td>' +
        '<td class="mono">' + api.formatCurrency(job.hourly_rate, 2) + '</td>' +
        '<td class="mono"><strong>' + api.formatCurrency(job.estimated_cost, 2) + '</strong></td>' +
        '<td>' +
          '<div style="display:flex;align-items:center;gap:8px;">' +
            '<span class="' + statusBadgeClass(job.status) + '">' + api.escapeHtml(job.status) + '</span>' +
            '<select class="select select-sm mono" data-status-select="' + Number(job.id) + '" aria-label="Change status for ' + api.escapeHtml(job.job_name) + '">' +
              options +
            '</select>' +
          '</div>' +
        '</td>' +
        '<td style="text-align:right;">' +
          '<button type="button" class="btn btn-danger btn-sm" data-delete-job="' + Number(job.id) + '">Delete</button>' +
        '</td>' +
        '</tr>'
      );
    });

    tbodyEl.innerHTML = rows.join('');
  }

  async function loadJobs() {
    var params = new URLSearchParams();
    if (statusFilterEl && statusFilterEl.value) params.set('status', statusFilterEl.value);
    if (modelFilterEl && modelFilterEl.value) params.set('gpu_model', modelFilterEl.value);

    var qs = params.toString();
    var data = await api.request('/api/jobs' + (qs ? '?' + qs : ''));
    renderSummary(data.summary);
    renderJobsTable(data.jobs);
  }

  async function initSession() {
    try {
      var data = await api.request('/api/auth/me');
      var user = data.user;
      var chip = document.getElementById('nav-user-email');
      if (chip) chip.textContent = user.email;
      var greeting = document.getElementById('workspace-greeting');
      if (greeting) greeting.textContent = 'Signed in as ' + user.name + ' (' + user.email + ')';
      if (user.role === 'admin') {
        var adminLink = document.getElementById('nav-admin-link');
        if (adminLink) adminLink.style.display = 'inline-flex';
      }
    } catch (err) {
      if (err.status === 401) {
        window.location.href = '/login?next=/dashboard';
      }
    }
  }

  function initLogout() {
    var btn = document.getElementById('logout-btn');
    if (!btn) return;
    btn.addEventListener('click', async function () {
      try {
        await api.request('/api/auth/logout', { method: 'POST' });
      } finally {
        window.location.href = '/login';
      }
    });
  }

  function initCreateForm() {
    var form = document.getElementById('job-form');
    if (!form) return;

    var modelInput = document.getElementById('job-model');
    var rateInput = document.getElementById('job-rate');
    var submitBtn = document.getElementById('job-submit');

    modelInput.addEventListener('change', function () {
      var suggested = RATE_SUGGESTIONS[modelInput.value];
      if (typeof suggested === 'number') {
        rateInput.value = suggested.toFixed(2);
      }
    });

    form.addEventListener('submit', async function (event) {
      event.preventDefault();
      api.hideAlert(alertEl);

      var payload = {
        job_name: document.getElementById('job-name').value.trim(),
        gpu_model: modelInput.value,
        gpu_count: parseInt(document.getElementById('job-count').value, 10),
        hours_used: parseFloat(document.getElementById('job-hours').value),
        hourly_rate: parseFloat(rateInput.value),
        status: document.getElementById('job-status').value,
      };

      submitBtn.disabled = true;
      var orig = submitBtn.textContent;
      submitBtn.textContent = 'Logging...';

      try {
        await api.request('/api/jobs', { method: 'POST', body: payload });
        form.reset();
        modelInput.value = 'H100';
        rateInput.value = RATE_SUGGESTIONS['H100'].toFixed(2);
        document.getElementById('job-count').value = '8';
        document.getElementById('job-hours').value = '24';
        await loadJobs();
        api.showAlert(alertEl, 'Workload "' + payload.job_name + '" saved to SQLite.', 'success');
      } catch (err) {
        api.showAlert(alertEl, err.message || 'Unable to log workload.', 'error');
      } finally {
        submitBtn.disabled = false;
        submitBtn.textContent = orig;
      }
    });
  }

  function initTableActions() {
    if (!tbodyEl) return;

    tbodyEl.addEventListener('change', async function (event) {
      var select = event.target.closest('[data-status-select]');
      if (!select) return;
      var id = select.getAttribute('data-status-select');
      var status = select.value;

      api.hideAlert(alertEl);
      select.disabled = true;
      try {
        await api.request('/api/jobs/' + encodeURIComponent(id), {
          method: 'PATCH',
          body: { status: status },
        });
        await loadJobs();
        api.showAlert(alertEl, 'Job #' + id + ' status updated to ' + status + '.', 'success');
      } catch (err) {
        api.showAlert(alertEl, err.message || 'Unable to update status.', 'error');
      } finally {
        select.disabled = false;
      }
    });

    tbodyEl.addEventListener('click', async function (event) {
      var btn = event.target.closest('[data-delete-job]');
      if (!btn) return;
      var id = btn.getAttribute('data-delete-job');

      api.hideAlert(alertEl);
      btn.disabled = true;
      try {
        await api.request('/api/jobs/' + encodeURIComponent(id), { method: 'DELETE' });
        await loadJobs();
        api.showAlert(alertEl, 'Workload #' + id + ' removed.', 'success');
      } catch (err) {
        api.showAlert(alertEl, err.message || 'Unable to delete workload.', 'error');
        btn.disabled = false;
      }
    });
  }

  document.addEventListener('DOMContentLoaded', async function () {
    statusFilterEl = document.getElementById('filter-status');
    modelFilterEl = document.getElementById('filter-model');
    tbodyEl = document.getElementById('jobs-tbody');
    alertEl = document.getElementById('dashboard-alert');

    initLogout();
    initCreateForm();
    initTableActions();

    if (statusFilterEl) statusFilterEl.addEventListener('change', loadJobs);
    if (modelFilterEl) modelFilterEl.addEventListener('change', loadJobs);

    await initSession();
    try {
      await loadJobs();
    } catch (err) {
      api.showAlert(alertEl, err.message || 'Unable to load GPU workloads.', 'error');
    }
  });
})();

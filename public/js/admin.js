(function () {
  'use strict';

  var api = window.EpochAPI;

  var inquiriesBody;
  var usersBody;
  var governanceBody;
  var presentationsBody;
  var searchInput;
  var inquiryStatusFilter;
  var govStatusFilter;
  var alertEl;
  var searchTimer;

  var loadedFiles = [];
  var activeFileId = '';
  var currentAdminUser = null;

  function statusBadgeClass(value) {
    return 'badge badge-' + String(value || '').toLowerCase().replace(/\s+/g, '-');
  }

  function formatBytes(bytes) {
    var b = Number(bytes) || 0;
    if (b < 1024) return b + ' B';
    return (b / 1024).toFixed(1) + ' KB';
  }

  function switchTab(target) {
    document.querySelectorAll('[data-tab-target]').forEach(function (t) {
      var active = t.getAttribute('data-tab-target') === target;
      t.classList.toggle('active', active);
      t.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    document.querySelectorAll('[data-tab-panel]').forEach(function (panel) {
      panel.style.display = panel.getAttribute('data-tab-panel') === target ? 'block' : 'none';
    });
  }

  function renderStats(stats) {
    if (!stats) return;
    document.getElementById('stat-inquiries').textContent = String(stats.totalInquiries);
    document.getElementById('stat-inquiries-sub').textContent =
      String(stats.newInquiries || 0) + ' new awaiting review';

    document.getElementById('stat-pending').textContent = String(stats.pendingCheckpoints || 0);
    document.getElementById('stat-pending-sub').textContent =
      String(stats.totalGovernanceEvents || 0) + ' governance events total';

    document.getElementById('stat-avoidable').textContent = api.formatCurrency(stats.totalAvoidableCost || 0, 0);
    document.getElementById('stat-cost-sub').textContent =
      api.formatCurrency(stats.totalDisruptableCost || 0, 0) + ' disruptable protected';

    document.getElementById('stat-users').textContent = String(stats.totalUsers);
    document.getElementById('stat-spend-sub').textContent =
      String(stats.totalJobs) + ' jobs · ' + api.formatCurrency(stats.totalTrackedSpend, 0) + ' tracked';
  }

  function renderInquiries(inquiries) {
    if (!inquiriesBody) return;
    var countEl = document.getElementById('inquiries-count');
    if (countEl) countEl.textContent = inquiries.length + ' shown';

    if (!inquiries || inquiries.length === 0) {
      inquiriesBody.innerHTML =
        '<tr><td colspan="7"><div class="empty-state">' +
        '<strong>No early access requests found</strong>' +
        'Submit the Early Access form on the homepage or adjust your filters.' +
        '</div></td></tr>';
      return;
    }

    var statuses = ['New', 'Reviewing', 'Approved', 'Contacted'];
    inquiriesBody.innerHTML = inquiries.map(function (item) {
      var st = item.status || 'New';
      var opts = statuses.map(function (opt) {
        return '<option value="' + opt + '"' + (opt === st ? ' selected' : '') + '>' + opt + '</option>';
      }).join('');
      return (
        '<tr>' +
        '<td class="mono muted">#' + Number(item.id) + '</td>' +
        '<td><strong>' + api.escapeHtml(item.name) + '</strong>' +
          '<div class="mono subtle" style="font-size:11px;margin-top:2px;">' + api.formatDate(item.created_at) + '</div></td>' +
        '<td class="mono">' + api.escapeHtml(item.email) + '</td>' +
        '<td>' + (item.company ? api.escapeHtml(item.company) : '<span class="subtle">—</span>') + '</td>' +
        '<td class="td-message">' + (item.message ? api.escapeHtml(item.message) : '<span class="subtle">No notes</span>') + '</td>' +
        '<td>' +
          '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">' +
            '<span class="' + statusBadgeClass(st) + '">' + api.escapeHtml(st) + '</span>' +
            '<select class="select select-sm mono" data-inquiry-status="' + Number(item.id) + '" style="width:auto;">' + opts + '</select>' +
          '</div>' +
        '</td>' +
        '<td style="text-align:right;">' +
          '<button type="button" class="btn btn-danger btn-sm" data-delete-inquiry="' + Number(item.id) + '">Delete</button>' +
        '</td>' +
        '</tr>'
      );
    }).join('');
  }

  function renderGovernance(events) {
    if (!governanceBody) return;
    if (!events || events.length === 0) {
      governanceBody.innerHTML =
        '<tr><td colspan="5"><div class="empty-state"><strong>No governance events</strong>Queue a test event below.</div></td></tr>';
      return;
    }

    governanceBody.innerHTML = events.map(function (ev) {
      var decisionMeta = ev.decided_by
        ? '<div class="mono subtle" style="font-size:10.5px;margin-top:4px;">by ' + api.escapeHtml(ev.decided_by) + ' · ' + api.formatDate(ev.decided_at) + '</div>'
        : '';
      return (
        '<tr>' +
        '<td>' +
          '<strong class="mono">' + api.escapeHtml(ev.job_name) + '</strong>' +
          '<div class="mono subtle" style="font-size:11px;margin-top:2px;">' + Number(ev.gpu_count) + ' × ' + api.escapeHtml(ev.gpu_model) + '</div>' +
        '</td>' +
        '<td style="max-width:340px;">' +
          '<div style="display:flex;gap:6px;align-items:center;margin-bottom:5px;flex-wrap:wrap;">' +
            '<span class="' + statusBadgeClass(ev.severity) + '">' + api.escapeHtml(ev.severity) + '</span>' +
            '<span class="badge">' + api.escapeHtml(ev.classification) + '</span>' +
          '</div>' +
          '<div class="muted" style="font-size:12px;line-height:1.45;">' + api.escapeHtml(ev.warning_message) + '</div>' +
        '</td>' +
        '<td class="mono" style="white-space:nowrap;">' +
          '<div class="text-warn" style="font-size:12px;">Disruptable: ' + api.formatCurrency(ev.disruptable_cost, 2) + '</div>' +
          '<div class="text-accent" style="font-size:12px;margin-top:3px;">Avoidable: ' + api.formatCurrency(ev.avoidable_cost, 2) + '</div>' +
        '</td>' +
        '<td>' +
          '<span class="' + statusBadgeClass(ev.checkpoint_status) + '">' + api.escapeHtml(ev.checkpoint_status) + '</span>' +
          decisionMeta +
          '<div style="display:flex;gap:6px;margin-top:8px;flex-wrap:wrap;">' +
            '<button type="button" class="btn btn-danger btn-sm" data-gov-decide="Approved Terminate" data-gov-id="' + Number(ev.id) + '">Terminate</button>' +
            '<button type="button" class="btn btn-secondary btn-sm" data-gov-decide="Keep Running" data-gov-id="' + Number(ev.id) + '">Keep Running</button>' +
          '</div>' +
        '</td>' +
        '<td style="text-align:right;">' +
          '<button type="button" class="btn btn-ghost btn-sm" data-gov-delete="' + Number(ev.id) + '">Remove</button>' +
        '</td>' +
        '</tr>'
      );
    }).join('');
  }

  function renderPresentations(items) {
    if (!presentationsBody) return;
    if (!items || items.length === 0) {
      presentationsBody.innerHTML =
        '<tr><td colspan="5"><div class="empty-state"><strong>No presentations yet</strong>Add your Hackathon or Pitch Stage below.</div></td></tr>';
      return;
    }

    presentationsBody.innerHTML = items.map(function (p) {
      return (
        '<tr>' +
        '<td><span class="badge badge-new">' + api.escapeHtml(p.stage_type) + '</span>' +
          (p.status_badge ? '<div class="mono subtle" style="font-size:10px;margin-top:4px;">' + api.escapeHtml(p.status_badge) + '</div>' : '') +
        '</td>' +
        '<td><strong>' + api.escapeHtml(p.event_name) + '</strong></td>' +
        '<td class="mono" style="font-size:12px;">' +
          api.escapeHtml(p.date_label || '—') +
          '<div class="subtle" style="font-size:11px;margin-top:2px;">' + api.escapeHtml(p.location || '—') + '</div>' +
        '</td>' +
        '<td class="td-message">' + api.escapeHtml(p.summary || '—') + '</td>' +
        '<td style="text-align:right;white-space:nowrap;">' +
          '<button type="button" class="btn btn-secondary btn-sm" data-pres-edit="' + Number(p.id) + '">Edit</button> ' +
          '<button type="button" class="btn btn-danger btn-sm" data-pres-delete="' + Number(p.id) + '">Delete</button>' +
        '</td>' +
        '</tr>'
      );
    }).join('');
  }

  function renderUsers(users) {
    if (!usersBody) return;
    if (!users || users.length === 0) {
      usersBody.innerHTML =
        '<tr><td colspan="7"><div class="empty-state"><strong>No registered users</strong></div></td></tr>';
      return;
    }

    usersBody.innerHTML = users.map(function (u) {
      var roleClass = u.role === 'admin' ? 'badge badge-admin' : 'badge';
      return (
        '<tr>' +
        '<td class="mono muted">#' + Number(u.id) + '</td>' +
        '<td><strong>' + api.escapeHtml(u.name) + '</strong></td>' +
        '<td class="mono">' + api.escapeHtml(u.email) + '</td>' +
        '<td><span class="' + roleClass + '">' + api.escapeHtml(u.role) + '</span></td>' +
        '<td class="mono">' + Number(u.job_count) + '</td>' +
        '<td class="mono">' + api.formatCurrency(u.total_spend, 2) + '</td>' +
        '<td class="mono subtle">' + api.formatDate(u.created_at) + '</td>' +
        '</tr>'
      );
    }).join('');
  }

  function renderCodeAndStack(data) {
    var stackGrid = document.getElementById('stack-grid');
    if (stackGrid && data.techStack) {
      stackGrid.innerHTML = data.techStack.map(function (item, idx) {
        var cls = idx === 0 ? 'stack-card stack-card--highlight' : 'stack-card';
        return (
          '<div class="' + cls + '">' +
          '<span class="stack-layer">' + api.escapeHtml(item.layer) + '</span>' +
          '<span class="stack-tech">' + api.escapeHtml(item.tech) + '</span>' +
          '<span class="stack-detail">' + api.escapeHtml(item.detail) + '</span>' +
          '</div>'
        );
      }).join('');
    }

    loadedFiles = data.files || [];
    var tabsEl = document.getElementById('code-file-tabs');
    if (!tabsEl || loadedFiles.length === 0) return;

    if (!activeFileId) activeFileId = loadedFiles[0].id;
    tabsEl.innerHTML = loadedFiles.map(function (f) {
      var active = f.id === activeFileId ? ' active' : '';
      return '<button type="button" class="code-file-btn' + active + '" data-code-file="' + api.escapeHtml(f.id) + '">' + api.escapeHtml(f.label) + '</button>';
    }).join('');

    showActiveCodeFile();
  }

  function showActiveCodeFile() {
    var pre = document.getElementById('code-pre');
    if (!pre) return;
    var found = loadedFiles.find(function (f) { return f.id === activeFileId; }) || loadedFiles[0];
    pre.textContent = found ? found.content : '';
    document.querySelectorAll('[data-code-file]').forEach(function (btn) {
      btn.classList.toggle('active', btn.getAttribute('data-code-file') === activeFileId);
    });
  }

  function renderSystemDiag(sys) {
    if (!sys) return;
    var nodeEl = document.getElementById('diag-node');
    var envEl = document.getElementById('diag-env');
    var sizeEl = document.getElementById('diag-db-size');
    if (nodeEl) nodeEl.textContent = sys.webRuntime || '—';
    if (envEl) envEl.textContent = sys.vercelDetected ? 'Vercel (' + sys.vercelRegion + ')' : 'Local (' + sys.nodeEnv + ')';
    if (sizeEl && sys.database) sizeEl.textContent = formatBytes(sys.database.fileSizeBytes);

    var banner = document.getElementById('default-creds-banner');
    if (banner) {
      banner.style.display = sys.usingDefaultAdminPassword ? 'flex' : 'none';
    }
  }

  async function loadStats() {
    var data = await api.request('/api/admin/stats');
    renderStats(data.stats);
  }

  async function loadInquiries() {
    var params = new URLSearchParams();
    var q = searchInput ? searchInput.value.trim() : '';
    var st = inquiryStatusFilter ? inquiryStatusFilter.value : '';
    if (q) params.set('q', q);
    if (st) params.set('status', st);
    var qs = params.toString();
    var data = await api.request('/api/admin/inquiries' + (qs ? '?' + qs : ''));
    renderInquiries(data.inquiries);
  }

  async function loadGovernance() {
    var st = govStatusFilter ? govStatusFilter.value : '';
    var data = await api.request('/api/admin/governance' + (st ? '?status=' + encodeURIComponent(st) : ''));
    renderGovernance(data.events);
  }

  var cachedPresentations = [];
  async function loadPresentations() {
    var data = await api.request('/api/admin/presentations');
    cachedPresentations = data.presentations || [];
    renderPresentations(cachedPresentations);
  }

  async function loadUsers() {
    var data = await api.request('/api/admin/users');
    renderUsers(data.users);
  }

  async function loadCode() {
    var data = await api.request('/api/admin/code');
    renderCodeAndStack(data);
  }

  async function loadSystem() {
    var data = await api.request('/api/admin/system');
    renderSystemDiag(data);
  }

  function populateAccountForm(user) {
    if (!user) return;
    var nameEl = document.getElementById('acc-name');
    var emailEl = document.getElementById('acc-email');
    if (nameEl) nameEl.value = user.name || '';
    if (emailEl) emailEl.value = user.email || '';
    var chip = document.getElementById('nav-user-email');
    if (chip) chip.textContent = user.email || 'Admin';
  }

  function initTabs() {
    document.querySelectorAll('[data-tab-target]').forEach(function (tab) {
      tab.addEventListener('click', function () {
        switchTab(tab.getAttribute('data-tab-target'));
      });
    });

    var jumpBtn = document.getElementById('jump-to-account-btn');
    if (jumpBtn) {
      jumpBtn.addEventListener('click', function () {
        switchTab('account');
      });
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

  function resetPresentationForm() {
    document.getElementById('pres-edit-id').value = '';
    document.getElementById('pres-form-title').textContent = 'Add Presentation / Milestone';
    document.getElementById('pres-cancel-edit').style.display = 'none';
    document.getElementById('presentation-form').reset();
    document.getElementById('pres-badge').value = 'Presented';
  }

  document.addEventListener('DOMContentLoaded', async function () {
    inquiriesBody = document.getElementById('inquiries-tbody');
    usersBody = document.getElementById('users-tbody');
    governanceBody = document.getElementById('governance-tbody');
    presentationsBody = document.getElementById('presentations-tbody');
    searchInput = document.getElementById('inquiry-search');
    inquiryStatusFilter = document.getElementById('inquiry-status-filter');
    govStatusFilter = document.getElementById('gov-status-filter');
    alertEl = document.getElementById('admin-alert');

    initTabs();
    initLogout();

    try {
      var me = await api.request('/api/auth/me');
      if (me.user.role !== 'admin') {
        window.location.href = '/dashboard';
        return;
      }
      currentAdminUser = me.user;
      populateAccountForm(currentAdminUser);
    } catch (_) {
      window.location.href = '/login?next=/admin';
      return;
    }

    var refreshBtn = document.getElementById('admin-refresh-btn');
    if (refreshBtn) {
      refreshBtn.addEventListener('click', async function () {
        api.hideAlert(alertEl);
        await Promise.all([loadStats(), loadInquiries(), loadGovernance(), loadPresentations(), loadUsers(), loadSystem()]);
        api.showAlert(alertEl, 'Admin console refreshed from SQLite.', 'success');
      });
    }

    if (searchInput) {
      searchInput.addEventListener('input', function () {
        clearTimeout(searchTimer);
        searchTimer = setTimeout(function () {
          loadInquiries().catch(function (err) { api.showAlert(alertEl, err.message, 'error'); });
        }, 180);
      });
    }

    if (inquiryStatusFilter) {
      inquiryStatusFilter.addEventListener('change', function () {
        loadInquiries().catch(function (err) { api.showAlert(alertEl, err.message, 'error'); });
      });
    }

    if (govStatusFilter) {
      govStatusFilter.addEventListener('change', function () {
        loadGovernance().catch(function (err) { api.showAlert(alertEl, err.message, 'error'); });
      });
    }

    var clearBtn = document.getElementById('inquiry-search-clear');
    if (clearBtn) {
      clearBtn.addEventListener('click', function () {
        if (searchInput) searchInput.value = '';
        if (inquiryStatusFilter) inquiryStatusFilter.value = '';
        loadInquiries();
      });
    }

    /* Inquiries Actions */
    if (inquiriesBody) {
      inquiriesBody.addEventListener('change', async function (event) {
        var sel = event.target.closest('[data-inquiry-status]');
        if (!sel) return;
        var id = sel.getAttribute('data-inquiry-status');
        api.hideAlert(alertEl);
        sel.disabled = true;
        try {
          var res = await api.request('/api/admin/inquiries/' + encodeURIComponent(id), {
            method: 'PATCH',
            body: { status: sel.value },
          });
          if (res.stats) renderStats(res.stats);
          await loadInquiries();
          api.showAlert(alertEl, 'Inquiry #' + id + ' marked ' + sel.value + '.', 'success');
        } catch (err) {
          api.showAlert(alertEl, err.message, 'error');
        } finally {
          sel.disabled = false;
        }
      });

      inquiriesBody.addEventListener('click', async function (event) {
        var btn = event.target.closest('[data-delete-inquiry]');
        if (!btn) return;
        var id = btn.getAttribute('data-delete-inquiry');
        api.hideAlert(alertEl);
        btn.disabled = true;
        try {
          var res = await api.request('/api/admin/inquiries/' + encodeURIComponent(id), { method: 'DELETE' });
          if (res.stats) renderStats(res.stats);
          await loadInquiries();
          api.showAlert(alertEl, 'Inquiry #' + id + ' deleted.', 'success');
        } catch (err) {
          api.showAlert(alertEl, err.message, 'error');
          btn.disabled = false;
        }
      });
    }

    /* Governance Checkpoint Actions */
    if (governanceBody) {
      governanceBody.addEventListener('click', async function (event) {
        var decideBtn = event.target.closest('[data-gov-decide]');
        if (decideBtn) {
          var id = decideBtn.getAttribute('data-gov-id');
          var decision = decideBtn.getAttribute('data-gov-decide');
          api.hideAlert(alertEl);
          decideBtn.disabled = true;
          try {
            var res = await api.request('/api/admin/governance/' + encodeURIComponent(id), {
              method: 'PATCH',
              body: { checkpoint_status: decision },
            });
            if (res.stats) renderStats(res.stats);
            await loadGovernance();
            api.showAlert(alertEl, 'Human checkpoint #' + id + ' recorded: ' + decision + '.', 'success');
          } catch (err) {
            api.showAlert(alertEl, err.message, 'error');
            decideBtn.disabled = false;
          }
          return;
        }

        var delBtn = event.target.closest('[data-gov-delete]');
        if (delBtn) {
          var delId = delBtn.getAttribute('data-gov-delete');
          api.hideAlert(alertEl);
          delBtn.disabled = true;
          try {
            var delRes = await api.request('/api/admin/governance/' + encodeURIComponent(delId), { method: 'DELETE' });
            if (delRes.stats) renderStats(delRes.stats);
            await loadGovernance();
            api.showAlert(alertEl, 'Governance event #' + delId + ' removed.', 'success');
          } catch (err) {
            api.showAlert(alertEl, err.message, 'error');
            delBtn.disabled = false;
          }
        }
      });
    }

    var govForm = document.getElementById('governance-form');
    if (govForm) {
      govForm.addEventListener('submit', async function (event) {
        event.preventDefault();
        api.hideAlert(alertEl);
        var submit = document.getElementById('gov-submit');
        submit.disabled = true;
        try {
          var res = await api.request('/api/admin/governance', {
            method: 'POST',
            body: {
              job_name: document.getElementById('gov-job').value.trim(),
              gpu_model: document.getElementById('gov-model').value,
              gpu_count: parseInt(document.getElementById('gov-count').value, 10),
              classification: document.getElementById('gov-classification').value,
              severity: document.getElementById('gov-severity').value,
              disruptable_cost: parseFloat(document.getElementById('gov-disruptable').value),
              avoidable_cost: parseFloat(document.getElementById('gov-avoidable').value),
              warning_message: document.getElementById('gov-warning').value.trim(),
            },
          });
          govForm.reset();
          document.getElementById('gov-count').value = '8';
          document.getElementById('gov-disruptable').value = '85.00';
          document.getElementById('gov-avoidable').value = '420.00';
          if (res.stats) renderStats(res.stats);
          await loadGovernance();
          api.showAlert(alertEl, 'Governance event queued for human checkpoint.', 'success');
        } catch (err) {
          api.showAlert(alertEl, err.message, 'error');
        } finally {
          submit.disabled = false;
        }
      });
    }

    /* Presentations Actions */
    if (presentationsBody) {
      presentationsBody.addEventListener('click', async function (event) {
        var editBtn = event.target.closest('[data-pres-edit]');
        if (editBtn) {
          var editId = Number(editBtn.getAttribute('data-pres-edit'));
          var item = cachedPresentations.find(function (p) { return Number(p.id) === editId; });
          if (!item) return;
          document.getElementById('pres-edit-id').value = String(item.id);
          document.getElementById('pres-stage').value = item.stage_type;
          document.getElementById('pres-name').value = item.event_name;
          document.getElementById('pres-date').value = item.date_label || '';
          document.getElementById('pres-location').value = item.location || '';
          document.getElementById('pres-summary').value = item.summary || '';
          document.getElementById('pres-badge').value = item.status_badge || 'Presented';
          document.getElementById('pres-form-title').textContent = 'Edit Presentation #' + item.id;
          document.getElementById('pres-cancel-edit').style.display = 'inline-flex';
          return;
        }

        var delBtn = event.target.closest('[data-pres-delete]');
        if (delBtn) {
          var delId = delBtn.getAttribute('data-pres-delete');
          api.hideAlert(alertEl);
          delBtn.disabled = true;
          try {
            await api.request('/api/admin/presentations/' + encodeURIComponent(delId), { method: 'DELETE' });
            await loadPresentations();
            api.showAlert(alertEl, 'Presentation #' + delId + ' deleted.', 'success');
          } catch (err) {
            api.showAlert(alertEl, err.message, 'error');
            delBtn.disabled = false;
          }
        }
      });
    }

    var cancelEditBtn = document.getElementById('pres-cancel-edit');
    if (cancelEditBtn) cancelEditBtn.addEventListener('click', resetPresentationForm);

    var presForm = document.getElementById('presentation-form');
    if (presForm) {
      presForm.addEventListener('submit', async function (event) {
        event.preventDefault();
        api.hideAlert(alertEl);
        var editId = document.getElementById('pres-edit-id').value;
        var payload = {
          stage_type: document.getElementById('pres-stage').value,
          event_name: document.getElementById('pres-name').value.trim(),
          date_label: document.getElementById('pres-date').value.trim(),
          location: document.getElementById('pres-location').value.trim(),
          summary: document.getElementById('pres-summary').value.trim(),
          status_badge: document.getElementById('pres-badge').value.trim(),
        };
        var submit = document.getElementById('pres-submit');
        submit.disabled = true;
        try {
          if (editId) {
            await api.request('/api/admin/presentations/' + encodeURIComponent(editId), { method: 'PATCH', body: payload });
            api.showAlert(alertEl, 'Presentation updated and live on homepage.', 'success');
          } else {
            await api.request('/api/admin/presentations', { method: 'POST', body: payload });
            api.showAlert(alertEl, 'New presentation added and live on homepage.', 'success');
          }
          resetPresentationForm();
          await loadPresentations();
        } catch (err) {
          api.showAlert(alertEl, err.message, 'error');
        } finally {
          submit.disabled = false;
        }
      });
    }

    /* Code Viewer Tabs & Copy */
    var codeTabs = document.getElementById('code-file-tabs');
    if (codeTabs) {
      codeTabs.addEventListener('click', function (event) {
        var btn = event.target.closest('[data-code-file]');
        if (!btn) return;
        activeFileId = btn.getAttribute('data-code-file');
        showActiveCodeFile();
      });
    }

    var copyBtn = document.getElementById('copy-code-btn');
    if (copyBtn) {
      copyBtn.addEventListener('click', async function () {
        var pre = document.getElementById('code-pre');
        if (!pre) return;
        try {
          await navigator.clipboard.writeText(pre.textContent);
          var old = copyBtn.textContent;
          copyBtn.textContent = 'Copied!';
          setTimeout(function () { copyBtn.textContent = old; }, 1400);
        } catch (_) {
          api.showAlert(alertEl, 'Could not copy to clipboard automatically.', 'error');
        }
      });
    }

    /* Admin Credentials Form */
    var accountForm = document.getElementById('account-form');
    if (accountForm) {
      accountForm.addEventListener('submit', async function (event) {
        event.preventDefault();
        api.hideAlert(alertEl);
        var submit = document.getElementById('account-submit');
        submit.disabled = true;
        try {
          var res = await api.request('/api/admin/account', {
            method: 'POST',
            body: {
              name: document.getElementById('acc-name').value.trim(),
              email: document.getElementById('acc-email').value.trim(),
              current_password: document.getElementById('acc-current-password').value,
              new_password: document.getElementById('acc-new-password').value,
            },
          });
          currentAdminUser = res.user;
          populateAccountForm(currentAdminUser);
          document.getElementById('acc-current-password').value = '';
          document.getElementById('acc-new-password').value = '';
          await Promise.all([loadUsers(), loadSystem()]);
          api.showAlert(alertEl, res.message || 'Admin credentials updated.', 'success');
        } catch (err) {
          api.showAlert(alertEl, err.message, 'error');
        } finally {
          submit.disabled = false;
        }
      });
    }

    try {
      await Promise.all([
        loadStats(),
        loadInquiries(),
        loadGovernance(),
        loadPresentations(),
        loadUsers(),
        loadCode(),
        loadSystem(),
      ]);
    } catch (err) {
      api.showAlert(alertEl, err.message || 'Unable to load admin console data.', 'error');
    }
  });
})();

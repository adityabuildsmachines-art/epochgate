(function () {
  'use strict';

  var api = window.EpochAPI;

  var inquiriesBody;
  var usersBody;
  var searchInput;
  var alertEl;
  var searchTimer;

  function renderStats(stats) {
    if (!stats) return;
    document.getElementById('stat-users').textContent = String(stats.totalUsers);
    document.getElementById('stat-jobs').textContent = String(stats.totalJobs);
    document.getElementById('stat-inquiries').textContent = String(stats.totalInquiries);
    document.getElementById('stat-spend').textContent = api.formatCurrency(stats.totalTrackedSpend, 2);
    document.getElementById('stat-spend-sub').textContent =
      api.formatNumber(stats.totalGpuHours, 1) + ' GPU-hrs · ' + api.formatCurrency(stats.idleSpend, 0) + ' idle';
  }

  function renderInquiries(inquiries) {
    if (!inquiriesBody) return;
    var countEl = document.getElementById('inquiries-count');
    if (countEl) countEl.textContent = inquiries.length + ' shown';

    if (!inquiries || inquiries.length === 0) {
      inquiriesBody.innerHTML =
        '<tr><td colspan="6"><div class="empty-state">' +
        '<strong>No waitlist submissions found</strong>' +
        'Submit the Early Access form on the homepage or adjust your search filter.' +
        '</div></td></tr>';
      return;
    }

    inquiriesBody.innerHTML = inquiries.map(function (item) {
      return (
        '<tr>' +
        '<td class="mono muted">#' + Number(item.id) + '</td>' +
        '<td><strong>' + api.escapeHtml(item.name) + '</strong>' +
          '<div class="mono subtle" style="font-size:11px;margin-top:2px;">' + api.formatDate(item.created_at) + '</div></td>' +
        '<td class="mono">' + api.escapeHtml(item.email) + '</td>' +
        '<td>' + (item.company ? api.escapeHtml(item.company) : '<span class="subtle">—</span>') + '</td>' +
        '<td class="td-message">' + (item.message ? api.escapeHtml(item.message) : '<span class="subtle">No message</span>') + '</td>' +
        '<td style="text-align:right;">' +
          '<button type="button" class="btn btn-danger btn-sm" data-delete-inquiry="' + Number(item.id) + '">Delete</button>' +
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

  async function loadStats() {
    var data = await api.request('/api/admin/stats');
    renderStats(data.stats);
  }

  async function loadInquiries() {
    var q = searchInput ? searchInput.value.trim() : '';
    var data = await api.request('/api/admin/inquiries' + (q ? '?q=' + encodeURIComponent(q) : ''));
    renderInquiries(data.inquiries);
  }

  async function loadUsers() {
    var data = await api.request('/api/admin/users');
    renderUsers(data.users);
  }

  function initTabs() {
    var tabs = document.querySelectorAll('[data-tab-target]');
    tabs.forEach(function (tab) {
      tab.addEventListener('click', function () {
        var target = tab.getAttribute('data-tab-target');
        tabs.forEach(function (t) {
          t.classList.toggle('active', t === tab);
          t.setAttribute('aria-selected', t === tab ? 'true' : 'false');
        });
        document.querySelectorAll('[data-tab-panel]').forEach(function (panel) {
          panel.style.display = panel.getAttribute('data-tab-panel') === target ? 'block' : 'none';
        });
      });
    });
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

  document.addEventListener('DOMContentLoaded', async function () {
    inquiriesBody = document.getElementById('inquiries-tbody');
    usersBody = document.getElementById('users-tbody');
    searchInput = document.getElementById('inquiry-search');
    alertEl = document.getElementById('admin-alert');

    initTabs();
    initLogout();

    try {
      var me = await api.request('/api/auth/me');
      if (me.user.role !== 'admin') {
        window.location.href = '/dashboard';
        return;
      }
      var chip = document.getElementById('nav-user-email');
      if (chip) chip.textContent = me.user.email;
    } catch (_) {
      window.location.href = '/login?next=/admin';
      return;
    }

    if (searchInput) {
      searchInput.addEventListener('input', function () {
        clearTimeout(searchTimer);
        searchTimer = setTimeout(function () {
          loadInquiries().catch(function (err) {
            api.showAlert(alertEl, err.message, 'error');
          });
        }, 180);
      });
    }

    var clearBtn = document.getElementById('inquiry-search-clear');
    if (clearBtn) {
      clearBtn.addEventListener('click', function () {
        if (searchInput) searchInput.value = '';
        loadInquiries();
      });
    }

    if (inquiriesBody) {
      inquiriesBody.addEventListener('click', async function (event) {
        var btn = event.target.closest('[data-delete-inquiry]');
        if (!btn) return;
        var id = btn.getAttribute('data-delete-inquiry');

        api.hideAlert(alertEl);
        btn.disabled = true;
        try {
          var res = await api.request('/api/admin/inquiries/' + encodeURIComponent(id), {
            method: 'DELETE',
          });
          if (res.stats) renderStats(res.stats);
          await loadInquiries();
          api.showAlert(alertEl, 'Inquiry #' + id + ' deleted.', 'success');
        } catch (err) {
          api.showAlert(alertEl, err.message || 'Unable to delete inquiry.', 'error');
          btn.disabled = false;
        }
      });
    }

    try {
      await Promise.all([loadStats(), loadInquiries(), loadUsers()]);
    } catch (err) {
      api.showAlert(alertEl, err.message || 'Unable to load admin console data.', 'error');
    }
  });
})();

(function () {
  'use strict';

  async function apiRequest(url, options) {
    var opts = Object.assign({ credentials: 'same-origin' }, options || {});
    opts.headers = Object.assign({ Accept: 'application/json' }, opts.headers || {});

    if (opts.body && typeof opts.body !== 'string') {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(opts.body);
    }

    var response = await fetch(url, opts);
    var data = null;
    try {
      data = await response.json();
    } catch (_) {
      data = null;
    }

    if (!response.ok) {
      var err = new Error((data && data.error) || 'Request failed (' + response.status + ')');
      err.status = response.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatCurrency(value, decimals) {
    var num = Number(value) || 0;
    var digits = typeof decimals === 'number' ? decimals : 2;
    return '$' + num.toLocaleString('en-US', {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    });
  }

  function formatNumber(value, maxDecimals) {
    var num = Number(value) || 0;
    return num.toLocaleString('en-US', {
      maximumFractionDigits: typeof maxDecimals === 'number' ? maxDecimals : 1,
    });
  }

  function formatDate(iso) {
    if (!iso) return '—';
    var d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'short',
      day: '2-digit',
    });
  }

  function showAlert(el, message, type) {
    if (!el) return;
    el.className = 'alert is-visible ' + (type === 'success' ? 'alert-success' : 'alert-error');
    el.textContent = message;
  }

  function hideAlert(el) {
    if (!el) return;
    el.className = 'alert';
    el.textContent = '';
  }

  window.EpochAPI = {
    request: apiRequest,
    escapeHtml: escapeHtml,
    formatCurrency: formatCurrency,
    formatNumber: formatNumber,
    formatDate: formatDate,
    showAlert: showAlert,
    hideAlert: hideAlert,
  };
})();

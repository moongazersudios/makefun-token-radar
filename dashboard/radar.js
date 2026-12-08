// Token Launch Radar interactive static dashboard.
// Zero network requests, zero external libraries; reads window.RADAR_DATA from ../data.js.
(function () {
  'use strict';

  const root = document.getElementById('app');
  const DATA = window.RADAR_DATA;

  if (!DATA || !Array.isArray(DATA.rows)) {
    root.setAttribute('aria-busy', 'false');
    root.textContent = 'Radar dataset missing. Run main.ts to build data.js beside dashboard/.';
    return;
  }

  const DEFAULT_TUNING = {
    tvlExponent: DATA.params.tvl_exponent,
    growthPosWeight: DATA.params.growth_pos_weight,
    maturitySpan: DATA.params.maturity_span,
    chainBonus: DATA.params.chain_bonus_per_doubling,
  };

  const state = {
    tab: 'radar', // 'radar' | 'live' | 'methodology'
    cohort: 'all', // 'all' | 'watchlist' | 'early'
    search: '',
    category: 'all',
    chain: 'all',
    sortKey: 'rank',
    sortDir: 'asc',
    liveSortKey: 'mcap_usd',
    liveSortDir: 'desc',
    selectedSlug: null,
    sandboxOpen: false,
    tuning: Object.assign({}, DEFAULT_TUNING),
  };

  // Apply initial URL parameters locally (no network) for deep-linking views.
  function initFromQuery() {
    const q = new URLSearchParams(window.location.search);
    const tab = q.get('tab');
    if (tab === 'radar' || tab === 'live' || tab === 'methodology') state.tab = tab;
    const cohort = q.get('cohort');
    if (cohort === 'all' || cohort === 'watchlist' || cohort === 'early') state.cohort = cohort;
    const cat = q.get('category');
    if (cat) state.category = cat;
    const chain = q.get('chain');
    if (chain) state.chain = chain;
    const search = q.get('q');
    if (search) state.search = search;
    const sort = q.get('sort');
    if (sort) {
      state.sortKey = sort;
      state.sortDir = q.get('dir') === 'asc' ? 'asc' : 'desc';
    }
    const detail = q.get('detail');
    if (detail && DATA.rows.some((r) => r.slug === detail)) {
      state.selectedSlug = detail;
    }
    if (q.get('sandbox') === '1') state.sandboxOpen = true;
  }

  // Exact valuation model mirrored in-browser for interactive sensitivity tuning.
  function scoreProtocolRow(row, tuning) {
    const p = DATA.params;
    const floor = DATA.floor_usd;
    const tvlRatio = Math.max(1, row.tvl_usd) / floor;
    const effectiveTvl = floor * Math.pow(tvlRatio, tuning.tvlExponent);
    const scaleDampening = effectiveTvl / Math.max(1, row.tvl_usd);
    const baseValue = effectiveTvl * p.market_median_ratio;

    const gClamped = Math.min(p.growth_cap_pct, Math.max(p.growth_floor_pct, row.change_7d == null ? 0 : row.change_7d));
    const negWeight = Math.min(0.85, tuning.growthPosWeight + 0.1);
    const growthMult = gClamped >= 0
      ? 1 + (gClamped / 100) * tuning.growthPosWeight
      : 1 + (gClamped / 100) * negWeight;

    const ageEff = row.age_days == null ? p.unknown_age_days : row.age_days;
    const matNorm =
      Math.log1p(Math.min(ageEff, p.maturity_cap_days) / p.maturity_half_days) /
      Math.log1p(p.maturity_cap_days / p.maturity_half_days);
    const matMin = Math.max(0.45, 1.2 - tuning.maturitySpan);
    const maturityMult = matMin + tuning.maturitySpan * matNorm;

    const chainCount = Math.max(1, row.chains.length);
    const chainMult = 1 + tuning.chainBonus * Math.min(Math.log2(chainCount), p.chain_max_doublings);

    const catMult = row.factors.category_multiplier;
    const implied = Math.max(1, Math.round(baseValue * catMult * growthMult * maturityMult * chainMult));

    return {
      implied,
      effectiveTvl: Math.round(effectiveTvl),
      scaleDampening: Math.round(scaleDampening * 10000) / 10000,
      baseValue: Math.round(baseValue),
      catMult,
      growthClamped: Math.round(gClamped * 100) / 100,
      growthMult: Math.round(growthMult * 10000) / 10000,
      maturityMult: Math.round(maturityMult * 10000) / 10000,
      chainMult: Math.round(chainMult * 10000) / 10000,
      impliedToTvl: Math.round((implied / Math.max(1, row.tvl_usd)) * 10000) / 10000,
    };
  }

  function isDefaultTuning() {
    const t = state.tuning;
    return (
      Math.abs(t.tvlExponent - DEFAULT_TUNING.tvlExponent) < 1e-6 &&
      Math.abs(t.growthPosWeight - DEFAULT_TUNING.growthPosWeight) < 1e-6 &&
      Math.abs(t.maturitySpan - DEFAULT_TUNING.maturitySpan) < 1e-6 &&
      Math.abs(t.chainBonus - DEFAULT_TUNING.chainBonus) < 1e-6
    );
  }

  function computeActiveBoard() {
    if (isDefaultTuning()) return DATA.rows;
    const rescored = DATA.rows.map((row) => {
      const calc = scoreProtocolRow(row, state.tuning);
      return Object.assign({}, row, {
        implied_value_usd: calc.implied,
        factors: Object.assign({}, row.factors, {
          effective_tvl_usd: calc.effectiveTvl,
          scale_dampening: calc.scaleDampening,
          base_value_usd: calc.baseValue,
          growth_clamped_pct: calc.growthClamped,
          growth_multiplier: calc.growthMult,
          maturity_multiplier: calc.maturityMult,
          chain_multiplier: calc.chainMult,
          implied_fdv_to_tvl: calc.impliedToTvl,
        }),
      });
    });
    rescored.sort((a, b) => b.implied_value_usd - a.implied_value_usd || (a.slug < b.slug ? -1 : 1));
    return rescored.map((row, idx) => Object.assign({}, row, { rank: idx + 1 }));
  }

  // Formatting utilities
  function fmtUsd(n) {
    if (n == null || !Number.isFinite(n)) return 'n/a';
    const abs = Math.abs(n);
    if (abs >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (abs >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (abs >= 1e3) return '$' + (n / 1e3).toFixed(0) + 'K';
    return '$' + Math.round(n).toLocaleString('en-US');
  }

  function fmtPct(n) {
    if (n == null || !Number.isFinite(n)) return 'n/a';
    if (Math.abs(n) < 0.05) return '0.0%';
    return (n > 0 ? '+' : '') + n.toFixed(1) + '%';
  }

  function fmtMult(n) {
    return n.toFixed(2) + 'x';
  }

  function fmtAge(days) {
    if (days == null) return 'Unlisted';
    if (days >= 365) return (days / 365).toFixed(1) + 'y';
    return days + 'd';
  }

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // Facet lists sorted by descending frequency
  function buildFacets(rows) {
    const cats = new Map();
    const chains = new Map();
    for (const r of rows) {
      cats.set(r.category, (cats.get(r.category) || 0) + 1);
      for (const c of r.chains) {
        chains.set(c, (chains.get(c) || 0) + 1);
      }
    }
    return {
      categories: [...cats.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)),
      chains: [...chains.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)),
    };
  }

  function applyFilters(rows) {
    const q = state.search.trim().toLowerCase();
    return rows.filter((r) => {
      if (state.cohort === 'watchlist' && r.cohort !== 'watchlist') return false;
      if (state.cohort === 'early' && r.cohort !== 'early') return false;
      if (state.category !== 'all' && r.category !== state.category) return false;
      if (state.chain !== 'all' && !r.chains.includes(state.chain)) return false;
      if (q.length > 0) {
        const hay = (r.name + ' ' + r.slug + ' ' + r.category + ' ' + r.chains.join(' ')).toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function sortRadarRows(rows) {
    const dir = state.sortDir === 'asc' ? 1 : -1;
    const key = state.sortKey;
    return [...rows].sort((a, b) => {
      let va;
      let vb;
      if (key === 'name') {
        return dir * a.name.localeCompare(b.name);
      } else if (key === 'rank') {
        va = a.rank; vb = b.rank;
      } else if (key === 'tvl_usd') {
        va = a.tvl_usd; vb = b.tvl_usd;
      } else if (key === 'change_7d') {
        va = a.change_7d == null ? -9999 : a.change_7d;
        vb = b.change_7d == null ? -9999 : b.change_7d;
      } else if (key === 'age_days') {
        va = a.age_days == null ? -1 : a.age_days;
        vb = b.age_days == null ? -1 : b.age_days;
      } else if (key === 'launch_signal') {
        va = a.launch_signal; vb = b.launch_signal;
      } else {
        va = a.implied_value_usd; vb = b.implied_value_usd;
      }
      return dir * (va - vb) || (a.rank - b.rank);
    });
  }

  function sortLiveRows(rows) {
    const dir = state.liveSortDir === 'asc' ? 1 : -1;
    const key = state.liveSortKey;
    return [...rows].sort((a, b) => {
      if (key === 'name') return dir * a.name.localeCompare(b.name);
      const va = a[key] == null ? -9999 : a[key];
      const vb = b[key] == null ? -9999 : b[key];
      return dir * (va - vb);
    });
  }

  function hasActiveFilters() {
    return state.cohort !== 'all' || state.category !== 'all' || state.chain !== 'all' || state.search.trim().length > 0;
  }

  function renderHeader(activeRows) {
    const totalImplied = activeRows.reduce((acc, r) => acc + r.implied_value_usd, 0);
    const p = DATA.params;
    return (
      '<header class="masthead">' +
        '<div>' +
          '<div class="brand-row">' +
            '<svg class="radar-emblem" viewBox="0 0 32 32" aria-hidden="true">' +
              '<circle cx="16" cy="16" r="14" fill="none" stroke="#32445b" stroke-width="1.4"/>' +
              '<circle cx="16" cy="16" r="8.5" fill="none" stroke="#233041" stroke-width="1.2"/>' +
              '<line x1="16" y1="2" x2="16" y2="30" stroke="#233041" stroke-width="1"/>' +
              '<line x1="2" y1="16" x2="30" y2="16" stroke="#233041" stroke-width="1"/>' +
              '<path d="M16 16 L26.2 8.2 A13 13 0 0 1 28.8 16 Z" fill="rgba(230,169,75,0.28)"/>' +
              '<line x1="16" y1="16" x2="26.2" y2="8.2" stroke="#e6a94b" stroke-width="1.6" stroke-linecap="round"/>' +
              '<circle cx="22.5" cy="12" r="2.2" fill="#e6a94b"/>' +
              '<circle cx="16" cy="16" r="2" fill="#ecf1f7"/>' +
            '</svg>' +
            '<h1 class="brand-title">Token Launch Radar</h1>' +
            '<span class="brand-version">' + escapeHtml(p.version) + '</span>' +
          '</div>' +
          '<p class="thesis">Pre-token DeFi protocols ranked by snapshot-calibrated implied launch value, separating protocols with no recorded token from live trading comps and pairing each with a concrete farming playbook.</p>' +
          '<div class="snapshot-meta">' +
            '<span>Snapshot ' + escapeHtml(DATA.as_of) + '</span>' +
            '<span>Universe ' + DATA.snapshot_total + ' DefiLlama protocols</span>' +
            '<span>Watchlist floor ' + fmtUsd(DATA.floor_usd) + '</span>' +
            '<span>Excluded wrappers/CEX ' + DATA.excluded_pre_token_total + '</span>' +
          '</div>' +
        '</div>' +
        '<div class="telemetry-strip" aria-label="Board summary">' +
          '<div class="metric-cell">' +
            '<span class="metric-label">Pre-token ranked</span>' +
            '<strong class="metric-value">' + activeRows.length + '</strong>' +
            '<span class="metric-sub">' + DATA.early_total + ' early below floor</span>' +
          '</div>' +
          '<div class="metric-cell">' +
            '<span class="metric-label">Watchlist coverage</span>' +
            '<strong class="metric-value gold">' + DATA.watchlist_covered + ' / ' + DATA.watchlist_total + '</strong>' +
            '<span class="metric-sub">100% floor covered</span>' +
          '</div>' +
          '<div class="metric-cell">' +
            '<span class="metric-label">Total implied value</span>' +
            '<strong class="metric-value">' + fmtUsd(totalImplied) + '</strong>' +
            '<span class="metric-sub">on ' + fmtUsd(DATA.total_pre_token_tvl_usd) + ' TVL</span>' +
          '</div>' +
          '<div class="metric-cell">' +
            '<span class="metric-label">Live comp median</span>' +
            '<strong class="metric-value">' + p.market_median_ratio.toFixed(3) + 'x</strong>' +
            '<span class="metric-sub">' + p.live_comp_count + ' live MCap/TVL</span>' +
          '</div>' +
        '</div>' +
      '</header>'
    );
  }

  function renderFormulaRibbon() {
    const t = state.tuning;
    const p = DATA.params;
    const customFlag = !isDefaultTuning() ? ' <span class="badge badge-wl">Custom tuning</span>' : '';
    return (
      '<section class="formula-ribbon" aria-label="Valuation model formula">' +
        '<div class="formula-text">' +
          '<span>Model:</span>' +
          '<code class="formula-code">Implied = Floor × (TVL/Floor)^' + t.tvlExponent.toFixed(2) + ' × ' + p.market_median_ratio.toFixed(3) + 'x LiveMed × Cat × 7dGrowth × Maturity × Chains</code>' +
          customFlag +
        '</div>' +
        '<div class="ribbon-actions">' +
          '<button type="button" class="btn-ghost" data-action="toggle-sandbox" aria-expanded="' + String(state.sandboxOpen) + '">' +
            (state.sandboxOpen ? 'Hide calibration sandbox' : 'Tune model parameters') +
          '</button>' +
        '</div>' +
      '</section>' +
      '<section class="sandbox-panel"' + (state.sandboxOpen ? '' : ' hidden') + ' aria-label="Interactive model sandbox">' +
        '<div class="sandbox-head">' +
          '<div>' +
            '<strong>Live Model Calibration Sandbox</strong>' +
            '<p>Adjust factor weights to test rank sensitivity; board.json uses the calibrated defaults.</p>' +
          '</div>' +
          '<button type="button" class="btn-ghost" data-action="reset-tuning">Reset defaults</button>' +
        '</div>' +
        '<div class="sandbox-grid">' +
          '<label class="slider-field">' +
            '<span class="slider-top"><span>TVL dampening exponent</span><output>' + t.tvlExponent.toFixed(2) + '</output></span>' +
            '<input type="range" min="0.65" max="1.00" step="0.01" value="' + t.tvlExponent + '" data-tune="tvlExponent">' +
          '</label>' +
          '<label class="slider-field">' +
            '<span class="slider-top"><span>7d momentum sensitivity</span><output>' + t.growthPosWeight.toFixed(2) + '</output></span>' +
            '<input type="range" min="0.10" max="0.90" step="0.05" value="' + t.growthPosWeight + '" data-tune="growthPosWeight">' +
          '</label>' +
          '<label class="slider-field">' +
            '<span class="slider-top"><span>Pre-token maturity span</span><output>' + t.maturitySpan.toFixed(2) + '</output></span>' +
            '<input type="range" min="0.10" max="0.70" step="0.02" value="' + t.maturitySpan + '" data-tune="maturitySpan">' +
          '</label>' +
          '<label class="slider-field">' +
            '<span class="slider-top"><span>Chain diversity bonus</span><output>' + t.chainBonus.toFixed(2) + '</output></span>' +
            '<input type="range" min="0.00" max="0.16" step="0.01" value="' + t.chainBonus + '" data-tune="chainBonus">' +
          '</label>' +
        '</div>' +
      '</section>'
    );
  }

  function renderTabs(activeRows) {
    return (
      '<div class="toolbar">' +
        '<div class="nav-tabs" role="tablist" aria-label="Radar sections">' +
          '<button type="button" role="tab" class="nav-tab" data-tab="radar" aria-selected="' + String(state.tab === 'radar') + '">' +
            'Pre-Token Radar <span class="tab-count">' + activeRows.length + '</span>' +
          '</button>' +
          '<button type="button" role="tab" class="nav-tab" data-tab="live" aria-selected="' + String(state.tab === 'live') + '">' +
            'Live Benchmarks <span class="tab-count">' + DATA.live.length + '</span>' +
          '</button>' +
          '<button type="button" role="tab" class="nav-tab" data-tab="methodology" aria-selected="' + String(state.tab === 'methodology') + '">' +
            'Methodology &amp; Comps <span class="tab-count">' + DATA.category_benchmarks.length + '</span>' +
          '</button>' +
        '</div>' +
        '<span class="filter-count">' +
          (state.tab === 'radar'
            ? 'Click any row for factor waterfall &amp; farm plan'
            : state.tab === 'live'
              ? 'Live tokens excluded from pre-token rankings'
              : 'Snapshot-calibrated valuation rules') +
        '</span>' +
      '</div>'
    );
  }

  function renderFilterBar(activeRows, filteredRows, facets) {
    const catOpts = ['<option value="all">All categories (' + facets.categories.length + ')</option>']
      .concat(
        facets.categories.map(
          ([cat, count]) =>
            '<option value="' + escapeHtml(cat) + '"' + (state.category === cat ? ' selected' : '') + '>' +
            escapeHtml(cat) + ' (' + count + ')</option>',
        ),
      )
      .join('');

    const chainOpts = ['<option value="all">All chains (' + facets.chains.length + ')</option>']
      .concat(
        facets.chains.map(
          ([chain, count]) =>
            '<option value="' + escapeHtml(chain) + '"' + (state.chain === chain ? ' selected' : '') + '>' +
            escapeHtml(chain) + ' (' + count + ')</option>',
        ),
      )
      .join('');

    const pills = [];
    if (state.cohort !== 'all') {
      pills.push('<span class="filter-pill">Cohort: ' + (state.cohort === 'watchlist' ? 'Watchlist >= $50M' : 'Early < $50M') + '</span>');
    }
    if (state.category !== 'all') {
      pills.push('<span class="filter-pill">Category: ' + escapeHtml(state.category) + '</span>');
    }
    if (state.chain !== 'all') {
      pills.push('<span class="filter-pill">Chain: ' + escapeHtml(state.chain) + '</span>');
    }
    if (state.search.trim().length > 0) {
      pills.push('<span class="filter-pill">Search: "' + escapeHtml(state.search.trim()) + '"</span>');
    }

    const filteredTvl = filteredRows.reduce((s, r) => s + r.tvl_usd, 0);
    const filteredImplied = filteredRows.reduce((s, r) => s + r.implied_value_usd, 0);
    const active = hasActiveFilters();

    return (
      '<div class="filter-bar" aria-label="Filter pre-token board">' +
        '<input type="search" class="search-input" id="search-input" placeholder="Search protocol, slug, chain..." value="' + escapeHtml(state.search) + '" aria-label="Search protocols">' +
        '<div class="cohort-group" role="group" aria-label="Cohort filter">' +
          '<button type="button" class="cohort-btn" data-cohort="all" aria-pressed="' + String(state.cohort === 'all') + '">All (' + activeRows.length + ')</button>' +
          '<button type="button" class="cohort-btn" data-cohort="watchlist" aria-pressed="' + String(state.cohort === 'watchlist') + '">Watchlist (' + DATA.watchlist_covered + ')</button>' +
          '<button type="button" class="cohort-btn" data-cohort="early" aria-pressed="' + String(state.cohort === 'early') + '">Early &lt;$50M (' + DATA.early_total + ')</button>' +
        '</div>' +
        '<select class="filter-select" id="cat-select" aria-label="Filter by category">' + catOpts + '</select>' +
        '<select class="filter-select" id="chain-select" aria-label="Filter by chain">' + chainOpts + '</select>' +
        (active ? '<button type="button" class="btn-ghost" data-action="clear-filters">Reset</button>' : '') +
        '<span class="filter-count">Showing <strong>' + filteredRows.length + '</strong> of ' + activeRows.length + '</span>' +
      '</div>' +
      '<div class="active-banner"' + (active ? '' : ' hidden') + '>' +
        '<div class="active-pills"><span>Active filters:</span>' + pills.join('') + '</div>' +
        '<div class="banner-stats">' +
          '<span>Matched: <strong>' + filteredRows.length + '</strong></span>' +
          '<span>TVL: <strong>' + fmtUsd(filteredTvl) + '</strong></span>' +
          '<span>Implied: <strong>' + fmtUsd(filteredImplied) + '</strong></span>' +
        '</div>' +
      '</div>'
    );
  }

  function sortHeader(label, key, alignRight) {
    const active = state.sortKey === key;
    const arrow = active ? (state.sortDir === 'asc' ? ' ▲' : ' ▼') : '';
    return (
      '<th' + (alignRight ? ' class="align-right"' : '') + '>' +
        '<button type="button" class="sort-btn' + (active ? ' is-sorted' : '') + '" data-sort="' + key + '">' +
          label + arrow +
        '</button>' +
      '</th>'
    );
  }

  function renderRadarTable(filteredRows, maxImplied) {
    if (filteredRows.length === 0) {
      return (
        '<div class="board-panel"><div class="empty-state">' +
          '<strong>No pre-token protocols match these filters.</strong>' +
          '<p>Try widening the cohort, category, or chain selection.</p>' +
          '<button type="button" class="btn-ghost" data-action="clear-filters">Clear all filters</button>' +
        '</div></div>'
      );
    }

    const bodyRows = filteredRows.map((r) => {
      const f = r.factors;
      const barPct = Math.max(2, Math.min(100, Math.round((r.implied_value_usd / maxImplied) * 100)));
      const deltaClass = r.change_7d == null ? 'delta-flat' : r.change_7d > 0.05 ? 'delta-pos' : r.change_7d < -0.05 ? 'delta-neg' : 'delta-flat';
      const chainsShown = r.chains.slice(0, 3).map((c) => '<span class="chain-chip">' + escapeHtml(c) + '</span>').join('');
      const extraChains = r.chains.length > 3 ? '<span class="chain-chip">+' + (r.chains.length - 3) + '</span>' : '';
      const catTone = f.category_multiplier >= 1.05 ? ' hi' : f.category_multiplier <= 0.85 ? ' lo' : '';
      const matTone = f.maturity_multiplier >= 1.08 ? ' hi' : f.maturity_multiplier <= 0.85 ? ' lo' : '';
      const chTone = f.chain_multiplier >= 1.12 ? ' hi' : '';
      const selected = state.selectedSlug === r.slug;

      return (
        '<tr data-slug="' + escapeHtml(r.slug) + '" data-active="' + String(selected) + '">' +
          '<td><span class="rank-num' + (r.rank <= 10 ? ' top-tier' : '') + '">#' + r.rank + '</span></td>' +
          '<td>' +
            '<div class="proto-cell">' +
              '<div class="proto-top">' +
                '<span class="proto-name">' + escapeHtml(r.name) + '</span>' +
                '<span class="badge ' + (r.cohort === 'watchlist' ? 'badge-wl' : 'badge-early') + '">' +
                  (r.cohort === 'watchlist' ? 'Watchlist' : 'Early') +
                '</span>' +
              '</div>' +
              '<div class="chain-list">' + chainsShown + extraChains + '</div>' +
            '</div>' +
          '</td>' +
          '<td><span class="cat-label">' + escapeHtml(r.category) + '</span></td>' +
          '<td class="align-right mono">' + fmtUsd(r.tvl_usd) + '</td>' +
          '<td class="align-right mono ' + deltaClass + '">' + fmtPct(r.change_7d) + '</td>' +
          '<td class="align-right mono">' + fmtAge(r.age_days) + '</td>' +
          '<td>' +
            '<div class="factor-pills" title="Category, Maturity, Chain multipliers">' +
              '<span class="fpill' + catTone + '">C ' + fmtMult(f.category_multiplier) + '</span>' +
              '<span class="fpill' + matTone + '">M ' + fmtMult(f.maturity_multiplier) + '</span>' +
              '<span class="fpill' + chTone + '">N ' + fmtMult(f.chain_multiplier) + '</span>' +
            '</div>' +
          '</td>' +
          '<td class="align-right">' +
            '<div class="signal-meter">' +
              '<span class="signal-val">' + r.launch_signal + '</span>' +
              '<span class="signal-bar"><i style="width:' + r.launch_signal + '%"></i></span>' +
            '</div>' +
          '</td>' +
          '<td class="align-right">' +
            '<div class="implied-cell">' +
              '<div class="implied-top">' +
                '<span class="implied-ratio">' + f.implied_fdv_to_tvl.toFixed(2) + 'x</span>' +
                '<span class="implied-usd">' + fmtUsd(r.implied_value_usd) + '</span>' +
              '</div>' +
              '<div class="implied-bar"><i style="width:' + barPct + '%"></i></div>' +
            '</div>' +
          '</td>' +
          '<td><div class="farm-preview">' + escapeHtml(r.farm_plan.primary_chain + ' · $' + r.farm_plan.capital_min_usd + '-$' + r.farm_plan.capital_max_usd + ' · ' + r.farm_plan.hold_days + 'd') + '</div></td>' +
        '</tr>'
      );
    }).join('');

    return (
      '<section class="board-panel" aria-label="Ranked pre-token protocols">' +
        '<div class="table-scroll">' +
          '<table>' +
            '<thead><tr>' +
              sortHeader('Rank', 'rank', false) +
              sortHeader('Protocol &amp; chains', 'name', false) +
              '<th>Category</th>' +
              sortHeader('TVL', 'tvl_usd', true) +
              sortHeader('7d Δ', 'change_7d', true) +
              sortHeader('Age', 'age_days', true) +
              '<th>Multipliers</th>' +
              sortHeader('Signal', 'launch_signal', true) +
              sortHeader('Implied value', 'implied_value_usd', true) +
              '<th>Farm profile</th>' +
            '</tr></thead>' +
            '<tbody>' + bodyRows + '</tbody>' +
          '</table>' +
        '</div>' +
      '</section>'
    );
  }

  function renderLiveTable() {
    const q = state.search.trim().toLowerCase();
    const filtered = DATA.live.filter((r) => {
      if (state.category !== 'all' && r.category !== state.category) return false;
      if (state.chain !== 'all' && !r.chains.includes(state.chain)) return false;
      if (q && !(r.name + ' ' + r.slug + ' ' + (r.symbol || '')).toLowerCase().includes(q)) return false;
      return true;
    });
    const sorted = sortLiveRows(filtered);
    const liveSortBtn = (label, key, right) => {
      const act = state.liveSortKey === key;
      const arr = act ? (state.liveSortDir === 'asc' ? ' ▲' : ' ▼') : '';
      return '<th' + (right ? ' class="align-right"' : '') + '><button type="button" class="sort-btn' + (act ? ' is-sorted' : '') + '" data-live-sort="' + key + '">' + label + arr + '</button></th>';
    };

    const rowsHtml = sorted.map((r, idx) => {
      const deltaClass = r.change_7d == null ? 'delta-flat' : r.change_7d > 0.05 ? 'delta-pos' : r.change_7d < -0.05 ? 'delta-neg' : 'delta-flat';
      return (
        '<tr>' +
          '<td class="mono">' + (idx + 1) + '</td>' +
          '<td>' +
            '<div class="proto-cell">' +
              '<div class="proto-top">' +
                '<span class="proto-name">' + escapeHtml(r.name) + '</span>' +
                '<span class="badge badge-live">LIVE ' + escapeHtml(r.symbol || '') + '</span>' +
              '</div>' +
              '<div class="chain-list">' + r.chains.slice(0, 3).map((c) => '<span class="chain-chip">' + escapeHtml(c) + '</span>').join('') + '</div>' +
            '</div>' +
          '</td>' +
          '<td><span class="cat-label">' + escapeHtml(r.category) + '</span></td>' +
          '<td class="align-right mono">' + fmtUsd(r.tvl_usd) + '</td>' +
          '<td class="align-right mono">' + fmtUsd(r.mcap_usd) + '</td>' +
          '<td class="align-right mono">' + r.mcap_to_tvl.toFixed(3) + 'x</td>' +
          '<td class="align-right mono ' + deltaClass + '">' + fmtPct(r.change_7d) + '</td>' +
        '</tr>'
      );
    }).join('');

    return (
      '<section class="board-panel" aria-label="Live trading token benchmarks">' +
        '<div class="table-scroll">' +
          '<table>' +
            '<thead><tr>' +
              '<th>#</th>' +
              liveSortBtn('Live protocol', 'name', false) +
              '<th>Category</th>' +
              liveSortBtn('TVL', 'tvl_usd', true) +
              liveSortBtn('Market cap', 'mcap_usd', true) +
              liveSortBtn('MCap / TVL', 'mcap_to_tvl', true) +
              liveSortBtn('7d Δ', 'change_7d', true) +
            '</tr></thead>' +
            '<tbody>' + rowsHtml + '</tbody>' +
          '</table>' +
        '</div>' +
      '</section>'
    );
  }

  function renderMethodologyView() {
    const p = DATA.params;
    const catRows = DATA.category_benchmarks.map((b) =>
      '<tr>' +
        '<td>' + escapeHtml(b.category) + '</td>' +
        '<td class="align-right mono">' + b.live_count + '</td>' +
        '<td class="align-right mono">' + (b.live_median_ratio == null ? 'n/a' : b.live_median_ratio.toFixed(3) + 'x') + '</td>' +
        '<td class="align-right mono">' + b.structural_prior.toFixed(2) + 'x</td>' +
        '<td class="align-right mono" style="color:var(--gold)">' + b.applied_multiplier.toFixed(2) + 'x</td>' +
        '<td class="mono" style="color:var(--ink-muted)">' + escapeHtml(b.source) + '</td>' +
      '</tr>',
    ).join('');

    return (
      '<section class="method-layout" aria-label="Model methodology and category benchmarks">' +
        '<article class="doc-panel">' +
          '<h2>Valuation Methodology (' + escapeHtml(p.version) + ')</h2>' +
          '<p>Every implied value on this board derives strictly from the sealed DefiLlama snapshot (' + escapeHtml(DATA.as_of) + '). Zero protocol names are hardcoded or special-cased. Protocols whose token already trades are kept in Live Benchmarks and used only to calibrate market multiples.</p>' +
          '<div class="formula-box">' +
            'effective_tvl = floor × (tvl_usd / floor)^' + p.tvl_exponent + '\n' +
            'base_value    = effective_tvl × ' + p.market_median_ratio.toFixed(4) + '  (median live MCap/TVL, n=' + p.live_comp_count + ')\n' +
            'growth_mult   = 1 + (clamp(change_7d, -60, 120) / 100) × (0.45 if >=0 else 0.55)\n' +
            'maturity_mult = 0.72 + 0.48 × ln(1 + min(age_days, 900) / 90) / ln(11)\n' +
            'chain_mult    = 1 + 0.08 × min(log2(chains.length), 3)\n' +
            'implied_usd   = round(base_value × category_mult × growth_mult × maturity_mult × chain_mult)' +
          '</div>' +
          '<div>' +
            '<h3>Why each factor matters</h3>' +
            '<ul>' +
              '<li><strong>Sub-linear TVL scaling (^0.86):</strong> Dampens mega-TVL concentration so a single $2.7B vault allocator does not overwhelm high-conviction mid-cap DEXs and lending markets.</li>' +
              '<li><strong>Snapshot-calibrated category capture:</strong> Categories with at least 3 live comps blend Empirical Bayes shrunk live MCap/TVL ratios (60%) with structural token-capture priors (40%).</li>' +
              '<li><strong>Asymmetric 7-day momentum:</strong> Outflows penalize valuation slightly steeper (0.55x) than inflows reward it (0.45x), capped at [-60%, +120%] to contain single-week TVL spikes.</li>' +
              '<li><strong>Logarithmic pre-token maturity:</strong> Protocols accumulating TVL over months without a token earn higher launch valuation up to a 900-day saturation cap; unreported dates default conservatively to 180 days.</li>' +
              '<li><strong>Universe hygiene:</strong> Every watchlist protocol (40/40) is included plus clean pre-token early protocols below $50M. CEXs, canonical/cross-chain bridges, LST/LRT wrappers, and versioned V2/V3 pools are excluded so wrapped tokens never pollute the radar.</li>' +
            '</ul>' +
          '</div>' +
        '</article>' +
        '<article class="doc-panel">' +
          '<h2>Category Calibration Table</h2>' +
          '<p>Blended category multipliers computed directly from the snapshot\'s ' + p.live_comp_count + ' live non-CEX protocols.</p>' +
          '<div class="table-scroll">' +
            '<table>' +
              '<thead><tr>' +
                '<th>Category</th>' +
                '<th class="align-right">Live n</th>' +
                '<th class="align-right">Live Med</th>' +
                '<th class="align-right">Prior</th>' +
                '<th class="align-right">Applied</th>' +
                '<th>Source</th>' +
              '</tr></thead>' +
              '<tbody>' + catRows + '</tbody>' +
            '</table>' +
          '</div>' +
        '</article>' +
      '</section>'
    );
  }

  function renderDetailDrawer(activeRows) {
    if (!state.selectedSlug) {
      return '<div class="drawer-backdrop" hidden></div><aside class="drawer" hidden></aside>';
    }
    const row = activeRows.find((r) => r.slug === state.selectedSlug);
    if (!row) {
      return '<div class="drawer-backdrop" hidden></div><aside class="drawer" hidden></aside>';
    }

    const f = row.factors;
    const fp = row.farm_plan;
    const deltaClass = row.change_7d == null ? 'delta-flat' : row.change_7d > 0.05 ? 'delta-pos' : row.change_7d < -0.05 ? 'delta-neg' : 'delta-flat';

    const factorRows = [
      {
        label: 'TVL scale dampening',
        val: f.scale_dampening.toFixed(2) + 'x',
        pct: Math.min(100, Math.round(f.scale_dampening * 80)),
        tone: '',
      },
      {
        label: 'Category (' + (f.category_source === 'empirical+prior' ? f.category_live_comps + ' comps' : 'prior') + ')',
        val: fmtMult(f.category_multiplier),
        pct: Math.min(100, Math.round((f.category_multiplier / 1.4) * 100)),
        tone: f.category_multiplier >= 1.02 ? 'pos' : f.category_multiplier <= 0.85 ? 'neg' : '',
      },
      {
        label: '7d momentum (' + fmtPct(f.growth_clamped_pct) + ')',
        val: fmtMult(f.growth_multiplier),
        pct: Math.min(100, Math.round((f.growth_multiplier / 1.55) * 100)),
        tone: f.growth_multiplier > 1.01 ? 'pos' : f.growth_multiplier < 0.99 ? 'neg' : '',
      },
      {
        label: 'Maturity (' + (f.age_days == null ? '180d default' : f.age_days + 'd live') + ')',
        val: fmtMult(f.maturity_multiplier),
        pct: Math.min(100, Math.round((f.maturity_multiplier / 1.25) * 100)),
        tone: f.maturity_multiplier >= 1.05 ? 'pos' : '',
      },
      {
        label: 'Chain diversity (' + f.chain_count + ' chain' + (f.chain_count === 1 ? '' : 's') + ')',
        val: fmtMult(f.chain_multiplier),
        pct: Math.min(100, Math.round((f.chain_multiplier / 1.3) * 100)),
        tone: f.chain_multiplier > 1.01 ? 'pos' : '',
      },
    ];

    const factorBarsHtml = factorRows.map((item) =>
      '<div class="factor-row">' +
        '<span class="factor-name">' + escapeHtml(item.label) + '</span>' +
        '<div class="factor-track"><div class="factor-fill ' + item.tone + '" style="width:' + Math.max(8, item.pct) + '%"></div></div>' +
        '<span class="factor-val">' + escapeHtml(item.val) + '</span>' +
      '</div>',
    ).join('');

    const stepsHtml = fp.steps.map((st, idx) =>
      '<li class="step-item">' +
        '<div class="step-top">' +
          '<span class="step-phase"><span class="step-num">' + (idx + 1) + '</span>' + escapeHtml(st.phase) + '</span>' +
        '</div>' +
        '<p class="step-action">' + escapeHtml(st.action) + '</p>' +
        '<div class="step-meta">' +
          '<span><strong>Cost:</strong> ' + escapeHtml(st.cost) + '</span>' +
          '<span><strong>Time:</strong> ' + escapeHtml(st.time) + '</span>' +
        '</div>' +
      '</li>',
    ).join('');

    return (
      '<div class="drawer-backdrop" data-action="close-drawer"></div>' +
      '<aside class="drawer" role="dialog" aria-modal="true" aria-label="' + escapeHtml(row.name) + ' protocol details">' +
        '<div class="drawer-head">' +
          '<div>' +
            '<div class="drawer-badges">' +
              '<span class="badge badge-wl">Rank #' + row.rank + '</span>' +
              '<span class="badge ' + (row.cohort === 'watchlist' ? 'badge-wl' : 'badge-early') + '">' +
                (row.cohort === 'watchlist' ? 'Watchlist >= $50M' : 'Early < $50M') +
              '</span>' +
              '<span class="badge badge-early">No token recorded</span>' +
            '</div>' +
            '<h2 class="drawer-title">' + escapeHtml(row.name) + '</h2>' +
            '<div class="drawer-sub">' + escapeHtml(row.slug + ' · ' + row.category + ' · Listed ' + (row.listed_at || 'unreported')) + '</div>' +
            '<div class="chain-list" style="margin-top:8px">' +
              row.chains.map((c) => '<span class="chain-chip">' + escapeHtml(c) + '</span>').join('') +
            '</div>' +
          '</div>' +
          '<button type="button" class="close-btn" data-action="close-drawer">Close ✕</button>' +
        '</div>' +
        '<div class="kpi-grid">' +
          '<div class="kpi-box"><span>Implied value</span><strong style="color:var(--gold)">' + fmtUsd(row.implied_value_usd) + '</strong></div>' +
          '<div class="kpi-box"><span>Current TVL</span><strong>' + fmtUsd(row.tvl_usd) + '</strong></div>' +
          '<div class="kpi-box"><span>7d TVL change</span><strong class="' + deltaClass + '">' + fmtPct(row.change_7d) + '</strong></div>' +
          '<div class="kpi-box"><span>Launch signal</span><strong>' + row.launch_signal + ' / 100</strong></div>' +
        '</div>' +
        '<section class="drawer-section">' +
          '<div class="section-head">' +
            '<h3>Implied Valuation Breakdown</h3>' +
            '<span>Implied / TVL: ' + f.implied_fdv_to_tvl.toFixed(3) + 'x</span>' +
          '</div>' +
          '<div class="factor-table">' + factorBarsHtml + '</div>' +
          '<div class="factor-note">' +
            'Eff. TVL ' + fmtUsd(f.effective_tvl_usd) + ' × ' + f.market_ratio.toFixed(3) + 'x = ' + fmtUsd(f.base_value_usd) + ' base × ' +
            fmtMult(f.category_multiplier) + ' × ' + fmtMult(f.growth_multiplier) + ' × ' + fmtMult(f.maturity_multiplier) + ' × ' + fmtMult(f.chain_multiplier) +
            ' = ' + fmtUsd(row.implied_value_usd) +
          '</div>' +
        '</section>' +
        '<section class="drawer-section">' +
          '<div class="section-head">' +
            '<h3>Concrete Farming Playbook (' + fp.steps.length + ' steps)</h3>' +
            '<span>Primary: ' + escapeHtml(fp.primary_chain) + (fp.secondary_chain ? ' + ' + escapeHtml(fp.secondary_chain) : '') + '</span>' +
          '</div>' +
          '<div class="farm-summary">' +
            '<span class="farm-chip">Capital: <b>$' + fp.capital_min_usd + '-$' + fp.capital_max_usd + '</b></span>' +
            '<span class="farm-chip">Gas: <b>' + escapeHtml(fp.est_gas_usd) + '</b></span>' +
            '<span class="farm-chip">Hold: <b>' + fp.hold_days + ' days</b></span>' +
          '</div>' +
          '<ol class="step-list">' + stepsHtml + '</ol>' +
        '</section>' +
      '</aside>'
    );
  }

  function render() {
    const activeRows = computeActiveBoard();
    const facets = buildFacets(activeRows);
    const filteredRows = sortRadarRows(applyFilters(activeRows));
    const maxImplied = filteredRows.reduce((m, r) => (r.implied_value_usd > m ? r.implied_value_usd : m), 1);

    let mainView = '';
    if (state.tab === 'radar') {
      mainView = renderFilterBar(activeRows, filteredRows, facets) + renderRadarTable(filteredRows, maxImplied);
    } else if (state.tab === 'live') {
      mainView = renderFilterBar(activeRows, filteredRows, facets) + renderLiveTable();
    } else {
      mainView = renderMethodologyView();
    }

    const activeSearch = document.activeElement && document.activeElement.id === 'search-input';
    const selStart = activeSearch ? document.activeElement.selectionStart : null;

    root.innerHTML =
      renderHeader(activeRows) +
      renderFormulaRibbon() +
      renderTabs(activeRows) +
      mainView +
      '<footer class="footer-note">' +
        '<span>DefiLlama record indicates no token listed; implied values are model estimates, not token launch predictions.</span>' +
        '<span>Offline static build · Snapshot ' + escapeHtml(DATA.as_of) + '</span>' +
      '</footer>' +
      renderDetailDrawer(activeRows);

    root.setAttribute('aria-busy', 'false');

    if (activeSearch) {
      const inp = document.getElementById('search-input');
      if (inp) {
        inp.focus();
        if (selStart != null) inp.setSelectionRange(selStart, selStart);
      }
    }
  }

  // Event delegation
  root.addEventListener('click', (ev) => {
    const target = ev.target.closest('[data-tab],[data-cohort],[data-sort],[data-live-sort],[data-action],[data-slug]');
    if (!target) return;

    if (target.dataset.tab) {
      state.tab = target.dataset.tab;
      render();
      return;
    }
    if (target.dataset.cohort) {
      state.cohort = target.dataset.cohort;
      render();
      return;
    }
    if (target.dataset.sort) {
      const key = target.dataset.sort;
      if (state.sortKey === key) {
        state.sortDir = state.sortDir === 'asc' ? 'desc' : 'asc';
      } else {
        state.sortKey = key;
        state.sortDir = key === 'rank' || key === 'name' ? 'asc' : 'desc';
      }
      render();
      return;
    }
    if (target.dataset.liveSort) {
      const key = target.dataset.liveSort;
      if (state.liveSortKey === key) {
        state.liveSortDir = state.liveSortDir === 'asc' ? 'desc' : 'asc';
      } else {
        state.liveSortKey = key;
        state.liveSortDir = key === 'name' ? 'asc' : 'desc';
      }
      render();
      return;
    }
    if (target.dataset.action === 'toggle-sandbox') {
      state.sandboxOpen = !state.sandboxOpen;
      render();
      return;
    }
    if (target.dataset.action === 'reset-tuning') {
      state.tuning = Object.assign({}, DEFAULT_TUNING);
      render();
      return;
    }
    if (target.dataset.action === 'clear-filters') {
      state.cohort = 'all';
      state.category = 'all';
      state.chain = 'all';
      state.search = '';
      render();
      return;
    }
    if (target.dataset.action === 'close-drawer') {
      state.selectedSlug = null;
      render();
      return;
    }
    if (target.dataset.slug) {
      state.selectedSlug = target.dataset.slug;
      render();
    }
  });

  root.addEventListener('input', (ev) => {
    if (ev.target.id === 'search-input') {
      state.search = ev.target.value;
      render();
      return;
    }
    if (ev.target.dataset && ev.target.dataset.tune) {
      const key = ev.target.dataset.tune;
      state.tuning[key] = parseFloat(ev.target.value);
      render();
    }
  });

  root.addEventListener('change', (ev) => {
    if (ev.target.id === 'cat-select') {
      state.category = ev.target.value;
      render();
      return;
    }
    if (ev.target.id === 'chain-select') {
      state.chain = ev.target.value;
      render();
    }
  });

  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && state.selectedSlug !== null) {
      state.selectedSlug = null;
      render();
    }
  });

  initFromQuery();
  render();
})();

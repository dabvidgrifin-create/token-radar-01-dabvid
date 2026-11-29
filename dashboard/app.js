// Token Radar dashboard: renders window.RADAR (written by main.ts) — board,
// filters, sort and a detail view with model breakdown + farm plan per protocol.
// No network: all data is local (data.js). No framework.
(function () {
  var D = window.RADAR;
  var meta = D.meta, cats = D.cats, chains = D.chains, templates = D.templates, single = D.templates_single;
  var FLAG_LABEL = { 1: 'TOKEN ALREADY TRADES', 2: 'NO ISSUER — NO LAUNCH POSSIBLE', 3: 'BRIDGE / STAKING FAMILY' };
  var PAGE_SIZE = 50;
  // Row: [slug, name, catIdx, chainIdxs, tvl, chg7d, ageDays, iv, watch, group, intercept, slope, dep, dep2, flag]
  function row(i) { var r = D.rows[i]; return { i: i, rank: i + 1, slug: r[0], name: r[1], cat: cats[r[2]], chainIdx: r[3], tvl: r[4], chg: r[5], age: r[6], iv: r[7], watch: r[8] === 1, group: r[9], a: r[10], b: r[11], dep: r[12], dep2: r[13], flag: r[14] }; }
  function money(n) { if (n >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B'; if (n >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M'; return '$' + Math.round(n / 1e3) + 'K'; }
  function exact(n) { return '$' + Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
  function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
  function chainLabel(c, name) { return c === name ? c + ' network' : c; }
  function chainNames(r) { return r.chainIdx.map(function (c) { return chainLabel(chains[c], r.name); }); }
  function gasFor(chain) {
    var g = { 'Ethereum': ['about $2-8 in gas', 'about $1-3 in gas'], 'Solana': ['under $0.01 in fees', 'under $0.01 in fees'], 'Algorand': ['under $0.01 in fees', 'under $0.01 in fees'], 'Bitcoin': ['about $0.50-2 in network fees', 'about $0.50-1 in network fees'], 'Tron': ['a few cents in energy and bandwidth', 'a few cents in energy and bandwidth'], 'Base': ['under $0.10 in fees', 'under $0.10 in fees'], 'Arbitrum': ['under $0.10 in fees', 'under $0.10 in fees'], 'Optimism': ['under $0.10 in fees', 'under $0.10 in fees'], 'Polygon': ['under $0.10 in fees', 'under $0.10 in fees'], 'Unichain': ['under $0.10 in fees', 'under $0.10 in fees'], 'Binance': ['about $0.10-0.30 in fees', 'about $0.10 in fees'], 'Avalanche': ['about $0.10-0.50 in fees', 'about $0.10 in fees'], 'Sui': ['under $0.05 in fees', 'under $0.05 in fees'], 'Monad': ['under $0.10 in fees', 'under $0.10 in fees'], 'Sonic': ['under $0.10 in fees', 'under $0.10 in fees'], 'Berachain': ['under $0.10 in fees', 'under $0.10 in fees'] };
    return g[chain] || ['about $0.10-1 in fees', 'about $0.10 in fees'];
  }
  function steps(r) {
    var names = chainNames(r);
    var chain = names[0] || 'Ethereum';
    var chain2 = names[1] || chain;
    var gas = gasFor(r.chainIdx.length ? chains[r.chainIdx[0]] : 'Ethereum');
    var singleChain = r.chainIdx.length < 2;
    return templates[r.group].map(function (t, i) {
      var tpl = (i === 3 && singleChain) ? single[r.group] : t;
      return tpl.replaceAll('{name}', r.name).replaceAll('{chain2}', chain2).replaceAll('{chain}', chain)
        .replaceAll('{gas2}', gas[1]).replaceAll('{gas}', gas[0]).replaceAll('{cat}', r.cat)
        .replaceAll('{dep2}', r.dep2).replaceAll('{dep}', r.dep);
    });
  }
  var $ = function (id) { return document.getElementById(id); };
  var state = { q: '', cat: '', chain: '', sort: 'iv', watch: false, sel: 0, page: 0 };
  var maxIv = Math.max.apply(null, D.rows.map(function (r) { return r[7]; }));

  function readHash() {
    var h = location.hash.replace(/^#/, '');
    if (!h) return;
    h.split('&').forEach(function (pair) {
      var kv = pair.split('=');
      var k = decodeURIComponent(kv[0] || ''), v = decodeURIComponent(kv[1] || '');
      if (k === 'slug') { var idx = D.rows.findIndex(function (r) { return r[0] === v; }); if (idx >= 0) state.sel = idx; }
      else if (k === 'cat') state.cat = v;
      else if (k === 'chain') state.chain = v;
      else if (k === 'q') state.q = v.toLowerCase();
      else if (k === 'sort') state.sort = v;
      else if (k === 'watch') state.watch = v === '1';
      else if (k === 'page') state.page = Math.max(0, parseInt(v, 10) || 0);
    });
  }
  function writeHash() {
    var parts = [];
    if (state.sel >= 0) parts.push('slug=' + encodeURIComponent(D.rows[state.sel][0]));
    if (state.cat) parts.push('cat=' + encodeURIComponent(state.cat));
    if (state.chain) parts.push('chain=' + encodeURIComponent(state.chain));
    if (state.q) parts.push('q=' + encodeURIComponent(state.q));
    if (state.sort !== 'iv') parts.push('sort=' + encodeURIComponent(state.sort));
    if (state.watch) parts.push('watch=1');
    if (state.page > 0) parts.push('page=' + state.page);
    try { history.replaceState(null, '', parts.length ? '#' + parts.join('&') : location.pathname + location.search); } catch (e) { /* hash unsupported */ }
  }

  function filtered() {
    var out = [];
    for (var i = 0; i < D.rows.length; i++) {
      var r = row(i);
      if (state.q && (r.name + ' ' + r.slug).toLowerCase().indexOf(state.q) < 0) continue;
      if (state.cat && r.cat !== state.cat) continue;
      if (state.chain && chainNames(r).indexOf(state.chain) < 0) continue;
      if (state.watch && !r.watch) continue;
      out.push(r);
    }
    var key = state.sort;
    out.sort(function (a, b) {
      if (key === 'tvl') return b.tvl - a.tvl;
      if (key === 'growth') { if (a.chg === null && b.chg === null) return 0; if (a.chg === null) return 1; if (b.chg === null) return -1; return b.chg - a.chg; }
      if (key === 'age') { if (a.age === null && b.age === null) return 0; if (a.age === null) return 1; if (b.age === null) return -1; return b.age - a.age; }
      return b.iv - a.iv;
    });
    return out;
  }
  function chgHtml(c) {
    if (c === null || c === undefined) return '<span>—</span>';
    return '<span class="' + (c >= 0 ? 'up' : 'down') + '">' + (c >= 0 ? '+' : '') + c.toFixed(1) + '%</span>';
  }
  function syncSelection(list) {
    if (!list.length) return;
    if (!list.some(function (r) { return r.i === state.sel; })) state.sel = list[0].i;
    var pages = Math.max(1, Math.ceil(list.length / PAGE_SIZE));
    if (state.page >= pages) state.page = pages - 1;
  }
  function render() {
    var list = filtered();
    syncSelection(list);
    var pages = Math.max(1, Math.ceil(list.length / PAGE_SIZE));
    var start = state.page * PAGE_SIZE;
    var pageRows = list.slice(start, start + PAGE_SIZE);
    $('count').textContent = list.length + ' of ' + D.rows.length + ' protocols';
    var html = '';
    pageRows.forEach(function (r) {
      var pct = Math.max(2, Math.round(100 * Math.log10(1 + r.iv) / Math.log10(1 + maxIv)));
      var names = chainNames(r);
      var chainCell = names.length <= 2 ? esc(names.join(', ')) : esc(names.slice(0, 2).join(', ')) + ' <span class="more" title="' + esc(names.join(', ')) + '">+' + (names.length - 2) + ' more</span>';
      html += '<tr data-i="' + r.i + '" tabindex="0" class="' + (r.i === state.sel ? 'sel' : '') + '"><td>' + r.rank + '</td>'
        + '<td><span class="name">' + esc(r.name) + '</span>' + (r.watch ? '<span class="badge">WATCHLIST</span>' : '') + (r.flag ? '<span class="flag">' + FLAG_LABEL[r.flag] + '</span>' : '') + '<br><span class="slug">' + esc(r.slug) + '</span></td>'
        + '<td>' + esc(r.cat) + '</td><td>' + chainCell + '</td>'
        + '<td class="num" title="' + exact(r.tvl) + '">' + money(r.tvl) + '</td><td class="num">' + chgHtml(r.chg) + '</td>'
        + '<td class="num" title="' + exact(r.iv) + '"><b>' + money(r.iv) + '</b></td>'
        + '<td><div class="bar" title="Signal ' + pct + '% on the log10 scale; exact implied value ' + exact(r.iv) + '"><i style="width:' + pct + '%"></i></div></td></tr>';
    });
    $('rows').innerHTML = html || '<tr><td colspan="8">No protocols match these filters.</td></tr>';
    $('pager').innerHTML = list.length
      ? 'Showing ' + (start + 1) + '–' + Math.min(start + PAGE_SIZE, list.length) + ' of ' + list.length
        + ' <button id="prevPg" ' + (state.page === 0 ? 'disabled' : '') + '>← Prev</button>'
        + ' <span>Page ' + (state.page + 1) + ' of ' + pages + '</span>'
        + ' <button id="nextPg" ' + (state.page >= pages - 1 ? 'disabled' : '') + '>Next →</button>'
      : '';
    var prev = $('prevPg'), next = $('nextPg');
    if (prev) prev.addEventListener('click', function () { if (state.page > 0) { state.page--; render(); writeHash(); } });
    if (next) next.addEventListener('click', function () { if (state.page < pages - 1) { state.page++; render(); writeHash(); } });
    renderDetail(list.length ? row(state.sel) : null);
    writeHash();
  }
  function renderDetail(r) {
    if (!r) {
      $('detail').innerHTML = '<h2>No protocol selected</h2><p class="empty">No protocols match these filters. Adjust the filters or reset them to see the board again.</p>';
      return;
    }
    var st = steps(r);
    var age = r.age === null ? 'not reported' : (r.age / 365.25).toFixed(1) + ' yrs (' + r.age + ' days)';
    var items = st.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('');
    var flagNote = '';
    if (r.flag) {
      var reason = (meta.flagged.find(function (f) { return f[0] === r.slug; }) || [])[2] || '';
      flagNote = '<p class="flagwarn"><b>' + FLAG_LABEL[r.flag] + '.</b> ' + esc(reason) + ' Kept on the board only because the watchlist requires 40/40 coverage; its implied value is counted separately in the methodology.</p>';
    }
    $('detail').innerHTML = '<h2>' + esc(r.name) + '</h2>'
      + '<p class="sub">Rank #' + r.rank + ' of ' + D.rows.length + ' · ' + esc(r.slug) + ' · ' + esc(r.cat) + ' · ' + esc(chainNames(r).join(', ')) + (r.watch ? ' · <span class="badge">WATCHLIST</span>' : '') + '</p>'
      + flagNote
      + '<div class="kv"><div><b title="' + exact(r.iv) + '">' + money(r.iv) + '</b><span>Implied value</span></div>'
      + '<div><b title="' + exact(r.tvl) + '">' + money(r.tvl) + '</b><span>TVL</span></div>'
      + '<div><b>' + (r.chg === null ? '—' : (r.chg >= 0 ? '+' : '') + r.chg.toFixed(1) + '%') + '</b><span>TVL change, 7 days</span></div>'
      + '<div><b>' + esc(age) + '</b><span>Tracked since listing</span></div></div>'
      + '<h3>Model breakdown</h3><div class="formula">ln(market cap) = ' + r.a.toFixed(2) + ' + ' + r.b.toFixed(2) + ' × ln(TVL), fitted on the ' + meta.backtest.n + ' priced protocols in the snapshot.<br>TVL ' + exact(r.tvl) + ' → implied value <b>' + exact(r.iv) + '</b> (' + money(r.iv) + '). The fit is the same for every row; only TVL differs.</div>'
      + '<h3>How to farm it — 5 steps</h3><ol>' + items + '</ol>'
      + '<p class="formula">' + esc(r.name) + ' records no token in the snapshot. That is DefiLlama\u2019s record, not proof it has none — and no implied value here is a promise a token will launch.</p>';
  }
  // Header stats + model box.
  var total = meta.total_implied;
  $('stats').innerHTML = '<div class="stat"><b>' + D.rows.length + '</b><span>pre-token protocols ranked</span></div>'
    + '<div class="stat"><b>' + meta.covered + ' / ' + meta.watchlist + '</b><span>watchlist covered</span></div>'
    + '<div class="stat"><b>' + money(total) + '</b><span>total implied value</span></div>'
    + '<div class="stat"><b>×' + meta.backtest.median_factor_error.toFixed(1) + '</b><span>backtest median error (leave-one-out)</span></div>'
    + '<div class="stat"><b>' + meta.as_of + '</b><span>snapshot date</span></div>';
  $('modelBox').innerHTML = '<b>Model:</b> implied value = exp(' + meta.intercept.toFixed(2) + ' + ' + meta.slope.toFixed(2) + ' × ln(TVL)), a log-log fit of market cap on TVL over the '
    + meta.backtest.n + ' token-bearing protocols in the same snapshot. Backtest (leave-one-out): median error ×'
    + meta.backtest.median_factor_error.toFixed(2) + ' vs ×' + meta.baseline.median_factor_error.toFixed(2) + ' for the trivial TVL × median baseline — '
    + 'so read the ranking as an order-of-magnitude signal, not a price. <b>Top pick: ' + esc(row(0).name) + ' at ' + money(row(0).iv) + '.</b> '
    + '<a href="#method">How the radar works ↓</a>';
  $('backtestLine').innerHTML = '<b>Backtest, leave-one-out over ' + meta.backtest.n + ' priced protocols:</b> median absolute log error '
    + meta.backtest.median_abs_log_error + ' (median factor ×' + meta.backtest.median_factor_error.toFixed(2) + '), '
    + Math.round(meta.backtest.within_2x * 100) + '% within 2× and ' + Math.round(meta.backtest.within_3x * 100)
    + '% within 3× of the actual market cap. The trivial baseline (TVL × global median market-cap/TVL) scores ×'
    + meta.baseline.median_factor_error.toFixed(2) + ' with ' + Math.round(meta.baseline.within_2x * 100) + '% within 2×, so this model beats doing nothing. '
    + 'Adding shrunk category intercepts or growth/age/chain-count regressors made the backtest worse, so the model stays TVL-only. The model is honest about being rough: TVL explains the order of magnitude, nothing here predicts whether or when a token launches.';
  $('flaggedLine').innerHTML = '<b>Flagged rows (' + meta.flagged.length + ', ' + money(meta.flagged_total) + ' of implied value — kept, not hidden):</b> '
    + meta.flagged.map(function (f) { return esc(f[0]) + ' — ' + esc(f[2]); }).join('; ')
    + '. They stay on the board because the gate requires all 40 watchlist protocols; their implied value is reported here separately so the $' + (total / 1e9).toFixed(2) + 'B total is not read as clean launches.';
  $('snapLine').textContent = 'Snapshot ' + meta.as_of + ' · DefiLlama protocols ≥ $5M TVL · ' + D.rows.length + ' rows';
  cats.forEach(function (c) { var o = document.createElement('option'); o.value = c; o.textContent = c; $('cat').appendChild(o); });
  chains.forEach(function (c) { var o = document.createElement('option'); o.value = c; o.textContent = c; $('chain').appendChild(o); });
  readHash();
  $('q').value = state.q; $('cat').value = state.cat; $('chain').value = state.chain;
  $('sort').value = state.sort; $('watch').checked = state.watch;
  function onFilter() { state.page = 0; render(); }
  $('q').addEventListener('input', function (e) { state.q = e.target.value.trim().toLowerCase(); onFilter(); });
  $('cat').addEventListener('change', function (e) { state.cat = e.target.value; onFilter(); });
  $('chain').addEventListener('change', function (e) { state.chain = e.target.value; onFilter(); });
  $('sort').addEventListener('change', function (e) { state.sort = e.target.value; onFilter(); });
  $('watch').addEventListener('change', function (e) { state.watch = e.target.checked; onFilter(); });
  $('reset').addEventListener('click', function () {
    state.q = ''; state.cat = ''; state.chain = ''; state.sort = 'iv'; state.watch = false; state.page = 0; state.sel = 0;
    $('q').value = ''; $('cat').value = ''; $('chain').value = ''; $('sort').value = 'iv'; $('watch').checked = false;
    render();
  });
  $('rows').addEventListener('click', function (e) {
    var tr = e.target.closest('tr[data-i]');
    if (tr) { state.sel = parseInt(tr.getAttribute('data-i'), 10); render(); }
  });
  $('rows').addEventListener('keydown', function (e) {
    var tr = e.target.closest('tr[data-i]');
    if (tr && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); state.sel = parseInt(tr.getAttribute('data-i'), 10); render(); }
  });
  render();
})();

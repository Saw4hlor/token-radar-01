// Launch Radar v3 dashboard — plain script, no framework, no network.
// Data arrives as window.RADAR in ../data.js, produced by the same run that
// wrote board.json, so what is on screen here is exactly what was scored.
// The hash carries the view: #/ board, #/?verdict=farm&sort=net a filtered
// board, #/p/<slug> one protocol's detail sheet.
(function () {
  'use strict';

  var R = window.RADAR;
  var MODEL = R.model;
  var META = R.meta;
  var CONSTS = R.farm_constants;
  var root = document.getElementById('app');

  // -- small formatters -----------------------------------------------------
  function html(s) {
    return String(s).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }
  function dollars(n) { return '$' + Math.round(n).toLocaleString('en-US'); }
  function compact(n) {
    if (n >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (n >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (n >= 1e3) return '$' + (n / 1e3).toFixed(1) + 'k';
    return dollars(n);
  }
  function percent(n, digits) {
    return (n * 100).toFixed(digits === undefined ? 1 : digits) + '%';
  }
  function changeCell(n) {
    if (n === null || n === undefined) return '<span class="sub">no 7d reading</span>';
    var cls = n >= 0 ? 'pos' : 'neg';
    var sign = n >= 0 ? '+' : '';
    return '<span class="' + cls + '">' + sign + n.toFixed(1) + '%</span>';
  }
  function ageLabel(days) {
    if (days === null || days === undefined) return 'unlisted date';
    if (days < 60) return days + 'd';
    if (days < 730) return Math.round(days / 30.4) + ' mo';
    return (days / 365.25).toFixed(1) + ' yrs';
  }
  function verdictBadge(v) {
    return '<span class="badge ' + v + '">' + v + '</span>';
  }

  // -- routing ---------------------------------------------------------------
  function parseRoute() {
    var raw = location.hash.replace(/^#\/?/, '');
    var query = {};
    var mark = raw.indexOf('?');
    if (mark >= 0) {
      new URLSearchParams(raw.slice(mark + 1)).forEach(function (value, key) { query[key] = value; });
      raw = raw.slice(0, mark);
    }
    if (raw.indexOf('p/') === 0) return { view: 'detail', slug: raw.slice(2), query: query };
    return { view: 'board', query: query };
  }

  // -- shared chrome -----------------------------------------------------------
  function topBar() {
    return '<header class="top">' +
      '<div class="wordmark">LAUNCH<b>RADAR</b></div>' +
      '<div class="tagline">Pre-token protocols ranked by an implied value fitted on the snapshot\'s own traded protocols — ' +
      'the model chosen by leave-one-out cross-validation, in the open — with a farm plan for every row, netted to the dollar.</div>' +
      '<div class="src">' + html(META.source) + '<br>snapshot ' + html(META.as_of) + ' · board built from these bytes alone</div>' +
      '</header>';
  }

  function kpiStrip() {
    var tiles = [
      [META.scanned, 'protocols scanned'],
      [META.no_token, 'record no token'],
      [META.board_rows, 'ranked on the board'],
      [META.watchlist_covered + '/' + META.watchlist, 'watchlist covered'],
      [META.peers_fit, 'traded peers fitted'],
      ['<em>×' + MODEL.loo.median_factor.toFixed(2) + '</em>', 'median error, leave-one-out'],
      ['<em>×' + MODEL.walkForward.median_factor.toFixed(2) + '</em>', 'walk-forward error'],
      [compact(META.total_implied_usd), 'total implied value'],
    ];
    var cells = tiles.map(function (tile) {
      return '<div class="kpi"><div class="v">' + tile[0] + '</div><div class="k">' + tile[1] + '</div></div>';
    }).join('');
    return '<div class="kpis">' + cells + '</div>' +
      '<p class="axes"><b>Rank is by implied value; the verdict prices your plan, not the protocol.</b> ' +
      'Plans are sized for a wallet of at most ' + dollars(CONSTS.capitalMax) + ': on the giants that is a rounding error in the allocation, ' +
      'so they read thin however large the prize. The season\'s farms sit lower down, where the same dollars buy a real share.</p>';
  }

  // -- the board ---------------------------------------------------------------
  var SORT_KEYS = {
    rank: ['Rank', function (r) { return r.rank; }],
    value: ['Implied value', function (r) { return r.implied_value_usd; }],
    tvl: ['TVL', function (r) { return r.tvl_usd; }],
    net: ['Plan net', function (r) { return r.plan.net_usd; }],
    ph: ['$/hour', function (r) { return r.plan.per_hour_usd; }],
    chg: ['7d change', function (r) { return r.change_7d === null ? -1e9 : r.change_7d; }],
    age: ['Age', function (r) { return r.age_days === null ? -1 : r.age_days; }],
  };

  function optionTag(value, current, label) {
    var selected = current === value ? ' selected' : '';
    return '<option value="' + html(value) + '"' + selected + '>' + html(label) + '</option>';
  }

  function boardPage(q) {
    var categories = [];
    var chainNames = {};
    R.rows.forEach(function (r) {
      if (r.category && categories.indexOf(r.category) < 0) categories.push(r.category);
      (r.chains || []).forEach(function (c) { chainNames[c] = true; });
    });
    categories.sort();
    var chains = Object.keys(chainNames).sort();

    var sortName = SORT_KEYS[q.sort] ? q.sort : 'rank';
    var visible = R.rows.filter(function (r) {
      if (q.q && (r.name + ' ' + r.slug + ' ' + (r.category || '')).toLowerCase().indexOf(q.q.toLowerCase()) < 0) return false;
      if (q.cat && r.category !== q.cat) return false;
      if (q.chain && (r.chains || []).indexOf(q.chain) < 0) return false;
      if (q.verdict && r.verdict !== q.verdict) return false;
      if (q.watch === '1' && !r.watchlist) return false;
      return true;
    });
    var keyFn = SORT_KEYS[sortName][1];
    visible = visible.slice().sort(function (a, b) { return keyFn(b) - keyFn(a) || a.rank - b.rank; });
    if (sortName === 'rank') visible.sort(function (a, b) { return a.rank - b.rank; });

    var controls = '<div class="controls">' +
      '<input type="search" id="f-q" placeholder="Search name, slug, category" value="' + html(q.q || '') + '">' +
      '<select id="f-cat">' + optionTag('', q.cat || '', 'All categories') +
        categories.map(function (c) { return optionTag(c, q.cat || '', c); }).join('') + '</select>' +
      '<select id="f-chain">' + optionTag('', q.chain || '', 'All chains') +
        chains.map(function (c) { return optionTag(c, q.chain || '', c); }).join('') + '</select>' +
      '<select id="f-verdict">' + optionTag('', q.verdict || '', 'All verdicts') +
        ['farm', 'thin', 'skip'].map(function (v) { return optionTag(v, q.verdict || '', v[0].toUpperCase() + v.slice(1)); }).join('') + '</select>' +
      '<label class="chk"><input type="checkbox" id="f-watch"' + (q.watch === '1' ? ' checked' : '') + '> Watchlist only</label>' +
      '<select id="f-sort">' + Object.keys(SORT_KEYS).map(function (k) { return optionTag(k, sortName, 'Sort: ' + SORT_KEYS[k][0]); }).join('') + '</select>' +
      '<span class="count">' + visible.length + ' of ' + R.rows.length + ' rows</span></div>';

    var headRow = '<tr><th>#</th><th>Protocol</th><th>TVL</th><th>7d</th><th>Age</th><th>Implied value</th>' +
      '<th>Rank range</th><th>Your share</th><th>Plan net</th><th>$/hour</th><th>Verdict</th></tr>';
    var bodyRows = visible.map(function (r) {
      return '<tr data-slug="' + html(r.slug) + '"><td>' + r.rank + '</td>' +
        '<td class="name"><span class="nm">' + html(r.name) + '</span>' +
        '<span class="ct">' + html(r.category || 'Uncategorised') + '</span>' +
        (r.watchlist ? '<span class="wbadge">WATCHLIST</span>' : '') + '</td>' +
        '<td>' + compact(r.tvl_usd) + '</td>' +
        '<td>' + changeCell(r.change_7d) + '</td>' +
        '<td>' + ageLabel(r.age_days) + '</td>' +
        '<td>' + dollars(r.implied_value_usd) + '<span class="sub">' + compact(r.implied_low) + ' – ' + compact(r.implied_high) + '</span></td>' +
        '<td>' + r.rank_best + ' – ' + r.rank_worst + '</td>' +
        '<td>' + percent(r.plan.share, 3) + '</td>' +
        '<td>' + dollars(r.plan.net_usd) + '</td>' +
        '<td>' + dollars(r.plan.per_hour_usd) + '</td>' +
        '<td>' + verdictBadge(r.verdict) + '</td></tr>';
    }).join('');

    return topBar() + kpiStrip() + controls +
      '<table class="board" id="board"><thead>' + headRow + '</thead><tbody>' + bodyRows + '</tbody></table>' +
      methodBlock() + peersBlock() + accountingBlock() + footNote();
  }

  // -- one protocol's detail sheet ----------------------------------------------
  function fiveNearest(row) {
    var target = Math.log(row.tvl_usd);
    return R.peers.slice().sort(function (a, b) {
      return Math.abs(Math.log(a.tvl_usd) - target) - Math.abs(Math.log(b.tvl_usd) - target);
    }).slice(0, 5);
  }

  function detailPage(slug) {
    var row = null;
    R.rows.forEach(function (candidate) { if (candidate.slug === slug) row = candidate; });
    if (!row) {
      return topBar() + '<p class="axes">No board row for ' + html(slug) + '. <a href="#/">Back to the board</a></p>';
    }
    var plan = row.plan;
    var facts = [
      [compact(row.tvl_usd), 'TVL (snapshot)'],
      [row.change_7d === null ? '—' : (row.change_7d >= 0 ? '+' : '') + row.change_7d.toFixed(1) + '%', 'TVL change, 7 days'],
      [ageLabel(row.age_days), 'tracked with no token'],
      [(row.chains || []).join(', ') || '—', 'chains'],
      [dollars(row.implied_value_usd), 'implied value'],
      [compact(row.implied_low) + ' – ' + compact(row.implied_high), '80% interval (model)'],
      ['#' + row.rank + ' (' + row.rank_best + '–' + row.rank_worst + ')', 'rank (range)'],
      [row.watchlist ? 'yes' : 'no', 'on the house watchlist'],
      [dollars(plan.capital), 'plan capital'],
      [plan.weeks + ' wks · ' + plan.hours + ' hrs active', 'plan window'],
      [dollars(plan.gas_usd) + ' gas · ' + dollars(plan.opportunity_usd) + ' idle cost', 'plan costs'],
      [percent(plan.share, 3) + ' of ' + compact(plan.pool_usd), 'your share of the allocation'],
      [dollars(plan.gross_usd), 'gross if it launches at implied'],
      [dollars(plan.net_usd) + ' · ' + dollars(plan.per_hour_usd) + '/hr', 'plan net'],
      [dollars(plan.breakeven_usd), 'break-even launch value'],
      [row.verdict.toUpperCase(), 'verdict'],
    ];
    var factCells = facts.map(function (fact) {
      return '<div class="cell"><div class="v">' + fact[0] + '</div><div class="k">' + fact[1] + '</div></div>';
    }).join('');
    var peerRows = fiveNearest(row).map(function (peer) {
      return '<tr><td>' + html(peer.name) + '</td><td>' + compact(peer.tvl_usd) + '</td><td>' + dollars(peer.mcap_usd) +
        '</td><td>' + dollars(peer.predicted_usd) + '</td><td>×' + Math.exp(Math.abs(peer.log_error)).toFixed(2) + '</td></tr>';
    }).join('');
    var stepItems = row.farm_steps.map(function (step) { return '<li>' + html(step) + '</li>'; }).join('');

    return topBar() +
      '<div class="overlay"><div class="sheet">' +
      '<a class="back" href="#/">← Back to the board</a>' +
      '<h2>' + html(row.name) + '<span class="ct">' + html(row.category || 'Uncategorised') + ' · rank #' + row.rank + ' of ' + R.rows.length + '</span></h2>' +
      '<div class="grid">' + factCells + '</div>' +
      '<h3>How this value is derived</h3>' +
      '<p>The model is one line fitted on the ' + MODEL.n + ' traded peers: <b>' + html(MODEL.equation) + '</b>. ' +
      'At ' + html(row.name) + '\'s TVL of ' + dollars(row.tvl_usd) + ' it gives ' + dollars(row.implied_value_usd) + '. The interval is the model\'s own ' +
      'leave-one-out residual band (10th to 90th percentile, ×' + Math.exp(MODEL.loo.q10).toFixed(2) + ' to ×' + Math.exp(MODEL.loo.q90).toFixed(2) + '), ' +
      'and the rank range is simulated from the same residuals: every row on the board is redrawn and re-ranked 400 times, and the range is the ' +
      '10th to 90th percentile of the ranks this row lands in. The five traded peers nearest in size, priced by the same line:</p>' +
      '<table class="mini"><tr><th>Peer</th><th>TVL</th><th>Actual cap</th><th>Model price</th><th>Error</th></tr>' + peerRows + '</table>' +
      '<h3>The farm plan, netted</h3>' +
      '<p>Verdict <b>' + row.verdict + '</b>: the plan nets <b>' + dollars(plan.net_usd) + '</b> if a token launches at the implied value — ' +
      'your ' + percent(plan.share, 3) + ' of a ' + percent(CONSTS.allocationShare, 0) + ' community allocation (' + dollars(plan.pool_usd) + ') is ' + dollars(plan.gross_usd) + ' gross, ' +
      'less ' + dollars(plan.gas_usd) + ' of gas and ' + dollars(plan.opportunity_usd) + ' of idle-capital cost over ' + plan.weeks + ' weeks. ' +
      'It breaks even at a launch of ' + dollars(plan.breakeven_usd) + ', and pays ' + dollars(plan.per_hour_usd) + ' per active hour. ' +
      (plan.verdict_note ? '<b>Note:</b> ' + html(plan.verdict_note) + '. ' : '') +
      'The value is conditional: this radar does not claim a token will launch, only what it would be worth at today\'s record and what farming it costs.</p>' +
      '<ol class="steps">' + stepItems + '</ol>' +
      '</div></div>';
  }

  // -- method, peers, accounting ---------------------------------------------------
  function methodBlock() {
    var candidateRows = MODEL.candidates.map(function (c) {
      var cls = c.name === MODEL.chosen ? ' class="chosen"' : '';
      return '<tr' + cls + '><td>' + html(c.name) + '</td><td>' + html(c.terms) + '</td><td>' + c.n +
        '</td><td>×' + c.loo_median_factor.toFixed(2) + '</td><td>' + c.loo_r2.toFixed(3) + '</td></tr>';
    }).join('');
    var deadNames = R.set_aside
      .filter(function (x) { return x.reason === 'dead-record'; })
      .map(function (x) { return x.name; })
      .join(', ');
    return '<section class="block" id="method"><h2><span>§</span> The method, and how it was checked</h2>' +
      '<p><b>The anchor is the market itself.</b> Of the snapshot\'s 758 protocols, 144 carry a market cap. Sixteen of those records are ' +
      'not prices — a cap of zero, or a −1 sentinel — and are set aside by name (' + html(deadNames) + '); the other <b>' + MODEL.n + ' traded protocols are the fitting set</b>. ' +
      'A protocol that records no token is priced by the line those peers draw between TVL and market cap:</p>' +
      '<div class="eq">' + html(MODEL.equation) + ' &nbsp;·&nbsp; fitted on ' + MODEL.n + ' peers</div>' +
      '<p><b>The line was chosen by cross-validation, not by taste.</b> Every candidate below was fitted on the same peers and scored by ' +
      'leave-one-out: each peer is priced by a model that never saw it, and the median miss is reported as a multiple. TVL alone won. ' +
      'Growth, age and chain count — the figures a radar is expected to use — each made the out-of-sample score worse, and the full model\'s ' +
      'growth coefficient is <b>' + MODEL.growthCoefFull.toFixed(2) + '</b>: in this snapshot a one-week TVL spike marks mercenary capital the market ' +
      'prices lower, not momentum it pays for. Category medians, the previous version\'s approach, miss by half again as much. ' +
      'Those figures still work here — they set each plan\'s window and cadence and are printed beside every value — they are not allowed to move the price, because the peers say they should not.</p>' +
      '<table class="mini"><tr><th>Candidate model</th><th>Terms</th><th>Peers</th><th>Median miss (LOO)</th><th>R² (LOO)</th></tr>' + candidateRows + '</table>' +
      '<p><b>Walk-forward check:</b> fitted on the ' + MODEL.walkForward.train_n + ' peers listed before 2023 alone, the shipped line prices the ' +
      MODEL.walkForward.test_n + ' peers listed after with a median miss of <b>×' + MODEL.walkForward.median_factor.toFixed(2) + '</b>. ' +
      '<b>Interval check:</b> the board\'s 80% band is the leave-one-out residual band; on the peers themselves it contains the actual cap ' +
      percent(MODEL.loo.coverage80, 0) + ' of the time, against the 80% it promises. Median miss ×' + MODEL.loo.median_factor.toFixed(2) + ' is the honest ' +
      'uncertainty of pricing a token that does not exist from one snapshot: the ranges on the board are wide because the truth is wide. ' +
      'Rank ranges come from the same residuals by simulation — redraw every row, re-rank, 400 times — not from pricing every rival at the ' +
      'far end of its interval, which would hand nearly every row the whole board.</p>' +
      '<h3 style="color:var(--accent);font-size:14.5px;letter-spacing:.05em;text-transform:uppercase">Farm-plan arithmetic</h3>' +
      '<p>Every plan uses the same stated constants: a community allocation of <b>' + percent(CONSTS.allocationShare, 0) + '</b> of implied value at launch; ' +
      'competing farmer capital of <b>' + percent(CONSTS.aggregateFarmShare, 0) + ' of TVL</b> (never under ' + dollars(CONSTS.aggregateFarmFloor) + '); plan capital of ' +
      percent(CONSTS.capitalPerTvl, 2) + ' of TVL, clamped to ' + dollars(CONSTS.capitalMin) + '–' + dollars(CONSTS.capitalMax) + '; idle capital priced at ' + percent(CONSTS.opportunityApy, 1) + ' a year; ' +
      'gas per action of $6.50 on Ethereum, $0.15 on Solana, $1.20 on Bitcoin, $0.35 elsewhere. A plan is a <b>farm</b> when it nets at least ' +
      dollars(CONSTS.farmNetMin) + ', at least ' + dollars(CONSTS.farmPerHourMin) + ' per active hour, and at least ' + percent(CONSTS.farmRocMin, 0) + ' on its capital for the season; ' +
      '<b>thin</b> when it merely pays for itself; <b>skip</b> when it does not. One downgrade applies on top: a protocol whose TVL fell 25% or more in ' +
      'seven days drops a rung, because a shrinking protocol is not farmed however the plan nets. Halve the allocation to 2.5% and every gross halves — ' +
      'the break-even column already states the launch value at which each plan exactly pays, so the sensitivity needs no trust.</p></section>';
  }

  function peersBlock() {
    var rowsHtml = R.peers.map(function (peer) {
      return '<tr><td>' + html(peer.name) + '</td><td>' + compact(peer.tvl_usd) + '</td><td>' + dollars(peer.mcap_usd) +
        '</td><td>' + dollars(peer.predicted_usd) + '</td><td>×' + Math.exp(Math.abs(peer.log_error)).toFixed(2) + '</td></tr>';
    }).join('');
    return '<section class="block" id="peers"><h2><span>§</span> The fitted peers: the model pricing tokens that exist</h2>' +
      '<p>These ' + R.peers.length + ' protocols already trade; the shipped line prices each from its TVL alone. This is the evidence the ' +
      'board\'s values rest on — the same fit, the same equation, nothing refitted per row. Errors are the in-sample miss; the leave-one-out ' +
      'median (×' + MODEL.loo.median_factor.toFixed(2) + ') is the honest one and is the figure the headline uses.</p>' +
      '<table class="mini"><tr><th>Peer</th><th>TVL</th><th>Actual cap</th><th>Model price</th><th>Error</th></tr>' + rowsHtml + '</table></section>';
  }

  var REASON_HEADINGS = {
    live: 'Already trades (fitted peers, above)',
    'dead-record': 'Records a market cap that is not a price — set aside from the fit',
    'token-unpriced': 'A token is recorded but no market cap — already tokenised, nothing to rank',
    product: 'A wrapped, staked or bridged product of a token that already trades',
    versioned: 'A versioned deployment of another protocol',
  };

  function accountingBlock() {
    var grouped = {};
    R.set_aside.forEach(function (entry) {
      if (!grouped[entry.reason]) grouped[entry.reason] = [];
      grouped[entry.reason].push(entry);
    });
    var out = '<section class="block" id="accounting"><h2><span>§</span> Every protocol accounted for</h2>' +
      '<p>The snapshot holds ' + META.scanned + ' protocols. ' + META.board_rows + ' are ranked on the board and ' + META.peers_fit + ' are the fitted peers above. ' +
      'The remaining ' + META.set_aside + ' are set aside, each for one stated reason — a radar that silently drops two thirds of its snapshot is not a radar.</p>';
    Object.keys(REASON_HEADINGS).forEach(function (key) {
      var group = grouped[key];
      if (!group || key === 'live') return;
      var items = group.map(function (entry) {
        return '<div><b>' + html(entry.name) + '</b> · ' + compact(entry.tvl_usd) + ' TVL</div>';
      }).join('');
      out += '<h3 style="color:var(--accent);font-size:14.5px;letter-spacing:.05em;text-transform:uppercase">' +
        REASON_HEADINGS[key] + ' (' + group.length + ')</h3><div class="cols">' + items + '</div>';
    });
    return out + '</section>';
  }

  function footNote() {
    return '<footer>Launch Radar reads one sealed DefiLlama snapshot (' + html(META.as_of) + ') and nothing else: no live prices, no launch ' +
      'announcements, no protocol is special-cased by name. An implied value is this entry\'s own claim about what a token would be worth if the ' +
      'protocol\'s record stayed as it is; it is not a prediction that a token will be issued, and a farm plan\'s net is conditional on a launch ' +
      'at that value. Snapshot source: ' + html(META.source) + '.</footer>';
  }

  // -- wiring ---------------------------------------------------------------------
  function render() {
    var route = parseRoute();
    root.innerHTML = route.view === 'detail' ? detailPage(route.slug) : boardPage(route.query);
    window.scrollTo(0, 0);
    wireControls();
  }

  function wireControls() {
    function currentParams() {
      var params = new URLSearchParams();
      var search = document.getElementById('f-q');
      if (search && search.value) params.set('q', search.value);
      var cat = document.getElementById('f-cat');
      if (cat && cat.value) params.set('cat', cat.value);
      var chain = document.getElementById('f-chain');
      if (chain && chain.value) params.set('chain', chain.value);
      var verdict = document.getElementById('f-verdict');
      if (verdict && verdict.value) params.set('verdict', verdict.value);
      var watch = document.getElementById('f-watch');
      if (watch && watch.checked) params.set('watch', '1');
      var sort = document.getElementById('f-sort');
      if (sort && sort.value && sort.value !== 'rank') params.set('sort', sort.value);
      return params;
    }
    function refresh() {
      var params = currentParams();
      var text = params.toString();
      history.replaceState(null, '', '#/' + (text ? '?' + text : ''));
      root.innerHTML = boardPage(parseRoute().query);
      wireControls();
      var search = document.getElementById('f-q');
      if (search) {
        search.focus();
        search.setSelectionRange(search.value.length, search.value.length);
      }
    }
    ['f-cat', 'f-chain', 'f-verdict', 'f-sort'].forEach(function (id) {
      var el = document.getElementById(id);
      if (el) el.addEventListener('change', refresh);
    });
    var watchBox = document.getElementById('f-watch');
    if (watchBox) watchBox.addEventListener('change', refresh);
    var searchBox = document.getElementById('f-q');
    if (searchBox) searchBox.addEventListener('input', refresh);
    document.querySelectorAll('tr[data-slug]').forEach(function (tr) {
      tr.addEventListener('click', function () {
        location.hash = '#/p/' + tr.getAttribute('data-slug');
      });
    });
  }

  window.addEventListener('hashchange', render);
  render();
})();

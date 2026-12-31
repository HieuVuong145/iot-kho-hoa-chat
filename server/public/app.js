// Dashboard: tải trạng thái qua REST, cập nhật realtime qua Socket.IO (SPEC mục 10).
// Mọi trạng thái hiển thị lấy từ `state` thiết bị báo, không suy ra từ lệnh đã gửi.
import { REASON_VI, ZONE_NAMES, ZONE_PROFILES, LIMITS } from '/shared/contract.js';

const ZONES = ['khuA', 'khuB'];
const WINDOW_MS = 10 * 60 * 1000;

const LEVEL = {
  normal: ['Bình thường', 'good'],
  warn: ['Cảnh báo', 'warning'],
  alarm: ['Báo động', 'critical'],
  warmup: ['Đang làm nóng', 'neutral'],
  fault: ['Lỗi cảm biến', 'fault'],
};
const FAN_REASON = {
  alarm: 'do báo động',
  purge: 'thông gió sau báo động',
  fault: 'an toàn khi lỗi cảm biến',
  auto: 'tự động',
};
const SEVERITY = { critical: ['Nghiêm trọng', 'critical'], warning: ['Cảnh báo', 'warning'], info: ['Thông tin', 'info'] };
const GATE_STATE = {
  idle: ['Sẵn sàng', 'neutral'],
  checking: ['Đang kiểm tra', 'neutral'],
  granted: ['Cấp phép', 'good'],
  denied: ['Từ chối', 'critical'],
};
const GATE_REASON = {
  ppe_ok: 'Có dải phản quang',
  no_ppe: 'Không có dải phản quang',
  timeout: 'Camera không trả kết quả kịp',
  cam_error: 'Lỗi camera',
  zone_unsafe: 'Kho chưa an toàn',
};
const zoneList = (zs) => (zs || []).map((z) => ZONE_NAMES[z] || z).join(', ');  // [Role 3] Ghép tên các khu thành một câu
const SOURCE = { button: 'nút bấm', pir: 'cảm biến', dashboard: 'dashboard', telegram: 'Telegram', calibration: 'hiệu chỉnh' };
const PIR_TEXT = { on: 'bật', off: 'tắt', warmup: 'đang khởi động (1 phút)' };

const app = {
  me: { logged_in: true, auth: false },
  health: { mqtt: false },
  socketUp: false,
  points: {},
  devices: {},
  stateAt: {},       // zone → thời điểm nhận state (để đếm ngược override)
  series: {},        // zone → { gas: [], temp: [] }
  charts: {},
  cards: {},
  alerts: [],
  gates: [],
  lastVision: null,
};

// ---------------------------------------------------------------------------
// Tiện ích
// ---------------------------------------------------------------------------
const $ = (sel, root = document) => root.querySelector(sel);
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();  // [Role 3] Lấy màu từ style.css
const pad = (n) => String(n).padStart(2, '0');  // [Role 3] Thêm số 0 phía trước, ví dụ 07
const hhmm = (ms) => { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };  // [Role 3] Giờ:phút
const hhmmss = (ms) => { const d = new Date(ms); return `${hhmm(ms)}:${pad(d.getSeconds())}`; };  // [Role 3] Giờ:phút:giây
const fmt = (v, digits = 0) => (v === null || v === undefined ? '—' : Number(v).toFixed(digits));
const reasonVi = (r) => REASON_VI[r] || r;  // [Role 3] Lý do từ chối bằng tiếng Việt
const stripIcon = (text) => (text || '').replace(/^[^\p{L}\p{N}]+/u, '');  // [Role 3] Bỏ biểu tượng ở đầu câu
// Bỏ biểu tượng và tên khu ở đầu câu (bảng đã có cột "Nơi").
const alertMessage = (a) => {  // [Role 3] Câu hiển thị trong bảng sự cố
  const t = stripIcon(a.text);
  const prefix = `${ZONE_NAMES[a.zone]}: `;
  const rest = t.startsWith(prefix) ? t.slice(prefix.length) : t;
  return rest.charAt(0).toUpperCase() + rest.slice(1);
};

function timeLabel(ts) {  // [Role 3] Hiện thời gian dễ đọc
  const d = new Date(ts);
  const today = new Date().toDateString() === d.toDateString();
  return today ? hhmmss(d) : `${pad(d.getDate())}/${pad(d.getMonth() + 1)} ${hhmm(d)}`;
}

function setBadge(el, [text, cls]) {  // [Role 3] Đổi chữ và màu của nhãn trạng thái
  el.textContent = text;
  el.className = `badge ${cls}`;
}

function setStatus(el, text, kind = '') {  // [Role 3] Hiện kết quả dưới nút bấm
  el.textContent = text;
  el.className = `cmd-status ${kind}`;
}

function toast(text, kind = 'info') {  // [Role 3] Hiện thông báo nổi 6 giây
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = text;
  $('#toasts').prepend(el);
  setTimeout(() => el.remove(), 6000);
}

async function api(path, opts = {}) {  // [Role 3] GỌI HTTP LÊN SERVER: mọi lời gọi REST đi qua đây
  const res = await fetch(`/api${path}`, {
    ...opts,
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== '/login') {
    openLogin();
    throw new Error('Cần đăng nhập');
  }
  return { status: res.status, data };
}

// ---------------------------------------------------------------------------
// Biểu đồ: một chuỗi mỗi biểu đồ, đường ngưỡng vẽ bằng plugin (không dùng trục thứ hai)
// ---------------------------------------------------------------------------
const thresholdPlugin = {
  id: 'thresholds',
  afterDatasetsDraw(chart, _args, opts) {
    const lines = opts?.lines || [];
    const { ctx, chartArea: a, scales: { y } } = chart;
    ctx.save();
    for (const line of lines) {
      const py = y.getPixelForValue(line.value);
      if (py < a.top || py > a.bottom) continue;
      ctx.strokeStyle = line.color;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(a.left, py);
      ctx.lineTo(a.right, py);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.font = '11px system-ui, -apple-system, "Segoe UI", sans-serif';
      // Nền cùng màu mặt biểu đồ để nhãn vẫn đọc được khi đường dữ liệu đi qua.
      const w = ctx.measureText(line.label).width + 6;
      ctx.fillStyle = css('--surface');
      ctx.fillRect(a.right - w, py - 15, w, 13);
      ctx.fillStyle = css('--ink-2');
      ctx.textAlign = 'right';
      ctx.textBaseline = 'bottom';
      ctx.fillText(line.label, a.right - 3, py - 3);
    }
    ctx.restore();
  },
};

const crosshairPlugin = {
  id: 'crosshair',
  afterDraw(chart) {
    const active = chart.tooltip?.getActiveElements?.() || [];
    if (!active.length) return;
    const { ctx, chartArea: a } = chart;
    const x = active[0].element.x;
    ctx.save();
    ctx.strokeStyle = css('--axis');
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, a.top);
    ctx.lineTo(x, a.bottom);
    ctx.stroke();
    ctx.restore();
  },
};

function makeChart(canvas, { label, unit, digits }) {  // [Role 3] Tạo một biểu đồ Chart.js
  const ink2 = css('--ink-2');
  return new Chart(canvas, {
    type: 'line',
    data: {
      datasets: [{
        label,
        data: [],
        borderColor: css('--series-1'),
        backgroundColor: css('--series-1'),
        borderWidth: 2,
        pointRadius: 0,
        pointHoverRadius: 4,
        pointHitRadius: 12,
        pointHoverBorderColor: css('--surface'),
        pointHoverBorderWidth: 2,
        tension: 0.2,
        spanGaps: false,
      }],
    },
    options: {
      animation: false,
      responsive: true,
      maintainAspectRatio: false,
      parsing: false,
      normalized: true,
      interaction: { mode: 'index', intersect: false },
      scales: {
        x: {
          type: 'linear',
          ticks: { color: ink2, maxTicksLimit: 6, callback: (v) => hhmm(v), font: { size: 11 } },
          grid: { display: false },
          border: { color: css('--axis') },
        },
        y: {
          ticks: { color: ink2, maxTicksLimit: 5, font: { size: 11 } },
          grid: { color: css('--grid') },
          border: { display: false },
        },
      },
      plugins: {
        legend: { display: false },
        tooltip: {
          displayColors: false,
          callbacks: {
            title: (items) => hhmmss(items[0].parsed.x),
            label: (it) => `${label}: ${fmt(it.parsed.y, digits)}${unit}`,
          },
        },
        thresholds: { lines: [] },
      },
    },
    plugins: [thresholdPlugin, crosshairPlugin],
  });
}

function updateChartWindow(zone) {  // [Role 3] Cập nhật biểu đồ theo 10 phút gần nhất
  const now = Date.now();
  const s = app.series[zone];
  for (const key of ['gas', 'temp']) {
    while (s[key].length && s[key][0].x < now - WINDOW_MS) s[key].shift();
  }
  const cfg = app.points[zone]?.config || {};
  const { gas, temp } = app.charts[zone];
  for (const chart of [gas, temp]) {
    chart.options.scales.x.min = now - WINDOW_MS;
    chart.options.scales.x.max = now;
  }
  gas.options.scales.y.suggestedMin = 0;
  gas.options.scales.y.suggestedMax = cfg.gas_alarm ? cfg.gas_alarm * 1.15 : undefined;
  gas.options.plugins.thresholds.lines = cfg.gas_warn ? [
    { value: cfg.gas_warn, color: css('--warning'), label: `Cảnh báo ${cfg.gas_warn}` },
    { value: cfg.gas_alarm, color: css('--critical'), label: `Báo động ${cfg.gas_alarm}` },
  ] : [];
  temp.options.scales.y.suggestedMin = 20;
  temp.options.scales.y.suggestedMax = cfg.t_max ? cfg.t_max + 3 : undefined;
  temp.options.plugins.thresholds.lines = cfg.t_max ? [
    { value: cfg.t_max, color: css('--warning'), label: `Tối đa ${cfg.t_max} °C` },
  ] : [];
  gas.data.datasets[0].data = s.gas;
  temp.data.datasets[0].data = s.temp;
  gas.update('none');
  temp.update('none');
}

function pushTelemetry(row) {  // [Role 3] Thêm một số đo vào dữ liệu biểu đồ
  const s = app.series[row.zone];
  if (!s) return;
  const x = new Date(row.ts).getTime();
  s.gas.push({ x, y: row.gas_raw });
  s.temp.push({ x, y: row.t });
}

function applyChartTheme() {  // [Role 3] Đổi màu biểu đồ theo nền sáng/tối
  for (const zone of ZONES) {
    for (const chart of Object.values(app.charts[zone] || {})) {
      const ds = chart.data.datasets[0];
      ds.borderColor = ds.backgroundColor = css('--series-1');
      ds.pointHoverBorderColor = css('--surface');
      chart.options.scales.x.ticks.color = chart.options.scales.y.ticks.color = css('--ink-2');
      chart.options.scales.x.border.color = css('--axis');
      chart.options.scales.y.grid.color = css('--grid');
    }
    if (app.charts[zone]) updateChartWindow(zone);
  }
}

// ---------------------------------------------------------------------------
// Thẻ khu
// ---------------------------------------------------------------------------
function buildZoneCards() {  // [Role 3] TẠO THẺ KHU A, KHU B và gắn các nút Bật quạt, Tắt quạt
  const tpl = $('#zone-template');
  const root = $('#zones');
  for (const zone of ZONES) {
    const node = tpl.content.firstElementChild.cloneNode(true);
    const f = (name) => $(`[data-f="${name}"]`, node);
    f('name').textContent = ZONE_NAMES[zone];
    f('profile').textContent = ZONE_PROFILES[zone] || '';
    root.append(node);
    app.cards[zone] = { node, f };
    app.series[zone] = { gas: [], temp: [] };
    app.charts[zone] = {
      gas: makeChart(f('gas-chart'), { label: 'Gas', unit: '', digits: 0 }),
      temp: makeChart(f('temp-chart'), { label: 'Nhiệt độ', unit: ' °C', digits: 1 }),
    };
    f('gas-chart').setAttribute('aria-label', `Biểu đồ gas ${ZONE_NAMES[zone]} 10 phút gần nhất`);
    f('temp-chart').setAttribute('aria-label', `Biểu đồ nhiệt độ ${ZONE_NAMES[zone]} 10 phút gần nhất`);

    node.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-act]');
      if (!btn) return;
      const duration = Number(f('duration').value);
      const status = f('cmd-status');
      if (btn.dataset.act === 'fan-on') sendCmd({ zone, action: 'fan', value: 'on', duration_s: duration }, status, 'Đã bật quạt');
      if (btn.dataset.act === 'fan-off') sendCmd({ zone, action: 'fan', value: 'off', duration_s: duration }, status, 'Đã tắt quạt');
      if (btn.dataset.act === 'auto') sendCmd({ zone, action: 'mode', value: 'AUTO' }, status, 'Quạt về tự động');
    });
    f('cfg-form').addEventListener('submit', (e) => {
      e.preventDefault();
      saveConfig(zone, e.target, f('cfg-status'));
    });
  }
}

function renderZone(zone) {  // [Role 3] HIỆN SỐ ĐO, trạng thái quạt và cảm biến của một khu
  const card = app.cards[zone];
  const p = app.points[zone];
  if (!card || !p) return;
  const { f, node } = card;
  const s = p.state || {};
  const last = p.last || {};
  const nodeOnline = !!app.devices.node01?.online;

  setBadge(f('level'), LEVEL[s.level] || ['Chưa có dữ liệu', 'neutral']);
  const stale = p.stale || !nodeOnline;
  node.classList.toggle('is-stale', stale);
  f('stale').hidden = !stale;
  f('stale').textContent = nodeOnline ? 'Dữ liệu cũ: không nhận được số đo' : 'node01 offline: dữ liệu cũ';

  f('t').textContent = last.t == null ? '—' : `${fmt(last.t, 1)} °C${s.temp_high ? ' (cao)' : ''}`;
  f('h').textContent = last.h == null ? '—' : `${fmt(last.h, 0)} %${s.humid_high ? ' (cao)' : ''}`;
  f('gas').textContent = fmt(last.gas_raw);

  f('fan').textContent = s.fan === undefined ? '—' : s.fan ? 'Bật' : 'Tắt';
  let reason = '';
  if (s.fan_reason === 'manual') {
    const left = overrideLeft(zone);
    reason = `${s.fan ? 'bật tay' : 'tắt tay'}${left ? `, còn ${left}` : ''}`;
  } else if (s.fan_reason) {
    reason = FAN_REASON[s.fan_reason] || s.fan_reason;
  }
  f('fan-reason').textContent = reason ? `(${reason})` : '';

  const sensor = (name, v) => (v === 'error' ? `${name} lỗi` : v === 'warmup' ? `${name} đang làm nóng` : `${name} tốt`);
  f('sensors').textContent = s.dht ? `${sensor('DHT11', s.dht)} · ${sensor('MQ-2', s.mq2)}` : '—';
  f('updated').textContent = p.last_at ? `Cập nhật lúc ${hhmmss(new Date(p.last_at))}` : '';

  for (const btn of node.querySelectorAll('[data-act]')) {
    btn.disabled = !nodeOnline;
    btn.title = nodeOnline ? '' : 'node01 đang offline';
  }

  // Cấu hình: chỉ điền form khi người dùng chưa sửa
  const cfg = p.config;
  const form = f('cfg-form');
  if (cfg && !form.dataset.dirty) {
    for (const [k, v] of Object.entries(cfg)) if (form.elements[k]) form.elements[k].value = v;
  }
  if (!form.dataset.bound) {
    form.dataset.bound = '1';
    form.addEventListener('input', () => { form.dataset.dirty = '1'; });
  }
  if (cfg) {
    const applied = s.cfg_ver === cfg.cfg_ver;
    f('cfg-applied').textContent = applied ? `· Đã áp dụng (v${cfg.cfg_ver})` : `· Chờ thiết bị áp dụng (v${cfg.cfg_ver})`;
  }
}

function overrideLeft(zone) {  // [Role 3] Lệnh tay còn bao lâu
  const s = app.points[zone]?.state;
  if (!s?.override_s) return '';
  const left = Math.max(0, s.override_s - Math.floor((Date.now() - (app.stateAt[zone] || Date.now())) / 1000));
  const m = Math.floor(left / 60);
  return m >= 1 ? `${m} phút` : `${left} s`;
}

async function sendCmd(body, statusEl, okText) {  // [Role 3] GỬI LỆNH (bật quạt...) bằng POST /api/cmd
  setStatus(statusEl, 'Đang gửi…');
  try {
    const { data } = await api('/cmd', { method: 'POST', body });
    if (data.status === 'ok') setStatus(statusEl, `${okText}.`, 'ok');
    else if (data.status === 'timeout') setStatus(statusEl, 'Không phản hồi.', 'err');
    else if (data.status === 'rejected') setStatus(statusEl, `Bị từ chối: ${reasonVi(data.reason)}.`, 'err');
    else setStatus(statusEl, data.error || 'Lỗi không rõ.', 'err');
    return data;
  } catch (e) {
    setStatus(statusEl, e.message, 'err');
    return null;
  }
}

async function saveConfig(zone, form, statusEl) {  // [Role 3] Gửi ngưỡng mới lên server
  const body = {};
  for (const el of form.elements) if (el.name) body[el.name] = Number(el.value);
  setStatus(statusEl, 'Đang lưu…');
  try {
    const { status, data } = await api(`/points/${zone}/config`, { method: 'POST', body });
    if (status !== 200) return setStatus(statusEl, data.error || 'Không lưu được.', 'err');
    delete form.dataset.dirty;
    app.points[zone].config = data;
    setStatus(statusEl, `Đã lưu v${data.cfg_ver}. Thiết bị sẽ áp dụng khi nhận được.`, 'ok');
    renderZone(zone);
    updateChartWindow(zone);
  } catch (e) {
    setStatus(statusEl, e.message, 'err');
  }
}

// ---------------------------------------------------------------------------
// Thanh trạng thái, banner báo động
// ---------------------------------------------------------------------------
function renderChips() {  // [Role 3] Hiện 3 chấm trạng thái: Server, node01, Camera
  const chip = (id, on, title) => {
    const el = $(id);
    el.classList.toggle('on', on);
    el.classList.toggle('off', !on);
    el.title = title || '';
  };
  chip('#chip-server', app.socketUp && app.health.mqtt, app.socketUp ? (app.health.mqtt ? 'Đã kết nối' : 'Server mất kết nối MQTT') : 'Mất kết nối tới server');
  const n = app.devices.node01;
  chip('#chip-node01', !!n?.online, n?.info ? `IP ${n.info.ip} · firmware ${n.info.fw} · khởi động lần ${n.info.boot}` : '');
  chip('#chip-cam01', !!app.devices.cam01?.online);
}

let silenceUntil = 0;

function renderBanner() {  // [Role 3] Hiện dải đỏ khi có báo động
  const sys = app.devices.node01?.sys_state;
  const zones = sys?.alarm_zones || [];
  const banner = $('#alarm-banner');
  banner.hidden = zones.length === 0;
  if (!zones.length) return;
  $('#alarm-text').textContent = `BÁO ĐỘNG GAS: ${zones.map((z) => ZONE_NAMES[z]).join(', ')}. Quạt đã bật.`;
  const left = Math.max(0, Math.ceil((silenceUntil - Date.now()) / 1000));
  banner.classList.toggle('silenced', left > 0);
  $('#silence-left').textContent = left > 0 ? `Còi đã tắt tiếng, còn ${left} s` : 'Còi đang kêu';
  $('#btn-silence').hidden = left > 0;
}

function onSysState(state) {  // [Role 3] Nhận trạng thái còi
  app.devices.node01 = { ...(app.devices.node01 || {}), sys_state: state };
  silenceUntil = state.silenced_s ? Date.now() + state.silenced_s * 1000 : 0;
  renderBanner();
}

// ---------------------------------------------------------------------------
// Cổng
// ---------------------------------------------------------------------------
function renderGate() {  // [Role 4] Hiện kết quả cổng và ảnh chụp
  const s = app.points.cong?.state || {};
  setBadge($('#gate-badge'), GATE_STATE[s.gate] || ['—', 'neutral']);
  const last = app.gates[0];
  if (last) {
    const granted = last.result === 'granted';
    const why = (GATE_REASON[last.reason] || last.reason).toLowerCase();
    const where = last.reason === 'zone_unsafe' && last.zones?.length ? ` (${zoneList(last.zones)})` : '';
    $('#gate-result').textContent = granted ? 'Cấp phép vào' : `Từ chối: ${why}${where}`;
    $('#gate-detail').textContent = `${timeLabel(last.ts)} · từ ${SOURCE[last.source] || last.source} · ${last.latency_ms} ms`;
    setSnap(last.img);
  }
  const list = $('#gate-list');
  list.replaceChildren(...app.gates.slice(0, 8).map((g) => {
    const li = document.createElement('li');
    const left = document.createElement('span');
    left.textContent = `${timeLabel(g.ts)} · ${SOURCE[g.source] || g.source}`;
    const badge = document.createElement('span');
    setBadge(badge, g.result === 'granted' ? ['Cấp phép', 'good'] : [GATE_REASON[g.reason] || 'Từ chối', 'critical']);
    li.append(left, badge);
    return li;
  }));
  if (!app.gates.length) list.innerHTML = '<li class="muted">Chưa có lượt nào</li>';
  const nodeOnline = !!app.devices.node01?.online;
  $('#btn-gate-check').disabled = !nodeOnline;
  // Cửa và liên động an toàn (SPEC 6.7b), theo state thiết bị báo.
  const doorKnown = nodeOnline && s.door;
  $('#door-text').textContent = doorKnown
    ? `Cửa: ${s.door === 'open' ? 'MỞ KHÓA' : 'đã khóa'} · Kho: ${s.safe ? 'an toàn' : `chưa an toàn (${zoneList(s.unsafe_zones)})`}`
    : 'Cửa: —';
  $('#door-text').classList.toggle('warn-text', !!doorKnown && !s.safe);
  $('#btn-door').disabled = !doorKnown || s.door === 'open' || s.gate !== 'idle' || !s.safe;
  // Cảm biến chuyển động: trạng thái theo state thiết bị báo, nút đảo bật/tắt.
  const pirKnown = nodeOnline && s.pir;
  $('#pir-text').textContent = pirKnown
    ? `Tự kiểm tra khi có người: ${PIR_TEXT[s.pir] || s.pir}${s.motion ? ' · đang có người' : ''}`
    : 'Tự kiểm tra khi có người: —';
  const pirBtn = $('#btn-pir');
  pirBtn.textContent = s.pir === 'off' ? 'Bật tự kiểm tra' : 'Tắt tự kiểm tra';
  pirBtn.disabled = !pirKnown;
  $('#btn-vision-test').disabled = !app.devices.cam01?.online;
}

function setSnap(img) {  // [Role 4] Hiện ảnh chụp ở cổng
  const box = $('#gate-snap');
  if (!img) {
    box.innerHTML = '<span class="muted small">Không có ảnh</span>';
    return;
  }
  const el = document.createElement('img');
  el.src = `/${img}?v=${Date.now()}`;
  el.alt = 'Ảnh chụp tại cổng';
  box.replaceChildren(el);
}

// ---------------------------------------------------------------------------
// Bảng sự cố
// ---------------------------------------------------------------------------
function alertRow(a, isNew = false) {  // [Role 3] Tạo một dòng trong bảng sự cố
  const tr = document.createElement('tr');
  if (a.ack_at) tr.classList.add('acked');
  if (isNew) tr.classList.add('new');
  tr.dataset.id = a.alert_id;
  const td = (text, cls) => {
    const el = document.createElement('td');
    if (cls) el.className = cls;
    if (text instanceof Node) el.append(text); else el.textContent = text;
    return el;
  };
  const badge = document.createElement('span');
  setBadge(badge, SEVERITY[a.severity] || [a.severity, 'neutral']);
  let action = '';
  if (a.ack_at) {
    action = `Đã xác nhận${a.ack_by ? ` (${a.ack_by.replace('telegram:', 'Telegram ')})` : ''}`;
  } else if (a.severity !== 'info') {
    const btn = document.createElement('button');
    btn.className = 'btn ghost';
    btn.textContent = 'Xác nhận';
    btn.addEventListener('click', () => ackAlert(a.alert_id, btn));
    action = btn;
  }
  tr.append(
    td(timeLabel(a.ts), 'time'),
    td(badge),
    td(ZONE_NAMES[a.zone] || a.zone),
    td(alertMessage(a) + (a.queued ? ' (gửi bù sau khi mất mạng)' : '')),
    td(action, 'small muted'),
  );
  return tr;
}

function renderAlerts() {  // [Role 3] Hiện cả bảng sự cố
  const filter = $('#alert-filter').value;
  const rows = app.alerts.filter((a) => !filter || a.severity === filter).slice(0, 50);
  $('#alert-rows').replaceChildren(...rows.map((a) => alertRow(a)));
  if (!rows.length) $('#alert-rows').innerHTML = '<tr><td colspan="5" class="muted">Chưa có sự cố</td></tr>';
}

async function ackAlert(id, btn) {  // [Role 3] Gửi xác nhận đã biết cảnh báo
  btn.disabled = true;
  try {
    const { data } = await api(`/alerts/${encodeURIComponent(id)}/ack`, { method: 'POST' });
    if (data.alert_id) onAlertAck(data);
  } catch {
    btn.disabled = false;
  }
}

function onAlertAck(a) {  // [Role 3] Cập nhật dòng khi có người xác nhận
  const i = app.alerts.findIndex((x) => x.alert_id === a.alert_id);
  if (i >= 0) app.alerts[i] = a;
  renderAlerts();
}

// ---------------------------------------------------------------------------
// Đăng nhập
// ---------------------------------------------------------------------------
function renderLogin() {  // [Role 3] Hiện trạng thái đăng nhập
  const { auth, logged_in } = app.me;
  $('#btn-login').hidden = !auth || logged_in;
  $('#btn-logout').hidden = !auth || !logged_in;
  $('#login-state').textContent = auth && !logged_in ? 'Chế độ chỉ xem' : '';
}

function openLogin() {  // [Role 3] Mở hộp đăng nhập
  $('#login-error').textContent = '';
  $('#login-dialog').showModal();
}

$('#btn-login').addEventListener('click', openLogin);
$('#login-cancel').addEventListener('click', () => $('#login-dialog').close());
$('#btn-logout').addEventListener('click', async () => {
  await api('/logout', { method: 'POST' });
  app.me.logged_in = false;
  renderLogin();
});
$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const password = e.target.elements.password.value;
  const { status, data } = await api('/login', { method: 'POST', body: { password } });
  if (status !== 200) {
    $('#login-error').textContent = data.error || 'Không đăng nhập được';
    $('#login-error').className = 'cmd-status err';
    return;
  }
  e.target.reset();
  $('#login-dialog').close();
  app.me.logged_in = true;
  renderLogin();
});

// ---------------------------------------------------------------------------
// Nút chung
// ---------------------------------------------------------------------------
$('#btn-silence').addEventListener('click', async (e) => {
  const btn = e.currentTarget;
  btn.disabled = true;
  try {
    const { data } = await api('/cmd', { method: 'POST', body: { zone: 'sys', action: 'silence', duration_s: LIMITS.silence.def } });
    if (data.status === 'ok') {
      toast('Đã tắt tiếng còi, quạt vẫn chạy.', 'info');
      if (data.state) onSysState(data.state);
    } else {
      toast(data.status === 'timeout' ? 'Thiết bị không phản hồi.' : `Bị từ chối: ${reasonVi(data.reason)}.`, 'warning');
    }
  } catch (err) {
    toast(err.message, 'warning');
  } finally {
    btn.disabled = false;
  }
});
$('#btn-door').addEventListener('click', () => sendCmd({ zone: 'cong', action: 'door', value: 'open' }, $('#pir-cmd-status'), 'Đã mở khóa cửa 5 s'));
$('#btn-pir').addEventListener('click', () => {
  const on = app.points.cong?.state?.pir === 'off';
  sendCmd({ zone: 'cong', action: 'pir', value: on ? 'on' : 'off' }, $('#pir-cmd-status'), on ? 'Đã bật tự kiểm tra' : 'Đã tắt tự kiểm tra');
});
$('#btn-gate-check').addEventListener('click', () => sendCmd({ zone: 'cong', action: 'gate_check' }, $('#gate-cmd-status'), 'Đang kiểm tra, chờ kết quả'));
$('#btn-vision-test').addEventListener('click', async () => {
  const status = $('#gate-cmd-status');
  setStatus(status, 'Đang chụp…');
  try {
    const { status: code, data } = await api('/vision/test', { method: 'POST' });
    if (code !== 200) setStatus(status, data.error || 'Không chụp được.', 'err');
    else setStatus(status, 'Đã gửi lệnh chụp hiệu chỉnh.');
  } catch (e) {
    setStatus(status, e.message, 'err');
  }
});
$('#alert-filter').addEventListener('change', renderAlerts);

// ---------------------------------------------------------------------------
// Tải dữ liệu và realtime
// ---------------------------------------------------------------------------
async function loadAll() {  // [Role 3] TẢI DỮ LIỆU BAN ĐẦU bằng HTTP GET lúc mở trang
  const from = Date.now() - WINDOW_MS;
  const [me, health, points, devices, alerts, gates, ...hist] = await Promise.all([
    api('/me'), api('/health'), api('/points'), api('/devices'), api('/alerts?limit=100'), api('/gate?limit=20'),
    ...ZONES.map((z) => api(`/telemetry?zone=${z}&from=${from}&limit=2000`)),
  ]);
  app.me = me.data;
  app.health = health.data;
  app.points = Object.fromEntries(points.data.map((p) => [p.zone, p]));
  app.devices = Object.fromEntries(devices.data.map((d) => [d.node_id, d]));
  app.alerts = alerts.data;
  app.gates = gates.data;
  for (const zone of ZONES) app.stateAt[zone] = Date.now();
  ZONES.forEach((zone, i) => {
    app.series[zone] = { gas: [], temp: [] };
    for (const row of hist[i].data) pushTelemetry(row);
  });
  const sys = app.devices.node01?.sys_state;
  if (sys) onSysState(sys);
  renderAll();
}

function renderAll() {  // [Role 3] Vẽ lại toàn bộ trang
  renderLogin();
  renderChips();
  renderBanner();
  for (const zone of ZONES) {
    renderZone(zone);
    updateChartWindow(zone);
  }
  renderGate();
  renderAlerts();
}

function startSocket() {  // [Role 3] NHẬN DỮ LIỆU REALTIME từ server bằng Socket.IO
  const socket = io();
  socket.on('connect', () => {
    app.socketUp = true;
    loadAll().catch((e) => console.error(e));
  });
  socket.on('disconnect', () => {
    app.socketUp = false;
    renderChips();
  });
  socket.on('server_status', (s) => {
    app.health.mqtt = s.mqtt;
    renderChips();
  });
  socket.on('telemetry', (row) => {
    const p = app.points[row.zone];
    if (!p) return;
    p.last = row;
    p.last_at = row.ts;
    p.stale = false;
    pushTelemetry(row);
    renderZone(row.zone);
    updateChartWindow(row.zone);
  });
  socket.on('state', ({ zone, state }) => {
    if (zone === 'sys') return onSysState(state);
    if (!app.points[zone]) return;
    app.points[zone].state = state;
    app.stateAt[zone] = Date.now();
    if (zone === 'cong') renderGate(); else renderZone(zone);
  });
  socket.on('point', (p) => {
    app.points[p.zone] = { ...app.points[p.zone], ...p };
    if (ZONES.includes(p.zone)) {
      renderZone(p.zone);
      updateChartWindow(p.zone);
    }
  });
  socket.on('device_status', ({ node_id, online }) => {
    app.devices[node_id] = { ...(app.devices[node_id] || {}), online };
    renderChips();
    ZONES.forEach(renderZone);
    renderGate();
  });
  socket.on('device_info', ({ node_id, info }) => {
    app.devices[node_id] = { ...(app.devices[node_id] || {}), info };
    renderChips();
  });
  socket.on('alert', (a) => {
    app.alerts.unshift(a);
    app.alerts.length = Math.min(app.alerts.length, 200);
    const filter = $('#alert-filter').value;
    if (!filter || filter === a.severity) {
      $('#alert-rows').querySelector('td[colspan]')?.parentElement.remove();
      $('#alert-rows').prepend(alertRow(a, true));
    }
    if (a.severity !== 'info') toast(stripIcon(a.text), a.severity);
  });
  socket.on('alert_ack', onAlertAck);
  socket.on('gate', (g) => {
    app.gates.unshift(g);
    renderGate();
  });
  socket.on('vision', (v) => {
    const g = app.gates.find((x) => x.event_id === v.event_id);
    if (g && v.img) {
      g.img = v.img;
      renderGate();
    }
    if (v.source === 'calibration') {
      setSnap(v.img);
      const msg = v.error ? `Chụp hiệu chỉnh lỗi: ${v.error}` : `Chụp hiệu chỉnh: tỉ lệ sáng ${v.bright_ratio} (ngưỡng ${v.threshold}) → ${v.ppe ? 'có' : 'không'} phản quang`;
      setStatus($('#gate-cmd-status'), msg, v.error ? 'err' : 'ok');
    }
  });
}

// Đếm ngược ghi đè tay, tắt tiếng còi; trượt cửa sổ biểu đồ khi không có dữ liệu mới.
setInterval(() => {
  ZONES.forEach(renderZone);
  renderBanner();
}, 1000);
setInterval(() => ZONES.forEach(updateChartWindow), 5000);
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyChartTheme);

buildZoneCards();
startSocket();

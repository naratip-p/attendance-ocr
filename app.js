/**
 * Personal Attendance OCR PWA (Fast Native iPhone Camera + GAS + Gemini Vision)
 * - ใช้กล้องแท้ของ iPhone (capture="environment") เปิดไว คมชัด ไม่เซฟรูปลงเครื่อง
 * - ย่อรูปใน RAM เหลือความกว้างสูงสุด 720px (~40-60KB) ส่ง Gemini อ่านเวลา แล้วลบทิ้งทันที
 * - คำนวณกฎเวลา 8 ชม.: เข้า <=08:00 ออก 16:00, เข้า 08:01-08:30 ออกเข้า+8ชม.
 */

const STORAGE_CFG = 'att_ocr_cfg_v1';
const STORAGE_QUEUE = 'att_ocr_offline_queue_v1';

const WORK_RULES = {
  BASE_START_MIN: 8 * 60,     // 08:00
  GRACE_END_MIN: 8 * 60 + 30, // 08:30
  WORK_DURATION_MIN: 8 * 60   // 8 ชม.
};

const state = {
  cfg: {
    gasUrl: '',
    pin: '',
    userId: '555',
    autoSave: true,
    sound: true
  },
  activeTab: 'scan',
  forceType: '', // '' = auto, 'IN', 'OUT'
  today: null,
  history: [],
  selectedMonth: '',
  availableMonths: [],
  monthStats: { totalDays: 0, ontime: 0, flex: 0, late: 0, complete: 0 },
  busy: false,
  modalType: 'IN',
  audioCtx: null
};

const $ = (id) => document.getElementById(id);

/* ==================== INIT ==================== */
document.addEventListener('DOMContentLoaded', () => {
  loadConfig();
  bindEvents();
  registerServiceWorker();
  renderHeaderDate();
  renderOfflineBanner();
  updateSettingsUI();

  if (!state.cfg.gasUrl) {
    switchTab('settings');
    showToast('กรุณาใส่ GAS Web App URL และ PIN ก่อนเริ่มใช้งาน');
  } else {
    warmUpAndSync();
  }

  // อัปเดตนับถอยหลังเวลาเลิกงานทุก 30 วินาที
  setInterval(() => {
    renderHeaderDate();
    renderTodaySummary();
  }, 30000);
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && state.cfg.gasUrl && !state.busy) {
    warmUpAndSync();
  }
});

/* ==================== CONFIG & STORAGE ==================== */
function loadConfig() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_CFG) || '{}');
    state.cfg = { ...state.cfg, ...saved };
  } catch (_) {}
}

function saveConfig() {
  localStorage.setItem(STORAGE_CFG, JSON.stringify(state.cfg));
}

function getQueue() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_QUEUE) || '[]');
  } catch (_) {
    return [];
  }
}

function setQueue(items) {
  localStorage.setItem(STORAGE_QUEUE, JSON.stringify(items.slice(-5)));
  renderOfflineBanner();
}

/* ==================== EVENTS ==================== */
function bindEvents() {
  // Bottom Nav
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  // Native iPhone Camera & Gallery Inputs
  $('cameraInput').addEventListener('change', (e) => handleSelectedFile(e.target));
  $('galleryInput').addEventListener('change', (e) => handleSelectedFile(e.target));

  // Mode switch
  $('btnSwitchType').addEventListener('click', () => {
    const order = ['', 'IN', 'OUT'];
    const idx = (order.indexOf(state.forceType) + 1) % order.length;
    state.forceType = order[idx];
    const labels = { '': 'โหมด: อัตโนมัติ', IN: 'บังคับ: เข้างาน', OUT: 'บังคับ: ออกงาน' };
    $('typeBadgeText').textContent = labels[state.forceType];
  });

  $('btnRefreshTop').addEventListener('click', () => warmUpAndSync(true));
  $('btnManualQuick').addEventListener('click', openManualModal);
  $('btnOpenManual').addEventListener('click', openManualModal);
  $('btnRefreshHistory').addEventListener('click', () => warmUpAndSync(true));
  $('monthSelect').addEventListener('change', (e) => {
    state.selectedMonth = e.target.value;
    warmUpAndSync();
  });
  $('offlineBanner').addEventListener('click', syncOfflineQueue);

  // Settings
  $('btnSaveSettings').addEventListener('click', () => {
    state.cfg.gasUrl = $('cfgGasUrl').value.trim();
    state.cfg.pin = $('cfgPin').value.trim();
    state.cfg.userId = $('cfgUserId').value.trim() || '555';
    state.cfg.autoSave = $('cfgAutoSave').checked;
    state.cfg.sound = $('cfgSound').checked;
    saveConfig();
    updateSettingsUI();
    showToast('บันทึกการตั้งค่าแล้ว');
    if (state.cfg.gasUrl) warmUpAndSync(true);
  });

  $('btnTestConn').addEventListener('click', testConnection);

  // Modal
  $('btnCloseModal').addEventListener('click', closeModal);
  $('btnRescan').addEventListener('click', closeModal);
  $('segIn').addEventListener('click', () => setModalType('IN'));
  $('segOut').addEventListener('click', () => setModalType('OUT'));
  $('modalTime').addEventListener('input', updateModalRulePreview);
  $('btnConfirmSave').addEventListener('click', confirmModalSave);
}

function switchTab(tab) {
  state.activeTab = tab;
  document.querySelectorAll('.tab-view').forEach((el) => el.classList.remove('active'));
  document.querySelectorAll('.nav-item').forEach((el) => el.classList.remove('active'));

  $('tab-' + tab).classList.add('active');
  document.querySelector('.nav-item[data-tab="' + tab + '"]').classList.add('active');

  if (tab === 'history' && state.cfg.gasUrl) warmUpAndSync();
}

function updateSettingsUI() {
  $('cfgGasUrl').value = state.cfg.gasUrl;
  $('cfgPin').value = state.cfg.pin;
  $('cfgUserId').value = state.cfg.userId;
  $('cfgAutoSave').checked = state.cfg.autoSave;
  $('cfgSound').checked = state.cfg.sound;
  $('lblUserId').textContent = state.cfg.userId || '555';
}

function renderHeaderDate() {
  const now = new Date();
  const days = ['อาทิตย์', 'จันทร์', 'อังคาร', 'พุธ', 'พฤหัสบดี', 'ศุกร์', 'เสาร์'];
  const months = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
  const label = `วัน${days[now.getDay()]}ที่ ${now.getDate()} ${months[now.getMonth()]} ${now.getFullYear() + 543}`;
  $('scanDateSubtitle').textContent = label;
}

/* ==================== FAST PHOTO COMPRESSION & GEMINI SCAN ==================== */
async function handleSelectedFile(inputEl) {
  const file = inputEl.files && inputEl.files[0];
  // รีเซ็ต input ทันทีเพื่อให้ถ่ายซ้ำได้และไม่ค้างไฟล์ไว้
  inputEl.value = '';
  if (!file) return;

  if (!state.cfg.gasUrl) {
    showToast('กรุณาตั้งค่า GAS Web App URL ก่อน');
    switchTab('settings');
    return;
  }

  if (state.busy) return;
  setBusy(true, 'กำลังย่อรูปในหน่วยความจำ...', 'ไม่บันทึกรูปลงเครื่องและไม่เก็บใน Drive');

  let imageBase64 = '';
  try {
    imageBase64 = await compressImageInRam(file, 720, 0.72);
  } catch (err) {
    setBusy(false);
    showToast('อ่านไฟล์ภาพไม่สำเร็จ: ' + err.message, 3500);
    return;
  }

  setBusy(true, 'กำลังอ่านเวลาด้วย Gemini...', 'ใช้เวลาประมาณ 1–2 วินาที');

  const now = new Date();
  const payload = {
    action: 'scan',
    pin: state.cfg.pin,
    imageBase64,
    expectedUserId: state.cfg.userId || '555',
    date: getLocalDateStr(now),
    phoneTime: getLocalTimeStr(now),
    forceType: state.forceType,
    autoSave: state.cfg.autoSave
  };

  try {
    const res = await postGas(payload);
    if (!res.ok) throw new Error(res.error || 'เกิดข้อผิดพลาดจาก GAS');

    applyServerSummary(res);

    if (res.saved && res.record) {
      playTone(1046, 0.11);
      setTimeout(() => playTone(1318, 0.15), 110);
      const label = res.suggestedType === 'IN' ? 'เข้างาน' : 'ออกงาน';
      const extra = res.suggestedType === 'IN' && res.record.requiredOut
        ? ` • ออกได้หลัง ${res.record.requiredOut}`
        : (res.record.outStatus ? ` • ${res.record.outStatus}` : '');
      showToast(`บันทึก${label} ${res.ocr.time} เรียบร้อย${extra}`, 4500);
    } else {
      playTone(620, 0.11);
      openScanResultModal(res);
    }
  } catch (err) {
    if (!navigator.onLine || /Failed to fetch|NetworkError/i.test(String(err.message))) {
      const q = getQueue();
      q.push(payload);
      setQueue(q);
      showToast('ไม่มีสัญญาณเน็ต — เก็บเข้าคิวรอส่งอัตโนมัติแล้ว', 3500);
    } else {
      showToast('สแกนไม่สำเร็จ: ' + err.message, 4500);
    }
  } finally {
    // ล้าง canvas ออกจาก RAM ทันที
    const cc = $('captureCanvas');
    const ctx = cc.getContext('2d');
    if (ctx) ctx.clearRect(0, 0, cc.width, cc.height);
    cc.width = 1;
    cc.height = 1;
    setBusy(false);
  }
}

/**
 * ย่อรูปภาพใน RAM เหลือขนาดเล็ก (~40-60KB) เพื่อส่งไวสุดๆ บนมือถือ
 */
async function compressImageInRam(file, maxWidth = 720, quality = 0.72) {
  const canvas = $('captureCanvas');
  const ctx = canvas.getContext('2d');

  // ใช้ createImageBitmap เพื่อความไวและจัดการ EXIF rotation บน iOS อัตโนมัติ
  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, maxWidth / bitmap.width);
    const w = Math.round(bitmap.width * scale);
    const h = Math.round(bitmap.height * scale);
    canvas.width = w;
    canvas.height = h;
    ctx.drawImage(bitmap, 0, 0, w, h);
    if (typeof bitmap.close === 'function') bitmap.close();
    return canvas.toDataURL('image/jpeg', quality);
  }

  // Fallback สำหรับ Safari รุ่นเก่า
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, maxWidth / img.width);
      const w = Math.round(img.width * scale);
      const h = Math.round(img.height * scale);
      canvas.width = w;
      canvas.height = h;
      ctx.drawImage(img, 0, 0, w, h);
      URL.revokeObjectURL(url);
      resolve(canvas.toDataURL('image/jpeg', quality));
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('ไม่สามารถโหลดไฟล์ภาพได้'));
    };
    img.src = url;
  });
}

function setBusy(isBusy, title = '', sub = '') {
  state.busy = isBusy;
  $('processingCard').classList.toggle('hidden', !isBusy);
  $('btnCaptureLabel').classList.toggle('disabled', isBusy);
  $('btnGalleryLabel').classList.toggle('disabled', isBusy);
  if (title) $('processingTitle').textContent = title;
  if (sub) $('processingSub').textContent = sub;
}

/* ==================== GAS API ==================== */
async function warmUpAndSync(showFeedback = false) {
  if (!state.cfg.gasUrl) return;
  $('connText').textContent = 'กำลังซิงค์';
  try {
    let url = state.cfg.gasUrl + '?action=status&pin=' + encodeURIComponent(state.cfg.pin || '');
    if (state.selectedMonth) {
      url += '&month=' + encodeURIComponent(state.selectedMonth);
    }
    const res = await fetch(url, { method: 'GET', cache: 'no-store' });
    const data = await res.json();
    if (!data.ok) throw new Error(data.error || 'เชื่อมต่อไม่สำเร็จ');

    applyServerSummary(data);
    $('connDot').className = 'dot ok';
    $('connText').textContent = 'พร้อมใช้งาน';
    if (showFeedback) showToast('อัปเดตข้อมูลล่าสุดแล้ว');
    renderOfflineBanner();
  } catch (err) {
    $('connDot').className = 'dot err';
    $('connText').textContent = 'ออฟไลน์';
    if (showFeedback) showToast('เชื่อมต่อไม่ได้: ' + err.message);
  }
}

async function postGas(bodyObj) {
  const res = await fetch(state.cfg.gasUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(bodyObj)
  });
  return res.json();
}

async function testConnection() {
  const url = $('cfgGasUrl').value.trim();
  const pin = $('cfgPin').value.trim();
  if (!url) {
    $('testResult').textContent = 'กรุณาใส่ GAS Web App URL ก่อน';
    return;
  }
  $('testResult').textContent = 'กำลังทดสอบ...';
  try {
    const r = await fetch(url + '?action=ping&pin=' + encodeURIComponent(pin), { cache: 'no-store' });
    const data = await r.json();
    if (data.ok) {
      $('testResult').textContent = 'เชื่อมต่อสำเร็จ! เวลาเซิร์ฟเวอร์: ' + data.serverTime;
      $('testResult').style.color = '#86efac';
    } else {
      $('testResult').textContent = 'ไม่สำเร็จ: ' + (data.error || 'Unknown error');
      $('testResult').style.color = '#fca5a5';
    }
  } catch (err) {
    $('testResult').textContent = 'เชื่อมต่อไม่ได้: ' + err.message;
    $('testResult').style.color = '#fca5a5';
  }
}

async function syncOfflineQueue() {
  const queue = getQueue();
  if (!queue.length || state.busy) return;
  setBusy(true, `กำลังส่งรายการค้าง ${queue.length} รายการ...`, 'กรุณารอสักครู่');

  const remaining = [];
  let sentCount = 0;

  for (const item of queue) {
    try {
      const res = await postGas({ ...item, autoSave: true });
      if (res.ok) {
        applyServerSummary(res);
        sentCount++;
      } else {
        remaining.push(item);
      }
    } catch (_) {
      remaining.push(item);
    }
  }

  setQueue(remaining);
  setBusy(false);
  showToast(sentCount ? `ส่งสำเร็จ ${sentCount} รายการ` : 'ยังไม่สามารถส่งได้ กรุณาลองใหม่');
}

function renderOfflineBanner() {
  const count = getQueue().length;
  $('offlineCount').textContent = count;
  $('offlineBanner').classList.toggle('hidden', count === 0);
}

/* ==================== RENDER UI & WORK RULES ==================== */
function applyServerSummary(data) {
  if ('today' in data) state.today = data.today;
  if (Array.isArray(data.history)) state.history = data.history;
  if (data.monthStats) state.monthStats = data.monthStats;
  if (data.selectedMonth) state.selectedMonth = data.selectedMonth;
  if (Array.isArray(data.availableMonths)) state.availableMonths = data.availableMonths;
  renderMonthSelect();
  renderTodaySummary();
  renderHistory();
}

function renderMonthSelect() {
  const sel = $('monthSelect');
  if (!sel) return;
  const months = state.availableMonths.length
    ? state.availableMonths
    : [getLocalDateStr(new Date()).slice(0, 7)];

  sel.innerHTML = months.map((ym) => {
    const selected = ym === state.selectedMonth ? 'selected' : '';
    return `<option value="${escapeHtml(ym)}" ${selected}>${escapeHtml(formatThaiMonth(ym))}</option>`;
  }).join('');
}

function formatThaiMonth(ym) {
  const parts = String(ym || '').split('-').map(Number);
  if (parts.length !== 2) return ym;
  const names = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
  return `${names[parts[1] - 1] || parts[1]} ${parts[0] + 543}`;
}

function renderTodaySummary() {
  const t = state.today;
  if (!t || (!t.inMachineTime && !t.outMachineTime)) {
    $('todayMainBadge').textContent = 'ยังไม่ลงเวลา';
    $('todayMainBadge').className = 'badge neutral';
    $('statInTime').textContent = '--:--';
    $('statReqOut').textContent = '--:--';
    $('statOutTime').textContent = '--:--';
    $('todayCountdown').textContent = 'เข้า ≤ 08:00 ออก 16:00 • เข้า 08:01–08:30 นับครบ 8 ชม.';
    return;
  }

  $('statInTime').textContent = t.inMachineTime || '--:--';
  $('statReqOut').textContent = t.requiredOut || '--:--';
  $('statOutTime').textContent = t.outMachineTime || '--:--';

  if (t.inMachineTime && !t.outMachineTime) {
    const reqMin = toMinutes(t.requiredOut);
    const now = new Date();
    const nowMin = now.getHours() * 60 + now.getMinutes();
    const remain = reqMin - nowMin;

    if (remain > 0) {
      const h = Math.floor(remain / 60);
      const m = remain % 60;
      const remainText = h > 0 ? `${h} ชม. ${m} น.` : `${m} นาที`;
      $('todayCountdown').textContent = `สถานะเข้า: ${t.inStatus} • เหลืออีก ${remainText} จะครบ 8 ชม. (ออกได้หลัง ${t.requiredOut})`;
    } else {
      $('todayCountdown').textContent = `ครบ 8 ชั่วโมงแล้วตั้งแต่ ${t.requiredOut} สามารถถ่ายรูปสแกนออกได้เลย!`;
    }

    $('todayMainBadge').textContent = t.inStatus || 'เข้างานแล้ว';
    $('todayMainBadge').className = 'badge ' + badgeClassFromInCode(t.inStatusCode);
  } else if (t.outMachineTime) {
    $('todayMainBadge').textContent = t.outStatus || 'ออกงานแล้ว';
    $('todayMainBadge').className = 'badge ' + (t.outStatusCode === 'complete' ? 'ok' : 'warn');
    $('todayCountdown').textContent = `ทำงานรวม ${t.workedText || '-'} • ${t.outStatus || ''}`;
  }
}

function renderHistory() {
  const m = state.monthStats;
  $('mTotal').textContent = m.totalDays || 0;
  $('mOntime').textContent = m.ontime || 0;
  $('mFlex').textContent = m.flex || 0;
  $('mLate').textContent = m.late || 0;

  const list = $('historyList');
  if (!state.history.length) {
    list.innerHTML = '<div class="empty-state">ยังไม่มีประวัติการลงเวลา</div>';
    return;
  }

  list.innerHTML = state.history.map((item) => {
    const inBadge = item.inStatus
      ? `<span class="badge ${badgeClassFromInCode(item.inStatusCode)}">${escapeHtml(item.inStatus)}</span>`
      : '';
    const outBadge = item.outStatus
      ? `<span class="badge ${item.outStatusCode === 'complete' ? 'ok' : 'warn'}">${escapeHtml(item.outStatus)}</span>`
      : '';
    const noteHtml = item.note ? `<div class="history-note">หมายเหตุ: ${escapeHtml(item.note)}</div>` : '';

    return `
      <div class="history-item">
        <div class="history-top">
          <span class="history-date">${escapeHtml(item.date)} (${escapeHtml(item.day || '')})</span>
          <div>${inBadge} ${outBadge}</div>
        </div>
        <div class="history-times">
          <span>เข้า: <strong>${escapeHtml(item.inMachineTime || '--:--')}</strong></span>
          <span>เป้าออก: <strong>${escapeHtml(item.requiredOut || '--:--')}</strong></span>
          <span>ออก: <strong>${escapeHtml(item.outMachineTime || '--:--')}</strong></span>
        </div>
        ${noteHtml}
      </div>
    `;
  }).join('');
}

/* ==================== MODAL (RESULT & MANUAL) ==================== */
function openScanResultModal(res) {
  $('modalTitle').textContent = 'ตรวจสอบผลการอ่านเวลา';
  $('ocrMeta').classList.remove('hidden');

  $('metaUserId').textContent = 'รหัส: ' + (res.ocr.userId || 'ไม่พบ') + (res.validation.userIdMatched ? ' ✓' : ' ✗');
  $('metaName').textContent = 'ชื่อ: ' + (res.ocr.name || '-');
  $('metaConf').textContent = 'ความมั่นใจ: ' + (res.ocr.confidence || '-');

  const banner = $('modalBanner');
  banner.classList.remove('hidden', 'ok', 'warn', 'err');

  if (res.validation.duplicateWarning) {
    banner.textContent = res.validation.duplicateWarning;
    banner.classList.add('warn');
  } else if (!res.validation.isValid) {
    const reasons = [];
    if (!res.ocr.hasPopup) reasons.push('ไม่พบป๊อปอัปยืนยันตัวตน');
    if (!res.validation.userIdMatched) reasons.push('รหัสไม่ตรงกับ ' + res.validation.expectedUserId);
    if (!res.validation.timeValid) reasons.push('อ่านเวลาเครื่องไม่ชัดเจน');
    if (res.ocr.reason) reasons.push(res.ocr.reason);
    banner.textContent = 'กรุณาตรวจสอบ: ' + reasons.join(' • ');
    banner.classList.add('err');
  } else {
    banner.textContent = 'อ่านข้อมูลสำเร็จ กรุณากดยืนยันเพื่อบันทึก';
    banner.classList.add('ok');
  }

  setModalType(res.suggestedType || 'IN');
  $('modalDate').value = res.date || getLocalDateStr(new Date());
  $('modalTime').value = res.ocr.time || res.phoneTime || getLocalTimeStr(new Date());
  $('modalNote').value = '';
  updateModalRulePreview();

  $('resultModal').classList.remove('hidden');
}

function openManualModal() {
  $('modalTitle').textContent = 'ลงเวลาด้วยตนเอง';
  $('ocrMeta').classList.add('hidden');
  $('modalBanner').classList.add('hidden');

  const defaultType = state.today && state.today.inMachineTime && !state.today.outMachineTime ? 'OUT' : 'IN';
  setModalType(defaultType);
  const now = new Date();
  $('modalDate').value = getLocalDateStr(now);
  $('modalTime').value = getLocalTimeStr(now);
  $('modalNote').value = 'ลงเวลาเอง';
  updateModalRulePreview();

  $('resultModal').classList.remove('hidden');
}

function closeModal() {
  $('resultModal').classList.add('hidden');
}

function setModalType(type) {
  state.modalType = type;
  $('segIn').classList.toggle('active', type === 'IN');
  $('segOut').classList.toggle('active', type === 'OUT');
  updateModalRulePreview();
}

function updateModalRulePreview() {
  const t = $('modalTime').value;
  if (!/^\d{2}:\d{2}$/.test(t)) {
    $('modalRulePreview').textContent = 'กรุณาระบุเวลาเป็น HH:MM';
    return;
  }
  const min = toMinutes(t);
  if (state.modalType === 'IN') {
    if (min <= WORK_RULES.BASE_START_MIN) {
      $('modalRulePreview').textContent = 'สถานะ: ปกติ (เข้าก่อน 08:00) → ต้องสแกนออกหลัง 16:00';
    } else if (min <= WORK_RULES.GRACE_END_MIN) {
      const out = minutesToTime(min + WORK_RULES.WORK_DURATION_MIN);
      $('modalRulePreview').textContent = `สถานะ: ยืดหยุ่น (+${min - WORK_RULES.BASE_START_MIN} น.) → ต้องสแกนออกหลัง ${out}`;
    } else {
      const out = minutesToTime(min + WORK_RULES.WORK_DURATION_MIN);
      $('modalRulePreview').textContent = `สถานะ: สายเกิน 08:30 (+${min - WORK_RULES.GRACE_END_MIN} น.) → ต้องสแกนออกหลัง ${out}`;
    }
  } else {
    if (state.today && state.today.requiredOut && $('modalDate').value === state.today.date) {
      const reqMin = toMinutes(state.today.requiredOut);
      const diff = min - reqMin;
      $('modalRulePreview').textContent = diff >= 0
        ? `ครบ 8 ชม. แล้ว (เป้าหมาย ${state.today.requiredOut}${diff > 0 ? ', เกิน +' + diff + ' น.' : ''})`
        : `ออกก่อนเวลา ขาดอีก ${Math.abs(diff)} นาที (เป้าหมาย ${state.today.requiredOut})`;
    } else {
      $('modalRulePreview').textContent = 'บันทึกเวลาออกงาน: ' + t;
    }
  }
}

async function confirmModalSave() {
  if (!state.cfg.gasUrl) {
    showToast('กรุณาตั้งค่า GAS URL ก่อน');
    return;
  }
  const machineTime = $('modalTime').value;
  if (!/^\d{2}:\d{2}$/.test(machineTime)) {
    showToast('กรุณาระบุเวลาให้ถูกต้อง');
    return;
  }

  $('btnConfirmSave').disabled = true;
  $('btnConfirmSave').textContent = 'กำลังบันทึก...';

  try {
    const res = await postGas({
      action: 'save',
      pin: state.cfg.pin,
      date: $('modalDate').value,
      type: state.modalType,
      machineTime,
      phoneTime: getLocalTimeStr(new Date()),
      note: $('modalNote').value.trim()
    });
    if (!res.ok) throw new Error(res.error || 'บันทึกไม่สำเร็จ');

    applyServerSummary(res);
    playTone(1046, 0.12);
    closeModal();
    showToast(`บันทึก${state.modalType === 'IN' ? 'เข้างาน' : 'ออกงาน'} ${machineTime} เรียบร้อย`, 3500);
  } catch (err) {
    showToast('บันทึกไม่สำเร็จ: ' + err.message, 4000);
  } finally {
    $('btnConfirmSave').disabled = false;
    $('btnConfirmSave').textContent = 'ยืนยันบันทึก';
  }
}

/* ==================== HELPERS ==================== */
function playTone(freq, duration) {
  if (!state.cfg.sound) return;
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    if (!state.audioCtx) state.audioCtx = new AudioCtx();
    if (state.audioCtx.state === 'suspended') state.audioCtx.resume();

    const osc = state.audioCtx.createOscillator();
    const gain = state.audioCtx.createGain();
    osc.type = 'sine';
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.08, state.audioCtx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, state.audioCtx.currentTime + duration);
    osc.connect(gain);
    gain.connect(state.audioCtx.destination);
    osc.start();
    osc.stop(state.audioCtx.currentTime + duration);
  } catch (_) {}
}

let toastTimer = null;
function showToast(msg, ms = 2800) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), ms);
}

function getLocalDateStr(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function getLocalTimeStr(d) {
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
}

function toMinutes(hhmm) {
  const [h, m] = String(hhmm).split(':').map(Number);
  return h * 60 + m;
}

function minutesToTime(totalMin) {
  const h = Math.floor(totalMin / 60) % 24;
  const m = totalMin % 60;
  return String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0');
}

function badgeClassFromInCode(code) {
  if (code === 'ontime') return 'ok';
  if (code === 'flex') return 'warn';
  if (code === 'late') return 'danger';
  return 'neutral';
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function registerServiceWorker() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
}

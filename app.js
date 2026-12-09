/**
 * Personal Attendance OCR PWA (iOS-first + Hybrid GAS + Gemini Vision)
 * - เปิดกล้องสดผ่าน getUserMedia (ไม่บันทึกรูปลงเครื่อง)
 * - Smart Auto-Snap: จับจังหวะการ์ดป๊อปอัปสีขาวเด้งบนจอเครื่อง IBASOFT
 * - คำนวณกฎเวลาเข้า-ออก 8 ชั่วโมง (เข้า <=08:00 ออก 16:00, เข้า 08:01-08:30 ออกเข้า+8ชม.)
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
    autoSnap: true,
    autoSave: true,
    sound: true
  },
  stream: null,
  activeTab: 'scan',
  forceType: '', // '' = auto, 'IN', 'OUT'
  today: null,
  history: [],
  monthStats: { totalDays: 0, ontime: 0, flex: 0, late: 0, complete: 0 },
  busy: false,
  modalOpen: false,
  modalType: 'IN',
  // Auto-snap detector state
  detectTimer: null,
  baselineWhite: 0.12,
  highTicks: 0,
  cooldownUntil: 0,
  audioCtx: null
};

const $ = (id) => document.getElementById(id);

/* ==================== INIT ==================== */
document.addEventListener('DOMContentLoaded', () => {
  loadConfig();
  bindEvents();
  registerServiceWorker();
  renderOfflineBanner();
  updateSettingsUI();
  updateRoiLabel();

  if (!state.cfg.gasUrl) {
    switchTab('settings');
    showToast('กรุณาใส่ GAS Web App URL และ PIN ก่อนเริ่มใช้งาน');
  } else {
    startCamera();
    warmUpAndSync();
  }

  // อัปเดตนับถอยหลังเวลาเลิกงานทุก 30 วินาที
  setInterval(renderTodaySummary, 30000);
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    if (state.activeTab === 'scan' && !state.stream && state.cfg.gasUrl) {
      startCamera();
    }
    if (state.cfg.gasUrl) warmUpAndSync();
  } else {
    stopCamera();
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

  // Camera & Scan controls
  $('btnShutter').addEventListener('click', () => triggerCapture(false));
  $('cameraVideo').addEventListener('click', () => {
    if (!state.busy && !state.modalOpen) triggerCapture(false);
  });
  $('btnRetryCamera').addEventListener('click', startCamera);

  $('btnToggleAuto').addEventListener('click', () => {
    state.cfg.autoSnap = !state.cfg.autoSnap;
    saveConfig();
    updateSettingsUI();
    showToast(state.cfg.autoSnap ? 'เปิด Auto-Snap แล้ว' : 'ปิด Auto-Snap (กดแตะจอเพื่อสแกนเอง)');
  });

  $('btnSwitchType').addEventListener('click', () => {
    const order = ['', 'IN', 'OUT'];
    const idx = (order.indexOf(state.forceType) + 1) % order.length;
    state.forceType = order[idx];
    const labels = { '': 'โหมด: อัตโนมัติ', IN: 'บังคับ: เข้างาน', OUT: 'บังคับ: ออกงาน' };
    $('typeBadgeText').textContent = labels[state.forceType];
  });

  $('btnManualQuick').addEventListener('click', openManualModal);
  $('btnOpenManual').addEventListener('click', openManualModal);
  $('btnRefreshHistory').addEventListener('click', () => warmUpAndSync(true));
  $('offlineBanner').addEventListener('click', syncOfflineQueue);

  // Settings
  $('btnSaveSettings').addEventListener('click', () => {
    state.cfg.gasUrl = $('cfgGasUrl').value.trim();
    state.cfg.pin = $('cfgPin').value.trim();
    state.cfg.userId = $('cfgUserId').value.trim() || '555';
    state.cfg.autoSnap = $('cfgAutoSnap').checked;
    state.cfg.autoSave = $('cfgAutoSave').checked;
    state.cfg.sound = $('cfgSound').checked;
    saveConfig();
    updateSettingsUI();
    updateRoiLabel();
    showToast('บันทึกการตั้งค่าแล้ว');
    if (state.cfg.gasUrl) {
      warmUpAndSync(true);
    }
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

  if (tab === 'scan') {
    if (!state.stream && state.cfg.gasUrl) startCamera();
  } else {
    stopCamera();
    if (tab === 'history' && state.cfg.gasUrl) warmUpAndSync();
  }
}

function updateSettingsUI() {
  $('cfgGasUrl').value = state.cfg.gasUrl;
  $('cfgPin').value = state.cfg.pin;
  $('cfgUserId').value = state.cfg.userId;
  $('cfgAutoSnap').checked = state.cfg.autoSnap;
  $('cfgAutoSave').checked = state.cfg.autoSave;
  $('cfgSound').checked = state.cfg.sound;

  $('btnToggleAuto').classList.toggle('active', state.cfg.autoSnap);
  $('autoToggleLabel').textContent = state.cfg.autoSnap ? 'Auto-Snap: เปิด' : 'Auto-Snap: ปิด';
}

function updateRoiLabel() {
  $('roiPopupLabel').textContent = 'ป๊อปอัป (เลขที่ผู้ใช้ : ' + (state.cfg.userId || '555') + ')';
}

/* ==================== CAMERA & SMART AUTO-SNAP ==================== */
async function startCamera() {
  $('cameraError').classList.add('hidden');
  try {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('เบราว์เซอร์ไม่รองรับกล้องสด (ต้องเปิดผ่าน HTTPS บน Safari)');
    }
    const stream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: { ideal: 'environment' },
        width: { ideal: 1280 },
        height: { ideal: 720 }
      },
      audio: false
    });
    state.stream = stream;
    const video = $('cameraVideo');
    video.srcObject = stream;
    await video.play();
    startAutoDetectLoop();
  } catch (err) {
    $('cameraErrorMsg').textContent = err.message || 'ไม่สามารถเปิดกล้องได้';
    $('cameraError').classList.remove('hidden');
  }
}

function stopCamera() {
  stopAutoDetectLoop();
  if (state.stream) {
    state.stream.getTracks().forEach((t) => t.stop());
    state.stream = null;
  }
  $('cameraVideo').srcObject = null;
}

/**
 * ตรวจจับการ์ดป๊อปอัปสีขาวในกรอบล่าง (รันใน RAM 0ms ไม่ใช้ AI ไม่เซฟรูป)
 */
function startAutoDetectLoop() {
  stopAutoDetectLoop();
  state.baselineWhite = 0.12;
  state.highTicks = 0;

  state.detectTimer = setInterval(() => {
    if (!state.cfg.autoSnap || state.busy || state.modalOpen || Date.now() < state.cooldownUntil) {
      $('autoMeterFill').style.width = '0%';
      return;
    }

    const video = $('cameraVideo');
    if (!video || video.readyState < 2 || !video.videoWidth) return;

    const crop = getViewfinderVideoRect(video);
    if (!crop) return;

    // ย่อลง canvas เล็ก 120x75 เพื่อคำนวณไวมาก
    const dc = $('detectCanvas');
    dc.width = 120;
    dc.height = 75;
    const ctx = dc.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(video, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, 120, 75);

    // โซนป๊อปอัปอยู่ตรงกลางล่าง (x: 20%..80%, y: 58%..92%)
    const rx = Math.floor(120 * 0.2);
    const ry = Math.floor(75 * 0.58);
    const rw = Math.floor(120 * 0.6);
    const rh = Math.floor(75 * 0.34);
    const imgData = ctx.getImageData(rx, ry, rw, rh).data;

    let whitePixels = 0;
    const totalPixels = rw * rh;
    for (let i = 0; i < imgData.length; i += 4) {
      const r = imgData[i];
      const g = imgData[i + 1];
      const b = imgData[i + 2];
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      // พิกเซลสว่างและสีค่อนข้างเป็นขาว/เทาอ่อน (การ์ดป๊อปอัป)
      if (r > 160 && g > 160 && b > 160 && (max - min) < 42) {
        whitePixels++;
      }
    }

    const whiteRatio = whitePixels / totalPixels;
    const delta = whiteRatio - state.baselineWhite;

    // อัปเดตแถบมิเตอร์ให้เห็นว่าระบบกำลังจับอยู่
    const meterPct = Math.min(100, Math.round((whiteRatio / 0.45) * 100));
    $('autoMeterFill').style.width = meterPct + '%';

    const isPopupLikely = (delta > 0.16 && whiteRatio > 0.28) || whiteRatio > 0.46;

    if (isPopupLikely) {
      state.highTicks++;
      $('roiPopup').classList.add('triggered');
      $('viewfinderBox').classList.add('detecting');

      // รอให้การ์ดนิ่ง 2 จังหวะ (~400ms) แล้วจับภาพทันที
      if (state.highTicks >= 2) {
        state.highTicks = 0;
        triggerCapture(true);
      }
    } else {
      state.highTicks = 0;
      $('roiPopup').classList.remove('triggered');
      $('viewfinderBox').classList.remove('detecting');
      // ค่อยๆ ปรับค่าพื้นฐานตามแสงรอบข้าง
      state.baselineWhite = state.baselineWhite * 0.88 + whiteRatio * 0.12;
    }
  }, 200);
}

function stopAutoDetectLoop() {
  if (state.detectTimer) {
    clearInterval(state.detectTimer);
    state.detectTimer = null;
  }
}

/**
 * คำนวณพิกัดบน Video ที่ตรงกับกรอบ Viewfinder บนหน้าจอ (รองรับ object-fit: cover)
 */
function getViewfinderVideoRect(video) {
  const vRect = video.getBoundingClientRect();
  const boxRect = $('viewfinderBox').getBoundingClientRect();
  if (!vRect.width || !vRect.height || !boxRect.width) return null;

  const vw = video.videoWidth;
  const vh = video.videoHeight;
  const scale = Math.max(vRect.width / vw, vRect.height / vh);
  const renderedW = vw * scale;
  const renderedH = vh * scale;
  const offsetX = (renderedW - vRect.width) / 2;
  const offsetY = (renderedH - vRect.height) / 2;

  const sx = Math.max(0, (boxRect.left - vRect.left + offsetX) / scale);
  const sy = Math.max(0, (boxRect.top - vRect.top + offsetY) / scale);
  const sw = Math.min(vw - sx, boxRect.width / scale);
  const sh = Math.min(vh - sy, boxRect.height / scale);

  return { sx, sy, sw, sh };
}

/**
 * ดึงเฟรมจาก RAM (ย่อเหลือ 640px) แล้วส่งให้ GAS + Gemini Vision
 */
async function triggerCapture(isAuto) {
  if (state.busy) return;
  if (!state.cfg.gasUrl) {
    showToast('ยังไม่ได้ตั้งค่า GAS URL');
    switchTab('settings');
    return;
  }

  const video = $('cameraVideo');
  if (!video || video.readyState < 2) {
    showToast('กล้องยังไม่พร้อม');
    return;
  }

  state.busy = true;
  state.cooldownUntil = Date.now() + 4500;
  $('btnShutter').classList.add('busy');
  $('viewfinderBox').classList.add('scanning');
  $('scanHint').textContent = isAuto ? 'ตรวจพบป๊อปอัป! กำลังอ่านเวลาด้วย Gemini...' : 'กำลังอ่านเวลาด้วย Gemini...';

  // แฟลช + เสียงติ๊งสั้นๆ
  flashScreen();
  playTone(880, 0.07);

  // ครอปเฉพาะในกรอบเล็งลง RAM canvas (ไม่เซฟลงเครื่อง)
  const crop = getViewfinderVideoRect(video);
  const cc = $('captureCanvas');
  const targetW = 640;
  const targetH = crop ? Math.round((crop.sh / crop.sw) * targetW) : 400;
  cc.width = targetW;
  cc.height = targetH;

  const ctx = cc.getContext('2d');
  if (crop) {
    ctx.drawImage(video, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, targetW, targetH);
  } else {
    ctx.drawImage(video, 0, 0, targetW, targetH);
  }

  const imageBase64 = cc.toDataURL('image/jpeg', 0.74);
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
      playTone(1046, 0.12);
      setTimeout(() => playTone(1318, 0.16), 110);
      const label = res.suggestedType === 'IN' ? 'เข้างาน' : 'ออกงาน';
      const extra = res.suggestedType === 'IN' && res.record.requiredOut
        ? ` • ออกได้หลัง ${res.record.requiredOut}`
        : (res.record.outStatus ? ` • ${res.record.outStatus}` : '');
      showToast(`บันทึก${label} ${res.ocr.time} แล้ว${extra}`, 4500);
    } else {
      // เปิดหน้าต่างให้ตรวจสอบ/ยืนยัน (กรณี Auto-Save ปิด หรือไม่พบเลข 555 หรือเตือนซ้ำ)
      playTone(620, 0.12);
      openScanResultModal(res);
    }
  } catch (err) {
    // ถ้าเน็ตหลุด/เชื่อมต่อไม่ได้ เก็บเข้าคิว Offline ชั่วคราว
    if (!navigator.onLine || /Failed to fetch|NetworkError/i.test(String(err.message))) {
      const q = getQueue();
      q.push(payload);
      setQueue(q);
      showToast('ไม่มีสัญญาณเน็ต — เก็บเข้าคิวรอส่งอัตโนมัติแล้ว', 3500);
    } else {
      showToast('สแกนไม่สำเร็จ: ' + err.message, 4000);
    }
  } finally {
    // ล้างภาพใน canvas ออกจาก RAM ทันที
    ctx.clearRect(0, 0, targetW, targetH);
    state.busy = false;
    $('btnShutter').classList.remove('busy');
    $('viewfinderBox').classList.remove('scanning', 'detecting');
    $('roiPopup').classList.remove('triggered');
    $('scanHint').textContent = 'เล็งให้ตรงหน้าจอเครื่อง • ระบบจับภาพอัตโนมัติเมื่อป๊อปอัปเด้ง';
  }
}

/* ==================== GAS API ==================== */
async function warmUpAndSync(showFeedback = false) {
  if (!state.cfg.gasUrl) return;
  try {
    const url = state.cfg.gasUrl + '?action=status&pin=' + encodeURIComponent(state.cfg.pin || '');
    const res = await fetch(url, { method: 'GET', cache: 'no-store' });
    const data = await res.json();
    if (!data.ok) throw new Error(data.error || 'เชื่อมต่อไม่สำเร็จ');

    applyServerSummary(data);
    $('connDot').className = 'dot ok';
    if (showFeedback) showToast('อัปเดตข้อมูลล่าสุดแล้ว');

    // ถ้ามีคิวค้างอยู่และเน็ตกลับมาแล้ว ให้แจ้งเตือน
    renderOfflineBanner();
  } catch (err) {
    $('connDot').className = 'dot err';
    if (showFeedback) showToast('เชื่อมต่อไม่ได้: ' + err.message);
  }
}

async function postGas(bodyObj) {
  // ใช้ text/plain เพื่อไม่ให้เบราว์เซอร์ยิง CORS OPTIONS preflight ที่ GAS ไม่รองรับ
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
  if (!queue.length) return;
  showToast('กำลังส่งรายการค้าง ' + queue.length + ' รายการ...');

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
  renderTodaySummary();
  renderHistory();
}

function renderTodaySummary() {
  const t = state.today;
  if (!t || (!t.inMachineTime && !t.outMachineTime)) {
    $('todayPillText').textContent = 'วันนี้ยังไม่ได้ลงเวลาเข้างาน';
    $('todayMainBadge').textContent = 'ยังไม่ลงเวลา';
    $('todayMainBadge').className = 'badge neutral';
    $('statInTime').textContent = '--:--';
    $('statReqOut').textContent = '--:--';
    $('statOutTime').textContent = '--:--';
    $('todayCountdown').textContent = 'เข้าก่อน 08:00 ออก 16:00 • เข้า 08:01–08:30 นับครบ 8 ชม.';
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
      $('todayPillText').textContent = `เข้า ${t.inMachineTime} • ออกหลัง ${t.requiredOut} (เหลือ ${remainText})`;
      $('todayCountdown').textContent = `สถานะเข้า: ${t.inStatus} • เหลืออีก ${remainText} จะครบ 8 ชม.`;
    } else {
      $('todayPillText').textContent = `เข้า ${t.inMachineTime} • ครบ 8 ชม. แล้ว (สแกนออกได้เลย)`;
      $('todayCountdown').textContent = `ครบ 8 ชั่วโมงแล้วตั้งแต่ ${t.requiredOut} สามารถสแกนออกได้ทันที`;
    }

    $('todayMainBadge').textContent = t.inStatus || 'เข้างานแล้ว';
    $('todayMainBadge').className = 'badge ' + badgeClassFromInCode(t.inStatusCode);
  } else if (t.outMachineTime) {
    $('todayPillText').textContent = `วันนี้ครบแล้ว • เข้า ${t.inMachineTime || '-'} / ออก ${t.outMachineTime}`;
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
  state.modalOpen = true;
  $('modalTitle').textContent = 'ตรวจสอบผลการสแกน';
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
  state.modalOpen = true;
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
  state.modalOpen = false;
  state.cooldownUntil = Date.now() + 3000;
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
function flashScreen() {
  const el = $('flashOverlay');
  el.classList.add('flash');
  setTimeout(() => el.classList.remove('flash'), 160);
}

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
function showToast(msg, ms = 2600) {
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

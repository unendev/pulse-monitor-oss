/**
 * YouTube Loop Cache // 原生零流量循环播放与本地 IndexedDB 离线引擎
 * 
 * 架构契约 (V4.0 Pure Client-Side Architecture):
 * 1. 100% 纯前端零依赖：彻底脱离后台服务与本地网络端口，所有离线资产统一持久化于浏览器原生 IndexedDB (PulseYtOfflineDB)。
 * 2. 原生流式捕获：基于 W3C 标准 HTMLMediaElement.prototype.captureStream 与 MediaRecorder，
 *    在用户正常听歌/观看时，顺水推舟录制解码后的高质量音视频流（100% 硬件级音画对齐、零碎片拼图损坏风险）。
 * 3. 智能循环录制：用户点击待命后，当前播放不受任何干扰；视频播放至结尾自然跳回 0:00 的瞬间，
 *    录制引擎精确点火；当该轮播放到最后一秒时精确收工，生成 Blob 直接安全持久化写入 IndexedDB。
 * 4. 永久本地接管：只要本地 IndexedDB 中存在记录，后续每次打开该视频或继续循环，均无感导向原生 Blob URL (0 网络请求、0 流量消耗、0 缓冲等待)。
 * 5. 电脑文件秒级导入与导出：支持将已存在于电脑中的 MP4/WebM 视频直接拖拽/选择导入 IndexedDB，并支持一键将库中 Blob 导出下载到本地磁盘备份。
 * 6. 完美保持原生交互：YouTube 原生进度条、时间戳、快进快退、音量、双击全屏、Edge F 键 DirectComposition 全屏 100% 原生工作。
 * 7. 严格安全规范：遵从 Trusted Types CSP（严禁使用 innerHTML），严格只在顶层窗口运行。
 */

(function () {
  'use strict';

  // 1. 严格只在顶层窗口运行，绝不在 YouTube 的各类广告、埋点与嵌入 iframe 中执行
  if (window.top !== window.self) {
    return;
  }

  if (window.__pulseYtLocalTakeoverLoaded) {
    return;
  }
  window.__pulseYtLocalTakeoverLoaded = true;

  console.info('[Pulse YT Local] 浏览器原生 IndexedDB 离线接管引擎已激活 (v4.0 纯离线)');

  let currentVideoId = null;
  let isLocalActive = false;
  let nativeSrcSnapshot = null;
  let currentFileInfo = null;
  let panelOverlay = null;

  // 录制状态机: 'idle' | 'armed' | 'recording' | 'saving'
  let recordState = 'idle';
  let mediaRecorder = null;
  let recordedBlobs = [];
  let recordingMimeType = '';
  let lastSeenTime = 0;
  let lastError = null;

  function getVideoId() {
    try {
      const url = new URL(window.location.href);
      return url.searchParams.get('v');
    } catch (_) {
      return null;
    }
  }

  function formatTime(sec) {
    if (isNaN(sec) || sec < 0) return '0:00';
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${m}:${s < 10 ? '0' : ''}${s}`;
  }

  function formatBytes(bytes) {
    if (!bytes || bytes <= 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB'];
    let idx = 0;
    let val = bytes;
    while (val >= 1024 && idx < units.length - 1) {
      val /= 1024;
      idx++;
    }
    return val.toFixed(idx === 0 ? 0 : 1) + ' ' + units[idx];
  }

  function getVideoElement() {
    return document.querySelector('video.video-stream.html5-main-video') || document.querySelector('video');
  }

  // ============================================================================
  // 本地离线状态检测、流接管与原生播放器协同守卫
  // ============================================================================

  let lastUserInteractionTime = Date.now();
  function recordUserInteraction() {
    lastUserInteractionTime = Date.now();
  }
  window.addEventListener('pointerdown', recordUserInteraction, true);
  window.addEventListener('keydown', recordUserInteraction, true);

  if (navigator.mediaSession && !window.__pulseMediaSessionHooked) {
    window.__pulseMediaSessionHooked = true;
    const origSetActionHandler = navigator.mediaSession.setActionHandler.bind(navigator.mediaSession);
    navigator.mediaSession.setActionHandler = function (action, handler) {
      if (handler) {
        return origSetActionHandler(action, function () {
          recordUserInteraction();
          return handler.apply(this, arguments);
        });
      }
      return origSetActionHandler(action, handler);
    };
  }

  function hookMoviePlayer(player) {
    if (!player || player.__pulseHooked) return;
    player.__pulseHooked = true;

    // 1. 挂钩 seekTo：让 YouTube 进度条点击/拖拽直接操作本地 HTML5 video，杜绝向 YouTube CDN 请求不存在的 MSE 切片
    const origSeekTo = typeof player.seekTo === 'function' ? player.seekTo.bind(player) : null;
    if (origSeekTo) {
      player.seekTo = function (seconds, allowSeekAhead) {
        recordUserInteraction();
        if (isLocalActive) {
          const video = getVideoElement();
          if (video && isFinite(seconds)) {
            video.currentTime = Math.max(0, seconds);
            if (video.paused) {
              video.play().catch(() => {});
            }
            return;
          }
        }
        return origSeekTo(seconds, allowSeekAhead);
      };
    }

    // 2. 挂钩 getPlayerState：保持 UI 控件（播放/暂停图标状态）与本地 video 状态 100% 同步
    const origGetPlayerState = typeof player.getPlayerState === 'function' ? player.getPlayerState.bind(player) : null;
    if (origGetPlayerState) {
      player.getPlayerState = function () {
        if (isLocalActive) {
          const video = getVideoElement();
          if (!video) return 1;
          if (video.paused) return 2; // PAUSED
          if (video.ended) return 0; // ENDED
          return 1; // PLAYING
        }
        return origGetPlayerState();
      };
    }

    // 3. 挂钩 getLoadedFraction：让 YouTube 进度条的缓冲状态显示为满载
    const origGetLoadedFraction = typeof player.getLoadedFraction === 'function' ? player.getLoadedFraction.bind(player) : null;
    if (origGetLoadedFraction) {
      player.getLoadedFraction = function () {
        if (isLocalActive) {
          return 1.0;
        }
        return origGetLoadedFraction();
      };
    }

    // 4. 挂钩 pauseVideo 与 nextVideo：防止 YouTube 原生播放器在后台心跳或片尾时擅自暂停或切走
    const origPauseVideo = typeof player.pauseVideo === 'function' ? player.pauseVideo.bind(player) : null;
    if (origPauseVideo) {
      player.pauseVideo = function () {
        if (isLocalActive && (Date.now() - lastUserInteractionTime > 1200)) {
          console.info('[Pulse YT Local] 拦截原生播放器非用户操作的后台暂停尝试');
          return;
        }
        return origPauseVideo();
      };
    }
    const origNextVideo = typeof player.nextVideo === 'function' ? player.nextVideo.bind(player) : null;
    if (origNextVideo) {
      player.nextVideo = function () {
        if (isLocalActive) {
          console.info('[Pulse YT Local] 拦截原生播放器后台切集尝试，保持本地循环');
          return;
        }
        return origNextVideo();
      };
    }
  }

  function bindVideoGuards(video) {
    if (!video || video.__pulseGuardsBound) return;
    video.__pulseGuardsBound = true;

    // 1. 错误事件屏蔽：防止 YouTube 原生播放器捕获到 MSE 脱钩错误并弹出 .ytp-error ("出了点问题，请重试")
    video.addEventListener('error', (e) => {
      if (isLocalActive) {
        e.stopImmediatePropagation();
        e.preventDefault();
        console.info('[Pulse YT Local] 屏蔽原生播放器捕获的错误事件，保障本地流播放');
      }
    }, true);

    // 2. 自然播放结束事件拦截：确保原生 loop 正常执行，杜绝在后台被 Edge 自动播放策略阻断
    video.addEventListener('ended', (e) => {
      if (isLocalActive) {
        e.stopImmediatePropagation();
        e.preventDefault();
        video.loop = true;
        if (video.paused) {
          video.currentTime = 0;
          video.play().catch(() => {});
        }
      }
    }, true);

    // 3. 非用户意图暂停拦截 (YouTube 心跳检测失败或广告打点引发的偶发暂停)
    video.addEventListener('pause', () => {
      if (isLocalActive) {
        const timeSinceUserAction = Date.now() - lastUserInteractionTime;
        if (timeSinceUserAction > 800) {
          console.warn('[Pulse YT Local] 拦截非用户操作触发的后台暂停/心跳打断，自动平稳恢复');
          setTimeout(() => {
            if (isLocalActive && video.paused) {
              video.play().catch(() => {});
            }
          }, 80);
        }
      }
    });
  }

  // ============================================================================
  // 纯浏览器原生离线数据库 (IndexedDB - 100% 独立脱离 Pulse 服务与本地网络端口)
  // ============================================================================

  const DB_NAME = 'PulseYtOfflineDB';
  const DB_VERSION = 1;
  const STORE_NAME = 'videos';
  let activeBlobUrl = null;

  function openOfflineDB() {
    if (navigator.storage && navigator.storage.persist) {
      navigator.storage.persist().catch(() => {});
    }
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function getOfflineVideo(id) {
    if (!id) return null;
    try {
      const db = await openOfflineDB();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const store = tx.objectStore(STORE_NAME);
        const req = store.get(id);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error);
      });
    } catch (err) {
      console.warn('[Pulse YT DB] 读取本地离线库失败:', err);
      return null;
    }
  }

  async function saveOfflineVideo(id, blob, filename) {
    try {
      if (navigator.storage && navigator.storage.persist) {
        navigator.storage.persist().catch(() => {});
      }
      const db = await openOfflineDB();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        // 核心解耦：将可能附带宿主机临时文件句柄的 File 切片为纯净独立的 Blob，并等待物理事务完全落盘 (tx.oncomplete)
        const pureBlob = blob instanceof Blob ? blob.slice(0, blob.size, blob.type || 'video/mp4') : blob;
        const record = {
          id,
          blob: pureBlob,
          filename: filename || `${id}.mp4`,
          size: pureBlob.size,
          type: pureBlob.type || 'video/mp4',
          updatedAt: Date.now()
        };
        const req = store.put(record);
        req.onerror = () => reject(req.error);
        tx.oncomplete = () => resolve(record);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(new Error('IndexedDB 事务被中断 (可能写入未完成页面被刷新或配额超限)'));
      });
    } catch (err) {
      console.error('[Pulse YT DB] 写入本地离线库失败:', err);
      throw err;
    }
  }

  async function deleteOfflineVideo(id) {
    try {
      const db = await openOfflineDB();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        store.delete(id);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => reject(tx.error);
      });
    } catch (err) {
      console.warn('[Pulse YT DB] 删除本地离线缓存失败:', err);
      return false;
    }
  }

  // ============================================================================
  // 纯原生 Blob 离线接管引擎 (0 网络、0 端口、0 依赖、永不卡顿)
  // ============================================================================

  async function activateBlobStream(id, record) {
    const video = getVideoElement();
    if (!video) {
      setTimeout(() => activateBlobStream(id, record), 300);
      return;
    }

    // 幂等性强守卫：若当前正在使用该记录的 Blob 正常播放，绝不销毁并重新赋值 video.src
    if (isLocalActive && currentVideoId === id && activeBlobUrl && video.src === activeBlobUrl) {
      updateHud();
      return;
    }

    const player = document.getElementById('movie_player');
    if (player && typeof player.pauseVideo === 'function' && !isLocalActive) {
      try { player.pauseVideo(); } catch (_) {}
    }

    if (activeBlobUrl) {
      try { URL.revokeObjectURL(activeBlobUrl); } catch (_) {}
    }
    try {
      if (!record || !record.blob || !(record.blob instanceof Blob) || record.blob.size === 0) {
        console.warn('[Pulse YT Local] 离线库中记录的 Blob 数据无效或未完全加载:', record);
        lastError = '离线视频数据异常，请重新导入';
        updateHud();
        return;
      }
      activeBlobUrl = URL.createObjectURL(record.blob);
    } catch (urlErr) {
      console.error('[Pulse YT Local] 创建 Blob URL 失败:', urlErr);
      lastError = `创建离线流失败: ${urlErr.message}`;
      updateHud();
      return;
    }

    if (!nativeSrcSnapshot && video.src && !video.src.startsWith('blob:')) {
      nativeSrcSnapshot = video.src;
    }

    isLocalActive = true;
    currentFileInfo = { filename: record.filename, size: record.size, isPureLocal: true };
    recordState = 'idle';

    if (player) {
      player.classList.add('pulse-yt-local-mode');
      hookMoviePlayer(player);
      enableDragDrop(player);
    }
    document.body.classList.add('pulse-yt-local-active');

    video.src = activeBlobUrl;
    video.loop = true;
    video.play().catch((playErr) => {
      console.info('[Pulse YT Local] 浏览器自动播放策略拦截 (后台/休眠唤醒常见)，监听下次交互即刻自启:', playErr);
      const wakeOnInteraction = () => {
        if (isLocalActive && video.paused) {
          video.play().catch(() => {});
        }
        window.removeEventListener('pointerdown', wakeOnInteraction, true);
        window.removeEventListener('keydown', wakeOnInteraction, true);
        document.removeEventListener('visibilitychange', wakeOnInteraction, true);
      };
      window.addEventListener('pointerdown', wakeOnInteraction, true);
      window.addEventListener('keydown', wakeOnInteraction, true);
      document.addEventListener('visibilitychange', wakeOnInteraction, true);
    });

    bindVideoGuards(video);
    enableDragDrop(video);
    updateHud();
    console.info(`[Pulse YT Local] 纯浏览器原生 Blob 离线接管成功 (免 Pulse 服务): id=${id}, 大小=${formatBytes(record.size)}`);
  }

  function enableDragDrop(container) {
    if (!container || container.__pulseDragDropBound) return;
    container.__pulseDragDropBound = true;

    container.addEventListener('dragover', (e) => {
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = 'copy';
    });

    container.addEventListener('drop', async (e) => {
      e.preventDefault();
      e.stopPropagation();
      const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (file && (file.type.startsWith('video/') || /\.(mp4|webm|mkv)$/i.test(file.name))) {
        showToast(`检测到本地视频 [${file.name}]，正在存入离线数据库...`);
        try {
          const record = await saveOfflineVideo(currentVideoId, file, file.name);
          activateBlobStream(currentVideoId, record);
          showToast(`本地视频导入成功！已持久化至浏览器离线库 (纯离线播放)`);
        } catch (err) {
          showToast(`本地视频导入失败: ${err.message}`);
        }
      }
    });
  }

  async function checkOfflineStatus(id) {
    if (!id) return { exists: false };
    try {
      const record = await getOfflineVideo(id);
      if (record) {
        return {
          exists: true,
          filename: record.filename || `${id}.webm`,
          size: record.size || (record.blob ? record.blob.size : 0),
          updatedAt: record.updatedAt || 0,
          record
        };
      }
      return { exists: false };
    } catch (_) {
      return { exists: false };
    }
  }

  function restoreNativeStream(id) {
    const video = getVideoElement();
    const player = document.getElementById('movie_player');

    if (activeBlobUrl) {
      try { URL.revokeObjectURL(activeBlobUrl); } catch (_) {}
      activeBlobUrl = null;
    }

    isLocalActive = false;
    currentFileInfo = null;
    recordState = 'idle';

    if (player) {
      player.classList.remove('pulse-yt-local-mode');
    }
    document.body.classList.remove('pulse-yt-local-active');

    if (video) {
      if (nativeSrcSnapshot) {
        video.src = nativeSrcSnapshot;
      } else {
        if (player && typeof player.loadVideoById === 'function') {
          player.loadVideoById(id);
        } else {
          video.removeAttribute('src');
          video.load();
        }
      }
    }

    updateHud();
    console.info(`[Pulse YT Local] 已切换回 YouTube 原生在线流: id=${id}`);
  }

  // ============================================================================
  // MediaRecorder 原生流捕获引擎
  // ============================================================================

  let totalRecordedBytes = 0;
  let watchdogTimer = null;

  function armNextLoop() {
    const video = getVideoElement();
    if (!video) return;

    recordState = 'armed';
    video.loop = true;
    lastSeenTime = video.currentTime || 0;
    updateHud();
    showToast('已待命！当前轮次播完并跳回 0:00 时，将自动开始无损录制');
  }

  function cancelArm() {
    recordState = 'idle';
    updateHud();
    showToast('已取消录制待命');
  }

  function startRecording(video) {
    if (!video || recordState === 'recording' || isLocalActive) return;

    const stream = video.captureStream ? video.captureStream() : (video.mozCaptureStream ? video.mozCaptureStream() : null);
    if (!stream) {
      showToast('当前浏览器不支持流捕获 (captureStream)');
      recordState = 'idle';
      updateHud();
      return;
    }

    const audioTracks = stream.getAudioTracks();
    if (audioTracks.length === 0 || video.muted || video.volume === 0) {
      showToast('提示: 播放器当前处于静音状态，请确保音量大于 0 以免录入静音');
    }

    let mime = 'video/webm;codecs=vp9,opus';
    if (!MediaRecorder.isTypeSupported(mime)) {
      mime = MediaRecorder.isTypeSupported('video/webm') ? 'video/webm' : '';
    }
    recordingMimeType = mime;

    recordedBlobs = [];
    totalRecordedBytes = 0;
    if (watchdogTimer) clearTimeout(watchdogTimer);

    try {
      mediaRecorder = new MediaRecorder(stream, mime ? { mimeType: mime, videoBitsPerSecond: 8000000 } : undefined);
    } catch (err) {
      showToast(`创建录制器受阻: ${err.message}`);
      recordState = 'idle';
      updateHud();
      return;
    }

    mediaRecorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) {
        recordedBlobs.push(event.data);
        totalRecordedBytes += event.data.size;
        updateHud();
      }
    };

    mediaRecorder.onstop = async () => {
      if (watchdogTimer) {
        clearTimeout(watchdogTimer);
        watchdogTimer = null;
      }

      if (recordedBlobs.length === 0 || totalRecordedBytes === 0) {
        lastError = '录制已停止，未采集到有效数据 (请保持标签页在前台播放)';
        console.warn('[Pulse YT Local]', lastError);
        recordState = 'idle';
        updateHud();
        showToast(lastError);
        return;
      }

      recordState = 'saving';
      updateHud();
      showToast(`录制完毕 (共 ${formatBytes(totalRecordedBytes)})，正在存入浏览器离线数据库...`);

      const superBlob = new Blob(recordedBlobs, { type: recordingMimeType || 'video/webm' });

      // 存入浏览器原生 IndexedDB (100% 本地离线、免服务、0延迟)
      try {
        const record = await saveOfflineVideo(currentVideoId, superBlob, `${currentVideoId}.webm`);
        lastError = null;
        showToast(`已永久存入浏览器离线数据库 (${formatBytes(superBlob.size)})，已激活纯本地回放`);
        recordState = 'idle';
        activateBlobStream(currentVideoId, record);
      } catch (dbErr) {
        lastError = `IndexedDB 存储异常: ${dbErr.message}`;
        console.error('[Pulse YT Local]', lastError, dbErr);
        showToast(lastError);
        recordState = 'idle';
        updateHud();
      }
    };

    recordState = 'recording';
    mediaRecorder.start(1000); // 每秒切片一次，保障内存平稳
    updateHud();
    showToast('新一轮循环已开始，正在实时录制离线流 (请勿拖拽进度条)...');

    // 5 秒活性看门狗：如果 5 秒后 totalRecordedBytes 仍为 0，即时向用户报警
    watchdogTimer = setTimeout(() => {
      if (recordState === 'recording' && totalRecordedBytes === 0) {
        lastError = '录制已持续 5 秒，但采集数据为 0 字节 (视频帧未渲染)';
        console.warn('[Pulse YT Local] 警报:', lastError);
        showToast('警告: 视频帧未渲染 (可能窗口最小化或后台休眠)，请保持播放标签可见');
        updateHud();
      }
    }, 5000);
  }

  function stopRecording(discard) {
    if (watchdogTimer) {
      clearTimeout(watchdogTimer);
      watchdogTimer = null;
    }

    if (!mediaRecorder || recordState !== 'recording') return;

    if (discard) {
      mediaRecorder.onstop = null;
      try { mediaRecorder.stop(); } catch (_) {}
      mediaRecorder = null;
      recordedBlobs = [];
      totalRecordedBytes = 0;
      recordState = 'idle';
      updateHud();
      showToast('已放弃本次录制');
      return;
    }

    try {
      mediaRecorder.stop();
    } catch (err) {
      lastError = `停止录制异常: ${err.message}`;
      console.warn('[Pulse YT Local]', lastError);
    }
  }

  function startImmediateRecording() {
    const video = getVideoElement();
    if (!video) return;

    lastError = null;
    video.loop = true;
    showToast('正在校准播放器并跳回 0:00...');
    const player = document.getElementById('movie_player');
    if (player && typeof player.seekTo === 'function') {
      player.seekTo(0, true);
      player.playVideo();
    } else {
      video.currentTime = 0;
      video.play().catch(() => {});
    }

    // 等待 seek 彻底稳定且画面开始正常解码渲染 (严禁在 seeking 状态下盲目启动录制)
    let retries = 0;
    const checkStable = () => {
      retries++;
      const isSeeking = video.seeking;
      const isPlaying = !video.paused;
      const nearStart = video.currentTime < 2.5;

      if (!isSeeking && isPlaying && nearStart && video.currentTime > 0.05) {
        startRecording(video);
      } else if (retries < 60) {
        setTimeout(checkStable, 100);
      } else {
        // 超时兜底启动
        startRecording(video);
      }
    };
    setTimeout(checkStable, 200);
  }

  // ============================================================================
  // HUD 控件挂载与样式 (严格遵循 Trusted Types CSP，零 innerHTML，零 Emoji)
  // ============================================================================

  function ensureStyles() {
    if (document.getElementById('pulse-yt-local-styles')) return;

    const style = document.createElement('style');
    style.id = 'pulse-yt-local-styles';
    style.textContent = `
      .pulse-yt-hud-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        height: 28px;
        padding: 0 10px;
        margin: auto 6px;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Consolas", monospace;
        font-size: 11px;
        font-weight: 600;
        letter-spacing: 0.3px;
        border-radius: 4px;
        cursor: pointer;
        user-select: none;
        transition: all 0.2s cubic-bezier(0.4, 0, 0.2, 1);
        vertical-align: middle;
        line-height: 1;
        outline: none;
        border: 1px solid transparent;
        background: rgba(20, 24, 30, 0.85);
        color: #e0e4ec;
        backdrop-filter: blur(8px);
        -webkit-backdrop-filter: blur(8px);
      }
      .pulse-yt-hud-btn:hover {
        transform: translateY(-1px);
        box-shadow: 0 2px 8px rgba(0, 0, 0, 0.4);
      }
      .pulse-yt-hud-active {
        border-color: rgba(56, 189, 248, 0.6);
        color: #38bdf8;
        background: rgba(14, 42, 60, 0.88);
      }
      .pulse-yt-hud-active:hover {
        border-color: #38bdf8;
        background: rgba(16, 52, 75, 0.95);
        box-shadow: 0 0 10px rgba(56, 189, 248, 0.35);
      }
      .pulse-yt-hud-armed {
        border-color: rgba(234, 179, 8, 0.7);
        color: #facc15;
        background: rgba(45, 35, 10, 0.9);
      }
      .pulse-yt-hud-armed:hover {
        border-color: #fde047;
        background: rgba(60, 48, 14, 0.95);
      }
      .pulse-yt-hud-recording {
        border-color: rgba(239, 68, 68, 0.7);
        color: #f87171;
        background: rgba(55, 18, 18, 0.9);
        animation: pulseYtRecordGlow 1.6s infinite ease-in-out;
      }
      .pulse-yt-hud-recording:hover {
        border-color: #ef4444;
        background: rgba(70, 22, 22, 0.95);
      }
      @keyframes pulseYtRecordGlow {
        0%, 100% { border-color: rgba(239, 68, 68, 0.6); box-shadow: 0 0 4px rgba(239, 68, 68, 0.3); }
        50% { border-color: rgba(239, 68, 68, 1); box-shadow: 0 0 12px rgba(239, 68, 68, 0.6); }
      }
      .pulse-yt-hud-saving {
        border-color: rgba(168, 85, 247, 0.7);
        color: #c084fc;
        background: rgba(45, 20, 65, 0.9);
      }
      .pulse-yt-hud-inactive {
        border-color: rgba(255, 255, 255, 0.15);
        color: #94a3b8;
      }
      .pulse-yt-hud-inactive:hover {
        border-color: rgba(255, 255, 255, 0.35);
        color: #f1f5f9;
        background: rgba(35, 42, 54, 0.9);
      }

      /* 本地接管模式：彻底屏蔽 YouTube 报错遮罩、片尾推荐卡片与广告遮罩，保障全屏沉浸纯净 */
      #movie_player.pulse-yt-local-mode .ytp-error,
      #movie_player.pulse-yt-local-mode .ytp-error-content,
      #movie_player.pulse-yt-local-mode .ytp-error-screen,
      #movie_player.pulse-yt-local-mode .ytp-playengine-error,
      #movie_player.pulse-yt-local-mode .html5-endscreen,
      #movie_player.pulse-yt-local-mode .ytp-endscreen-content,
      #movie_player.pulse-yt-local-mode .ytp-ce-element,
      #movie_player.pulse-yt-local-mode .ytp-ce-video,
      #movie_player.pulse-yt-local-mode .ytp-ce-playlist,
      #movie_player.pulse-yt-local-mode .video-ads,
      #movie_player.pulse-yt-local-mode .ytp-ad-module,
      #movie_player.pulse-yt-local-mode .ytp-ad-overlay-container,
      #movie_player.pulse-yt-local-mode .ytp-ad-message-container {
        display: none !important;
        visibility: hidden !important;
        opacity: 0 !important;
        pointer-events: none !important;
      }

      #movie_player.pulse-yt-local-mode video.video-stream {
        display: block !important;
        visibility: visible !important;
        opacity: 1 !important;
      }

      .pulse-yt-modal-backdrop {
        position: fixed;
        inset: 0;
        background: rgba(0, 0, 0, 0.65);
        display: flex;
        align-items: center;
        justify-content: center;
        z-index: 9999999;
        backdrop-filter: blur(4px);
      }
      .pulse-yt-modal-card {
        width: 460px;
        max-width: 90vw;
        background: #12161f;
        border: 1px solid #2a3447;
        border-radius: 8px;
        padding: 22px 24px;
        color: #e2e8f0;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", sans-serif;
        box-shadow: 0 16px 36px rgba(0, 0, 0, 0.6);
      }
      .pulse-yt-modal-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        margin-bottom: 16px;
        border-bottom: 1px solid #1e293b;
        padding-bottom: 12px;
      }
      .pulse-yt-modal-title {
        font-size: 14px;
        font-weight: 700;
        color: #f8fafc;
        letter-spacing: 0.5px;
      }
      .pulse-yt-modal-close {
        cursor: pointer;
        padding: 4px 8px;
        font-size: 12px;
        color: #94a3b8;
        border-radius: 4px;
        border: 1px solid transparent;
        background: transparent;
      }
      .pulse-yt-modal-close:hover {
        color: #f8fafc;
        background: #1e293b;
      }
      .pulse-yt-modal-info {
        font-size: 12px;
        line-height: 1.6;
        color: #94a3b8;
        margin-bottom: 18px;
        background: #0b0e14;
        border: 1px solid #1e293b;
        border-radius: 6px;
        padding: 12px 14px;
      }
      .pulse-yt-info-row {
        display: flex;
        justify-content: space-between;
        margin-bottom: 4px;
      }
      .pulse-yt-info-row:last-child {
        margin-bottom: 0;
      }
      .pulse-yt-info-val {
        color: #f1f5f9;
        font-family: "Consolas", monospace;
      }
      .pulse-yt-modal-actions {
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      .pulse-yt-act-btn {
        display: flex;
        align-items: center;
        justify-content: center;
        height: 36px;
        padding: 0 14px;
        font-size: 12px;
        font-weight: 600;
        border-radius: 5px;
        cursor: pointer;
        user-select: none;
        transition: all 0.15s ease;
        border: 1px solid #334155;
        background: #1e293b;
        color: #e2e8f0;
      }
      .pulse-yt-act-btn:hover {
        background: #283548;
        border-color: #475569;
        color: #ffffff;
      }
      .pulse-yt-act-primary {
        background: #0284c7;
        border-color: #38bdf8;
        color: #ffffff;
      }
      .pulse-yt-act-primary:hover {
        background: #0369a1;
        border-color: #7dd3fc;
      }
      .pulse-yt-act-accent {
        background: #854d0e;
        border-color: #eab308;
        color: #fef08a;
      }
      .pulse-yt-act-accent:hover {
        background: #a16207;
        border-color: #fde047;
      }
      .pulse-yt-act-danger {
        background: #451a1a;
        border-color: #7f1d1d;
        color: #fca5a5;
      }
      .pulse-yt-act-danger:hover {
        background: #5c1d1d;
        color: #fecaca;
      }
      .pulse-yt-toast {
        margin-top: 10px;
        font-size: 11px;
        color: #38bdf8;
        text-align: center;
        min-height: 16px;
      }
    `;
    document.head.appendChild(style);
  }

  function showToast(msg) {
    const toast = document.querySelector('.pulse-yt-toast');
    if (toast) {
      toast.textContent = msg;
    }
  }

  function updateHud() {
    ensureStyles();

    let btn = document.getElementById('pulse-yt-hud-btn');
    if (!btn) {
      const controls = document.querySelector('.ytp-right-controls');
      if (!controls) {
        setTimeout(updateHud, 300);
        return;
      }
      btn = document.createElement('button');
      btn.id = 'pulse-yt-hud-btn';
      btn.type = 'button';
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        e.preventDefault();
        const status = await checkOfflineStatus(currentVideoId);
        openModal(currentVideoId, isLocalActive, status);
      });
      controls.insertBefore(btn, controls.firstChild);
    }

    const video = getVideoElement();
    const cur = video ? video.currentTime : 0;
    const dur = video ? video.duration : 0;

    if (isLocalActive) {
      btn.className = 'pulse-yt-hud-btn pulse-yt-hud-active';
      btn.textContent = '[本地离线回放 | 0流量]';
      btn.title = `本地 IndexedDB 接管 // 文件: ${currentFileInfo ? currentFileInfo.filename : '已匹配'} | 大小: ${formatBytes(currentFileInfo ? currentFileInfo.size : 0)} | 100% 纯本地离线回放 | 0 网络流量 | 免任何后台服务`;
    } else if (recordState === 'saving') {
      btn.className = 'pulse-yt-hud-btn pulse-yt-hud-saving';
      btn.textContent = '[正在保存至离线库...]';
      btn.title = '正在向浏览器 IndexedDB 离线库写入并无损封装';
    } else if (recordState === 'recording') {
      btn.className = 'pulse-yt-hud-btn pulse-yt-hud-recording';
      const sizeStr = formatBytes(totalRecordedBytes);
      btn.textContent = `[录制中: ${formatTime(cur)} / ${formatTime(dur)} | ${sizeStr}]`;
      btn.title = `正在实时录制音视频流 (已捕获: ${sizeStr})，播完此轮将自动完成封装并存入 IndexedDB`;
    } else if (recordState === 'armed') {
      btn.className = 'pulse-yt-hud-btn pulse-yt-hud-armed';
      btn.textContent = '[待命: 下轮从头录制]';
      btn.title = '已设为待命状态，当前播放结束跳回 0:00 时自动开始完整录制并入库';
    } else {
      btn.className = 'pulse-yt-hud-btn pulse-yt-hud-inactive';
      btn.textContent = '[待命: 下轮循环录制]';
      btn.title = '点击设置在下一次循环开始时自动录制并持久化到 IndexedDB';
    }
  }

  // ============================================================================
  // 管理面板弹窗 (纯原生 IndexedDB 离线库交互)
  // ============================================================================

  function openModal(id, active, fileInfo) {
    closeModal();

    const backdrop = document.createElement('div');
    backdrop.className = 'pulse-yt-modal-backdrop';
    backdrop.id = 'pulse-yt-modal';
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) closeModal();
    });

    const card = document.createElement('div');
    card.className = 'pulse-yt-modal-card';
    enableDragDrop(card);

    // Header
    const header = document.createElement('div');
    header.className = 'pulse-yt-modal-header';

    const title = document.createElement('div');
    title.className = 'pulse-yt-modal-title';
    title.textContent = 'YouTube 离线循环管理 (IndexedDB 本地库)';

    const closeBtn = document.createElement('button');
    closeBtn.className = 'pulse-yt-modal-close';
    closeBtn.textContent = '关闭';
    closeBtn.addEventListener('click', closeModal);

    header.appendChild(title);
    header.appendChild(closeBtn);
    card.appendChild(header);

    // Error Diagnosis Banner (仅展示真实录制/存储异常，绝无虚假服务离线)
    if (lastError) {
      const errBanner = document.createElement('div');
      errBanner.style.background = 'rgba(239, 68, 68, 0.15)';
      errBanner.style.border = '1px solid rgba(239, 68, 68, 0.4)';
      errBanner.style.color = '#fca5a5';
      errBanner.style.padding = '8px 12px';
      errBanner.style.borderRadius = '5px';
      errBanner.style.fontSize = '12px';
      errBanner.style.marginBottom = '14px';
      errBanner.style.lineHeight = '1.4';
      errBanner.textContent = `[最近异常]: ${lastError}`;
      card.appendChild(errBanner);
    }

    // Info Section
    const infoBox = document.createElement('div');
    infoBox.className = 'pulse-yt-modal-info';

    function addRow(label, val) {
      const row = document.createElement('div');
      row.className = 'pulse-yt-info-row';
      const lbl = document.createElement('span');
      lbl.textContent = label;
      const v = document.createElement('span');
      v.className = 'pulse-yt-info-val';
      v.textContent = val;
      row.appendChild(lbl);
      row.appendChild(v);
      infoBox.appendChild(row);
    }

    addRow('视频 ID', id || '未知');

    let modeText = 'YouTube 原生在线流';
    if (active) {
      modeText = '本地无损回放中 (纯前端 0 流量)';
    } else if (fileInfo && fileInfo.exists) {
      modeText = '已入库 (当前处于在线模式，可随时激活)';
    } else if (recordState === 'recording') {
      modeText = '正在实时录制整轮流...';
    } else if (recordState === 'armed') {
      modeText = '待命中 (等待下轮循环从 0:00 启动录制)';
    } else if (recordState === 'saving') {
      modeText = '正在存入浏览器 IndexedDB 离线库...';
    }
    addRow('当前状态', modeText);
    addRow('存储介质', '浏览器原生 IndexedDB (免服务·关浏览器永久保留)');

    if (currentFileInfo && currentFileInfo.filename) {
      addRow('本地文件', currentFileInfo.filename);
      addRow('数据大小', formatBytes(currentFileInfo.size));
    } else if (fileInfo && fileInfo.exists) {
      addRow('本地文件', fileInfo.filename || `${id}.webm`);
      addRow('数据大小', formatBytes(fileInfo.size));
    }
    card.appendChild(infoBox);

    // Actions Section
    const actions = document.createElement('div');
    actions.className = 'pulse-yt-modal-actions';

    const toast = document.createElement('div');
    toast.className = 'pulse-yt-toast';

    // 本地文件选择器 (免任何后台服务，原生 File API)
    const fileInput = document.createElement('input');
    fileInput.type = 'file';
    fileInput.accept = 'video/mp4,video/webm,video/*';
    fileInput.style.display = 'none';
    fileInput.addEventListener('change', async () => {
      const file = fileInput.files && fileInput.files[0];
      if (file) {
        toast.textContent = `正在将视频 [${file.name}] 存入 IndexedDB...`;
        try {
          const record = await saveOfflineVideo(id, file, file.name);
          activateBlobStream(id, record);
          closeModal();
        } catch (err) {
          toast.textContent = `保存失败: ${err.message}`;
        }
      }
    });
    card.appendChild(fileInput);

    if (active) {
      const toggleBtn = document.createElement('button');
      toggleBtn.className = 'pulse-yt-act-btn';
      toggleBtn.textContent = '切换回 YouTube 原生在线播放';
      toggleBtn.addEventListener('click', () => {
        restoreNativeStream(id);
        closeModal();
      });
      actions.appendChild(toggleBtn);

      const exportBtn = document.createElement('button');
      exportBtn.className = 'pulse-yt-act-btn pulse-yt-act-primary';
      exportBtn.textContent = '💾 导出/下载离线视频副本至电脑';
      exportBtn.title = '将浏览器 IndexedDB 缓存的视频文件导出保存到电脑本地磁盘';
      exportBtn.addEventListener('click', async () => {
        const rec = await getOfflineVideo(id);
        if (rec && rec.blob) {
          const a = document.createElement('a');
          a.href = URL.createObjectURL(rec.blob);
          a.download = rec.filename || `${id}.webm`;
          document.body.appendChild(a);
          a.click();
          document.body.removeChild(a);
          setTimeout(() => URL.revokeObjectURL(a.href), 1000);
          toast.textContent = '已触发浏览器下载';
        }
      });
      actions.appendChild(exportBtn);

      const reselectBtn = document.createElement('button');
      reselectBtn.className = 'pulse-yt-act-btn pulse-yt-act-accent';
      reselectBtn.textContent = '📁 更换/更新为其他本地视频文件';
      reselectBtn.addEventListener('click', () => {
        fileInput.click();
      });
      actions.appendChild(reselectBtn);

      const clearDbBtn = document.createElement('button');
      clearDbBtn.className = 'pulse-yt-act-btn pulse-yt-act-danger';
      clearDbBtn.textContent = '🗑️ 从离线库删除并恢复在线播放';
      clearDbBtn.addEventListener('click', async () => {
        if (!confirm(`确认清除此视频在浏览器中的离线缓存吗？`)) return;
        await deleteOfflineVideo(id);
        restoreNativeStream(id);
        closeModal();
      });
      actions.appendChild(clearDbBtn);
    } else {
      // 未激活态
      if (fileInfo && fileInfo.exists) {
        const activateBtn = document.createElement('button');
        activateBtn.className = 'pulse-yt-act-btn pulse-yt-act-primary';
        activateBtn.textContent = '▶️ 激活本地离线接管播放 (0 流量)';
        activateBtn.addEventListener('click', async () => {
          const rec = fileInfo.record || (await getOfflineVideo(id));
          if (rec) {
            activateBlobStream(id, rec);
            closeModal();
          } else {
            toast.textContent = '未找到离线记录';
          }
        });
        actions.appendChild(activateBtn);

        const exportBtn = document.createElement('button');
        exportBtn.className = 'pulse-yt-act-btn';
        exportBtn.textContent = '💾 导出/下载离线视频副本至电脑';
        exportBtn.addEventListener('click', async () => {
          const rec = fileInfo.record || (await getOfflineVideo(id));
          if (rec && rec.blob) {
            const a = document.createElement('a');
            a.href = URL.createObjectURL(rec.blob);
            a.download = rec.filename || `${id}.webm`;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            setTimeout(() => URL.revokeObjectURL(a.href), 1000);
            toast.textContent = '已触发浏览器下载';
          }
        });
        actions.appendChild(exportBtn);

        const deleteBtn = document.createElement('button');
        deleteBtn.className = 'pulse-yt-act-btn pulse-yt-act-danger';
        deleteBtn.textContent = '🗑️ 从离线库删除此视频';
        deleteBtn.addEventListener('click', async () => {
          if (!confirm(`确认删除此视频的离线记录 (${id}) 吗？`)) return;
          await deleteOfflineVideo(id);
          closeModal();
        });
        actions.appendChild(deleteBtn);
      } else {
        if (recordState === 'idle') {
          // 按钮 1：下轮循环自动录制 (推荐)
          const armBtn = document.createElement('button');
          armBtn.className = 'pulse-yt-act-btn pulse-yt-act-accent';
          armBtn.textContent = '开启下轮循环自动录制 (推荐)';
          armBtn.title = '当前正常听，当本轮播放完毕跳回 0:00 时，自动点火录制整轮音视频流并存入 IndexedDB';
          armBtn.addEventListener('click', () => {
            armNextLoop();
            closeModal();
          });
          actions.appendChild(armBtn);

          // 按钮 2：立刻从头开始录制
          const immBtn = document.createElement('button');
          immBtn.className = 'pulse-yt-act-btn';
          immBtn.textContent = '立刻跳回 0:00 并开始录制';
          immBtn.title = '直接将当前播放器跳回 0:00 并立即开始录制整轮流';
          immBtn.addEventListener('click', () => {
            closeModal();
            startImmediateRecording();
          });
          actions.appendChild(immBtn);

          // 按钮 3：导入本地已有文件
          const importLocalFileBtn = document.createElement('button');
          importLocalFileBtn.className = 'pulse-yt-act-btn';
          importLocalFileBtn.textContent = '📁 导入电脑中的视频文件 (免重新录制)';
          importLocalFileBtn.title = '如果你电脑里已有该视频的 MP4/WebM 文件（如 data/youtube-offline/niuvgtdUSxw.mp4），点击即可导入 IndexedDB 永久离线播放';
          importLocalFileBtn.addEventListener('click', () => {
            fileInput.click();
          });
          actions.appendChild(importLocalFileBtn);
        } else if (recordState === 'armed') {
          const cancelBtn = document.createElement('button');
          cancelBtn.className = 'pulse-yt-act-btn pulse-yt-act-danger';
          cancelBtn.textContent = '取消录制待命';
          cancelBtn.addEventListener('click', () => {
            cancelArm();
            closeModal();
          });
          actions.appendChild(cancelBtn);
        } else if (recordState === 'recording') {
          const stopBtn = document.createElement('button');
          stopBtn.className = 'pulse-yt-act-btn pulse-yt-act-primary';
          stopBtn.textContent = '提前结束并保存当前录制';
          stopBtn.addEventListener('click', () => {
            closeModal();
            stopRecording(false);
          });
          actions.appendChild(stopBtn);

          const discardBtn = document.createElement('button');
          discardBtn.className = 'pulse-yt-act-btn pulse-yt-act-danger';
          discardBtn.textContent = '放弃本次录制';
          discardBtn.addEventListener('click', () => {
            closeModal();
            stopRecording(true);
          });
          actions.appendChild(discardBtn);
        }
      }
    }

    const dropHint = document.createElement('div');
    dropHint.style.fontSize = '11px';
    dropHint.style.color = 'rgba(255, 255, 255, 0.45)';
    dropHint.style.textAlign = 'center';
    dropHint.style.marginTop = '12px';
    dropHint.textContent = '💡 提示：可直接拖拽电脑中的 MP4/WebM 文件至此窗口秒级导入';
    card.appendChild(dropHint);

    card.appendChild(actions);
    card.appendChild(toast);
    backdrop.appendChild(card);
    document.body.appendChild(backdrop);
    panelOverlay = backdrop;
  }

  function closeModal() {
    if (panelOverlay && panelOverlay.parentNode) {
      panelOverlay.parentNode.removeChild(panelOverlay);
    }
    panelOverlay = null;
  }

  // ============================================================================
  // 播放器状态流转与循环检测逻辑
  // ============================================================================

  function handleVideoTimeUpdate(e) {
    const video = e.target;
    if (!video || !video.duration) return;

    const cur = video.currentTime;
    const dur = video.duration;

    // 0. 本地接管模式下的平滑循环守卫：锁定原生 loop 属性，严禁在 JS 中手动调 play() 触发后台拦截
    if (isLocalActive) {
      if (!video.loop) {
        video.loop = true;
      }
      return;
    }

    // 1. 待命状态检测：若从末尾跳回开头（即下轮循环开始）
    if (recordState === 'armed') {
      const isLoopReset = (lastSeenTime > (dur * 0.7) && cur < 2.0) || (cur < 0.5 && lastSeenTime > 5);
      if (isLoopReset) {
        console.info('[Pulse YT Local] 检测到循环重开，自动点火录制引擎');
        startRecording(video);
      }
      lastSeenTime = cur;
      return;
    }

    // 2. 录制状态推进
    if (recordState === 'recording') {
      updateHud();

      // 强安全守卫：如果用户处于手动 Seeking / 进度条拖拽状态，绝不触发任何自动收尾！
      const userSeeking = video.seeking || (Date.now() - lastUserInteractionTime < 3000);
      if (userSeeking) {
        lastSeenTime = cur;
        return;
      }

      // 仅当自然播放到片尾（最后 0.5 秒内）触发收尾
      const nearEnd = (cur >= dur - 0.5 && dur > 5);

      if (nearEnd) {
        console.info('[Pulse YT Local] 全片录制自然到达片尾，正在停止录制并存入离线数据库');
        stopRecording(false);
      }
      lastSeenTime = cur;
    }
  }

  function handleVideoEnded(e) {
    const video = e.target;
    if (!video) return;

    if (isLocalActive) {
      console.info('[Pulse YT Local] ended 事件兜底：确保 native loop 循环');
      video.loop = true;
      if (video.paused) {
        video.currentTime = 0;
        video.play().catch(() => {});
      }
      return;
    }

    // 如果处于待命状态，ended 触发重播时在下一个 tick 开启录制
    if (recordState === 'armed') {
      setTimeout(() => {
        startRecording(video);
      }, 100);
      return;
    }

    // 如果处于录制状态，自然结束触发收尾
    if (recordState === 'recording') {
      stopRecording(false);
    }
  }

  // ============================================================================
  // SPA 路由调度与状态监听
  // ============================================================================

  async function handleNavigation() {
    const videoId = getVideoId();
    if (!videoId) {
      const btn = document.getElementById('pulse-yt-hud-btn');
      if (btn) btn.style.display = 'none';
      return;
    }

    const btn = document.getElementById('pulse-yt-hud-btn');
    if (btn) btn.style.display = '';

    // 核心幂等守卫：若当前视频已处于本地接管播放中，仅刷新 HUD，绝不重新走激活与重新赋值流程
    if (currentVideoId === videoId && isLocalActive) {
      updateHud();
      return;
    }

    if (currentVideoId !== videoId) {
      currentVideoId = videoId;
      nativeSrcSnapshot = null;
      isLocalActive = false;
      recordState = 'idle';
      if (activeBlobUrl) {
        try { URL.revokeObjectURL(activeBlobUrl); } catch (_) {}
        activeBlobUrl = null;
      }
      if (mediaRecorder) {
        try { mediaRecorder.stop(); } catch (_) {}
        mediaRecorder = null;
      }
      recordedBlobs = [];
      lastSeenTime = 0;
      const player = document.getElementById('movie_player');
      if (player) {
        player.classList.remove('pulse-yt-local-mode');
      }
      document.body.classList.remove('pulse-yt-local-active');
    }

    // 检查浏览器内部独立离线库 (IndexedDB - 100% 独立脱离任何后台服务与网络端口)
    const dbRecord = await getOfflineVideo(videoId);
    if (dbRecord) {
      console.info('[Pulse YT Local] 命中浏览器本地离线库，直接以原生 Blob 启动接管 (0 网络、0 端口依赖)');
      activateBlobStream(videoId, dbRecord);
    } else {
      updateHud();
    }

    // 绑定 video 监听、拖拽注入与协同守卫
    const video = getVideoElement();
    if (video) {
      bindVideoGuards(video);
      enableDragDrop(video);
      if (!video.__pulseLoopEventsBound) {
        video.__pulseLoopEventsBound = true;
        video.addEventListener('timeupdate', handleVideoTimeUpdate);
        video.addEventListener('ended', handleVideoEnded);
      }
    }

    const player = document.getElementById('movie_player');
    if (player) {
      hookMoviePlayer(player);
      enableDragDrop(player);
    }
  }

  // 监听 YouTube SPA 路由切换与初始化
  window.addEventListener('yt-navigate-finish', handleNavigation);
  window.addEventListener('popstate', handleNavigation);

  // 初次加载挂载
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', handleNavigation);
  } else {
    handleNavigation();
  }

  // 周期探针守卫：仅用于更新 HUD 控件与防 DOM 漂移，严禁重置播放流
  let probeTicks = 0;
  setInterval(async () => {
    const videoId = getVideoId();
    if (!videoId) return;

    // 仅尝试更新/恢复 HUD 按钮，绝不能因为按钮临时被重绘就触发 handleNavigation！
    updateHud();

    const video = getVideoElement();
    if (video) {
      bindVideoGuards(video);
      enableDragDrop(video);
      if (!video.__pulseLoopEventsBound) {
        video.__pulseLoopEventsBound = true;
        video.addEventListener('timeupdate', handleVideoTimeUpdate);
        video.addEventListener('ended', handleVideoEnded);
      }
    }

    const player = document.getElementById('movie_player');
    if (player) {
      hookMoviePlayer(player);
      enableDragDrop(player);
    }

    const expectedUrl = activeBlobUrl;

    // 守卫 1: 若当前处于本地接管态，但原生播放器初始化异步重写了 video.src，自动恢复本地流
    if (isLocalActive && currentFileInfo && video && expectedUrl && video.src !== expectedUrl) {
      console.info('[Pulse YT Local] 探针守卫：检测到原生播放器重置流地址，正在自动恢复本地 Blob 绑定');
      video.src = expectedUrl;
      video.loop = true;
      video.play().catch(() => {});
    }

    // 守卫 2: 若处于本地接管态，确保 pulse-yt-local-mode 类名常驻
    if (isLocalActive && player && !player.classList.contains('pulse-yt-local-mode')) {
      player.classList.add('pulse-yt-local-mode');
    }

    // 守卫 3: 若未接管且处于空闲态，每 4 秒轮询一次本地离线库（自动应对拖入导入或异步写入场景）
    probeTicks++;
    if (!isLocalActive && recordState === 'idle' && (probeTicks % 2 === 0)) {
      const dbRec = await getOfflineVideo(videoId);
      if (dbRec) {
        console.info('[Pulse YT Local] 探针守卫：自动发现 IndexedDB 新就绪离线记录，启动接管');
        activateBlobStream(videoId, dbRec);
      }
    }
  }, 2000);

})();

import express from 'express';
import fs from 'fs';
import path from 'path';
import { exec } from 'child_process';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const OFFLINE_DIR = path.resolve(__dirname, '../data/youtube-offline');

if (!fs.existsSync(OFFLINE_DIR)) {
  fs.mkdirSync(OFFLINE_DIR, { recursive: true });
}

const router = express.Router();

function getFilePath(id) {
  const safeId = (id || '').replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeId) return null;
  const candidates = [
    path.join(OFFLINE_DIR, `${safeId}.mp4`),
    path.join(OFFLINE_DIR, `${safeId}.webm`),
    path.join(OFFLINE_DIR, `${safeId}.mkv`)
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

// GET /api/youtube/status?id=:id
router.get('/status', (req, res) => {
  const { id } = req.query;
  console.log(`[YouTube Offline API] GET /status id=${id}`);
  if (!id) {
    return res.status(400).json({ ok: false, error: 'Missing video id' });
  }
  const filePath = getFilePath(id);
  if (filePath) {
    const stat = fs.statSync(filePath);
    return res.json({
      ok: true,
      exists: true,
      id,
      filename: path.basename(filePath),
      size: stat.size,
      mtime: stat.mtime
    });
  }
  return res.json({
    ok: true,
    exists: false,
    id
  });
});

// GET /api/youtube/list
router.get('/list', (req, res) => {
  try {
    const allFiles = fs.readdirSync(OFFLINE_DIR);
    const mediaFiles = allFiles.filter(f => !f.startsWith('temp_') && /\.(mp4|webm|mkv)$/i.test(f));
    let totalBytes = 0;
    const list = mediaFiles.map(filename => {
      const fullPath = path.join(OFFLINE_DIR, filename);
      const stat = fs.statSync(fullPath);
      totalBytes += stat.size;
      const id = path.parse(filename).name;
      const ext = path.extname(filename).replace('.', '').toLowerCase();
      return {
        id,
        filename,
        ext,
        size: stat.size,
        mtime: stat.mtime
      };
    });
    list.sort((a, b) => new Date(b.mtime) - new Date(a.mtime));
    return res.json({
      ok: true,
      port: 3600,
      totalCount: list.length,
      totalBytes,
      storageDir: 'data/youtube-offline',
      list
    });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

// POST /api/youtube/open-folder
router.post('/open-folder', (req, res) => {
  exec(`explorer.exe "${OFFLINE_DIR}"`, (err) => {
    if (err) {
      return res.status(500).json({ ok: false, error: err.message });
    }
    return res.json({ ok: true, dir: OFFLINE_DIR });
  });
});

// POST /api/youtube/upload?id=:id (Accepts raw binary stream)
router.post('/upload', express.raw({ type: () => true, limit: '1024mb' }), async (req, res) => {
  const { id } = req.query;
  const safeId = (id || '').replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeId) {
    return res.status(400).json({ ok: false, error: 'Invalid or missing id' });
  }
  if (!req.body || !req.body.length) {
    return res.status(400).json({ ok: false, error: 'Empty file payload' });
  }

  const targetPath = path.join(OFFLINE_DIR, `${safeId}.mp4`);
  try {
    await fs.promises.writeFile(targetPath, req.body);
    const stat = await fs.promises.stat(targetPath);
    return res.json({
      ok: true,
      id: safeId,
      filename: `${safeId}.mp4`,
      size: stat.size
    });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

// POST /api/youtube/save-recording?id=:id (Accepts complete WebM stream from MediaRecorder)
router.post('/save-recording', express.raw({ type: () => true, limit: '1024mb' }), async (req, res) => {
  const { id } = req.query;
  const safeId = (id || '').replace(/[^a-zA-Z0-9_-]/g, '');
  console.log(`[YouTube Offline API] POST /save-recording id=${id}, length=${req.body ? req.body.length : 0}`);
  if (!safeId) {
    return res.status(400).json({ ok: false, error: 'Invalid or missing id' });
  }
  if (!req.body || !req.body.length) {
    return res.status(400).json({ ok: false, error: 'Empty recording payload' });
  }

  const rawPath = path.join(OFFLINE_DIR, `temp_${safeId}_raw.webm`);
  try {
    await fs.promises.writeFile(rawPath, req.body);
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }

  const finalMp4 = path.join(OFFLINE_DIR, `${safeId}.mp4`);
  const finalWebm = path.join(OFFLINE_DIR, `${safeId}.webm`);
  const tempOut = path.join(OFFLINE_DIR, `temp_${safeId}_out.mp4`);

  // Probe codec to prevent VP9 non-monotonic timestamp crash in MP4
  const probeCmd = `ffprobe -v error -select_streams v:0 -show_entries stream=codec_name -of default=noprint_wrappers=1:nokey=1 "${rawPath}"`;

  exec(probeCmd, (probeErr, stdout) => {
    const codec = (stdout || '').trim().toLowerCase();
    console.log(`[YouTube Offline API] Ingested raw video codec: "${codec}"`);

    // If source is already H.264, direct stream copy is safe.
    // If source is VP9 (MediaRecorder default), we must normalize timestamps via NVENC / libx264 to prevent Chromium decoder stalls.
    let cmd = `ffmpeg -y -i "${rawPath}" -c:v h264_nvenc -preset p4 -cq 22 -c:a aac -movflags +faststart "${tempOut}"`;
    if (codec === 'h264' || codec === 'avc') {
      cmd = `ffmpeg -y -i "${rawPath}" -c:v copy -c:a aac -movflags +faststart "${tempOut}"`;
    }

    exec(cmd, (err) => {
      // If NVENC is unavailable, fallback to CPU libx264
      if (err && !cmd.includes('copy')) {
        console.warn('[YouTube Offline API] NVENC transcode failed, falling back to libx264...');
        cmd = `ffmpeg -y -i "${rawPath}" -c:v libx264 -preset veryfast -crf 22 -c:a aac -movflags +faststart "${tempOut}"`;
        exec(cmd, handleTranscodeResult);
      } else {
        handleTranscodeResult(err);
      }
    });

    function handleTranscodeResult(err) {
      if (!err && fs.existsSync(tempOut) && fs.statSync(tempOut).size > 1024) {
        try {
          if (fs.existsSync(finalMp4)) fs.unlinkSync(finalMp4);
          if (fs.existsSync(finalWebm)) fs.unlinkSync(finalWebm);
          fs.renameSync(tempOut, finalMp4);
          try { fs.unlinkSync(rawPath); } catch (_) {}
          const stat = fs.statSync(finalMp4);
          return res.json({
            ok: true,
            id: safeId,
            filename: `${safeId}.mp4`,
            size: stat.size
          });
        } catch (e) {
          // Fallback to saving raw webm
        }
      }

      // Fallback: Keep as pure WebM (VP9 native container)
      try {
        if (fs.existsSync(finalMp4)) fs.unlinkSync(finalMp4);
        if (fs.existsSync(finalWebm)) fs.unlinkSync(finalWebm);
        fs.renameSync(rawPath, finalWebm);
        if (fs.existsSync(tempOut)) fs.unlinkSync(tempOut);
        const stat = fs.statSync(finalWebm);
        return res.json({
          ok: true,
          id: safeId,
          filename: `${safeId}.webm`,
          size: stat.size
        });
      } catch (fallbackErr) {
        return res.status(500).json({ ok: false, error: 'Failed to finalize recording: ' + fallbackErr.message });
      }
    }
  });
});

// POST /api/youtube/save-offline-track?id=:id&type=video|audio&ext=mp4|webm
router.post('/save-offline-track', express.raw({ type: () => true, limit: '1024mb' }), async (req, res) => {
  const { id, type, ext } = req.query;
  const safeId = (id || '').replace(/[^a-zA-Z0-9_-]/g, '');
  const safeType = type === 'audio' ? 'audio' : 'video';
  const safeExt = (ext || 'mp4').replace(/[^a-zA-Z0-9]/g, '');
  if (!safeId) {
    return res.status(400).json({ ok: false, error: 'Invalid or missing id' });
  }
  if (!req.body || !req.body.length) {
    return res.status(400).json({ ok: false, error: 'Empty track payload' });
  }

  const tempFilePath = path.join(OFFLINE_DIR, `temp_${safeId}_${safeType}.${safeExt}`);
  try {
    await fs.promises.writeFile(tempFilePath, req.body);
    const stat = await fs.promises.stat(tempFilePath);
    return res.json({
      ok: true,
      id: safeId,
      type: safeType,
      ext: safeExt,
      size: stat.size
    });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

// POST /api/youtube/merge-offline-tracks?id=:id
router.post('/merge-offline-tracks', (req, res) => {
  const { id } = req.query;
  const safeId = (id || '').replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeId) {
    return res.status(400).json({ ok: false, error: 'Invalid or missing id' });
  }

  // Find temp video and audio files
  const files = fs.readdirSync(OFFLINE_DIR);
  const videoFile = files.find(f => f.startsWith(`temp_${safeId}_video.`));
  const audioFile = files.find(f => f.startsWith(`temp_${safeId}_audio.`));

  if (!videoFile && !audioFile) {
    return res.status(404).json({ ok: false, error: 'No temporary track files found to merge' });
  }

  const finalMp4 = path.join(OFFLINE_DIR, `${safeId}.mp4`);
  const finalTemp = path.join(OFFLINE_DIR, `${safeId}_merging.mp4`);

  let cmd = '';
  if (videoFile && audioFile) {
    const vPath = path.join(OFFLINE_DIR, videoFile);
    const aPath = path.join(OFFLINE_DIR, audioFile);
    // Merge both video and audio with ffmpeg, copy video and audio codecs with fallback
    cmd = `ffmpeg -y -i "${vPath}" -i "${aPath}" -c:v copy -c:a aac -movflags +faststart "${finalTemp}"`;
  } else if (videoFile) {
    const vPath = path.join(OFFLINE_DIR, videoFile);
    cmd = `ffmpeg -y -i "${vPath}" -c:v copy -movflags +faststart "${finalTemp}"`;
  } else {
    const aPath = path.join(OFFLINE_DIR, audioFile);
    cmd = `ffmpeg -y -i "${aPath}" -c:a aac "${finalTemp}"`;
  }

  exec(cmd, (err, stdout, stderr) => {
    // Clean up temp files regardless of outcome
    if (videoFile) {
      try { fs.unlinkSync(path.join(OFFLINE_DIR, videoFile)); } catch (_) {}
    }
    if (audioFile) {
      try { fs.unlinkSync(path.join(OFFLINE_DIR, audioFile)); } catch (_) {}
    }

    if (err) {
      if (fs.existsSync(finalTemp)) {
        try { fs.unlinkSync(finalTemp); } catch (_) {}
      }
      return res.status(500).json({
        ok: false,
        error: 'FFmpeg merge failed: ' + err.message,
        details: stderr
      });
    }

    // Move finalTemp to finalMp4
    try {
      if (fs.existsSync(finalMp4)) {
        fs.unlinkSync(finalMp4);
      }
      fs.renameSync(finalTemp, finalMp4);
      const stat = fs.statSync(finalMp4);
      return res.json({
        ok: true,
        id: safeId,
        filename: `${safeId}.mp4`,
        size: stat.size
      });
    } catch (renameErr) {
      return res.status(500).json({ ok: false, error: renameErr.message });
    }
  });
});

// POST /api/youtube/delete?id=:id (Safe soft deletion to .trash)
router.post('/delete', (req, res) => {
  const { id } = req.query;
  const filePath = getFilePath(id);
  if (!filePath) {
    return res.status(404).json({ ok: false, error: 'Video not found locally' });
  }
  try {
    const trashDir = path.join(OFFLINE_DIR, '.trash');
    if (!fs.existsSync(trashDir)) {
      fs.mkdirSync(trashDir, { recursive: true });
    }
    const ext = path.extname(filePath);
    const trashPath = path.join(trashDir, `${path.basename(filePath, ext)}_${Date.now()}${ext}`);
    fs.renameSync(filePath, trashPath);
    return res.json({ ok: true, id, movedToTrash: true });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

// GET /api/youtube/stream/:id (HTTP 206 Partial Content range stream)
router.get('/stream/:id', (req, res) => {
  const { id } = req.params;
  const range = req.headers.range;
  console.log(`[YouTube Offline Stream] GET /stream/${id} Range: "${range || 'none'}"`);
  const filePath = getFilePath(id);
  if (!filePath) {
    return res.status(404).send('Video not found locally');
  }

  const stat = fs.statSync(filePath);
  const fileSize = stat.size;
  const ext = path.extname(filePath).toLowerCase();
  const contentType = ext === '.webm' ? 'video/webm' : 'video/mp4';

  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Private-Network', 'true');
  res.header('Accept-Ranges', 'bytes');
  res.header('Cache-Control', 'public, max-age=31536000, immutable');

  if (range) {
    const parts = range.replace(/bytes=/, '').split('-');
    const start = parseInt(parts[0], 10);
    // Standard video streaming chunking: when client requests open-ended Range (bytes=start-),
    // serve in discrete 8MB chunks to prevent holding a 300MB+ TCP stream idle for minutes,
    // which causes socket timeout when Chromium exhausts its forward media buffer (~80MB / ~168s).
    const CHUNK_SIZE = 8 * 1024 * 1024; // 8 MB
    let end = parts[1] ? parseInt(parts[1], 10) : start + CHUNK_SIZE - 1;
    if (end >= fileSize) {
      end = fileSize - 1;
    }

    if (start >= fileSize || end >= fileSize || start > end) {
      res.header('Content-Range', `bytes */${fileSize}`);
      return res.status(416).send('Requested range not satisfiable');
    }

    const chunksize = end - start + 1;
    const file = fs.createReadStream(filePath, { start, end });

    req.on('close', () => {
      try { file.destroy(); } catch (_) {}
    });

    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${fileSize}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': chunksize,
      'Content-Type': contentType,
    });
    file.pipe(res);
  } else {
    res.writeHead(200, {
      'Content-Length': fileSize,
      'Content-Type': contentType,
    });
    const file = fs.createReadStream(filePath);
    req.on('close', () => {
      try { file.destroy(); } catch (_) {}
    });
    file.pipe(res);
  }
});

export default router;

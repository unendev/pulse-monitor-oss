import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const logDir = path.join(root, 'data', 'logs', 'display-probe');
const statusFile = path.join(logDir, 'status.json');
const incidentFile = path.join(logDir, 'incidents.jsonl');
const gapFile = path.join(logDir, 'gaps.jsonl');
const eventFile = path.join(logDir, 'events.jsonl');
const eventScript = path.join(root, 'scripts', 'display-probe-events.ps1');
const router = express.Router();

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (_) { return null; }
}

function readLines(file) {
  try { return fs.readFileSync(file, 'utf8').trim().split(/\r?\n/).filter(Boolean); }
  catch (_) { return []; }
}

function samplesNear(at) {
  const dates = [-1, 0, 1].map(offset => {
    const day = new Date(at.getTime() + offset * 86400000).toISOString().slice(0, 10);
    return path.join(logDir, `${day}.jsonl`);
  });
  return dates.flatMap(file => readLines(file)).map(line => {
    try { return JSON.parse(line); }
    catch (_) { return null; }
  }).filter(Boolean).sort((a, b) => a.at.localeCompare(b.at));
}

function getStatus() {
  const current = readJson(statusFile);
  const incidents = readLines(incidentFile).slice(-10).map(line => {
    try { return JSON.parse(line); }
    catch (_) { return null; }
  }).filter(Boolean).reverse();
  const recentEvents = readLines(eventFile).slice(-20).map(line => {
    try { return JSON.parse(line); }
    catch (_) { return null; }
  }).filter(Boolean).reverse();
  return {
    active: Boolean(current && Date.now() - Date.parse(current.at) < 20000),
    current,
    recentGaps: readLines(gapFile).map(line => {
      try { return JSON.parse(line); }
      catch (_) { return null; }
    }).filter(gap => gap && Date.parse(gap.at) >= Date.now() - 2 * 86400000).slice(-12).reverse(),
    recentEvents,
    eventCount: readLines(eventFile).length,
    sampleCount: current?.sampleCount || 0,
    incidents
  };
}

router.get('/status', (_req, res) => res.json({ success: true, data: getStatus() }));

router.post('/mark', async (req, res) => {
  const at = req.body?.at ? new Date(req.body.at) : new Date();
  if (!Number.isFinite(at.getTime()) || at.getTime() < Date.now() - 7 * 86400000 || at.getTime() > Date.now() + 300000) {
    return res.status(400).json({ success: false, error: '时间需在最近 7 天内' });
  }

  const samples = samplesNear(at);
  const nearest = samples.reduce((best, sample) => {
    const distance = Math.abs(Date.parse(sample.at) - at.getTime());
    return !best || distance < best.distance ? { sample, distance } : best;
  }, null);

  let events = [];
  let eventError = null;
  try {
    const { stdout } = await execFileAsync('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', eventScript,
      '-At', at.toISOString()
    ], { timeout: 10000, maxBuffer: 1024 * 1024, windowsHide: true });
    const parsed = JSON.parse(stdout.trim() || '[]');
    events = Array.isArray(parsed) ? parsed : [parsed];
  } catch (error) {
    eventError = error.message;
  }

  const incident = {
    markedAt: new Date().toISOString(),
    at: at.toISOString(),
    nearestHeartbeat: nearest?.sample || null,
    heartbeatDistanceMs: nearest?.distance ?? null,
    events,
    eventError
  };
  fs.mkdirSync(logDir, { recursive: true });
  fs.appendFileSync(incidentFile, JSON.stringify(incident) + '\n');
  res.json({ success: true, data: incident });
});

export default router;

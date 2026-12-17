import fs from "node:fs";
import path from "node:path";

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const PENDING_KEYWORDS = ["pending", "not submitted", "incomplete", "unfinished", "overdue"];

function pad2(n) {
  return String(n).padStart(2, "0");
}

function isValidCalendarDate(year, month, day) {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() + 1 === month &&
    dt.getUTCDate() === day
  );
}

export function formatIstIso(utcMs) {
  const d = new Date(utcMs + IST_OFFSET_MS);
  const y = d.getUTCFullYear();
  const m = pad2(d.getUTCMonth() + 1);
  const day = pad2(d.getUTCDate());
  const hh = pad2(d.getUTCHours());
  const mm = pad2(d.getUTCMinutes());
  const ss = pad2(d.getUTCSeconds());
  return `${y}-${m}-${day}T${hh}:${mm}:${ss}+05:30`;
}

export function istDateString(utcMs) {
  return formatIstIso(utcMs).slice(0, 10);
}

export function istMonthKey(utcMs) {
  return formatIstIso(utcMs).slice(0, 7);
}

export function parseIsoDatetime(value) {
  if (typeof value !== "string") {
    throw new Error("Datetime must be a string.");
  }
  const text = value.trim();
  const match = text.match(
    /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:\d{2})?$/
  );
  if (!match) {
    throw new Error(
      "Invalid datetime format. Expected ISO-8601 datetime such as '2026-12-28T17:30:00+05:30'."
    );
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] ? Number(match[6]) : 0;

  if (!isValidCalendarDate(year, month, day) || hour > 23 || minute > 59 || second > 59) {
    throw new Error("Invalid calendar date or time in datetime.");
  }

  const normalized = text.replace(" ", "T") + (match[7] ? "" : "+05:30");
  const ms = Date.parse(normalized);
  if (Number.isNaN(ms)) {
    throw new Error("Unable to parse datetime.");
  }
  return ms;
}

export function parseIsoDate(value) {
  if (typeof value !== "string") {
    throw new Error("Invalid date format. Expected 'YYYY-MM-DD'.");
  }
  const text = value.trim();
  const match = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) {
    throw new Error("Invalid date format. Expected 'YYYY-MM-DD'.");
  }
  if (!isValidCalendarDate(Number(match[1]), Number(match[2]), Number(match[3]))) {
    throw new Error(`Invalid calendar date: '${text}'.`);
  }
  return text;
}

export function parseStoredDate(value) {
  const text = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    return parseIsoDate(text);
  }
  const dmy = text.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (dmy) {
    const day = Number(dmy[1]);
    const month = Number(dmy[2]);
    const year = Number(dmy[3]);
    if (!isValidCalendarDate(year, month, day)) {
      throw new Error(`Invalid stored date: '${value}'.`);
    }
    return `${year}-${pad2(month)}-${pad2(day)}`;
  }
  throw new Error(`Unrecognized stored date format: '${value}'.`);
}

export function isInWinterBreak(utcMs) {
  const d = istDateString(utcMs);
  const month = Number(d.slice(5, 7));
  const day = Number(d.slice(8, 10));
  return (month === 12 && day >= 30) || (month === 1 && day <= 3);
}

export class DataStore {
  constructor(dataDir, actionLogPath) {
    this.dataDir = path.resolve(dataDir);
    this.actionLogPath = path.resolve(actionLogPath);
    this.nowMs = 0;
    this.students = new Map();
    this.parents = new Map();
    this.coaches = new Map();
    this.roadmaps = new Map();
    this.sessions = new Map();
    this.progressLogs = [];
    this.faqs = [];
    this.rescheduleCounts = new Map();
    this._taskSeq = 0;
    this._feedbackSeq = 0;

    this.reload({ clearActionLog: false });
  }

  _readJson(filename) {
    const raw = fs.readFileSync(path.join(this.dataDir, filename), "utf-8");
    return JSON.parse(raw);
  }

  reload({ clearActionLog = false } = {}) {
    const meta = this._readJson("meta.json");
    this.nowMs = parseIsoDatetime(meta.now);

    this.students = new Map();
    for (const row of this._readJson("students.json")) {
      const item = structuredClone(row);
      item.student_id = item.student_id.trim().toUpperCase();
      item.name = item.name.trim().replace(/\s+/g, " ");
      item.parent_ids = (item.parent_ids || []).map((p) => p.trim().toUpperCase());
      item.coach_id = item.coach_id.trim().toUpperCase();
      this.students.set(item.student_id, item);
    }

    this.parents = new Map();
    for (const row of this._readJson("parents.json")) {
      const item = structuredClone(row);
      item.parent_id = item.parent_id.trim().toUpperCase();
      item.student_ids = (item.student_ids || []).map((s) => s.trim().toUpperCase());
      this.parents.set(item.parent_id, item);
    }

    this.coaches = new Map();
    for (const row of this._readJson("coaches.json")) {
      const item = structuredClone(row);
      item.coach_id = item.coach_id.trim().toUpperCase();
      item.student_ids = (item.student_ids || []).map((s) => s.trim().toUpperCase());
      this.coaches.set(item.coach_id, item);
    }

    this.roadmaps = new Map();
    for (const row of this._readJson("roadmaps.json")) {
      const item = structuredClone(row);
      item.student_id = item.student_id.trim().toUpperCase();
      this.roadmaps.set(item.student_id, item);
    }

    this.sessions = new Map();
    for (const row of this._readJson("sessions.json")) {
      const sessId = row.session_id.trim().toUpperCase();
      if (this.sessions.has(sessId)) continue;
      const item = structuredClone(row);
      item.session_id = sessId;
      item.student_id = item.student_id.trim().toUpperCase();
      const startMs = parseIsoDatetime(item.start);
      item.start = formatIstIso(startMs);
      item._startMs = startMs;
      this.sessions.set(sessId, item);
    }

    this.progressLogs = this._readJson("progress_logs.json").map((row) => {
      const item = structuredClone(row);
      item.student_id = item.student_id.trim().toUpperCase();
      item.date = parseStoredDate(item.date);
      return item;
    });
    this.progressLogs.sort((a, b) => {
      if (a.date !== b.date) return a.date < b.date ? -1 : 1;
      return a.log_id.localeCompare(b.log_id);
    });

    const latestByQuestion = new Map();
    for (const row of this._readJson("faqs.json")) {
      const item = structuredClone(row);
      const qKey = item.question.trim().toLowerCase().replace(/\s+/g, " ");
      item._updatedDate = parseIsoDate(item.updated_at);
      const existing = latestByQuestion.get(qKey);
      if (!existing || item._updatedDate > existing._updatedDate) {
        latestByQuestion.set(qKey, item);
      }
    }
    this.faqs = Array.from(latestByQuestion.values());

    this.rescheduleCounts = new Map();
    this._taskSeq = 0;
    this._feedbackSeq = 0;

    if (clearActionLog) {
      fs.writeFileSync(this.actionLogPath, "", "utf-8");
    }
  }

  getRoadmapWarnings(studentId) {
    const roadmap = this.roadmaps.get(studentId);
    if (!roadmap) return [];
    const updatedAt = parseIsoDate(roadmap.updated_at);
    const newerLogs = this.progressLogs.filter(
      (l) => l.student_id === studentId && l.date > updatedAt
    );
    if (newerLogs.length === 0) return [];

    const warnings = [];
    for (const goal of roadmap.goals || []) {
      for (const milestone of goal.milestones || []) {
        if (milestone.status !== "done") continue;
        const titleLower = milestone.title.trim().toLowerCase();
        for (const log of newerLogs) {
          const textLower = log.text.toLowerCase();
          if (
            textLower.includes(titleLower) &&
            PENDING_KEYWORDS.some((kw) => textLower.includes(kw))
          ) {
            warnings.push(
              `Roadmap was last updated on ${roadmap.updated_at}; progress log ${log.log_id} (${log.date}) notes that '${milestone.title}' is still pending: ${log.text}`
            );
          }
        }
      }
    }
    return warnings;
  }

  nextTaskId() {
    this._taskSeq += 1;
    return `T-${String(this._taskSeq).padStart(4, "0")}`;
  }

  nextFeedbackId() {
    this._feedbackSeq += 1;
    return `FB-${String(this._feedbackSeq).padStart(4, "0")}`;
  }

  appendActionLog(entry) {
    fs.appendFileSync(this.actionLogPath, `${JSON.stringify(entry)}\n`, "utf-8");
  }
}

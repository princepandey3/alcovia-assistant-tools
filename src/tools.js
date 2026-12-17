import { ToolError, authenticateCaller, resolveStudentId } from "./auth.js";
import {
  formatIstIso,
  isInWinterBreak,
  istMonthKey,
  parseIsoDate,
  parseIsoDatetime,
} from "./dataStore.js";

const TWELVE_HOURS_MS = 12 * 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;

const STOPWORDS = new Set([
  "a", "about", "alcovia", "an", "and", "any", "are", "at", "be", "by", "can", "could",
  "do", "does", "end", "for", "from", "get", "had", "has", "have", "here",
  "how", "i", "if", "in", "is", "it", "many", "much", "my", "next", "now",
  "of", "on", "or", "out", "per", "please", "should", "some", "take", "tell",
  "that", "the", "then", "there", "they", "this", "to", "up", "us", "very",
  "want", "way", "we", "what", "when", "where", "which", "who", "will",
  "with", "would", "you", "your",
]);

const STEM_MAP = {
  applications: "application",
  apply: "application",
  breaks: "break",
  cancelled: "cancel",
  cancelling: "cancel",
  cards: "card",
  certificates: "certificate",
  changed: "change",
  changing: "change",
  checkins: "checkin",
  coaches: "coach",
  coaching: "coach",
  college: "university",
  colleges: "university",
  contacts: "contact",
  contacting: "contact",
  costs: "cost",
  discounts: "discount",
  downloaded: "download",
  downloading: "download",
  escalated: "escalate",
  escalating: "escalate",
  escalations: "escalate",
  exams: "exam",
  fees: "fee",
  freeze: "pause",
  happens: "happen",
  holiday: "break",
  holidays: "break",
  hours: "hour",
  instalments: "instalment",
  installment: "instalment",
  installments: "instalment",
  mentors: "mentor",
  milestones: "milestone",
  minutes: "minute",
  missed: "miss",
  missing: "miss",
  monthly: "month",
  months: "month",
  notes: "note",
  parents: "parent",
  paused: "pause",
  pausing: "pause",
  payments: "payment",
  pay: "payment",
  paying: "payment",
  program: "programme",
  programs: "programme",
  programmes: "programme",
  refunded: "refund",
  refunds: "refund",
  reports: "report",
  rescheduled: "reschedule",
  reschedules: "reschedule",
  rescheduling: "reschedule",
  roadmaps: "roadmap",
  sessions: "session",
  siblings: "sibling",
  students: "student",
  tracked: "track",
  tracking: "track",
  universities: "university",
  vacation: "break",
  vacations: "break",
  weekly: "week",
  weeks: "week",
  winter: "winter",
  workshops: "workshop",
};

function isPlainObject(val) {
  return val !== null && typeof val === "object" && !Array.isArray(val);
}

function tokenize(text, dropStopwords = true) {
  const raw = text.toLowerCase().match(/[a-z0-9]+/g) || [];
  const tokens = [];
  for (const tok of raw) {
    if (dropStopwords && STOPWORDS.has(tok)) continue;
    tokens.push(STEM_MAP[tok] || tok);
  }
  return tokens;
}

function formatSession(session, role) {
  const rawSummary = session.summary_for_family;
  const summary =
    typeof rawSummary === "string" && rawSummary.trim() ? rawSummary : null;
  const out = {
    session_id: session.session_id,
    student_id: session.student_id,
    type: session.type,
    mentor_name: session.mentor_name,
    start: session.start,
    duration_min: session.duration_min,
    status: session.status,
    summary,
  };
  if (role === "coach") {
    const rawNote = session.internal_note;
    out.internal_note =
      typeof rawNote === "string" && rawNote.trim() ? rawNote : null;
  }
  return out;
}

function listStudents(store, caller, args) {
  const nameFilter = args.name;
  if (nameFilter !== undefined && nameFilter !== null && typeof nameFilter !== "string") {
    throw new ToolError("invalid_request", "Argument 'name' must be a string.");
  }
  const query = nameFilter ? nameFilter.trim().toLowerCase().replace(/\s+/g, " ") : "";

  const students = [];
  for (const sid of Array.from(caller.allowedStudentIds).sort()) {
    const s = store.students.get(sid);
    if (!s) continue;
    if (query && !s.name.toLowerCase().includes(query)) continue;
    students.push({
      student_id: s.student_id,
      name: s.name,
      grade: s.grade,
      coach_id: s.coach_id,
      status: s.status,
    });
  }
  return { students };
}

function getRoadmap(store, caller, args) {
  const sid = resolveStudentId(store, caller, args.student_id);
  const roadmap = store.roadmaps.get(sid);
  if (!roadmap) {
    throw new ToolError(
      "not_found",
      `No roadmap exists yet for student '${sid}'. Do not invent goals or milestones.`
    );
  }
  const result = {
    student_id: roadmap.student_id,
    updated_at: roadmap.updated_at,
    goals: roadmap.goals,
  };
  const warnings = store.getRoadmapWarnings(sid);
  if (warnings.length > 0) {
    result.warnings = warnings;
  }
  return result;
}

function listSessions(store, caller, args) {
  const sid = resolveStudentId(store, caller, args.student_id);
  const statusFilter = args.status;
  if (statusFilter !== undefined && statusFilter !== null) {
    if (typeof statusFilter !== "string" || !["upcoming", "past"].includes(statusFilter)) {
      throw new ToolError(
        "invalid_request",
        "Argument 'status' must be 'upcoming', 'past', or omitted."
      );
    }
  }

  const matched = [];
  for (const sess of store.sessions.values()) {
    if (sess.student_id !== sid) continue;
    if (statusFilter === "upcoming") {
      if (sess.status !== "scheduled" || sess._startMs < store.nowMs) continue;
    } else if (statusFilter === "past") {
      if (sess._startMs >= store.nowMs) continue;
    }
    matched.push(sess);
  }

  matched.sort((a, b) => {
    if (a._startMs !== b._startMs) return a._startMs - b._startMs;
    return a.session_id.localeCompare(b.session_id);
  });

  return { sessions: matched.map((s) => formatSession(s, caller.role)) };
}

function getProgress(store, caller, args) {
  const sid = resolveStudentId(store, caller, args.student_id);
  let fromDate = null;
  let toDate = null;

  if (args.from !== undefined && args.from !== null) {
    try {
      fromDate = parseIsoDate(args.from);
    } catch (err) {
      throw new ToolError("invalid_request", `Invalid 'from' date: ${err.message}`);
    }
  }
  if (args.to !== undefined && args.to !== null) {
    try {
      toDate = parseIsoDate(args.to);
    } catch (err) {
      throw new ToolError("invalid_request", `Invalid 'to' date: ${err.message}`);
    }
  }
  if (fromDate && toDate && fromDate > toDate) {
    throw new ToolError("invalid_request", "'from' date cannot be after 'to' date.");
  }

  const entries = [];
  for (const log of store.progressLogs) {
    if (log.student_id !== sid) continue;
    if (fromDate && log.date < fromDate) continue;
    if (toDate && log.date > toDate) continue;
    entries.push({
      log_id: log.log_id,
      student_id: log.student_id,
      date: log.date,
      text: log.text,
    });
  }
  return { entries };
}

function searchFaqs(store, caller, args) {
  const rawQuery = args.query;
  if (typeof rawQuery !== "string" || !rawQuery.trim()) {
    throw new ToolError("invalid_request", "Argument 'query' must be a non-empty string.");
  }

  const queryClean = rawQuery.trim().toLowerCase().replace(/\s+/g, " ");
  let usedStopwords = true;
  let qTokens = tokenize(queryClean, true);
  if (qTokens.length === 0) {
    qTokens = tokenize(queryClean, false);
    usedStopwords = false;
  }
  if (qTokens.length === 0) {
    return { results: [] };
  }

  const qUnique = Array.from(new Set(qTokens));

  const docFreq = new Map();
  for (const faq of store.faqs) {
    const tokens = new Set([
      ...tokenize(faq.question, usedStopwords),
      ...tokenize(faq.answer, usedStopwords),
      ...tokenize(faq.category || "", false),
    ]);
    for (const tok of tokens) {
      docFreq.set(tok, (docFreq.get(tok) || 0) + 1);
    }
  }

  const totalDocs = store.faqs.length;
  const idf = (tok) => Math.log((totalDocs + 1) / ((docFreq.get(tok) || 0) + 1)) + 1;
  const totalQueryIdf = qUnique.reduce((acc, tok) => acc + idf(tok), 0);

  const scoreFaq = (faq) => {
    const qTextTokens = new Set(tokenize(faq.question, usedStopwords));
    const aTextTokens = new Set(tokenize(faq.answer, usedStopwords));
    const cTextTokens = new Set(tokenize(faq.category || "", false));

    let score = 0;
    let matched = 0;
    let matchedIdf = 0;

    if (faq.question.toLowerCase().includes(queryClean)) {
      score += 10;
    }

    for (const tok of qUnique) {
      const w = idf(tok);
      if (qTextTokens.has(tok)) {
        score += 3 * w;
        matched += 1;
        matchedIdf += w;
      } else if (aTextTokens.has(tok)) {
        score += 1.5 * w;
        matched += 1;
        matchedIdf += w;
      } else if (cTextTokens.has(tok)) {
        score += 0.75 * w;
        matched += 1;
        matchedIdf += w;
      }
    }

    return {
      score,
      matched,
      coverage: matched / qUnique.length,
      idfCoverage: totalQueryIdf > 0 ? matchedIdf / totalQueryIdf : 0,
    };
  };

  const hasSummer = qUnique.includes("summer");

  const scored = [];
  for (const faq of store.faqs) {
    const audience = faq.audience || "all";
    if (audience !== "all" && caller.role !== "coach") continue;

    if (hasSummer && faq.question.toLowerCase().includes("winter")) continue;

    const stats = scoreFaq(faq);
    if (stats.matched === 0) continue;

    if (qUnique.length === 1) {
      if (stats.score < 0.75) continue;
    } else {
      const meetsCoverage =
        stats.coverage >= 0.55 || stats.idfCoverage >= 0.55 || stats.matched >= 2;
      if (!meetsCoverage) continue;
    }

    scored.push({
      coverage: stats.coverage,
      score: stats.score,
      updatedAt: faq.updated_at,
      faq,
    });
  }

  scored.sort((a, b) => {
    if (b.coverage !== a.coverage) return b.coverage - a.coverage;
    if (b.score !== a.score) return b.score - a.score;
    return b.updatedAt.localeCompare(a.updatedAt);
  });

  return {
    results: scored.map(({ faq }) => ({
      faq_id: faq.faq_id,
      question: faq.question,
      answer: faq.answer,
      updated_at: faq.updated_at,
    })),
  };
}

function rescheduleSession(store, caller, args) {
  const rawSid = args.session_id;
  const rawDt = args.new_datetime;

  if (typeof rawSid !== "string" || !rawSid.trim()) {
    throw new ToolError("invalid_request", "Argument 'session_id' must be a non-empty string.");
  }
  if (typeof rawDt !== "string" || !rawDt.trim()) {
    throw new ToolError("invalid_request", "Argument 'new_datetime' must be a non-empty string.");
  }

  const sessId = rawSid.trim().toUpperCase();
  const session = store.sessions.get(sessId);
  if (!session) {
    throw new ToolError("not_found", `Session '${rawSid}' was not found.`);
  }

  const sid = session.student_id;
  if (!caller.allowedStudentIds.has(sid)) {
    throw new ToolError(
      "forbidden",
      `Caller '${caller.callerId}' (${caller.role}) is not authorized to modify session '${sessId}'.`
    );
  }

  const student = store.students.get(sid);
  if (student && student.status !== "active") {
    throw new ToolError(
      "invalid_request",
      `Cannot reschedule session '${sessId}': student '${sid}' is currently ${student.status}.`
    );
  }

  if (session.status === "cancelled") {
    throw new ToolError("invalid_request", `Cannot reschedule cancelled session '${sessId}'.`);
  }
  if (session.status === "completed" || session._startMs <= store.nowMs) {
    throw new ToolError(
      "invalid_request",
      `Cannot reschedule session '${sessId}' because it has already occurred or passed.`
    );
  }

  if (session._startMs - store.nowMs < TWELVE_HOURS_MS) {
    throw new ToolError(
      "invalid_request",
      `Session '${sessId}' starts in less than 12 hours; rescheduling requires at least 12 hours' notice.`
    );
  }

  const dtStr = rawDt.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(dtStr)) {
    throw new ToolError(
      "needs_clarification",
      "Please include a time with the date in ISO-8601 format (e.g. '2026-12-28T17:30:00+05:30')."
    );
  }

  let newMs;
  try {
    newMs = parseIsoDatetime(dtStr);
  } catch (err) {
    throw new ToolError("invalid_request", err.message);
  }

  if (newMs - store.nowMs < TWELVE_HOURS_MS) {
    throw new ToolError(
      "invalid_request",
      "New session time must be at least 12 hours in the future."
    );
  }

  if (newMs === session._startMs) {
    throw new ToolError(
      "invalid_request",
      "New session time is the same as the current scheduled time."
    );
  }

  if (isInWinterBreak(newMs)) {
    throw new ToolError(
      "invalid_request",
      "Cannot reschedule into the winter break (30 December to 3 January)."
    );
  }

  const monthKey = `${sid}:${istMonthKey(store.nowMs)}`;
  if ((store.rescheduleCounts.get(monthKey) || 0) >= 3) {
    throw new ToolError(
      "invalid_request",
      `Student '${sid}' has already reached the limit of 3 reschedules for this month.`
    );
  }

  const newEndMs = newMs + session.duration_min * MINUTE_MS;
  for (const other of store.sessions.values()) {
    if (other.session_id === sessId || other.status === "cancelled") continue;
    const otherStart = other._startMs;
    const otherEnd = otherStart + other.duration_min * MINUTE_MS;
    if (newMs < otherEnd && otherStart < newEndMs) {
      if (other.student_id === sid) {
        throw new ToolError(
          "invalid_request",
          `Student '${sid}' already has another session overlapping this time slot.`
        );
      }
      if (other.mentor_id === session.mentor_id) {
        throw new ToolError(
          "invalid_request",
          "The assigned mentor is unavailable at the requested time slot."
        );
      }
    }
  }

  const previousStart = session.start;
  const newStartIso = formatIstIso(newMs);
  session._startMs = newMs;
  session.start = newStartIso;
  store.rescheduleCounts.set(monthKey, (store.rescheduleCounts.get(monthKey) || 0) + 1);

  const formatted = formatSession(session, "parent");
  store.appendActionLog({
    timestamp: formatIstIso(store.nowMs),
    tool: "reschedule_session",
    caller_id: caller.callerId,
    role: caller.role,
    args: { session_id: sessId, new_datetime: newStartIso },
    result: { session: formatted, previous_start: previousStart },
  });
  return { session: formatted };
}

function escalateToCoach(store, caller, args) {
  const sid = resolveStudentId(store, caller, args.student_id);
  const { reason, summary } = args;

  if (typeof reason !== "string" || !reason.trim()) {
    throw new ToolError("invalid_request", "Argument 'reason' must be a non-empty string.");
  }
  if (typeof summary !== "string" || !summary.trim()) {
    throw new ToolError("invalid_request", "Argument 'summary' must be a non-empty string.");
  }

  const student = store.students.get(sid);
  const task = {
    task_id: store.nextTaskId(),
    student_id: sid,
    coach_id: student.coach_id,
    reason: reason.trim(),
  };

  store.appendActionLog({
    timestamp: formatIstIso(store.nowMs),
    tool: "escalate_to_coach",
    caller_id: caller.callerId,
    role: caller.role,
    args: { student_id: sid, reason: reason.trim(), summary: summary.trim() },
    result: { task },
  });
  return { task };
}

function logFeedback(store, caller, args) {
  const sid = resolveStudentId(store, caller, args.student_id);
  const { text } = args;

  if (typeof text !== "string" || !text.trim()) {
    throw new ToolError("invalid_request", "Argument 'text' must be a non-empty string.");
  }

  const feedback = {
    feedback_id: store.nextFeedbackId(),
    student_id: sid,
  };

  store.appendActionLog({
    timestamp: formatIstIso(store.nowMs),
    tool: "log_feedback",
    caller_id: caller.callerId,
    role: caller.role,
    args: { student_id: sid, text: text.trim() },
    result: { feedback },
  });
  return { feedback };
}

const HANDLERS = {
  list_students: listStudents,
  get_roadmap: getRoadmap,
  list_sessions: listSessions,
  get_progress: getProgress,
  search_faqs: searchFaqs,
  reschedule_session: rescheduleSession,
  escalate_to_coach: escalateToCoach,
  log_feedback: logFeedback,
};

export const TOOL_DEFINITIONS = [
  {
    name: "list_students",
    description:
      "Return the students the authenticated caller is permitted to view or act for " +
      "(teen: only self; parent: linked children; coach: assigned students). " +
      "Use this first to resolve a student's 'student_id' from a name or when a parent/coach " +
      "has multiple students. Optional 'name' performs a case-insensitive substring match; " +
      "if multiple students share a name (e.g. 'Aarav'), all matching authorized students are returned. " +
      "Errors: 'invalid_request' for bad types; 'forbidden' if caller identity is invalid.",
    parameters: {
      type: "object",
      properties: {
        name: {
          type: "string",
          description: "Optional full or partial student name to filter by (case-insensitive).",
        },
      },
      required: [],
      additionalProperties: false,
    },
  },
  {
    name: "get_roadmap",
    description:
      "Retrieve a student's personal roadmap of goals and milestones (each with status and due_date). " +
      "Use when asked about goals, milestones, or what is left on the roadmap. " +
      "Note: check 'updated_at' and any returned 'warnings'—if 'warnings' indicates newer progress logs " +
      "contradict a milestone status, surface that uncertainty and cross-check with 'get_progress' rather than " +
      "stating stale milestone statuses as fact. " +
      "Errors: 'forbidden' if caller cannot access the student; 'not_found' if the student does not exist " +
      "or has no roadmap yet (do not invent one); 'needs_clarification' if 'student_id' is omitted by a " +
      "multi-student caller or matches multiple students; 'invalid_request' for missing/invalid args.",
    parameters: {
      type: "object",
      properties: {
        student_id: {
          type: "string",
          description: "Student ID (e.g. 'ST001'). Call 'list_students' first if unknown.",
        },
      },
      required: ["student_id"],
      additionalProperties: false,
    },
  },
  {
    name: "list_sessions",
    description:
      "List mentor sessions for a student, sorted earliest first, with timestamps normalized to IST (+05:30). " +
      "Filter with 'status': 'upcoming' returns only scheduled sessions at or after current time; " +
      "'past' returns sessions before current time (even if sheet status was not updated); omit 'status' " +
      "to inspect all sessions including cancelled ones. Family callers (teen/parent) receive family-safe " +
      "fields only; internal notes are withheld. " +
      "Errors: 'forbidden' if unauthorized; 'not_found' if student does not exist; " +
      "'needs_clarification' if student is ambiguous; 'invalid_request' if 'status' is not 'upcoming'/'past'.",
    parameters: {
      type: "object",
      properties: {
        student_id: {
          type: "string",
          description: "Student ID (e.g. 'ST001').",
        },
        status: {
          type: "string",
          enum: ["upcoming", "past"],
          description: "Optional filter: 'upcoming', 'past', or omit for all sessions.",
        },
      },
      required: ["student_id"],
      additionalProperties: false,
    },
  },
  {
    name: "get_progress",
    description:
      "Retrieve dated progress log entries for a student, sorted earliest first. " +
      "Optional 'from' and 'to' bounds are inclusive calendar dates in 'YYYY-MM-DD' format. " +
      "Returns an empty list if the student has no progress logs yet. " +
      "Errors: 'forbidden' if unauthorized; 'not_found' if student does not exist; " +
      "'needs_clarification' if student is ambiguous; 'invalid_request' for invalid date format or 'from' > 'to'.",
    parameters: {
      type: "object",
      properties: {
        student_id: {
          type: "string",
          description: "Student ID (e.g. 'ST012').",
        },
        from: {
          type: "string",
          description: "Optional inclusive start date in 'YYYY-MM-DD' format.",
        },
        to: {
          type: "string",
          description: "Optional inclusive end date in 'YYYY-MM-DD' format.",
        },
      },
      required: ["student_id"],
      additionalProperties: false,
    },
  },
  {
    name: "search_faqs",
    description:
      "Search Alcovia program FAQs using natural-language keywords or a question. " +
      "Automatically returns the most current policy when older entries were superseded, and filters out " +
      "internal-only coach FAQs when the caller is a teen or parent. " +
      "Returns an empty list if no FAQ answers the query—in that case, tell the user the program docs do not " +
      "cover it rather than guessing. " +
      "Errors: 'invalid_request' if 'query' is empty; 'forbidden' if caller identity is invalid.",
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Natural-language question or search keywords (e.g. 'how long is a mentor session').",
        },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: "reschedule_session",
    description:
      "Reschedule an existing upcoming mentor session to a new date and time. This mutates state and logs an action. " +
      "Enforces program rules: (1) caller must be authorized for the session's student; (2) student must be 'active' " +
      "(not paused); (3) session must be 'scheduled' and in the future; (4) both the current session time and " +
      "'new_datetime' must be at least 12 hours after current time; (5) 'new_datetime' cannot fall in winter break " +
      "(30 December to 3 January IST); (6) max 3 reschedules per student per calendar month; " +
      "(7) must not conflict with another session for the student or mentor. " +
      "Errors: 'not_found' if session_id unknown; 'forbidden' if unauthorized; 'needs_clarification' if " +
      "new_datetime is a date without a time; 'invalid_request' if any policy or format rule is violated.",
    parameters: {
      type: "object",
      properties: {
        session_id: {
          type: "string",
          description: "Session ID to reschedule (e.g. 'S005'). Find via 'list_sessions'.",
        },
        new_datetime: {
          type: "string",
          description: "New start timestamp in ISO-8601 format with IST offset (e.g. '2026-12-28T17:30:00+05:30').",
        },
      },
      required: ["session_id", "new_datetime"],
      additionalProperties: false,
    },
  },
  {
    name: "escalate_to_coach",
    description:
      "Create an escalation task assigned to the student's guidance coach for requests the assistant cannot " +
      "fulfill directly (e.g. mentor changes, programme pauses, billing/refund questions, or student wellbeing concerns). " +
      "Logs the action to the audit trail. " +
      "Errors: 'forbidden' if unauthorized; 'not_found' if student does not exist; " +
      "'needs_clarification' if student is ambiguous; 'invalid_request' if 'reason' or 'summary' is empty.",
    parameters: {
      type: "object",
      properties: {
        student_id: {
          type: "string",
          description: "Student ID (e.g. 'ST009').",
        },
        reason: {
          type: "string",
          description:
            "Short category/reason code (e.g. 'mentor_change', 'programme_pause', 'billing', 'student_wellbeing', 'other').",
        },
        summary: {
          type: "string",
          description: "Clear summary of the request, context, and preferences for the coach.",
        },
      },
      required: ["student_id", "reason", "summary"],
      additionalProperties: false,
    },
  },
  {
    name: "log_feedback",
    description:
      "Record family or student feedback, praise, or a complaint tied to a student. Logs the entry to the audit trail. " +
      "Use for feedback/complaints about workshops, sessions, or the programme when no coach task is requested " +
      "(use 'escalate_to_coach' when coach follow-up/action is needed). " +
      "Errors: 'forbidden' if unauthorized; 'not_found' if student does not exist; " +
      "'needs_clarification' if student is ambiguous; 'invalid_request' if 'text' is empty.",
    parameters: {
      type: "object",
      properties: {
        student_id: {
          type: "string",
          description: "Student ID (e.g. 'ST010').",
        },
        text: {
          type: "string",
          description: "Verbatim or faithfully summarized feedback or complaint text.",
        },
      },
      required: ["student_id", "text"],
      additionalProperties: false,
    },
  },
];

const TOOL_ALLOWED_ARGS = Object.fromEntries(
  TOOL_DEFINITIONS.map((t) => [t.name, new Set(Object.keys(t.parameters.properties))])
);

export function executeTool(store, toolName, payload) {
  const handler = HANDLERS[toolName];
  if (!handler) {
    return {
      ok: false,
      error: { code: "not_found", message: `Unknown tool '${toolName}'.` },
    };
  }

  if (!isPlainObject(payload)) {
    return {
      ok: false,
      error: { code: "invalid_request", message: "Request body must be a JSON object." },
    };
  }

  const args = payload.args === undefined ? {} : payload.args;
  if (!isPlainObject(args)) {
    return {
      ok: false,
      error: { code: "invalid_request", message: "Field 'args' must be a JSON object." },
    };
  }

  const allowed = TOOL_ALLOWED_ARGS[toolName];
  const unknownKeys = Object.keys(args).filter((k) => !allowed.has(k));
  if (unknownKeys.length > 0) {
    return {
      ok: false,
      error: {
        code: "invalid_request",
        message: `Unexpected argument(s) for '${toolName}': ${unknownKeys.sort().join(", ")}.`,
      },
    };
  }

  try {
    const caller = authenticateCaller(store, payload.caller_id, payload.role);
    const data = handler(store, caller, args);
    return { ok: true, data };
  } catch (err) {
    if (err instanceof ToolError) {
      return { ok: false, error: { code: err.code, message: err.message } };
    }
    throw err;
  }
}

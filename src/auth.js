export const VALID_ROLES = ["teen", "parent", "coach"];

export class ToolError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export function authenticateCaller(store, callerId, role) {
  if (typeof role !== "string" || !VALID_ROLES.includes(role)) {
    throw new ToolError("invalid_request", "Field 'role' must be one of: 'teen', 'parent', 'coach'.");
  }
  if (typeof callerId !== "string" || !callerId.trim()) {
    throw new ToolError("invalid_request", "Field 'caller_id' must be a non-empty string.");
  }

  const cid = callerId.trim().toUpperCase();
  let allowedStudentIds;

  if (role === "teen") {
    if (!store.students.has(cid)) {
      throw new ToolError("forbidden", `Caller '${callerId}' is not recognized as a student.`);
    }
    allowedStudentIds = new Set([cid]);
  } else if (role === "parent") {
    const parent = store.parents.get(cid);
    if (!parent) {
      throw new ToolError("forbidden", `Caller '${callerId}' is not recognized as a parent.`);
    }
    allowedStudentIds = new Set(parent.student_ids);
  } else {
    const coach = store.coaches.get(cid);
    if (!coach) {
      throw new ToolError("forbidden", `Caller '${callerId}' is not recognized as a coach.`);
    }
    allowedStudentIds = new Set(coach.student_ids);
  }

  return { callerId: cid, role, allowedStudentIds };
}

export function resolveStudentId(store, caller, rawStudentId) {
  if (rawStudentId === undefined || rawStudentId === null || (typeof rawStudentId === "string" && !rawStudentId.trim())) {
    if (caller.allowedStudentIds.size > 1) {
      const options = Array.from(caller.allowedStudentIds)
        .sort()
        .filter((sid) => store.students.has(sid))
        .map((sid) => `${sid} (${store.students.get(sid).name})`)
        .join(", ");
      throw new ToolError(
        "needs_clarification",
        `Multiple students are accessible (${options}). Please specify 'student_id'.`
      );
    }
    throw new ToolError("invalid_request", "Missing required argument 'student_id'.");
  }

  if (typeof rawStudentId !== "string") {
    throw new ToolError("invalid_request", "Argument 'student_id' must be a string.");
  }

  const sid = rawStudentId.trim().toUpperCase();
  if (!store.students.has(sid)) {
    const query = rawStudentId.trim().toLowerCase().replace(/\s+/g, " ");
    const nameMatches = Array.from(caller.allowedStudentIds)
      .sort()
      .filter((sId) => store.students.get(sId)?.name.toLowerCase().includes(query));
    if (nameMatches.length > 1) {
      const options = nameMatches.map((sId) => `${sId} (${store.students.get(sId).name})`).join(", ");
      throw new ToolError(
        "needs_clarification",
        `Ambiguous student reference '${rawStudentId}'. Matches: ${options}. Please pass an exact student_id.`
      );
    }
    throw new ToolError("not_found", `Student '${rawStudentId}' was not found.`);
  }

  if (!caller.allowedStudentIds.has(sid)) {
    throw new ToolError(
      "forbidden",
      `Caller '${caller.callerId}' (${caller.role}) is not authorized to access student '${sid}'.`
    );
  }

  return sid;
}

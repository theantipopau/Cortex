'use strict';

const crypto = require('node:crypto');
const fsDefault = require('node:fs');
const path = require('node:path');
const { reportedProblem } = require('./jobs');
const { writeJson, readJsonKeep } = require('./json-file');

const SCHEMA_VERSION = 1;
const MAX_TASKS = 500;
const MAX_EVENTS = 500;
const MAX_TITLE = 200;
const MAX_TEXT = 4000;
const MAX_NOTE = 1200;
const MAX_CRITERIA = 20;
const MAX_CRITERION = 500;
const MAX_DEPENDENCIES = 20;
const MAX_LINKED_JOBS = 100;
const MAX_EVIDENCE = 50;
const MAX_CHANGED_FILES = 80;
const TASK_ID_RE = /^tsk_[a-f0-9]{12}$/;
const JOB_ID_RE = /^[A-Za-z0-9_-]{1,100}$/;
const STATUSES = new Set(['ready', 'running', 'blocked', 'awaiting_review', 'completed']);
const REVIEW_STATES = new Set(['pending', 'accepted', 'changes_requested', 'reopened']);
const FINAL_JOB_STATES = new Set(['done', 'no_changes', 'no_output', 'error', 'timeout', 'cancelled']);
const ACTIVE_JOB_STATES = new Set(['queued', 'running']);
const BLOCKING_JOB_STATES = new Set(['no_output', 'error', 'timeout', 'cancelled']);

const str = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
const longText = (value, max) => (typeof value === 'string' ? value.replace(/\r\n/g, '\n').trim().slice(0, max) : '');
const num = (value, fallback = null) => (Number.isFinite(value) ? Number(value) : fallback);
const textList = (value, max, itemMax) => (Array.isArray(value)
  ? [...new Set(value.filter((item) => typeof item === 'string').map((item) => item.trim().slice(0, itemMax)).filter(Boolean))].slice(0, max)
  : []);

function newId(prefix, randomBytes) {
  return `${prefix}_${randomBytes(6).toString('hex')}`;
}

function normalizeEvidence(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.jobId !== 'string' || !JOB_ID_RE.test(raw.jobId)) return null;
  return {
    jobId: raw.jobId,
    worker: str(raw.worker, 100) || 'unknown',
    state: str(raw.state, 20) || 'unknown',
    ...(Number.isFinite(raw.endedAt) ? { endedAt: raw.endedAt } : {}),
    ...(str(raw.summary, 1200) ? { summary: str(raw.summary, 1200) } : {}),
    ...(Array.isArray(raw.changedFiles) ? { changedFiles: textList(raw.changedFiles, MAX_CHANGED_FILES, 300) } : {}),
    ...(Array.isArray(raw.outOfScope) ? { outOfScope: textList(raw.outOfScope, MAX_CHANGED_FILES, 300) } : {}),
    ...(Array.isArray(raw.scriptChanged) ? { scriptChanged: textList(raw.scriptChanged, MAX_CHANGED_FILES, 300) } : {}),
    ...(raw.changedFilesError === true ? { changedFilesError: true } : {}),
    ...(raw.unrestricted === true ? { unrestricted: true } : {}),
  };
}

function normalizeReview(raw, createdAt) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const state = REVIEW_STATES.has(source.state) ? source.state : 'pending';
  const acceptedAt = state === 'accepted' ? num(source.acceptedAt) : null;
  const normalizedState = state === 'accepted' && acceptedAt === null ? 'pending' : state;
  return {
    state: normalizedState,
    ...(str(source.reviewedBy, 80) ? { reviewedBy: str(source.reviewedBy, 80) } : {}),
    ...(Number.isFinite(source.reviewedAt) ? { reviewedAt: source.reviewedAt } : {}),
    ...(acceptedAt !== null && normalizedState === 'accepted' ? { acceptedAt } : {}),
    ...(str(source.note, MAX_NOTE) ? { note: str(source.note, MAX_NOTE) } : {}),
    ...(str(source.acceptedLimitations, MAX_NOTE) ? { acceptedLimitations: str(source.acceptedLimitations, MAX_NOTE) } : {}),
    ...(Number.isFinite(source.previousAcceptedAt) ? { previousAcceptedAt: source.previousAcceptedAt } : {}),
    evidence: Array.isArray(source.evidence) ? source.evidence.map(normalizeEvidence).filter(Boolean).slice(0, MAX_EVIDENCE) : [],
    createdAt: Number.isFinite(source.createdAt) ? source.createdAt : createdAt,
  };
}

function normalizeTask(raw, projectId) {
  if (!raw || typeof raw !== 'object') return null;
  const id = str(raw.id, 40);
  const title = str(raw.title, MAX_TITLE);
  if (!TASK_ID_RE.test(id) || !title) return null;
  if (str(raw.projectId, 100) && str(raw.projectId, 100) !== projectId) return null;
  const createdAt = num(raw.createdAt, Date.now());
  const review = normalizeReview(raw.review, createdAt);
  return {
    schemaVersion: SCHEMA_VERSION,
    id,
    projectId,
    title,
    description: longText(raw.description, MAX_TEXT),
    acceptanceCriteria: textList(raw.acceptanceCriteria, MAX_CRITERIA, MAX_CRITERION),
    ...(str(raw.planStep, MAX_TITLE) ? { planStep: str(raw.planStep, MAX_TITLE) } : {}),
    dependencyIds: textList(raw.dependencyIds, MAX_DEPENDENCIES, 40).filter((value) => TASK_ID_RE.test(value)),
    linkedJobIds: textList(raw.linkedJobIds, MAX_LINKED_JOBS, 100),
    manualBlocked: raw.manualBlocked && typeof raw.manualBlocked === 'object' && str(raw.manualBlocked.reason, MAX_NOTE)
      ? {
        reason: str(raw.manualBlocked.reason, MAX_NOTE),
        at: num(raw.manualBlocked.at, createdAt),
        ...(str(raw.manualBlocked.by, 80) ? { by: str(raw.manualBlocked.by, 80) } : {}),
      }
      : null,
    reassessment: raw.reassessment && typeof raw.reassessment === 'object'
      ? {
        at: num(raw.reassessment.at, createdAt),
        reason: str(raw.reassessment.reason, MAX_NOTE) || 'A dependency was reopened.',
        ...(TASK_ID_RE.test(raw.reassessment.dependencyId || '') ? { dependencyId: raw.reassessment.dependencyId } : {}),
      }
      : null,
    review,
    createdAt,
    updatedAt: num(raw.updatedAt, createdAt),
    ...(Number.isFinite(raw.archivedAt) ? { archivedAt: raw.archivedAt } : {}),
  };
}

function jobSummary(job) {
  if (!job || typeof job !== 'object' || typeof job.id !== 'string') return null;
  return {
    id: job.id,
    worker: str(job.worker, 100) || 'unknown',
    mode: job.mode === 'edit' ? 'edit' : 'read',
    state: str(job.state, 20) || 'error',
    ...(reportedProblem(job) ? { reportedStatus: reportedProblem(job) } : {}),
    ...(Number.isInteger(job.attempt) ? { attempt: job.attempt } : {}),
    ...(Number.isFinite(job.startedAt) ? { startedAt: job.startedAt } : {}),
    ...(Number.isFinite(job.endedAt) ? { endedAt: job.endedAt } : {}),
    ...(str(job.model, 80) ? { model: str(job.model, 80) } : {}),
    ...(str(job.summary, 1200) ? { summary: str(job.summary, 1200) } : {}),
    ...(str(job.error, 600) ? { error: str(job.error, 600) } : {}),
    ...(Array.isArray(job.changedFiles) ? { changedFiles: textList(job.changedFiles, MAX_CHANGED_FILES, 300) } : {}),
    ...(Array.isArray(job.outOfScope) ? { outOfScope: textList(job.outOfScope, MAX_CHANGED_FILES, 300) } : {}),
    ...(Array.isArray(job.scriptChanged) ? { scriptChanged: textList(job.scriptChanged, MAX_CHANGED_FILES, 300) } : {}),
    ...(job.changedFilesError === true ? { changedFilesError: true } : {}),
    ...(job.unrestricted === true ? { unrestricted: true } : {}),
    ...(Number.isFinite(job.resultReadAt) ? { resultReadAt: job.resultReadAt } : {}),
    ...(job.policyViolation && typeof job.policyViolation === 'object'
      ? { policyViolation: { files: textList(job.policyViolation.files, MAX_CHANGED_FILES, 300) } }
      : {}),
    ...(job.unexpectedChange && typeof job.unexpectedChange === 'object'
      ? {
        unexpectedChange: {
          files: textList(job.unexpectedChange.files, MAX_CHANGED_FILES, 300),
          confidence: str(job.unexpectedChange.confidence, 40) || 'unknown',
        },
      }
      : {}),
    ...(Array.isArray(job.validators)
      ? {
        validators: job.validators.filter((validator) => validator && typeof validator === 'object').slice(0, 30).map((validator) => ({
          name: str(validator.name, 160) || 'validator',
          state: str(validator.state, 30) || 'unknown',
          ...(Number.isFinite(validator.exitCode) ? { exitCode: validator.exitCode } : {}),
          ...(str(validator.summary, 400) ? { summary: str(validator.summary, 400) } : {}),
        })),
      }
      : {}),
  };
}

function createTaskStore({
  project = null, jobs = [], now = Date.now, randomBytes = crypto.randomBytes,
  fs = fsDefault, maxTasks = MAX_TASKS, onChange = null, onAccept = null, log = console.warn,
} = {}) {
  let projectId = null;
  let projectPath = null;
  let tasks = [];
  let events = [];
  let jobsById = new Map();
  let loaded = false;

  const taskFile = () => (projectPath ? path.join(projectPath, '.cortex', 'tasks.json') : null);
  const journalFile = () => (projectPath ? path.join(projectPath, '.cortex', 'task-journal.json') : null);

  function record(type, task, detail = {}, at = now()) {
    const event = {
      id: newId('evt', randomBytes),
      type: str(type, 40),
      taskId: task.id,
      taskTitle: task.title,
      at,
      ...(str(detail.text, 600) ? { text: str(detail.text, 600) } : {}),
      ...(JOB_ID_RE.test(detail.jobId || '') ? { jobId: detail.jobId } : {}),
      ...(TASK_ID_RE.test(detail.dependencyId || '') ? { dependencyId: detail.dependencyId } : {}),
    };
    events = [...events, event].slice(-MAX_EVENTS);
    const file = journalFile();
    if (file) writeJson(file, { schemaVersion: SCHEMA_VERSION, projectId, events }, fs);
    return event;
  }

  function save() {
    const file = taskFile();
    if (!file) throw new Error('no project is open');
    writeJson(file, { schemaVersion: SCHEMA_VERSION, projectId, tasks }, fs);
  }

  function notifyChanged() {
    if (typeof onChange !== 'function') return;
    try { onChange(); } catch { /* presentation updates are best effort */ }
  }

  function hasStarted(task) {
    return task.linkedJobIds.some((jobId) => jobsById.has(jobId));
  }

  function linkedJobs(task) {
    return task.linkedJobIds.map((jobId) => jobsById.get(jobId)).filter(Boolean);
  }

  function latestFinal(task) {
    return linkedJobs(task)
      .filter((job) => FINAL_JOB_STATES.has(job.state))
      .sort((a, b) => (num(b.endedAt, num(b.startedAt, 0)) - num(a.endedAt, num(a.startedAt, 0))))[0] || null;
  }

  function activeJobs(task) {
    return linkedJobs(task).filter((job) => ACTIVE_JOB_STATES.has(job.state));
  }

  function dependencyViews(task) {
    return task.dependencyIds.map((id) => {
      const dependency = tasks.find((candidate) => candidate.id === id);
      if (!dependency) return { id, title: 'Missing dependency', status: 'blocked', missing: true };
      const derived = derive(dependency);
      return {
        id: dependency.id,
        title: dependency.title,
        status: derived.status,
        archived: !!dependency.archivedAt,
      };
    });
  }

  function derive(task) {
    const dependencies = dependencyViews(task);
    const incomplete = dependencies.filter((dependency) => dependency.status !== 'completed' || dependency.missing);
    const active = activeJobs(task);
    const latest = latestFinal(task);
    const started = hasStarted(task);
    let status = 'ready';
    let reason = 'Ready to delegate';
    let nextAction = 'Delegate a job when this step is next.';

    if (task.review.state === 'accepted' && Number.isFinite(task.review.acceptedAt)) {
      status = 'completed';
      reason = 'Result accepted';
      nextAction = 'No action needed. Archive it when you no longer need it on the board.';
    } else if (active.length) {
      status = 'running';
      reason = active.length === 1
        ? `${active[0].worker} is running`
        : `${active.length} jobs are running`;
      nextAction = 'Wait for the worker, then review the result.';
    } else if (task.manualBlocked) {
      status = 'blocked';
      reason = task.manualBlocked.reason;
      nextAction = 'Resolve the blocker, then reopen the task.';
    } else if (!started && incomplete.length) {
      status = 'blocked';
      const names = incomplete.map((dependency) => dependency.title).slice(0, 3);
      reason = `Waiting on ${names.join(', ')}${incomplete.length > 3 ? ` and ${incomplete.length - 3} more` : ''}`;
      nextAction = 'Finish the prerequisite task first.';
    } else if (task.review.state === 'changes_requested') {
      status = 'ready';
      reason = 'Changes requested';
      nextAction = 'Delegate a new attempt when ready.';
    } else if (latest) {
      status = 'awaiting_review';
      if (reportedProblem(latest)) {
        reason = `Worker reported ${reportedProblem(latest)}`;
        nextAction = 'Read what the worker could not do, then retry or request changes.';
      } else if (latest.state === 'done') {
        reason = 'Result ready for review';
        nextAction = 'Review the evidence and accept or request changes.';
      } else if (latest.state === 'no_changes') {
        reason = 'Worker finished without changing files';
        nextAction = 'Check whether the outcome exists before accepting.';
      } else if (latest.state === 'no_output') {
        reason = 'Worker returned no result';
        nextAction = 'Inspect the job, then retry or route to another worker.';
      } else if (latest.state === 'cancelled') {
        reason = 'Job was cancelled';
        nextAction = 'Reopen the task or delegate another attempt.';
      } else {
        reason = `Job ended: ${latest.state}`;
        nextAction = 'Review the failure, then retry or request changes.';
      }
    } else if (incomplete.length) {
      status = 'blocked';
      reason = `Waiting on ${incomplete.map((dependency) => dependency.title).slice(0, 3).join(', ')}`;
      nextAction = 'Finish the prerequisite task first.';
    } else if (task.review.state === 'reopened') {
      status = 'ready';
      reason = 'Reopened for another attempt';
      nextAction = 'Delegate a new job when ready.';
    }

    const latestJob = latest ? jobSummary(latest) : null;
    const activeJob = active.length ? jobSummary(active[0]) : null;
    const warnings = [];
    if (task.reassessment) {
      warnings.push({
        code: 'reassessment',
        severity: 'action',
        title: 'Dependency reopened',
        detail: task.reassessment.reason,
      });
    }
    if (incomplete.length && (started || task.review.state === 'accepted')) {
      warnings.push({
        code: 'dependency_changed',
        severity: 'action',
        title: 'Prerequisite changed after this task started',
        detail: incomplete.map((dependency) => dependency.title).join(', '),
      });
    }
    if (latestJob) {
      if (latestJob.outOfScope && latestJob.outOfScope.length) {
        warnings.push({
          code: 'out_of_scope',
          severity: 'critical',
          title: 'Changes outside the delegated scope',
          detail: latestJob.outOfScope.join(', '),
        });
      }
      if (latestJob.scriptChanged && latestJob.scriptChanged.length) {
        warnings.push({
          code: 'allowlisted_script_changed',
          severity: 'action',
          title: 'A script an allowed command runs was changed',
          detail: `${latestJob.scriptChanged.join(', ')}: a shell job runs this file, so read its diff before accepting.`,
        });
      }
      if (latestJob.changedFilesError) {
        warnings.push({
          code: 'change_detection_limited',
          severity: 'action',
          title: 'File change detection was limited',
          detail: 'The app could not compare the worktree reliably, so “no files changed” cannot be proven.',
        });
      }
      if (latestJob.unrestricted) {
        warnings.push({
          code: 'unrestricted',
          severity: 'action',
          title: 'Unrestricted worker',
          detail: 'This worker ran outside the normal sandbox; file attribution may be incomplete.',
        });
      }
      if (latestJob.policyViolation) {
        warnings.push({
          code: 'policy_violation',
          severity: 'critical',
          title: 'A read job modified the project',
          detail: (latestJob.policyViolation.files || []).join(', ') || 'Review the changed files.',
        });
      }
      if (latestJob.unexpectedChange) {
        warnings.push({
          code: 'unexpected_change',
          severity: 'action',
          title: 'Unattributed changes were detected',
          detail: `${(latestJob.unexpectedChange.files || []).length} path(s), ${latestJob.unexpectedChange.confidence} confidence.`,
        });
      }
      if (latestJob.reportedStatus) {
        warnings.push({
          code: 'worker_reported',
          severity: latestJob.reportedStatus === 'blocked' ? 'critical' : 'action',
          title: `Worker reported ${latestJob.reportedStatus}`,
          detail: latestJob.summary || 'See the job result.',
        });
      }
      if (latestJob.state === 'no_changes') {
        warnings.push({
          code: 'no_changes',
          severity: 'action',
          title: 'Worker changed no files',
          detail: 'A successful exit does not prove the intended result exists.',
        });
      }
      if (latestJob.state === 'no_output') {
        warnings.push({
          code: 'no_output',
          severity: 'critical',
          title: 'Worker returned no output',
          detail: 'There is no reported result to verify.',
        });
      }
      if (BLOCKING_JOB_STATES.has(latestJob.state)) {
        warnings.push({
          code: 'job_failed',
          severity: 'critical',
          title: 'Latest job did not finish successfully',
          detail: latestJob.error || latestJob.summary || `State: ${latestJob.state}`,
        });
      }
      const validators = latestJob.validators || [];
      const failedValidators = validators.filter((validator) => validator.exitCode !== undefined && validator.exitCode !== 0);
      if (failedValidators.length) {
        warnings.push({
          code: 'validator_failed',
          severity: 'critical',
          title: 'A validator failed',
          detail: failedValidators.map((validator) => `${validator.name} exited ${validator.exitCode}`).join(', '),
        });
      }
    }
    if (!task.acceptanceCriteria.length) {
      warnings.push({
        code: 'no_acceptance_criteria',
        severity: 'info',
        title: 'No acceptance criteria recorded',
        detail: 'Acceptance needs a short completion note describing what you verified.',
      });
    }
    return {
      status,
      reason,
      nextAction,
      dependencies,
      incompleteDependencies: incomplete,
      active,
      latest,
      latestJob,
      activeJob,
      warnings,
    };
  }

  function view(task) {
    const derived = derive(task);
    const linked = linkedJobs(task);
    const latestEvent = [...events].reverse().find((event) => event.taskId === task.id) || null;
    const workerJob = derived.activeJob || derived.latestJob || (linked.length ? jobSummary(linked[linked.length - 1]) : null);
    const resultReadAt = linked.reduce((latest, job) => (Number.isFinite(job.resultReadAt) && job.resultReadAt > latest ? job.resultReadAt : latest), 0);
    return {
      id: task.id,
      projectId: task.projectId,
      title: task.title,
      description: task.description,
      acceptanceCriteria: [...task.acceptanceCriteria],
      ...(task.planStep ? { planStep: task.planStep } : {}),
      dependencyIds: [...task.dependencyIds],
      dependencies: derived.dependencies,
      linkedJobIds: [...task.linkedJobIds],
      linkedJobCount: task.linkedJobIds.length,
      jobs: linked.map(jobSummary).filter(Boolean).sort((a, b) => (a.startedAt || 0) - (b.startedAt || 0)),
      latestJob: derived.latestJob,
      activeJob: derived.activeJob,
      worker: workerJob ? workerJob.worker : null,
      status: derived.status,
      reason: derived.reason,
      nextAction: derived.nextAction,
      blockedBy: derived.incompleteDependencies.map((dependency) => ({
        id: dependency.id,
        title: dependency.title,
        ...(dependency.missing ? { missing: true } : {}),
      })),
      warnings: derived.warnings,
      review: {
        ...task.review,
        evidence: task.review.evidence.map((entry) => ({ ...entry })),
      },
      resultReadAt: resultReadAt || null,
      ...(task.manualBlocked ? { manualBlocked: { ...task.manualBlocked } } : {}),
      ...(task.reassessment ? { reassessment: { ...task.reassessment } } : {}),
      ...(task.archivedAt ? { archivedAt: task.archivedAt } : {}),
      archived: !!task.archivedAt,
      createdAt: task.createdAt,
      updatedAt: task.updatedAt,
      ...(latestEvent ? {
        lastEvent: {
          id: latestEvent.id,
          type: latestEvent.type,
          at: latestEvent.at,
          ...(latestEvent.text ? { text: latestEvent.text } : {}),
          ...(latestEvent.jobId ? { jobId: latestEvent.jobId } : {}),
        },
      } : {}),
    };
  }

  function find(id) {
    if (typeof id !== 'string' || !TASK_ID_RE.test(id)) return null;
    return tasks.find((task) => task.id === id) || null;
  }

  function taskIdForJob(jobId) {
    const owner = tasks.find((task) => task.linkedJobIds.includes(jobId));
    return owner ? owner.id : null;
  }

  function rawDependencies(value) {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.length > MAX_DEPENDENCIES || value.some((id) => typeof id !== 'string' || !TASK_ID_RE.test(id))) {
      throw new Error('dependencies must be task ids from this project');
    }
    return textList(value, MAX_DEPENDENCIES, 40);
  }

  function dependencyError(dependencyIds, selfId) {
    if (dependencyIds.length > MAX_DEPENDENCIES) return 'at most 20 dependencies are allowed';
    if (selfId && dependencyIds.includes(selfId)) return 'a task cannot depend on itself';
    for (const dependencyId of dependencyIds) {
      if (!find(dependencyId)) return `unknown dependency: ${dependencyId}`;
    }
    const graph = new Map(tasks.map((task) => [task.id, [...task.dependencyIds]]));
    if (selfId) graph.set(selfId, [...dependencyIds]);
    else if (dependencyIds.length) {
      const synthetic = '__new_task__';
      graph.set(synthetic, dependencyIds);
      selfId = synthetic;
    }
    const visiting = new Set();
    const visited = new Set();
    let cycle = null;
    const walk = (id) => {
      if (visiting.has(id)) {
        cycle = id;
        return;
      }
      if (visited.has(id) || cycle) return;
      visiting.add(id);
      for (const next of graph.get(id) || []) walk(next);
      visiting.delete(id);
      visited.add(id);
    };
    walk(selfId);
    if (cycle) return 'dependency cycle rejected';
    return null;
  }

  function syncJobs(nextJobs = []) {
    jobsById = new Map((Array.isArray(nextJobs) ? nextJobs : []).filter((job) => job && JOB_ID_RE.test(job.id || '')).map((job) => [job.id, job]));
    if (!loaded) return false;
    let changed = false;
    for (const task of tasks) {
      if (task.archivedAt) continue;
      for (const job of jobsById.values()) {
        if (job.taskId !== task.id || task.linkedJobIds.includes(job.id)) continue;
        if (task.review.state === 'accepted' || task.manualBlocked) continue;
        const owner = taskIdForJob(job.id);
        if (owner && owner !== task.id) continue;
        task.linkedJobIds = [...task.linkedJobIds, job.id].slice(-MAX_LINKED_JOBS);
        task.updatedAt = now();
        record('job_linked', task, { jobId: job.id, text: `Linked ${job.worker || 'worker'} job ${job.id}.` });
        changed = true;
      }
    }
    if (changed) { save(); notifyChanged(); }
    return changed;
  }

  function open(nextProject, nextJobs = []) {
    if (!nextProject || typeof nextProject !== 'object' || !nextProject.path || !nextProject.id) {
      projectId = null;
      projectPath = null;
      tasks = [];
      events = [];
      jobsById = new Map();
      loaded = false;
      return;
    }
    projectId = str(nextProject.id, 100);
    projectPath = str(nextProject.path, 2000);
    tasks = [];
    events = [];
    loaded = true;
    // Missing or corrupt means an empty board; a corrupt file is kept aside first.
    const raw = readJsonKeep(taskFile(), fs, log);
    if (raw && Array.isArray(raw.tasks)) {
      const seen = new Set();
      for (const candidate of raw.tasks.slice(-maxTasks)) {
        const task = normalizeTask(candidate, projectId);
        if (task && !seen.has(task.id)) { seen.add(task.id); tasks.push(task); }
      }
    }
    try {
      const raw = JSON.parse(fs.readFileSync(journalFile(), 'utf8'));
      if (raw && Array.isArray(raw.events)) {
        events = raw.events.filter((event) => event && typeof event.id === 'string' && typeof event.taskId === 'string').slice(-MAX_EVENTS);
      }
    } catch { /* journal is explanatory, not authoritative */ }
    syncJobs(nextJobs);
  }

  function create(input = {}) {
    if (!loaded || !projectPath) throw new Error('no project is open');
    if (tasks.length >= maxTasks) throw new Error(`task limit reached (${maxTasks})`);
    const title = str(input.title, MAX_TITLE);
    if (!title) throw new Error('title must be 1 to 200 characters');
    const description = longText(input.description, MAX_TEXT);
    const acceptanceCriteria = textList(input.acceptanceCriteria, MAX_CRITERIA, MAX_CRITERION);
    const dependencyIds = rawDependencies(input.dependencyIds);
    const depError = dependencyError(dependencyIds, null);
    if (depError) throw new Error(depError);
    const id = newId('tsk', randomBytes);
    if (find(id)) throw new Error('task id collision');
    const at = now();
    const task = {
      schemaVersion: SCHEMA_VERSION,
      id,
      projectId,
      title,
      description,
      acceptanceCriteria,
      ...(str(input.planStep, MAX_TITLE) ? { planStep: str(input.planStep, MAX_TITLE) } : {}),
      dependencyIds,
      linkedJobIds: [],
      manualBlocked: null,
      reassessment: null,
      review: normalizeReview({ state: 'pending' }, at),
      createdAt: at,
      updatedAt: at,
    };
    tasks = [...tasks, task];
    save();
    record('created', task, { text: 'Task created.' });
    notifyChanged();
    return view(task);
  }

  function update(id, patch = {}) {
    const task = find(id);
    if (!task) throw new Error('unknown task');
    if (task.archivedAt) throw new Error('archived tasks cannot be edited');
    if (!patch || typeof patch !== 'object') throw new Error('invalid task update');
    const changed = [];
    if (patch.title !== undefined) {
      const title = str(patch.title, MAX_TITLE);
      if (!title) throw new Error('title must be 1 to 200 characters');
      if (title !== task.title) { task.title = title; changed.push('title'); }
    }
    if (patch.description !== undefined) {
      const description = longText(patch.description, MAX_TEXT);
      if (description !== task.description) { task.description = description; changed.push('description'); }
    }
    if (patch.acceptanceCriteria !== undefined) {
      const criteria = textList(patch.acceptanceCriteria, MAX_CRITERIA, MAX_CRITERION);
      if (JSON.stringify(criteria) !== JSON.stringify(task.acceptanceCriteria)) {
        task.acceptanceCriteria = criteria;
        changed.push('acceptanceCriteria');
      }
    }
    if (patch.planStep !== undefined) {
      const planStep = str(patch.planStep, MAX_TITLE);
      if (planStep !== (task.planStep || '')) {
        if (planStep) task.planStep = planStep;
        else delete task.planStep;
        changed.push('planStep');
      }
    }
    if (patch.dependencyIds !== undefined) {
      const dependencyIds = rawDependencies(patch.dependencyIds);
      const depError = dependencyError(dependencyIds, task.id);
      if (depError) throw new Error(depError);
      if (JSON.stringify(dependencyIds) !== JSON.stringify(task.dependencyIds)) {
        task.dependencyIds = dependencyIds;
        changed.push('dependencyIds');
      }
    }
    if (!changed.length) return view(task);
    task.updatedAt = now();
    save();
    record('updated', task, { text: `Updated ${changed.join(', ')}.` });
    notifyChanged();
    return view(task);
  }

  function linkJob(taskId, jobId, source = 'attach') {
    const task = find(taskId);
    if (!task) throw new Error('unknown task');
    if (!JOB_ID_RE.test(jobId || '')) throw new Error('invalid job id');
    if (task.archivedAt) throw new Error('archived tasks cannot accept jobs');
    if (task.review.state === 'accepted') throw new Error('completed tasks cannot accept jobs; reopen it first');
    if (task.linkedJobIds.includes(jobId)) return view(task);
    const owner = taskIdForJob(jobId);
    if (owner && owner !== taskId) throw new Error('job is already linked to another task');
    const job = jobsById.get(jobId);
    if (job && job.taskId && job.taskId !== taskId) throw new Error('job is already linked to another task');
    task.linkedJobIds = [...task.linkedJobIds, jobId].slice(-MAX_LINKED_JOBS);
    task.updatedAt = now();
    save();
    record('job_linked', task, { jobId, text: `Linked job ${jobId}${source === 'attach' ? ' from Jobs' : ''}.` });
    notifyChanged();
    return view(task);
  }

  function validateDelegation(taskId) {
    const task = find(taskId);
    if (!task) return { ok: false, error: 'unknown task' };
    if (task.archivedAt) return { ok: false, error: 'task is archived' };
    if (task.review.state === 'accepted') return { ok: false, error: 'task is completed; reopen it before delegating more work' };
    if (task.manualBlocked) {
      return { ok: false, error: `task is blocked: ${task.manualBlocked.reason}`, blocking: [] };
    }
    const blocking = dependencyViews(task).filter((dependency) => dependency.status !== 'completed' || dependency.missing);
    if (blocking.length) {
      return {
        ok: false,
        error: `task dependencies are incomplete: ${blocking.map((dependency) => `${dependency.id} (${dependency.title})`).join(', ')}`,
        blocking: blocking.map((dependency) => ({ id: dependency.id, title: dependency.title, missing: !!dependency.missing })),
      };
    }
    return { ok: true, task: view(task) };
  }

  function evidenceFor(task) {
    return linkedJobs(task)
      .filter((job) => FINAL_JOB_STATES.has(job.state))
      .sort((a, b) => (num(a.endedAt, 0) - num(b.endedAt, 0)))
      .slice(-MAX_EVIDENCE)
      .map((job) => normalizeEvidence({
        jobId: job.id,
        worker: job.worker,
        state: job.state,
        endedAt: job.endedAt,
        summary: job.summary,
        changedFiles: job.changedFiles,
        outOfScope: job.outOfScope,
        scriptChanged: job.scriptChanged,
        changedFilesError: job.changedFilesError,
        unrestricted: job.unrestricted,
      }))
      .filter(Boolean);
  }

  function accept(id, input = {}) {
    const task = find(id);
    if (!task) throw new Error('unknown task');
    if (task.archivedAt) throw new Error('archived tasks cannot be reviewed');
    if (task.review.state === 'accepted') throw new Error('task is already accepted');
    if (activeJobs(task).length) throw new Error('cannot accept while a job is running');
    const evidence = evidenceFor(task);
    if (!evidence.length) throw new Error('no finished job evidence to accept');
    const derived = derive(task);
    const note = str(input.note, MAX_NOTE);
    const limitations = str(input.limitations, MAX_NOTE);
    const warnings = derived.warnings.filter((warning) => warning.code !== 'no_acceptance_criteria');
    if ((warnings.length || !task.acceptanceCriteria.length) && !note) {
      throw new Error('a completion note is required when warnings exist or acceptance criteria are missing');
    }
    const at = now();
    task.review = {
      state: 'accepted',
      reviewedBy: str(input.reviewer, 80) || 'the user',
      reviewedAt: at,
      acceptedAt: at,
      note,
      ...(limitations ? { acceptedLimitations: limitations } : {}),
      evidence,
      createdAt: task.review.createdAt,
    };
    task.reassessment = null;
    task.updatedAt = at;
    save();
    record('review_accepted', task, { text: note || 'Result accepted.' });
    notifyChanged();
    // 3.1.5: the app ticks the plan line; the result tells Cortex whether it still has to. Not persisted.
    let tick = null;
    if (onAccept) {
      try { tick = onAccept({ planStep: task.planStep, jobs: linkedJobs(task) }); } catch { tick = { planTicked: false, why: 'plan.md unreadable' }; }
    }
    return tick ? { ...view(task), planTicked: tick.planTicked, ...(tick.why ? { planTickWhy: tick.why } : {}) } : view(task);
  }

  function requestChanges(id, input = {}) {
    const task = find(id);
    if (!task) throw new Error('unknown task');
    if (task.archivedAt) throw new Error('archived tasks cannot be reviewed');
    if (task.review.state === 'accepted') throw new Error('completed tasks must be reopened before requesting changes');
    if (activeJobs(task).length) throw new Error('wait for the running job before requesting changes');
    const reason = str(input.reason, MAX_NOTE);
    if (!reason) throw new Error('a reason is required');
    const at = now();
    const previousAcceptedAt = task.review.acceptedAt;
    task.review = {
      state: 'changes_requested',
      reviewedBy: str(input.reviewer, 80) || 'the user',
      reviewedAt: at,
      note: reason,
      evidence: evidenceFor(task),
      createdAt: task.review.createdAt,
      ...(previousAcceptedAt ? { previousAcceptedAt } : {}),
    };
    task.manualBlocked = null;
    task.reassessment = null;
    task.updatedAt = at;
    save();
    record('changes_requested', task, { text: reason });
    notifyChanged();
    return view(task);
  }

  function markBlocked(id, input = {}) {
    const task = find(id);
    if (!task) throw new Error('unknown task');
    if (task.archivedAt) throw new Error('archived tasks cannot be reviewed');
    if (task.review.state === 'accepted') throw new Error('completed tasks are already finished');
    if (activeJobs(task).length) throw new Error('cancel or wait for the running job before marking the task blocked');
    const reason = str(input.reason, MAX_NOTE);
    if (!reason) throw new Error('a blocker reason is required');
    const at = now();
    task.manualBlocked = { reason, at, by: str(input.reviewer, 80) || 'the user' };
    task.updatedAt = at;
    save();
    record('marked_blocked', task, { text: reason });
    notifyChanged();
    return view(task);
  }

  function reopen(id, input = {}) {
    const task = find(id);
    if (!task) throw new Error('unknown task');
    if (activeJobs(task).length) throw new Error('wait for the running job before reopening the task');
    const at = now();
    const previousAcceptedAt = task.review.acceptedAt;
    task.review = {
      ...task.review,
      state: 'reopened',
      reviewedBy: str(input.reviewer, 80) || 'the user',
      reviewedAt: at,
      note: str(input.reason, MAX_NOTE) || 'Task reopened.',
      ...(previousAcceptedAt ? { previousAcceptedAt } : {}),
      evidence: task.review.evidence,
      createdAt: task.review.createdAt,
    };
    delete task.review.acceptedAt;
    task.review.state = 'reopened';
    task.manualBlocked = null;
    task.reassessment = null;
    task.updatedAt = at;
    for (const dependent of tasks) {
      if (!dependent.dependencyIds.includes(task.id) || dependent.archivedAt) continue;
      if (!hasStarted(dependent)) continue;
      dependent.reassessment = {
        at,
        reason: `Prerequisite “${task.title}” was reopened. Reassess this result against the new context.`,
        dependencyId: task.id,
      };
      dependent.updatedAt = at;
      record('reassessment', dependent, {
        dependencyId: task.id,
        text: `Flagged after prerequisite “${task.title}” reopened.`,
      });
    }
    save();
    record('reopened', task, { text: str(input.reason, MAX_NOTE) || 'Task reopened.' });
    notifyChanged();
    return view(task);
  }

  function archive(id) {
    const task = find(id);
    if (!task) throw new Error('unknown task');
    if (task.archivedAt) return view(task);
    if (task.review.state !== 'accepted' || !Number.isFinite(task.review.acceptedAt)) {
      throw new Error('only a completed task can be archived');
    }
    if (activeJobs(task).length) throw new Error('wait for the running job before archiving');
    const at = now();
    task.archivedAt = at;
    task.updatedAt = at;
    save();
    record('archived', task, { text: 'Archived; job evidence retained.' });
    notifyChanged();
    return view(task);
  }

  function list(filter = {}) {
    const includeArchived = filter && filter.includeArchived === true;
    const status = filter && STATUSES.has(filter.status) ? filter.status : null;
    return tasks
      .filter((task) => includeArchived || !task.archivedAt)
      .map(view)
      .filter((task) => !status || task.status === status)
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  function summary() {
    const counts = { ready: 0, running: 0, blocked: 0, awaiting_review: 0, completed: 0, total: 0 };
    let archived = 0;
    for (const task of tasks) {
      if (task.archivedAt) { archived += 1; continue; }
      const derived = derive(task);
      counts[derived.status] += 1;
      counts.total += 1;
    }
    return { ...counts, archived };
  }

  function recent(limit = 12) {
    const max = Math.max(1, Math.min(50, Number.isFinite(limit) ? Math.floor(limit) : 12));
    return [...events].reverse().slice(0, max).map((event) => ({ ...event }));
  }

  function get(id) {
    const task = find(id);
    return task ? view(task) : null;
  }

  if (project) open(project, jobs);

  return {
    open,
    create,
    update,
    linkJob,
    validateDelegation,
    syncJobs,
    accept,
    requestChanges,
    markBlocked,
    reopen,
    archive,
    get,
    list,
    summary,
    recent,
    get projectId() { return projectId; },
    get projectPath() { return projectPath; },
    get file() { return taskFile(); },
    get journalFile() { return journalFile(); },
    get loaded() { return loaded; },
    get taskCount() { return tasks.length; },
  };
}

module.exports = {
  SCHEMA_VERSION,
  MAX_TASKS,
  MAX_EVENTS,
  TASK_ID_RE,
  STATUSES,
  REVIEW_STATES,
  FINAL_JOB_STATES,
  createTaskStore,
  normalizeTask,
};

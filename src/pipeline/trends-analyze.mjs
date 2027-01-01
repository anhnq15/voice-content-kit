import { stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createGateway, GatewayError, parsePlanText } from '../adapters/ai.mjs';
import { DEFAULT_FAILOVER_ALLOWLIST, resolveAiAccountProfiles, tokenFor } from '../config/index.mjs';
import { CONFIG_STOP_ERRORS, evaluateAttempt, pending, sleep } from '../services/attempts.mjs';
import { CliError, generateRequestId } from '../services/cli-v1.mjs';
import { guidanceText, selectGuidance, TOPIC_STAGES } from '../services/guidance.mjs';
import { json, sha256 } from '../services/files.mjs';
import { computePayloadDigest, createRequestIndex } from '../services/requests.mjs';
import { parseAudience, parseTopicGroups } from '../services/trends/channel.mjs';
import { readEvidence } from '../services/trends/evidence-store.mjs';
import { readInput } from '../services/trends/input.mjs';
import { buildPrompt, outputSchema } from '../services/trends/prompt.mjs';
import { checkReport, readReport, topicCount, writeReport } from '../services/trends/report-store.mjs';
import { matches } from '../services/trends/scoring.mjs';
import { staleSkillCopies } from '../services/trends/skill-install.mjs';
import { selectAiCandidates } from './generate.mjs';

const MAX_TOPICS = 15; // per group, from trend-report.v1
const HEADER_ID = /^[A-Za-z0-9_-]{1,128}$/;
const DOWNGRADED = 'research_downgraded';
const TRUNCATED = 'report_text_truncated';
const GUIDANCE_TRUNCATED = 'guidance_truncated';
// Ceilings for text the agent writes; the report schema stays equal to the Studio copy, so they live here.
const MAX_WARNINGS = 10;
const MAX_ANGLES = 5;
const LIMITS = { code: 64, message: 300, angle: 200, title: 300, source: 100 }; // 64 is the schema's own limit

const reportInvalid = (error) => new CliError('trend_report_invalid', `Trend report rejected: ${error.message.slice(0, 1500)}`);

/**
 * Result of an attempt the Gateway already holds, without starting another run.
 * With `recovery` (a research run) the attempt is polled until it ends or the deadline passes.
 */
async function recoverText(gateway, { profile, token, attemptId, signal, reconcile, allowlist, recovery }) {
  // `settled`: a known terminal state that will never hold an answer, so a retry may run a new attempt.
  const fail = (code, message, uncertain = true, settled = false) => Object.assign(
    new GatewayError(code, message, { uncertain }), { settled },
  );
  const read = () => gateway.lookupAttempt({
    attemptId, profile, token, signal, timeoutSeconds: reconcile.lookupTimeoutSeconds,
  });
  let lookup = read;
  let policy = reconcile;
  let keepAlive;
  if (recovery) {
    let seen = { state: 'accepted' };
    let missing = 0;
    // A failed lookup proves nothing, so the last known record stands in until the deadline.
    lookup = async () => {
      const found = await read();
      // Repeated 404s come from a Gateway that answers and holds no such attempt: nothing to wait for.
      missing = found.status === 404 ? missing + 1 : 0;
      if (found.found) {
        seen = found.attempt;
        if (!pending(seen)) return found;
      }
      const over = Date.now() >= recovery.deadline || (missing > 0 && missing >= reconcile.lookupPollAttempts);
      return over ? { found: false } : { found: true, attempt: seen };
    };
    policy = { ...reconcile, lookupPollAttempts: Infinity, lookupPollIntervalMs: recovery.intervalMs };
    // `sleep` does not hold the process open, and between two polls nothing else may.
    keepAlive = setInterval(() => {}, 60_000);
  }
  let result;
  try {
    const first = await lookup();
    if (!first.found) throw fail('reconcile_pending', `Gateway attempt ${attemptId} cannot be read yet; retry with the same request ID`);
    result = await evaluateAttempt(first.attempt, { lookup, policy, allowlist, signal });
  } finally {
    clearInterval(keepAlive);
  }
  const { outcome, code, text, record } = result;
  if (outcome === 'completed_text') return text;
  const message = `Gateway attempt ${attemptId} is ${record.state}: ${code}`;
  if (outcome !== 'hold_unknown') throw fail(code, message, false);
  if (code === 'reconcile_pending') throw fail(code, `${message}; retry with the same request ID`);
  throw fail(code, message, true, record.state === 'completed');
}

async function dispatch(gateway, call) {
  for (let busy = 0; ; busy++) {
    try {
      const result = await gateway(call);
      if (!result.replay) return result.text;
      break; // A replay carries the state only; the text comes from the attempt.
    } catch (error) {
      if (!(error instanceof GatewayError)) throw error;
      // As in generation, a timeout or an attempt conflict never proves that nothing is still running.
      if ((error.code === 'timeout' && !error.uncertain) || error.code === 'attempt_conflict') {
        error.uncertain = true;
        throw error;
      }
      if (error.code === 'busy' && busy < call.reconcile.busyRetries) {
        await sleep(call.reconcile.busyRetryDelayMs, call.signal);
        continue;
      }
      if (!error.uncertain || call.signal?.aborted) throw error;
      break;
    }
  }
  return recoverText(gateway, call);
}

// Symbols that name a different thing are spelled out, so C++, C# and .NET do not share a topicKey.
const slug = (text) => text.replaceAll('+', '-plus').replaceAll('#', '-sharp')
  .replace(/(?<![\p{L}\p{M}\p{N}.])\.(?=\p{L})/gu, 'dot-').normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/gi, 'd').toLowerCase()
  .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 100) || sha256(text).slice(0, 12);

/** Fill the fields Voice Kit owns, then check the answer before any of it is trusted. */
function parseAnswer(text, evidence, owned) {
  const report = parsePlanText(text);
  Object.assign(report, owned.fields);
  if (!Array.isArray(report.warnings)) throw new Error('report/warnings must be an array');
  let truncated = false;
  const cut = (value, max) => {
    if (typeof value !== 'string' || value.length <= max) return value;
    const chars = Array.from(value);
    if (chars.length <= max) return value;
    truncated = true;
    return chars.slice(0, max).join('');
  };
  const cutList = (list, max) => {
    if (list.length <= max) return list;
    truncated = true;
    return list.slice(0, max);
  };
  const cutFields = (item, names) => {
    for (const name of names) if (item && Object.hasOwn(item, name)) item[name] = cut(item[name], LIMITS[name]);
  };
  const agentWarnings = cutList(report.warnings.map((warning) => Object.fromEntries(
    Object.entries(warning ?? {}).filter(([, value]) => value !== null),
  )).filter((warning) => ![DOWNGRADED, TRUNCATED, GUIDANCE_TRUNCATED].includes(warning.code)), MAX_WARNINGS); // only Voice Kit reports its own codes
  for (const warning of agentWarnings) cutFields(warning, ['code', 'message', 'source']);
  let count = 0;
  for (const topic of (Array.isArray(report.groups) ? report.groups : []).flatMap((group) => group?.topics ?? [])) {
    topic.topicId = `tp_${String(++count).padStart(3, '0')}`;
    topic.pinned = false;
    // Strict structured output writes null for a ref that does not apply.
    for (const item of Array.isArray(topic.evidence) ? topic.evidence : []) {
      if (item?.ref === null) delete item.ref;
      cutFields(item, ['title', 'source']);
    }
    if (Array.isArray(topic.suggestedAngles)) {
      topic.suggestedAngles = cutList(topic.suggestedAngles, MAX_ANGLES).map((angle) => cut(angle, LIMITS.angle));
    }
  }
  report.warnings = [...agentWarnings, ...owned.warnings, ...(truncated ? [{ code: TRUNCATED }] : [])];
  checkReport(report, evidence);
  for (const group of report.groups) {
    if (group.topics.some((topic) => !topic.topicKey.startsWith(`${group.topicGroup}/`))) {
      throw new Error(`a topicKey in ${group.topicGroup} belongs to another group`);
    }
  }
  const signals = new Map(evidence.signals.map((signal) => [signal.ref, signal]));
  for (const item of report.groups.flatMap((group) => group.topics).flatMap((topic) => topic.evidence)) {
    if (item.origin === 'operator') throw new Error('operator evidence is reserved for pinned topics');
    if (typeof item.url === 'string' && !/^https?:\/\//i.test(item.url)) {
      throw new Error('an evidence URL must start with http:// or https://');
    }
    if (item.origin === 'signal') {
      // Source and link come from the bundle, so the agent cannot point a signal elsewhere.
      const { source, url } = signals.get(item.ref);
      item.source = source;
      item.url = /^https?:\/\//i.test(url ?? '') ? url : null;
    }
  }
  return report;
}

/** The topic a pin adds when the report has none for it. */
function pinnedTopic(pin, known = []) {
  const topicGroup = pin.topicKey ? pin.topicKey.split('/')[0] : pin.topicGroup;
  const topicKey = pin.topicKey ?? `${topicGroup}/${slug(pin.keyword)}`;
  const old = known.find((topic) => topic.topicKey === topicKey);
  const name = pin.keyword ?? (topicKey.split('/')[1].replaceAll('-', ' ').trim().slice(0, 120) || topicKey);
  return {
    topicGroup,
    topic: {
      topicKey,
      label: old?.label ?? name,
      keywords: old?.keywords ?? [name],
      score: 0,
      confidence: 'low',
      summary: 'Chủ đề được ghim, chưa có tín hiệu trong gói bằng chứng.',
      suggestedAngles: [],
      evidence: [{ origin: 'operator', source: 'operator', title: 'Người vận hành ghim' }],
      pinned: true,
    },
  };
}

const blockedBy = (items, group, topic) => items.some((item) => item.action === 'block' && matches(item, group, topic));

/** Refuse, before any AI run, more pins than a group of the report can hold. */
function assertPinsFit(items, previous) {
  const known = previous?.groups.flatMap((group) => group.topics);
  const keys = new Map();
  for (const pin of items.filter((item) => item.action === 'pin')) {
    const { topicGroup, topic } = pinnedTopic(pin, known);
    if (blockedBy(items, topicGroup, topic)) continue;
    keys.set(topicGroup, (keys.get(topicGroup) ?? new Set()).add(topic.topicKey));
    if (keys.get(topicGroup).size > MAX_TOPICS) {
      throw new CliError('invalid_arguments', `--overrides pins more than ${MAX_TOPICS} topics in ${topicGroup}`, { exitCode: 2 });
    }
  }
}

/** Block, pin, channel group and confidence rules. A block wins over a pin; a pin stays whatever its group is. */
function applyRules(report, items, previous, topicGroups) {
  const pins = items.filter((item) => item.action === 'pin');
  if (topicGroups) {
    for (const group of report.groups.filter((item) => !topicGroups.includes(item.topicGroup))) {
      const kept = group.topics.filter((topic) => pins.some((item) => matches(item, group.topicGroup, topic)));
      report.droppedOffNiche += group.topics.length - kept.length;
      group.topics = kept;
    }
    report.groups = report.groups.filter((group) => group.topics.length || topicGroups.includes(group.topicGroup));
  }
  for (const group of report.groups) {
    group.topics = group.topics.filter((topic) => !blockedBy(items, group.topicGroup, topic));
    for (const topic of group.topics) {
      topic.pinned = pins.some((item) => matches(item, group.topicGroup, topic));
      if (topic.evidence.every((item) => item.origin === 'agent_web')) topic.confidence = 'low';
    }
  }
  const known = previous?.groups.flatMap((group) => group.topics);
  let added = 0;
  for (const pin of pins) {
    const { topicGroup, topic } = pinnedTopic(pin, known);
    let group = report.groups.find((item) => item.topicGroup === topicGroup);
    if (group?.topics.some((item) => matches(pin, topicGroup, item)) || blockedBy(items, topicGroup, topic)) continue;
    const sameKey = group?.topics.find((item) => item.topicKey === topic.topicKey);
    if (sameKey) {
      sameKey.pinned = true;
      continue;
    }
    if (!group) report.groups.push(group = { topicGroup, topics: [] });
    if (group.topics.length >= MAX_TOPICS) {
      // Drop the weakest topic that no pin depends on; assertPinsFit guarantees there is one.
      const spare = group.topics.filter((item) => pins.every((other) => !matches(other, topicGroup, item)
        || group.topics.some((twin) => twin !== item && matches(other, topicGroup, twin))))
        .sort((a, b) => a.pinned - b.pinned || a.score - b.score)[0];
      group.topics.splice(group.topics.indexOf(spare), 1);
    }
    group.topics.push({ topicId: `tp_pin_${String(++added).padStart(3, '0')}`, ...topic });
  }
  return report;
}

/** Refuse, before any AI run, a research workspace that lacks the evidence copy or the current skill. */
async function assertWorkspaceReady(config, path, evidenceId) {
  const workspace = resolve(config.cwd, path);
  const evidenceFile = join(workspace, 'evidence', `${evidenceId}.json`);
  const hasEvidence = await stat(evidenceFile).then((info) => info.isFile(), () => false);
  const missing = [
    ...(hasEvidence ? [] : [evidenceFile]),
    ...await staleSkillCopies(workspace),
  ];
  if (!missing.length) return;
  throw new CliError('trend_research_workspace_not_ready',
    `Research workspace is not ready, missing or out of date: ${missing.join(', ')}`,
    { exitCode: 3, details: { workspace, missing } });
}

/**
 * Send one evidence bundle to the research agent behind the Gateway and store the trend report.
 * The gateway workspace of the AI profile must hold the skill and `evidence/<evidenceId>.json`.
 */
export async function analyzeTrends(config, options = {}, dependencies = {}) {
  const { evidenceId, requestId = generateRequestId(), correlationId, signal, onEvent } = options;
  const store = { dir: config.paths.trendsDir };
  const evidence = await readEvidence(evidenceId, store).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
    throw new CliError('trend_evidence_not_found', `Evidence bundle ${evidenceId} not found`, { exitCode: 3 });
  });
  const overrides = options.overrides
    ? await readInput(config, options.overrides, 'trend-overrides/v1', '--overrides')
    : undefined;
  const items = overrides?.items ?? [];
  const { aiAccountPolicy, researchMode, timeoutSeconds } = options;
  if (researchMode !== undefined && !['preferred', 'required', 'evidence_only'].includes(researchMode)) {
    throw new CliError('invalid_arguments', '--research-mode must be preferred, required, or evidence_only', { exitCode: 2 });
  }
  if (timeoutSeconds !== undefined && (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 120 || timeoutSeconds > 1800)) {
    throw new CliError('invalid_arguments', '--timeout-seconds must be an integer between 120 and 1800', { exitCode: 2 });
  }
  const topicGroups = options.topicGroup === undefined ? undefined : parseTopicGroups(options.topicGroup);
  const audience = options.audience === undefined ? undefined : parseAudience(options.audience);
  const effectiveResearchMode = researchMode ?? config.trends.research;
  const guidance = options.guidance ? guidanceText(options.guidance.byStage, TOPIC_STAGES) : '';
  const guidanceWarnings = options.guidance && selectGuidance(options.guidance.byStage, TOPIC_STAGES).truncated
    ? [{ code: GUIDANCE_TRUNCATED }] : [];
  const selected = aiAccountPolicy && resolveAiAccountProfiles(config, aiAccountPolicy);
  const gateway = createGateway(dependencies.fetch);
  const reconcile = config.aiRouting.reconcile;

  return createRequestIndex(config.paths.runsDir).withRequest({
    requestId,
    command: 'trends-analyze',
    payload: {
      evidenceId,
      overridesDigest: overrides && computePayloadDigest('trend-overrides', overrides),
      previousReport: options.previousReport,
      ...(options.guidance && { guidanceDigest: options.guidance.digest }),
      ...(aiAccountPolicy && { aiAccountPolicy }),
      ...(researchMode !== undefined && { researchMode }),
      ...(timeoutSeconds !== undefined && { timeoutSeconds }),
      ...(topicGroups && { topicGroups }),
      ...(audience && { audience }),
    },
    correlationId,
    signal,
  }, async ({ record, reused, updateState }) => {
    const trendReportId = `tr_${record.runId}`;
    const summary = (report, digest = sha256(json(report))) => ({
      trendReportId,
      digest,
      validUntilUtc: report.validUntilUtc,
      researchMode: report.researchMode,
      topicCount: topicCount(report),
      warnings: report.warnings,
    });
    // A report already on disk is the answer of this request, even after a crash before the state update.
    if (reused) {
      const existing = await readReport(trendReportId, store).catch((error) => {
        if (error.code !== 'not_found') throw error;
        return null;
      });
      if (existing) {
        await updateState('completed', { trendReportId });
        return summary(existing);
      }
    }

    // The report carried over is fixed by the first call, so a retry sends the same prompt.
    const previousId = record.previousReportId !== undefined ? record.previousReportId : options.previousReport;
    // A bare `latest` with no report yet means there is nothing to carry over.
    const previous = previousId ? await readReport(previousId, store).catch((error) => {
      if (error.code === 'not_found' && previousId === 'latest') return undefined;
      throw error;
    }) : undefined;
    assertPinsFit(items, previous);
    if (options.researchWorkspace) await assertWorkspaceReady(config, options.researchWorkspace, evidenceId);

    let candidates = (selected ?? await selectAiCandidates(config, signal))
      .filter((item) => item.transport === 'ai-cli-wrapper')
      .map((item) => (timeoutSeconds !== undefined ? { ...item, timeoutSeconds } : item));
    if (!candidates.length) {
      throw new CliError('trend_research_unsupported', 'Trend analysis needs an ai-cli-wrapper profile', { exitCode: 3 });
    }
    // Studio account and provider choices carry no profile ID, so the route itself names the profile.
    const profileKey = (profile) => JSON.stringify([profile.profileId, profile.workspaceId, profile.provider,
      profile.model, profile.accountPolicy]);
    // A retry goes back to the profile that may still hold the answer.
    const held = candidates.findIndex((item) => profileKey(item) === record.profileKey);
    if (held > 0) candidates = [...candidates.slice(held), ...candidates.slice(0, held)];
    const targets = Boolean(aiAccountPolicy?.targets);
    const allowlist = new Set(targets
      ? [...DEFAULT_FAILOVER_ALLOWLIST, 'invalid_plan', 'account_disabled', 'account_not_found']
      : [...(config.aiRouting.failoverAllowlist ?? DEFAULT_FAILOVER_ALLOWLIST), 'invalid_plan']);
    const maxFailovers = (targets ? undefined : config.aiRouting.maxFailovers) ?? candidates.length - 1;
    const round = record.round ?? 0;

    const attempt = async (profile, policy) => {
      let token;
      try {
        token = tokenFor(profile, config.env);
      } catch (error) {
        // Nothing was sent, so the attempts of this round stay as they are.
        throw Object.assign(error, { code: 'credential_missing', unsent: true });
      }
      // Stable for one request: the Gateway replays a known attempt instead of running it twice.
      const attemptId = sha256(`${record.runId}:${round}:${profileKey(profile)}:${policy}`).slice(0, 32);
      await updateState('dispatching', {
        profileKey: profileKey(profile), round, previousReportId: previous?.trendReportId ?? null,
      });
      onEvent?.('trends.analyze.dispatch');
      const recovery = policy === 'research' ? {
        deadline: Date.now() + profile.timeoutSeconds * 1000,
        intervalMs: Math.min(config.trends.recoveryPollSeconds, profile.timeoutSeconds) * 1000,
      } : undefined;
      const text = await dispatch(gateway, {
        profile, token, signal, attemptId, policy, reconcile, allowlist, recovery,
        correlationId: HEADER_ID.test(correlationId ?? '') ? correlationId : undefined,
        prompt: buildPrompt({ evidenceId, research: policy === 'research', items, previous, guidance, topicGroups, audience }),
        outputSchema: outputSchema(),
      });
      const now = options.now ?? new Date();
      try {
        return applyRules(parseAnswer(text, evidence, {
          fields: {
            trendReportId,
            generatedAtUtc: now.toISOString(),
            validUntilUtc: new Date(now.getTime() + config.trends.validityHours * 3_600_000).toISOString(),
            provider: profile.provider,
            ...(policy === 'read_only' && { researchMode: 'evidence_only' }),
          },
          warnings: [
            ...(policy === 'read_only' && effectiveResearchMode !== 'evidence_only' ? [{ code: DOWNGRADED }] : []),
            ...guidanceWarnings,
          ],
        }), items, previous, topicGroups);
      } catch (error) {
        if (error instanceof CliError) throw error;
        throw reportInvalid(error);
      }
    };

    const research = async (profile) => {
      if (effectiveResearchMode === 'evidence_only') {
        return attempt(profile, 'read_only');
      }
      try {
        return await attempt(profile, 'research');
      } catch (error) {
        if (error.code !== 'research_unsupported' || effectiveResearchMode === 'required') throw error;
        return attempt(profile, 'read_only');
      }
    };

    let report;
    for (let index = 0; !report; index++) {
      signal?.throwIfAborted();
      try {
        report = await research(candidates[index]);
      } catch (error) {
        const code = error.code === 'trend_report_invalid' ? 'invalid_plan' : error.code;
        const confirmed = !error.uncertain && !signal?.aborted;
        if (confirmed && !CONFIG_STOP_ERRORS.has(code) && allowlist.has(code)
          && index + 1 < candidates.length && index < maxFailovers) {
          continue;
        }
        // Nothing left to recover, so a retry with this request ID starts fresh attempts.
        const final = !error.unsent && (confirmed || error.settled);
        await updateState('failed', { round: final ? round + 1 : round });
        if (code === 'research_not_allowed') {
          throw new CliError('trend_research_not_allowed',
            `Gateway workspace ${candidates[index].workspaceId} does not set allow_research = true`, { exitCode: 3 });
        }
        if (code === 'research_unsupported') {
          throw new CliError('trend_research_unsupported',
            `Provider ${candidates[index].provider} cannot search the web`, { exitCode: 3 });
        }
        throw error;
      }
    }

    const { digest } = await writeReport(report, store);
    await updateState('completed', { trendReportId });
    return summary(report, digest);
  });
}

import { randomUUID } from 'node:crypto';
import { GatewayError, parsePlanText } from '../adapters/ai.mjs';
import { DEFAULT_FAILOVER_ALLOWLIST, resolveAiAccountProfiles, tokenFor } from '../config/index.mjs';
import { CONFIG_STOP_ERRORS } from '../services/attempts.mjs';
import { CliError } from '../services/cli-v1.mjs';
import { SERIES_DEFAULT_MAX_EPISODES, SERIES_MAX_EPISODES, SERIES_MIN_EPISODES } from '../services/content-modes.mjs';
import { MIN_POINTS, speechTarget } from '../services/content-duration.mjs';
import { resolveSourceHash, resolveSourceKey } from '../services/history-store.mjs';
import { readSeriesPlan, seriesPlanPath, validateSeriesPlan, writeSeriesPlan } from '../services/series-store.mjs';
import { selectTemplate } from '../services/template.mjs';
import { selectAiCandidates } from './generate.mjs';

const MAX_SOURCE_CHARS = 9000;
const REPAIR_ROUNDS = 2;

function buildSeriesPlanPrompt({ source, template, maxEpisodes, content = false, feedback = '' }) {
  const text = Array.from(source.text ?? '').slice(0, MAX_SOURCE_CHARS).join('').trimEnd();
  const lines = [
    'Bạn là biên tập viên lập dàn ý cho chuỗi video ngắn (Short Series, mỗi tập tối đa 3 phút / 180 giây).',
    `Hãy đọc nguồn bên dưới và quyết định số tập hợp lý N từ 1 đến ${maxEpisodes} (không chia quá ${maxEpisodes} tập; nếu nguồn ngắn chỉ đủ 1 tập thì đặt episodeCount = 1).`,
    'Yêu cầu bắt buộc:',
    '- Trả về DUY NHẤT một object JSON hợp lệ (không giải thích ngoài JSON).',
    `- "seriesTitle": tiêu đề tổng của series (tiếng Việt, 1–200 ký tự).`,
    `- "episodeCount": số nguyên từ 1 đến ${maxEpisodes}, khớp đúng số phần tử của mảng "episodes".`,
    '- "episodes": mảng các tập theo thứ tự episodeIndex = 1..episodeCount, mỗi tập gồm:',
    '  - "episodeIndex": số nguyên 1..episodeCount',
    '  - "title": tiêu đề tập có gắn "(Tập k/N)"',
    '  - "focusSummary": tóm tắt trọng tâm riêng của tập (không lặp tập khác)',
    content ? '  - "keyPoints": mảng 3–8 ý chính cụ thể và khác nhau từ nguồn, mỗi ý là một dữ kiện riêng; tập không đủ 3 ý thì gộp với tập khác'
      : '  - "keyPoints": mảng 1–8 ý chính cụ thể từ nguồn',
    '  - "sourceExcerpts": mảng 0–8 trích đoạn ngắn từ nguồn cho tập này',
    '  - "openingBridge": null đối với Tập 1; chuỗi ngắn nối tiếp từ tập trước đối với Tập 2..N',
    '  - "closingHook": câu dẫn sang tập sau (hoặc CTA kết series ở Tập cuối)',
    content ? '  - "targetSeconds": bằng 12 + 13 × số keyPoints của tập (từ 51 đến 116).'
      : '  - "targetSeconds": số nguyên 120–170 cho Tập 1..N-1, 60–170 cho Tập cuối (tuyệt đối <= 180).',
    `Mẫu video dự kiến: ${template.manifest.id}@${template.manifest.version}`,
    ...(feedback ? [`[SỬA BẢN TRƯỚC — BẢN TRƯỚC BỊ TỪ CHỐI]\n${feedback}\nHãy xuất lại toàn bộ JSON hợp lệ.`] : []),
    '[SOURCE START]',
    text,
    '[SOURCE END]',
  ];
  return lines.join('\n\n');
}

function normalizeAiSeriesDraft(raw, { seriesId, sourceKey, sourceHash, templateId, maxEpisodes, content = false }) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new CliError('series_plan_invalid', 'AI series plan must be a JSON object', { exitCode: 4 });
  }
  const episodes = Array.isArray(raw.episodes) ? raw.episodes : [];
  const episodeCount = Number.isInteger(raw.episodeCount) ? raw.episodeCount : episodes.length;
  const warnings = episodeCount === 1 ? ['series_single_episode'] : [];
  return validateSeriesPlan({
    schemaVersion: 1,
    seriesId,
    seriesTitle: raw.seriesTitle,
    sourceKey,
    sourceHash,
    templateId,
    maxEpisodes,
    episodeCount,
    createdAtUtc: new Date().toISOString(),
    ...(warnings.length ? { warnings } : {}),
    episodes: episodes.map((ep) => ({
      episodeIndex: ep?.episodeIndex,
      title: ep?.title,
      focusSummary: ep?.focusSummary,
      keyPoints: ep?.keyPoints,
      sourceExcerpts: Array.isArray(ep?.sourceExcerpts) ? ep.sourceExcerpts : [],
      openingBridge: ep?.openingBridge ?? null,
      closingHook: ep?.closingHook,
      // With the content policy the number follows the key points, whatever the AI wrote.
      targetSeconds: content && Array.isArray(ep?.keyPoints) ? speechTarget(Math.max(MIN_POINTS, ep.keyPoints.length)) : ep?.targetSeconds,
    })),
  });
}

export function createSeriesPlanner(config, { source, gateway, requests }) {
  async function planSeries(request, options = {}) {
    const maxEpisodes = options.maxEpisodes ?? SERIES_DEFAULT_MAX_EPISODES;
    if (!Number.isInteger(maxEpisodes) || maxEpisodes < SERIES_MIN_EPISODES || maxEpisodes > SERIES_MAX_EPISODES) {
      throw new CliError('invalid_arguments', `--max-episodes must be an integer between ${SERIES_MIN_EPISODES} and ${SERIES_MAX_EPISODES}`, {
        exitCode: 2,
        retryable: false,
      });
    }
    const content = options.durationPolicy === 'content';
    const template = await selectTemplate(request, config);
    const snapshot = await source(request.source, options);
    const sourceKey = resolveSourceKey(snapshot, options.sourceKey);
    const sourceHash = resolveSourceHash(snapshot);
    const templateRef = `${template.manifest.id}@${template.manifest.version}`;

    const execute = async () => {
      const studioTargets = options.aiAccountPolicy?.targets;
      const selectedProfiles = options.aiAccountPolicy === undefined
        ? undefined
        : resolveAiAccountProfiles(config, options.aiAccountPolicy);
      const candidates = selectedProfiles ?? await selectAiCandidates(config, options.signal);
      const allowlist = new Set(studioTargets
        ? [...DEFAULT_FAILOVER_ALLOWLIST, 'account_disabled', 'account_not_found']
        : (config.aiRouting?.failoverAllowlist ?? DEFAULT_FAILOVER_ALLOWLIST));
      const maxFailovers = studioTargets
        ? candidates.length - 1
        : (config.aiRouting?.maxFailovers ?? Math.max(0, candidates.length - 1));
      const seriesId = `ser_${randomUUID().replace(/-/g, '').slice(0, 16)}`;

      let failoversUsed = 0;
      let lastError;
      candidateLoop: for (let index = 0; index < candidates.length; index++) {
        const profile = candidates[index];
        const hasFallback = index + 1 < candidates.length;
        const canFailover = (code) => hasFallback && failoversUsed < maxFailovers && allowlist.has(code);
        let token;
        try {
          token = tokenFor(profile, config.env);
        } catch (error) {
          lastError = error;
          if (canFailover('credential_missing')) {
            failoversUsed++;
            continue candidateLoop;
          }
          throw error;
        }
        let feedback = '';
        for (let round = 0; round <= REPAIR_ROUNDS; round++) {
          options.signal?.throwIfAborted();
          const prompt = buildSeriesPlanPrompt({ source: snapshot, template, maxEpisodes, content, feedback });
          let result;
          try {
            result = await gateway({
              prompt,
              profile,
              token,
              signal: options.signal,
              attemptId: randomUUID(),
              correlationId: options.correlationId,
            });
          } catch (error) {
            lastError = error;
            const code = error instanceof GatewayError ? error.code : 'response_lost';
            if (error instanceof GatewayError && !error.uncertain && !CONFIG_STOP_ERRORS.has(code) && canFailover(code)) {
              failoversUsed++;
              continue candidateLoop;
            }
            throw error;
          }
          try {
            const parsed = parsePlanText(result.text);
            const plan = normalizeAiSeriesDraft(parsed, {
              seriesId,
              sourceKey,
              sourceHash,
              templateId: templateRef,
              maxEpisodes,
              content,
            });
            const planPath = await writeSeriesPlan(config.paths.seriesDir, plan);
            return {
              seriesId: plan.seriesId,
              seriesTitle: plan.seriesTitle,
              episodeCount: plan.episodeCount,
              maxEpisodes: plan.maxEpisodes,
              sourceKey: plan.sourceKey,
              sourceHash: plan.sourceHash,
              templateId: plan.templateId,
              planPath,
              plan,
              warnings: plan.warnings ?? [],
            };
          } catch (error) {
            lastError = error instanceof CliError
              ? error
              : new CliError('series_plan_invalid', error.message, { exitCode: 4, retryable: false });
            feedback = lastError.message.slice(0, 1500);
            if (round === REPAIR_ROUNDS) throw lastError;
          }
        }
      }
      throw lastError ?? new CliError('series_plan_invalid', 'Failed to generate series plan', { exitCode: 4 });
    };

    if (!options.requestId) return execute();

    const payload = {
      sourceKey,
      sourceHash,
      templateId: templateRef,
      maxEpisodes,
      ...(content ? { durationPolicy: 'content' } : {}),
      ...(options.aiAccountPolicy ? { aiAccountPolicy: options.aiAccountPolicy } : {}),
    };
    return requests.withRequest({
      requestId: options.requestId,
      command: 'series.plan',
      payload,
      correlationId: options.correlationId,
      signal: options.signal,
      onReserved: () => options.onEvent?.('request.reserved'),
    }, async ({ record, reused, updateState }) => {
      if (reused && record.state === 'completed' && record.seriesId) {
        try {
          const plan = await readSeriesPlan(config.paths.seriesDir, record.seriesId);
          options.onEvent?.('request.reused');
          return {
            seriesId: plan.seriesId,
            seriesTitle: plan.seriesTitle,
            episodeCount: plan.episodeCount,
            maxEpisodes: plan.maxEpisodes,
            sourceKey: plan.sourceKey,
            sourceHash: plan.sourceHash,
            templateId: plan.templateId,
            planPath: seriesPlanPath(config.paths.seriesDir, plan.seriesId),
            plan,
            warnings: plan.warnings ?? [],
          };
        } catch {
          // Fall through if plan file was removed.
        }
      }
      const created = await execute();
      await updateState('completed', { seriesId: created.seriesId });
      return created;
    });
  }

  async function showSeries(seriesId) {
    return readSeriesPlan(config.paths.seriesDir, seriesId);
  }

  return { planSeries, showSeries };
}

import { makeSignal, notConfigured } from './shared.mjs';

const SOURCE = 'own-performance';

/** `config.performance` is the file already checked against topic-performance/v1. */
export async function collect({ config, now }) {
  if (!config.performance) return notConfigured(SOURCE, 'No --performance file');
  return {
    signals: config.performance.items.map((item) => makeSignal(SOURCE, now, {
      title: item.topicKey, topicGroupHint: item.topicGroup, metric: 'views', value: item.views,
    })),
    warnings: [],
  };
}

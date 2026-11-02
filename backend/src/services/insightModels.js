import { check } from '../errors.js';
import { aiConfig, createInsightService, PROMPT_VERSION } from './managementInsights.js';

export const INSIGHT_MODELS = Object.freeze([
  {id: 'gemma-4-12b', label: 'Gemma 4 12B', prefix: 'AI_GEMMA4_12B', tag: 'gemma4:12b'},
  {id: 'qwen3-4b', label: 'Qwen3 4B', prefix: 'AI_QWEN3_4B', tag: 'qwen3:4b'},
  {id: 'qwen3-8b', label: 'Qwen3 8B', prefix: 'AI_QWEN3_8B', tag: 'qwen3:8b'},
]);

// Public IDs are fixed. Provider URLs and credentials are server configuration.
// Model caches are isolated, while inference capacity is shared across profiles.
export function createModelInsightService({env = process.env, fetchImpl = fetch, clock = Date.now} = {}) {
  const limiter = {active: 0};
  const profiles = INSIGHT_MODELS.map(({id, label, prefix, tag}) => {
    const model = env[prefix + '_MODEL'] ?? tag;
    const config = aiConfig({...env, AI_MODEL: model,
      AI_BASE_URL: env[prefix + '_BASE_URL'] ?? env.AI_BASE_URL,
      AI_API_KEY: env[prefix + '_API_KEY'] ?? env.AI_API_KEY,
      AI_REASONING_EFFORT: env[prefix + '_REASONING_EFFORT'] ?? env.AI_REASONING_EFFORT,
    });
    return {id, label, model, revision:env[prefix+'_REVISION']??null, config, service: createInsightService({config, fetchImpl, clock, limiter})};
  });
  // Preserve an existing custom AI_MODEL without claiming it is Gemma or Qwen.
  let legacyDefault;
  if (env.AI_MODEL?.trim()) {
    legacyDefault = profiles.find(p => p.model === env.AI_MODEL.trim())?.id;
    if (!legacyDefault) {
      legacyDefault = 'configured-model';
      const config = aiConfig(env);
      profiles.push({id: legacyDefault, label: 'Existing configured model', model: env.AI_MODEL.trim(), config,
        service: createInsightService({config, fetchImpl, clock, limiter})});
    }
  }
  const defaultId = env.AI_DEFAULT_MODEL || legacyDefault || 'qwen3-8b';
  if (!profiles.some(p => p.id === defaultId)) throw new Error('AI_DEFAULT_MODEL is not a registered profile ID');
  function resolveModel(id = defaultId) {
    check(typeof id === 'string' && profiles.some(p => p.id === id), 400, 'Unknown model profile');
    return id;
  }
  return {
    resolveModel,
    catalog: () => ({default_model_id: defaultId, models: profiles.map(p => ({
      id: p.id, label: p.label, served_model:p.model, revision:p.revision??null, prompt_version:PROMPT_VERSION+(p.config.structured?'/schema-v1':''), status: !p.config.enabled ? 'disabled' : p.config.invalid ? 'unconfigured' : 'configured',
    })), comparison_model_ids: INSIGHT_MODELS.map(p => p.id)}),
    comparisonModelIds: () => INSIGHT_MODELS.map(p => p.id),
    async generate(report, actor, modelId, options = {}) {
      const profile = profiles.find(p => p.id === resolveModel(modelId));
      const started = clock();
      const output = await profile.service.generate(report, actor, options);
      return {...output, prompt_version:PROMPT_VERSION+(profile.config.structured?'/schema-v1':''),model_revision:profile.revision??null, model_id: profile.id, model_label: profile.label,
        model: profile.config.model ?? null, elapsed_ms: Math.max(0, clock() - started)};
    },
  };
}

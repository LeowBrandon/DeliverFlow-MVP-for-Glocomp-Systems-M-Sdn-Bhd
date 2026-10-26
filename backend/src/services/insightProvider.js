import {createModelInsightService} from './insightModels.js';
import {createOllamaInsightService} from './ollamaInsights.js';

export function createConfiguredInsightService(options={}) {
  const env=options.env??process.env;
  return env.AI_ENABLED==='true'&&env.AI_RUNTIME==='ollama'
    ? createOllamaInsightService({...options,env}) : createModelInsightService({...options,env});
}

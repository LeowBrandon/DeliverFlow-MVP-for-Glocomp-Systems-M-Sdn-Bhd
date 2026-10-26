import { malaysiaDate, shiftDate } from './model.js'

export function reportPreset(preset, today = malaysiaDate()) {
  return {from: preset === 'week' ? shiftDate(today, -6) : preset === 'month' ? `${today.slice(0, 7)}-01` : today, to: today}
}
export function reportValue(metric) {
  if (metric.value == null) return 'Not available'
  if (metric.unit === 'RM') {
    const [whole, fraction = '00'] = String(metric.value).split('.')
    return `RM ${BigInt(whole).toLocaleString('en-MY')}.${fraction.padEnd(2, '0')}`
  }
  return `${Number(metric.value).toLocaleString('en-MY')}${metric.unit === '%' ? '%' : ''}`
}

// Keep fallback distinct from successful model output, including in exports.
export function insightOutcome(insight) {
  if (insight.source === 'ai') return insight.cached ? 'AI result (cached)' : 'AI result'
  return {
    disabled: 'Standard summary · AI off', unconfigured: 'Standard summary · needs setup',
    empty: 'Standard summary · no eligible deliveries', busy: 'Standard summary · service busy',
    rate_limited: 'Standard summary · wait before retrying', audit_unavailable: 'Standard summary · audit unavailable',
    unavailable: 'Standard summary · provider failed or invalid output',
  }[insight.reason] || 'Standard summary'
}
export function comparisonDownload(result) {
  if (!result?.comparison || result.comparison.snapshot_id !== result.report?.snapshot_id) throw new Error('No matching comparison')
  return {export_version: 'model-comparison-v1', report: result.report, comparison: result.comparison,
    note: 'Advisory results on one snapshot. Elapsed times include loading and validation. This is not a model-quality or hardware benchmark.'}
}

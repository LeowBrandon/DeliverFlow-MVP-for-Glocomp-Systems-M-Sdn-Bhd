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

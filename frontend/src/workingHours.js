// Compare the entire reserved interval in Malaysia time, including return buffer.
// This is advisory only; resource conflicts and approvals remain server-enforced.
export function workingHoursWarning(hours, start, end, bufferMinutes = 0) {
  if (!start || !end) return null
  const parse = value => Date.parse(/(?:Z|[+-]\d\d:\d\d)$/.test(value) ? value : `${value}+08:00`)
  const from = parse(start), until = parse(end) + Number(bufferMinutes) * 60000
  if (!Number.isFinite(from) || !Number.isFinite(until) || until <= from) return null
  if (!Array.isArray(hours)) return 'Working hours are not set for this driver. Check availability with the driver.'
  const local = new Date(from + 8 * 3600000)
  const day = local.toISOString().slice(0, 10)
  const shift = hours.find(row => row.day === (local.getUTCDay() || 7))
  if (!shift || from < parse(`${day}T${shift.start}`) || until > parse(`${day}T${shift.end}`)) {
    return 'This booking is outside the driver’s working hours (MYT), including any return buffer. Check availability with the driver.'
  }
  return null
}

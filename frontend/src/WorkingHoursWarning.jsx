import {workingHoursWarning} from './workingHours'

export default function WorkingHoursWarning({driver, start, end, buffer = 0}) {
  if (!driver) return null
  const message = workingHoursWarning(driver.driver_working_hours, start, end, buffer)
  return message ? <p className="alert" role="status">{message} You can still proceed with this arrangement.</p> : null
}

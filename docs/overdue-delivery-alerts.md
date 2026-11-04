# Overdue delivery follow-up alerts

Migration 041 enables DELIVERY_OVERDUE in the immutable status-notification history and adds indexes for open schedules and event deduplication.

The API server and isolated demo runner start a background check at startup and every 60 seconds. Each check handles up to 200 overdue appointments. Open PLANNED/IN_PROGRESS schedules on APPROVED requests qualify strictly after their saved scheduled_end. Completed/cancelled schedules, cancelled batches, pending requests and future appointments are excluded.

The original requester and all active Logistics users receive the following in-app notice.

- Title — Delivery Follow-up Required
- Message — This delivery has passed its scheduled end time and is still recorded as incomplete. Please confirm the delivery status with Logistics.
- References — Customer, SO Number, PO Number, DO Number where available, and Scheduled End Time (MYT).

One event is recorded per schedule / attempt, including all recipients in one transaction. A database scheduling lock prevents conflicting closure/reallocation while the check records the notice. An event lookup and unique recipient/event keys prevent repeats across checks, process restarts and concurrent workers. Reassignment or a new rescheduled attempt is evaluated using its own schedule ID and end time.

The server must be running for the background check. It catches up on still-open overdue appointments after restart; saved notices remain historical when a delivery later completes. A failed check logs only the error code/name and retries on the next interval. Graceful server shutdown waits for an in-flight check before closing the database pool.

## UAT

1. Apply migration 041 to the intended UAT database and restart the API/demo server.
2. Arrange a synthetic approved delivery with an end time in the past and leave it PLANNED or IN_PROGRESS.
3. Allow one minute for processing, then open Request notifications as its requester and Logistics.
4. Verify the exact English title/message, customer and order references, and Malaysia end time.
5. Wait through further checks and verify no repeat notice for that appointment.
6. Close/cancel a separate appointment before its end and verify no reminder appears.
7. Reschedule through the permitted release/rebooking flow. A still-incomplete new appointment should receive one reminder after its new end.
8. Verify another requester cannot see these alerts and that financial notification restrictions still apply.

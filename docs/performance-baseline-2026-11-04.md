# Local API performance baseline — 4 November 2026

The measured run completed with 50 authenticated HTTP virtual users, zero unexpected HTTP failures, and all 100 newly submitted requests completing Logistics and Management approval.

| Measured phase | Duration | HTTP requests | Requests / second | Median | P95 | P99 | Failures |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Read workload | 20.37 s | 2,991 | 146.8 | 281.3 ms | 776.4 ms | 936.1 ms | 0 |
| Mixed submissions and approvals | 20.59 s | 2,577 | 125.2 | 357.3 ms | 740.8 ms | 946.9 ms | 0 |

P95 means 95% of measured HTTP requests finished within the reported duration. Measurements include HTTP response parsing. Three seconds of warm-up, 524 requests and zero failures, preceded these phases. Users sent sequential requests without simulated reading time.

## Workload and correctness

The 50 staff accounts comprise 20 Sales, 5 Procurement, 5 Product, 15 Logistics and 5 Management. Reads cover a dashboard request page, seven-day availability, a delivery-record page, status notifications and Management reports.

The isolated dataset starts with 2,000 requests, 1,000 DO/batch records, 1,000 schedules, 100 shared trips, 20 vehicles and 20 driver accounts. Existing schedule data is seeded directly. New submissions, priority review, packaging and both approval levels use real authenticated API routes.

All 100 new requests reached APPROVED. Each retained one current approval instance and one final approval notification. There are 200 total approval instances because priority review creates a fresh instance while preserving the original. The final drain found no approvals left queued.

The slowest measured operation by P95 was the Management report during mixed activity at 1,191.8 ms. Its report period contains the full seeded dataset. Read-phase Management report P95 was 979.2 ms.

## Environment and resources

- Windows 10.0.26300, AMD Ryzen 5 6600H, 12 logical processors, approximately 15 GiB reported physical RAM.
- Node v24.21.0 and local PostgreSQL 18.6.
- Application pool maximum of 10 connections. The sampled maximum was 10 clients with 40 waiting operations.
- Combined Node process peak RSS was 349.8 MiB. The process hosts both the load generator and Express API.
- Current uncommitted working tree based on commit 46bf92669c5b6cf2661c63a278f3f2ee6823db2d.

## Scope and limits

This is a short local API baseline. It does not measure browser rendering, production TLS/proxy/firewall, target VM performance, concurrent media transfers, corporate sign-in, email/WABA or AI. PostgreSQL process CPU/RAM and disk latency were not measured. No response-time SLA has been approved by the client.

The final run used schema df_perf_1793764400582_70ac4d8f. Schemas and synthetic data are retained for review. The run used the isolated schema through a separate pool and a loopback-only HTTP server.

Two preparation attempts preceded the final measured run. An initial database-wide statistics operation timed out and was replaced with statistics updates explicitly scoped to the synthetic tables. The initial mixed client reused an approval ID from before priority review, producing expected stale-version rejections. The load client was corrected to reload the current approval, then the complete benchmark was rerun in a fresh isolated schema.

R085 remains partially verified. Representative testing on Glocomp's target VMs, media upload load and longer-duration testing are still required.

## Reproduce

From the backend directory, run the following against the local development PostgreSQL instance.

```powershell
node scripts/performanceBaseline.js --isolated-performance-test
```

The runner creates a new isolated schema, starts its own loopback server, writes a credential-free JSON report under tmp/performance, verifies approval correctness, and closes its server and pools. A nonzero exit indicates an unexpected HTTP failure or a correctness mismatch. Raw results for this run are in tmp/performance/df_perf_1793764400582_70ac4d8f.json.

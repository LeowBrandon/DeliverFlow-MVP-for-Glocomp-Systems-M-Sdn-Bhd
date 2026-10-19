# Frontend verification — 13 October 2026

Result: the implemented frontend flow passed browser checks against a real Express/PostgreSQL fixture. This is local functional verification, not Glocomp business acceptance or production SSO approval.

The tested API ran on loopback port 3101 using isolated schema `df_browser_1791864731748_d7c421cd`. React/Vite ran on loopback port 5174. Synthetic credentials and test-only customer/resource records were used. Existing public-schema UAT requests, pricing, workflows and user tokens were not changed.

| Browser check | Observed result |
| --- | --- |
| Sales sign-in / dashboard | `/me` verified Sales; requester navigation shown; initial empty list handled |
| Project submission | Browser UAT Project created with server estimate RM300; Logistics READY and Management WAITING |
| Logistics approval | Logistics decision stored; request remained pending and Management became READY |
| Management approval | Request became APPROVED; both actor/remarks/timestamp records displayed |
| Project allocation | Logistics selected BROWSER-VAN-001 and UAT Driver; 15 October 09:00–17:00 MYT saved as PLANNED |
| Workflow edit | Existing low-cost Normal conditions loaded visually and were saved as equivalent typed predicates; subsequent Normal request selected the expected workflow |
| Policy creation/enforcement | Management created a >100 kg rejection policy; Sales weight 101 received the configured message and remained on an editable form |
| Pricing/audit | Project base changed to RM310 in the fixture; a later Product request showed RM310 while the earlier Project remained RM300; audit listed policy/workflow/pricing changes |
| Normal submission/filtering | Afternoon Normal request submitted; records filtered by NORMAL + 15 October displayed only that request |
| Schedule conflict | Normal 15:00–17:00 booking against the occupied Project vehicle was blocked; error displayed without a fake success |
| Resource creation/recovery | Management registered BROWSER-VAN-002; Logistics then scheduled Normal at its fixed 15:00 departure on that free vehicle |
| Product ownership | Product list was empty while Sales records existed; Product could submit its own request |
| Rejection | Empty reason was blocked; valid Logistics rejection recorded and Management step became SKIPPED |
| Invalid token / reload | Invalid fixture token was rejected; successful sign-in followed by reload returned to sign-in |
| Responsive layout | Tested at 390×844; mobile menu opened/closed; records table scrolled internally; document width 375 did not exceed viewport 390 |

Browser testing caught and corrected implicit form-label ambiguity and mobile overflow caused by an absolutely positioned screen-reader label. Approval waiting text and the post-submission back destination were also clarified.

Screenshots contain isolated test data only:

- [Dashboard](frontend-evidence/dashboard.png)
- [Scheduled Project request](frontend-evidence/project-scheduled.png)
- [Sign-in](frontend-evidence/sign-in.png)

Automated frontend helper tests: 8 passed. Final `npm.cmd run lint` and `npm.cmd run build` both passed. Existing backend application code and applied migrations are unchanged; the browser fixture is an opt-in helper only.

Handoff: the isolated test API and port-5174 Vite helper were stopped, and all seven fixture tokens were revoked. The test schema was retained. The normal preview on port 5173 was opened against the real backend on port 3001; `/api/health` and `/api/db-health` succeeded through the Vite proxy. The existing backend was restarted because it was not running at handoff. No public-schema test mutations were performed during this frontend verification.

Remaining verification: real-user frontend UAT with approved business configuration, real AD/Google SSO, driver integration, production deployment/firewall and load testing. Prototype-only features beyond the backend MVP remain outside this implementation.

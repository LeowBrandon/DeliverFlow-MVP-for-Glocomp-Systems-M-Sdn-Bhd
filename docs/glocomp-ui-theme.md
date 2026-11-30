# Glocomp application theme

The selected light direction is shared across the existing application through
`frontend/src/glocomp-theme.css`, imported after the structural `portal.css`.

- Original supplied Glocomp logo, including a visible logo on mobile sign-in.
- Locally bundled Roboto (400, 500, 600 and 700), with system fallback.
- White surfaces, light grey canvas, charcoal text and Glocomp teal `#007C93`.
- Teal actions, selected navigation, positive states and information panels.
- Restrained red for errors and destructive actions; status labels remain explicit.
- Consistent form borders, focus rings, tables, badges, empty states and buttons.
- Mobile request forms and condition editors stack vertically; wide record tables
  retain their own horizontal scroll. Pages start at the top when navigating.

Covered screens: sign-in, Dashboard, records, Normal and Project/Event requests,
request details and approval timeline, approval queue, Planning, Resources,
availability and shared-trip forms, workflows, business policies, pricing and
configuration audit. This does not implement the teammate's pending driver/POD UI.

Verification on 18 October 2026: browser checks of existing Management and
operations pages, desktop workflow editor and Project/Event form, mobile sign-in,
Normal request form and workflow condition/approval editor at 390 x 844. The
mobile forms and rule editor had no document-level horizontal overflow. Existing
frontend tests, production build and lint were run. This is not a new business
workflow UAT sign-off.

The font is delivered with the application rather than fetched from Google Fonts.
The font package includes its license. A compatible source-map-js patch update
also resolved the existing npm audit finding; the install audit reported zero
known vulnerabilities afterwards.

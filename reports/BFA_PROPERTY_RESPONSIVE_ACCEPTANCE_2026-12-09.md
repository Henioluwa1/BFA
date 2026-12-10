# BFA Property Responsive Acceptance Evidence

Date: 9 December 2026
Environment: local Vite frontend at `127.0.0.1:5173` and isolated test API at `172.30.19.78:5000`; the API was connected only to `bfa_system_test_full_dec09_db`. This was not the live public website and no live records were changed.

## Viewport results

The browser captured the public property catalog (`/properties`) and the authenticated MANAGER property page (`/app/properties`) at each requested size. The latter showed only one assigned property in its property list and displayed the MANAGER-only **Structure & Upload Property** action.

| Viewport | Public catalog document width | Manager portal document width | Horizontal overflow | Manager onboarding action |
|---:|---:|---:|---|---|
| 1440 × 900 | 1440 px | 1440 px | None | Visible |
| 1024 × 768 | 1024 px | 1024 px | None | Visible |
| 768 × 1024 | 768 px | 768 px | None | Visible |
| 390 × 844 | 390 px | 390 px | None | Visible |
| 360 × 800 | 360 px | 360 px | None | Visible |

Browser screenshots were captured during this run for both routes at all five sizes. The public catalog loaded its test-database records dynamically. The Manager portal view confirmed the onboarding action and the scoped property list.

## Limits

- Test-fixture property images rendered as solid green placeholders in some cards; this test database does not provide usable production media URLs. Production media delivery and the actual user-visible images still require read-only live-page verification after deployment.
- Browser console emitted WebSocket connection warnings because the isolated API process was intentionally started without the Socket.IO server wrapper. No frontend/API page error appeared in the rendered view.
- No production login, deployment, property publication or business-record mutation was performed.

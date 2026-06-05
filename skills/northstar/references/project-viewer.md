# Northstar Project Viewer Reference

Use this reference when setting up or verifying GitHub Project visibility for Northstar.

## Fields

Project viewer setup uses `Northstar Lifecycle`, `Status`, `PR URL`, `Merge SHA`, `Current Stage`, `Last Error`, `Retry Count`, and `Blocked By`.

Required fields:

- `Status`
- `Northstar Lifecycle`
- `Current Stage`
- `PR URL`
- `Merge SHA`
- `Last Error`
- `Retry Count`
- `Blocked By`

## Views

Required views:

- `Northstar Board` grouped by `Status`.
- `Active Runs` filtered to active `Status` values.
- `Blocked Recovery` filtered to blocked and failed items.
- `Release Evidence` showing `PR URL` and `Merge SHA`.
- `Completed` filtered to done items.

Browser Verification Gate: before considering Project setup complete, inspect the browser-visible Project viewer and confirm these exact views:

- Northstar Board: board layout grouped by Status.
- Active Runs: table layout filtered to Status In Progress, In Review, Ready to Release, or Releasing.
- Blocked Recovery: table layout filtered to Status Blocked or Failed.
- Release Evidence: table layout showing Merge SHA and PR URL.
- Completed: table layout filtered to Status Done.

## Chrome Fallback

When the Project view API is unavailable or incomplete, use Chrome automation to operate the GitHub UI after the user confirms the Project mutation plan. Do not tell the user to create the views manually. Use the logged-in browser session, keep secrets out of screenshots/logs, and verify the visible Project UI after each view is created or updated.

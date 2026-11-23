# 2026-11-23 — Payroll + employee master UX/UI pass

## Scope

Refinement of `/payroll` and `/payroll/employees` (no schema, calculation or
print changes). The employee form now separates "can save" from "ready to
pay/file".

## Employee master (`/payroll/employees`)

- **Required-field policy**
  - Blocks save: employee code (with duplicate check), name, position, start
    date, salary type, salary > 0.
  - Conditionally required: birthdate only for SSO-registered new hires
    (needed for the age-60 rule). Tax ID, address, bank and department save
    blank and surface through "ข้อมูลไม่ครบ".
  - Tax ID, when present, is validated with the existing Thai ID checksum
    (`isValidThaiId`); the salary field no longer defaults to `"0"`.
- **Inline validation** replaces the one-toast-per-save loop: field errors,
  red borders, required marks, focus on the first invalid field, and the
  modal switches to the tab that owns it. Closing a dirty form asks before
  discarding.
- **Tabs** use the shared `TabList`; documents / recurring / history are
  disabled until the employee is saved. `TabList` itself now scrolls
  horizontally and keeps labels on one line (fixes the 5-tab mobile wrap).
- **Offboarding is one flow**: the job tab shows the employment status and a
  `จบการจ้างงาน` action that opens the existing dialog; reactivation is a
  single button + save. The duplicated status/resign fields were removed.
  Offboarding from the editor closes the stale editor afterwards.
- **Toolbar** is one wrapping row (search incl. tax ID, department, count,
  clear). The report month/year moved into an export modal, so the header
  export is a normal button instead of a one-item dropdown.
- **KPI cards** keep six on desktop; phones use a compact 3×2 grid without
  hint lines. Cards are real buttons with `aria-pressed`.
- **Table** is seven columns: employee (sticky first column with code /
  department / ภ.ง.ด.3 / SSO age tag), tenure ("2 ปี 3 เดือน" + start date),
  position, type, salary (with ฿), status, actions. Sticky header inside the
  scroll area; inactive rows are muted by badge/avatar, not text opacity.
- **Row actions** collapsed into an accessible `⋯` menu (edit / offboard /
  delete). Delete is disabled with a reason when payroll history exists —
  line counts are loaded once with the registry, not checked after confirming.
- **Recurring items** save on blur, not per keystroke (typing no longer drops
  characters or fires a PATCH per key).
- Loading uses skeletons; search includes the tax ID.

## Payroll runs (`/payroll`)

- Removed the duplicate toolbar "คัดลอก" (it lives in the run `⋯` menu) and
  used the copy state as the toolbar's `aria-busy`.
- `PayrollTabs` shows only the count that belongs to the current page (the
  runs page no longer displays a period-scoped employee count).

## Verification

- `npx tsc --noEmit` clean.
- `npx eslint` on changed files: 0 errors (only pre-existing hook warnings).
- `npm run lint:design` passed; `npm run build` passed.
- `npx vitest run tests/payroll` — 14 files / 123 tests passed.
- Visual QA against the test workspace (`testcompany@gmail.com`, 55 employees)
  at 1280×900 and 390×844: list, compact KPIs, add form, validation errors,
  edit → job tab, row action menu. No horizontal overflow at 390 px.
- Visual baselines not refreshed; the payroll e2e workspace still lacks the
  payroll feature, so the suite keeps capturing the deals fallback.

## Notes

- No migrations.
- The "ข้อมูลไม่ครบ" filter also counts active SSO staff without a birthdate;
  the test workspace reports 55 because those records also lack bank accounts.

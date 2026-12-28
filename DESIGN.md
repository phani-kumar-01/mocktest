# Design System — Elite Mock Test

Unified visual tokens, components, and accessibility standards shared by the **Student** (`apps/student`) and **Teacher** (`apps/admin`) apps.

## Color Tokens

Defined in both `apps/student/tailwind.config.js` and `apps/admin/tailwind.config.js`:

| Token | Hex | Usage |
| :--- | :--- | :--- |
| `brand-50` | `#fdf2f2` | Soft brand tint, active nav/badge backgrounds |
| `brand-100` | `#f9e1e1` | Hover tint, text selection background |
| `brand-300` | `#d98c8c` | Focus rings on interactive inputs |
| `brand-500` | `#c85a5a` | Live pulse indicator, active highlights |
| `brand-600` | `#b44c4c` | Primary actions, active tabs, selected states |
| `brand-700` | `#943a3a` | Primary hover, high-contrast brand text |
| `ink` | `#2a2424` | Primary body and heading text |
| `surface` | `#fcfafa` | Page background canvas |
| `line` | `#e8dfdf` | Hairline borders and table dividers |

Status colors use Tailwind semantic ramps (`emerald-*` for success/ready, `amber-*` for warnings/reminders, `red-*` for errors/destructive actions) with full borders — never side-tab (`border-l-2`) accent bars on rounded boxes.

## Typography

- **Font stack:** System UI sans (`-apple-system`, `BlinkMacSystemFont`, `Segoe UI`, `Roboto`, sans-serif) for fast load and crisp rendering.
- **Minimum font size:** `text-xs` (`12px`) floor across both apps. Avoid `text-[10px]` / `text-[11px]`.
- **Muted text contrast:** Use `text-neutral-600` or darker on light surfaces (never `text-neutral-400`).
- **Tabular numerals:** Use `tabular-nums` for KPI counters and timers; monospace (`font-mono`) strictly for roll numbers, code snippets, and timers.

## Buttons & Controls

Shared utility classes in `src/index.css`:

- `.btn-primary` — Brand crimson fill (`brand-600`), white text.
- `.btn-secondary` — White surface, soft red border (`border-red-200`), `ink` text.
- `.btn-soft` — Brand-50 tint fill with `brand-700` text for secondary emphasis.
- `.btn-danger` / `.btn-danger-solid` — Destructive actions (delete, end test, reset).
- `.btn-ghost` — Low-emphasis toolbar/dismiss actions.
- Sizes: `.btn-sm` (`py-2 sm:py-1.5`), `.btn-md`, `.btn-lg`.

## Feedback & Dialogs

- **Teacher app (`apps/admin`):** Use `useFeedback()` from `apps/admin/src/components/Feedback.tsx` for all confirmations (`role="alertdialog"`, `Escape` to cancel) and notifications (`role="status"` / `role="alert"` toasts). Do **not** use native `alert()` or `confirm()`.
- **Student app (`apps/student`):** Keep reminder banners visible (`role="alert"`) whenever test rules trigger, with a clear dismiss button.

## Responsive & Motion Rules

- **Mobile navigation:** Both `AdminShell.tsx` and student `Exam.tsx` collapse sidebars/question palettes into `role="dialog"` drawers below `md`.
- **Reduced motion:** Both `index.css` files disable `animate-pulse` and shorten transitions under `@media (prefers-reduced-motion: reduce)`.
- **Language:** Plain, everyday English for students and teachers — no server, API, or developer jargon.

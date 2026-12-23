# Naming

- Reuse type compositions such as `type WithId<T> = T & { id: number }` instead of duplicating interfaces only to add an `id`. A non-generic `Base & { … }` is written as `interface … extends Base`.
- Avoid filler words such as `Data`/`Info` when the name already conveys the meaning. Keep meaningful directional words such as `Request`/`Response`.
- Required fields precede optional fields in interfaces, types, DTOs, and class fields.
- A definite assignment assertion (`field!: T`) is allowed only in framework-validated DTOs (`rules/nestjs/dto.md`).
- A pass-through outbound/event object is named `payload`, not `request`.
- No re-export of a variable/type under a new name for renaming's sake alone (`export const LOCAL_NAME = IMPORTED_NAME;` with no distinct value) — import and use the original name directly.

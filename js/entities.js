// Entity registry: one entry per tab, in display order (Requirement 7.1).
// Paths and path parameter names match api-schema.json. listKey values other
// than 'employees' are guesses; normalize.extractList falls back to inference.

/**
 * @typedef {Object} EntityDef
 * @property {string} key
 * @property {string} label
 * @property {string} singular
 * @property {string} listPath
 * @property {string} detailPath
 * @property {string} idParam
 * @property {string} [listKey]
 * @property {string[]} preferredColumns
 * @property {boolean} [paginated]
 * @property {string} [balancePath]
 */

function freezeEntity(def) {
  Object.freeze(def.preferredColumns);
  return Object.freeze(def);
}

/** @type {ReadonlyArray<Readonly<EntityDef>>} */
export const ENTITIES = Object.freeze([
  { key: 'employees', label: 'Employees', singular: 'Employee',
    listPath: '/employees', detailPath: '/employees/{employee_id}', idParam: 'employee_id',
    listKey: 'employees', preferredColumns: ['first_name', 'last_name', 'email', 'department', 'position'],
    paginated: true },
  { key: 'job-listings', label: 'Job listings', singular: 'Job listing',
    listPath: '/job-listings', detailPath: '/job-listings/{job_id}', idParam: 'job_id',
    listKey: 'job_listings', preferredColumns: ['title', 'department', 'location', 'status'] },
  { key: 'time-off', label: 'Time off', singular: 'Time-off request',
    listPath: '/time-off', detailPath: '/time-off/{request_id}', idParam: 'request_id',
    listKey: 'requests', preferredColumns: ['employee_id', 'type', 'start_date', 'end_date', 'status'],
    balancePath: '/time-off/balance' },
  { key: 'tickets', label: 'Tickets', singular: 'Ticket',
    listPath: '/tickets', detailPath: '/tickets/{ticket_id}', idParam: 'ticket_id',
    listKey: 'tickets', preferredColumns: ['title', 'category', 'priority', 'status', 'created_at'] },
  { key: 'emails', label: 'Emails', singular: 'Email',
    listPath: '/emails', detailPath: '/emails/{message_id}', idParam: 'message_id',
    listKey: 'emails', preferredColumns: ['subject', 'from', 'to', 'date', 'sent_at'] },
  { key: 'calendar', label: 'Calendar', singular: 'Event',
    listPath: '/calendar/events', detailPath: '/calendar/events/{event_id}', idParam: 'event_id',
    listKey: 'events', preferredColumns: ['title', 'start_time', 'end_time', 'location'] },
].map(freezeEntity));

/**
 * Returns the entity with the given key, or Employees for unknown/empty keys (Requirement 7.5).
 * @param {string} [key]
 * @returns {Readonly<EntityDef>}
 */
export function entityByKey(key) {
  return ENTITIES.find((e) => e.key === key) ?? ENTITIES[0];
}

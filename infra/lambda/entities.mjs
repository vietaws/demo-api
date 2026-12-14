// Entity_Registry: single source of truth for the backend (Requirements 10.1, 10.5, 10.6).
// Paths, ID fields, and list keys match js/entities.js. Each `required` list
// equals the `required` list of the matching POST request body in api-schema.json.

export const ENTITIES = [
  { key: 'employees',    basePath: '/employees',        idField: 'employee_id', listKey: 'employees',
    idPrefix: 'EMP-',    required: ['first_name', 'last_name', 'email', 'department'] },
  { key: 'job-listings', basePath: '/job-listings',     idField: 'job_id',      listKey: 'job_listings',
    idPrefix: 'JOB-',    required: ['title', 'department', 'location', 'description'] },
  { key: 'time-off',     basePath: '/time-off',         idField: 'request_id',  listKey: 'requests',
    idPrefix: 'TO-',     required: ['start_date', 'end_date', 'type', 'reason'], defaults: { status: 'pending' } },
  { key: 'tickets',      basePath: '/tickets',          idField: 'ticket_id',   listKey: 'tickets',
    idPrefix: 'TKT-',    required: ['title', 'description', 'category'], defaults: { status: 'open' } },
  { key: 'emails',       basePath: '/emails',           idField: 'message_id',  listKey: 'emails',
    idPrefix: 'MSG-',    required: ['to', 'subject', 'body'] },
  { key: 'calendar',     basePath: '/calendar/events',  idField: 'event_id',    listKey: 'events',
    idPrefix: 'EVT-',    required: ['title', 'start_time', 'end_time'] },
];

export const byKey = (k) => ENTITIES.find((e) => e.key === k);
